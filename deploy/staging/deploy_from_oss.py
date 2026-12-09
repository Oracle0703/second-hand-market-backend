#!/usr/bin/python3 -I
"""Fixed, parameterless Cloud Assistant entry point for furniture staging."""

import hashlib
import io
import json
import logging
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request


PROJECT = "secondhand-market-cd-staging"
ROOT = Path("/home/yu/services") / PROJECT
IMAGE = "ghcr.io/oracle0703/second-hand-market-backend/api"
PREFIX = "furniture/staging/"
REGION = "cn-chengdu"
MAX_ARCHIVE = 64 * 1024 * 1024
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def storage():
    # The SDK and instance-specific configuration live outside the release.
    sys.path.insert(0, str(ROOT / "bin/oss-sdk-1.4.2"))
    import alibabacloud_oss_v2 as oss

    metadata = "http://100.100.100.200/latest/"
    token_request = urllib.request.Request(metadata + "api/token", method="PUT", headers={
        "X-aliyun-ecs-metadata-token-ttl-seconds": "60",
    })
    with HTTP.open(token_request, timeout=5) as response:
        token = response.read().decode()
    url = metadata + "meta-data/ram/security-credentials/FurnitureStagingECSRole"
    request = urllib.request.Request(url, headers={"X-aliyun-ecs-metadata-token": token})
    with HTTP.open(request, timeout=5) as response:
        role = json.load(response)
    config = oss.config.load_default()
    config.region = REGION
    config.endpoint = "https://oss-cn-chengdu-internal.aliyuncs.com"
    config.credentials_provider = oss.credentials.StaticCredentialsProvider(
        role["AccessKeyId"], role["AccessKeySecret"], role["SecurityToken"]
    )
    client = oss.Client(config)
    bucket = (ROOT / "bin/oss-bucket").read_text().strip()

    def download(name, limit):
        result = client.get_object(oss.GetObjectRequest(bucket=bucket, key=PREFIX + name))
        require(0 < result.content_length <= limit, "Invalid OSS object size")
        data = result.body.read()
        require(len(data) == result.content_length, "Incomplete OSS download")
        return data

    return download


def validate(manifest):
    patterns = {
        "sha": r"[0-9a-f]{40}",
        "digest": r"sha256:[0-9a-f]{64}",
        "frontend_sha256": r"[0-9a-f]{64}",
        "run_id": r"[1-9][0-9]{0,19}",
        "attempt": r"[1-9][0-9]{0,19}",
    }
    require(isinstance(manifest, dict) and set(manifest) == set(patterns) | {"created_at"},
            "Unexpected manifest fields")
    for key, pattern in patterns.items():
        value = manifest[key]
        require(isinstance(value, str) and re.fullmatch(pattern, value), f"Invalid {key}")
    created = manifest["created_at"]
    require(type(created) is int and -60 <= time.time() - created <= 900, "Expired release")


def check_archive(data, manifest):
    require(hashlib.sha256(data).hexdigest() == manifest["frontend_sha256"], "Bad frontend hash")
    # deploy.sh reuses an existing SHA directory on retry. Reject conflicting bytes.
    existing = ROOT / "frontend/releases" / manifest["sha"]
    require(not existing.is_symlink(), "Invalid release directory")
    size = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive:
            name = PurePosixPath(member.name)
            require((member.isdir() or member.isfile()) and not name.is_absolute()
                    and ".." not in name.parts, "Unsafe tar member")
            size += member.size
            require(size <= 256 * 1024 * 1024, "Unpacked frontend too large")
            if member.isfile() and existing.exists():
                path = existing / name
                require(path.resolve() == path and path.read_bytes() == archive.extractfile(member).read(),
                        "Existing frontend differs from artifact")
        require("./index.html" in archive.getnames(), "Missing index")
        index = archive.getmember("./index.html")
        require(index.isfile() and index.size > 0, "Missing index")
        return archive.extractfile(index).read()


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=15).strip()


def check_target():
    for relative in ("", "bin", "deploy", "deploy/deploy.sh", "deploy/docker-compose.yml",
                     "deploy/nginx/container.conf", "shared/api.env", "incoming",
                     "frontend/releases", "data/runtime", "data/videos"):
        path = ROOT / relative
        require(path.resolve(strict=True) == path, "Unexpected staging path")
    current = ROOT / "frontend/current"
    require(current.is_symlink() and current.resolve(strict=True).parent == ROOT / "frontend/releases",
            "Unexpected staging frontend")
    for service, port in (("api", "8083"), ("web", "8084")):
        info = json.loads(docker("inspect", f"{PROJECT}-{service}-1"))[0]
        labels = info["Config"]["Labels"]
        ports = info["NetworkSettings"]["Ports"].values()
        require(labels.get("com.docker.compose.project") == PROJECT
                and labels.get("com.docker.compose.service") == service
                and info["HostConfig"]["NetworkMode"] == PROJECT + "_default"
                and [p for group in ports if group for p in group] == [
                    {"HostIp": "127.0.0.1", "HostPort": port}]
                and all(Path(m["Source"]).resolve().is_relative_to(ROOT) for m in info["Mounts"]),
                f"Unexpected {service} target")
        if service == "api":
            require("DB_DRIVER=sqlite" in info["Config"]["Env"], "Unexpected staging database")


def write_atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    try:
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def deploy():
    check_target()
    download = storage()
    raw = download("pending.json", 4096)
    manifest = json.loads(raw)
    validate(manifest)
    sha, digest = manifest["sha"], manifest["digest"]
    run_id, attempt = manifest["run_id"], manifest["attempt"]
    receipt = ROOT / "last-oss-release.json"
    prior = json.loads(receipt.read_bytes()) if receipt.exists() else None
    if prior is not None:
        previous = int(prior["run_id"]), int(prior["attempt"])
        current = int(run_id), int(attempt)
        require(current > previous or manifest == prior, "Obsolete or conflicting invocation")

    archive = ROOT / "incoming" / (sha + ".tar.gz")
    data = download(f"releases/{run_id}-{attempt}/frontend.tar.gz", MAX_ARCHIVE)
    index = check_archive(data, manifest)
    image = f"{IMAGE}@{digest}"
    if manifest != prior:
        write_atomic(archive, data)
        env = {
            "PATH": "/usr/local/bin:/usr/bin:/bin",
            "DOCKER_CONFIG": "/home/yu/.docker",
            "DEPLOY_ROOT": str(ROOT),
            "RELEASE_ID": sha,
            "BACKEND_IMAGE": image,
            "FRONTEND_ARCHIVE": str(archive),
            "COMPOSE_PROJECT_NAME": PROJECT,
            "API_NETWORK_NAME": PROJECT + "_default",
            "API_HOST_PORT": "8083",
            "WEB_HOST_PORT": "8084",
            "API_RUNTIME_HOST_PATH": str(ROOT / "data/runtime"),
            "API_RUNTIME_CONTAINER_PATH": "/var/lib/second-hand-market",
            "WEB_VIDEOS_HOST_PATH": str(ROOT / "data/videos"),
        }
        # Keep Compose and executable scripts local. OSS contains only data.
        with (ROOT / "last-oss-activation.log").open("w") as log:
            subprocess.run([str(ROOT / "deploy/deploy.sh")], env=env, cwd=ROOT, check=True, umask=0o022,
                           stdout=log, stderr=subprocess.STDOUT)

    check_target()
    require(os.readlink(ROOT / "frontend/current") == "releases/" + sha, "Wrong frontend release")
    require(docker("inspect", "--format", "{{.Config.Image}}", PROJECT + "-api-1") == image,
            "Wrong API digest")
    for port in ("8083", "8084"):
        with HTTP.open(f"http://127.0.0.1:{port}/healthz", timeout=5) as response:
            require(json.load(response)["data"]["status"] == "ok", "Bad health response")
    with HTTP.open("http://127.0.0.1:8084/", timeout=5) as response:
        require(response.read() == index, "Web content mismatch")
    write_atomic(receipt, raw)
    print(f"STAGING_OK {sha} {run_id} {attempt} {digest}")


if __name__ == "__main__":
    import fcntl

    os.umask(0o077)
    logging.disable(logging.CRITICAL)
    try:
        with (ROOT / ".oss-deploy.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            deploy()
    except Exception as exc:
        # Cloud Assistant results are accessible to the publisher. Never leak environment data.
        raise SystemExit(f"Staging deployment failed ({type(exc).__name__})") from None

#!/usr/bin/python3 -I
"""Cloud Assistant entry point installed separately under each furniture CD root."""

from dataclasses import dataclass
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


SERVICES = Path("/home/yu/services")
IMAGE = "ghcr.io/oracle0703/second-hand-market-backend/api"
REGION = "cn-chengdu"
MAX_ARCHIVE = 64 * 1024 * 1024
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
DOCKER_ENV = {"PATH": "/usr/local/bin:/usr/bin:/bin", "DOCKER_CONFIG": "/home/yu/.docker"}


def require(condition, message):
    if not condition:
        raise SystemExit(message)


@dataclass(frozen=True)
class Target:
    name: str
    api_port: str
    web_port: str
    network: str
    driver: str
    runtime: Path
    runtime_mount: str
    videos: Path

    @property
    def project(self):
        return f"secondhand-market-cd-{self.name}"

    @property
    def root(self):
        return SERVICES / self.project

    def mounts(self, service):
        if service == "api":
            return {self.runtime_mount: (str(self.runtime), False)}
        return {
            "/usr/share/nginx/html": (str(self.root / "frontend/current"), True),
            "/usr/share/nginx/html/assets/videos": (str(self.videos), True),
            "/etc/nginx/conf.d/default.conf": (str(self.root / "deploy/nginx/container.conf"), True),
        }


def installed_target():
    staging_data = SERVICES / "secondhand-market-cd-staging/data"
    production_data = SERVICES / "secondhand-market/runtime"
    targets = (
        Target("staging", "8083", "8084", "secondhand-market-cd-staging_default", "sqlite",
               staging_data / "runtime", "/var/lib/second-hand-market", staging_data / "videos"),
        Target("production", "8082", "8081", "deploy_default", "mysql",
               production_data / "uploads", "/data/uploads", production_data / "public/videos"),
    )
    for target in targets:
        path = target.root / "bin/deploy-from-oss"
        if Path(__file__) == path and sys.argv == [str(path)]:
            require(path.resolve(strict=True) == path and path.stat().st_nlink == 1,
                    "Deployment entry must be an independent file")
            return target
    raise SystemExit("Unexpected deployment entry or arguments")


def storage(target):
    # The SDK and instance-specific configuration live outside the release.
    sys.path.insert(0, str(target.root / "bin/oss-sdk-1.4.2"))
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
    bucket = (target.root / "bin/oss-bucket").read_text().strip()

    def download(name, limit):
        key = f"furniture/{target.name}/{name}"
        result = client.get_object(oss.GetObjectRequest(bucket=bucket, key=key))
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


def check_archive(root, data, manifest):
    require(hashlib.sha256(data).hexdigest() == manifest["frontend_sha256"], "Bad frontend hash")
    # deploy.sh reuses an existing SHA directory on retry. Reject conflicting bytes.
    existing = root / "frontend/releases" / manifest["sha"]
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


def docker_json(root, env, *args):
    # Both inspect and config include credentials. Keep all output off the command log.
    output = subprocess.check_output(["docker", *args], env=env, cwd=root,
                                     stderr=subprocess.DEVNULL, timeout=20)
    return json.loads(output)


def database(target, values):
    require(values.get("DB_DRIVER") == target.driver and values.get("DB_DSN")
            and values.get("AUTO_MIGRATE") == "false" and values.get("SEED_DEFAULTS") == "false",
            "Unexpected database configuration")
    return values["DB_DSN"]


def check_target(target):
    root = target.root
    for path in (root, root / "bin", root / "bin/oss-sdk-1.4.2", root / "bin/oss-bucket",
                 root / "deploy/deploy.sh", root / "deploy/docker-compose.yml",
                 root / "deploy/nginx/container.conf", root / "shared/api.env",
                 root / "incoming", root / "frontend/releases", target.runtime, target.videos):
        require(path.resolve(strict=True) == path, "Unexpected deployment path")
    current = root / "frontend/current"
    require(current.is_symlink() and current.resolve(strict=True).parent == root / "frontend/releases",
            "Unexpected frontend link")
    for service, port, internal in (("api", target.api_port, "8080/tcp"), ("web", target.web_port, "80/tcp")):
        info = docker_json(root, DOCKER_ENV, "inspect", f"{target.project}-{service}-1")[0]
        labels = info["Config"]["Labels"]
        settings = info["NetworkSettings"]
        ports = {k: v for k, v in settings["Ports"].items() if v}
        mounts = {m["Destination"]: (m["Source"], not m["RW"]) for m in info["Mounts"]}
        require(labels.get("com.docker.compose.project") == target.project
                and labels.get("com.docker.compose.service") == service
                and info["HostConfig"]["NetworkMode"] == target.network
                and set(settings["Networks"]) == {target.network}
                and ports == {internal: [{"HostIp": "127.0.0.1", "HostPort": port}]}
                and mounts == target.mounts(service),
                f"Unexpected {service} target")
        if service == "api":
            dsn = database(target, dict(item.split("=", 1) for item in info["Config"]["Env"]))
            image = info["Config"]["Image"]
    return dsn, image


def activation_env(target, sha, image, archive):
    return {
        **DOCKER_ENV,
        "DEPLOY_ROOT": str(target.root),
        "RELEASE_ID": sha,
        "BACKEND_IMAGE": image,
        "FRONTEND_ARCHIVE": str(archive),
        "COMPOSE_PROJECT_NAME": target.project,
        "COMPOSE_DISABLE_ENV_FILE": "true",
        "API_NETWORK_NAME": target.network,
        "API_NETWORK_EXTERNAL": "true" if target.name == "production" else "false",
        "API_HOST_PORT": target.api_port,
        "WEB_HOST_PORT": target.web_port,
        "API_RUNTIME_HOST_PATH": str(target.runtime),
        "API_RUNTIME_CONTAINER_PATH": target.runtime_mount,
        "WEB_VIDEOS_HOST_PATH": str(target.videos),
        "REQUIRE_READY": "true",
    }


def check_candidate(target, env, current_dsn):
    config = docker_json(target.root, env, "compose", "-f", str(target.root / "deploy/docker-compose.yml"),
                         "config", "--format", "json")
    services = config["services"]
    networks = config["networks"]
    require(config["name"] == target.project and set(services) == {"api", "web"}
            and set(networks) == {"default"} and networks["default"]["name"] == target.network
            and networks["default"].get("external", False) == (target.name == "production"),
            "Unexpected Compose target")
    require(services["api"]["image"] == env["BACKEND_IMAGE"]
            and services["web"]["image"] == "nginx:1.27-alpine", "Unexpected candidate image")
    require(database(target, services["api"]["environment"]) == current_dsn, "Database target changed")
    for service, port, internal in (("api", target.api_port, 8080), ("web", target.web_port, 80)):
        spec = services[service]
        ports = spec["ports"]
        volumes = spec["volumes"]
        mounts = {v["target"]: (v["source"], v.get("read_only", False)) for v in volumes}
        require(set(spec["networks"]) == {"default"} and len(ports) == 1
                and ports[0]["host_ip"] == "127.0.0.1" and ports[0]["target"] == internal
                and str(ports[0]["published"]) == port and ports[0].get("protocol", "tcp") == "tcp"
                and all(v["type"] == "bind" for v in volumes)
                and len(volumes) == len(mounts) and mounts == target.mounts(service),
                f"Unexpected candidate {service} bindings")


def write_atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    try:
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def deploy(target):
    root = target.root
    current_dsn, _ = check_target(target)
    download = storage(target)
    raw = download("pending.json", 4096)
    manifest = json.loads(raw)
    validate(manifest)
    sha, digest = manifest["sha"], manifest["digest"]
    run_id, attempt = manifest["run_id"], manifest["attempt"]
    receipt = root / "last-oss-release.json"
    prior = json.loads(receipt.read_bytes()) if receipt.exists() else None
    if prior is not None:
        previous = int(prior["run_id"]), int(prior["attempt"])
        current = int(run_id), int(attempt)
        require(current > previous or manifest == prior, "Obsolete or conflicting invocation")

    archive = root / "incoming" / (sha + ".tar.gz")
    data = download(f"releases/{run_id}-{attempt}/frontend.tar.gz", MAX_ARCHIVE)
    index = check_archive(root, data, manifest)
    image = f"{IMAGE}@{digest}"
    if manifest != prior:
        env = activation_env(target, sha, image, archive)
        check_candidate(target, env, current_dsn)
        write_atomic(archive, data)
        # Keep Compose and executable scripts local. OSS contains only data.
        with (root / "last-oss-activation.log").open("w") as log:
            subprocess.run([str(root / "deploy/deploy.sh")], env=env, cwd=root, check=True, umask=0o022,
                           stdout=log, stderr=subprocess.STDOUT)

    deployed_dsn, deployed_image = check_target(target)
    require(deployed_dsn == current_dsn, "Database target changed")
    require(os.readlink(root / "frontend/current") == "releases/" + sha, "Wrong frontend release")
    require(deployed_image == image, "Wrong API digest")
    for port, path, status in ((target.api_port, "healthz", "ok"), (target.api_port, "readyz", "ready"),
                               (target.web_port, "healthz", "ok")):
        with HTTP.open(f"http://127.0.0.1:{port}/{path}", timeout=5) as response:
            require(json.load(response)["data"]["status"] == status, "Bad health response")
    with HTTP.open(f"http://127.0.0.1:{target.web_port}/", timeout=5) as response:
        require(response.read() == index, "Web content mismatch")
    write_atomic(receipt, raw)
    print(f"{target.name.upper()}_OK {sha} {run_id} {attempt} {digest}")


if __name__ == "__main__":
    import fcntl

    os.umask(0o077)
    logging.disable(logging.CRITICAL)
    try:
        target = installed_target()
        with (target.root / ".oss-deploy.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            deploy(target)
    except Exception as exc:
        # Cloud Assistant results are accessible to the publisher. Never leak environment data.
        raise SystemExit(f"Deployment failed ({type(exc).__name__})") from None

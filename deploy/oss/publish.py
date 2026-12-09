"""Publish a furniture release and verify the receipt from the target ECS instance."""

import hashlib
import json
import logging
import os
from pathlib import Path
import re
import time

import alibabacloud_oss_v2 as oss
from aliyunsdkcore.auth.credentials import StsTokenCredential
from aliyunsdkcore.client import AcsClient
from aliyunsdkecs.request.v20140526.DescribeInvocationResultsRequest import DescribeInvocationResultsRequest
from aliyunsdkecs.request.v20140526.InvokeCommandRequest import InvokeCommandRequest


REGION = "cn-chengdu"
USERNAME = "yu"
COMMAND_TIMEOUT = 900


def required(name, pattern=None):
    value = os.getenv(name, "")
    if not value or (pattern and not re.fullmatch(pattern, value)):
        raise SystemExit(f"Missing or invalid {name}")
    return value


def deployment_environment():
    environment = os.getenv("DEPLOY_ENV", "staging")
    if environment not in {"staging", "production"}:
        raise SystemExit("Invalid DEPLOY_ENV")
    if environment == "production" and (
        os.getenv("GITHUB_EVENT_NAME") != "workflow_dispatch"
        or os.getenv("GITHUB_REF") != "refs/heads/main"
        or os.getenv("GITHUB_REPOSITORY") != "Oracle0703/second-hand-market-backend"
    ):
        raise SystemExit("Production requires a manual dispatch on the furniture repository's main branch")
    return environment


def call_ecs(client, request):
    request.set_protocol_type("https")
    request.set_accept_format("json")
    return json.loads(client.do_action_with_exception(request))


def wait_for_receipt(client, command_id, instance_id, invoke_id, expected):
    request = DescribeInvocationResultsRequest()
    request.set_CommandId(command_id)
    request.set_InstanceId(instance_id)
    request.set_InvokeId(invoke_id)
    request.set_ContentEncoding("PlainText")
    # Allow for Cloud Assistant delivery and final result propagation.
    deadline = time.monotonic() + COMMAND_TIMEOUT + 90
    while time.monotonic() < deadline:
        invocation = call_ecs(client, request)["Invocation"]
        results = invocation.get("InvocationResults", {}).get("InvocationResult", [])
        for row in results:
            if (row.get("InvokeId"), row.get("CommandId"), row.get("InstanceId")) != (
                invoke_id, command_id, instance_id
            ):
                continue
            status = row.get("InvocationStatus")
            if status in {"Pending", "Running", "Stopping"}:
                continue
            if status != "Success" or row.get("ExitCode") != 0:
                if status in {"Failed", "Timeout", "Error", "Invalid", "Aborted", "Cancelled", "Terminated"}:
                    raise SystemExit(f"Cloud Assistant command failed ({status})")
                raise SystemExit("Cloud Assistant did not confirm successful execution")
            if row.get("Username", USERNAME) != USERNAME or row.get("ContainerId") or row.get("ContainerName"):
                raise SystemExit("Unexpected Cloud Assistant execution target")
            if row.get("Dropped", 0) or expected not in row.get("Output", "").splitlines():
                raise SystemExit("Missing, mismatched or truncated deployment receipt")
            return
        time.sleep(5)
    raise SystemExit("Timed out waiting for the deployment receipt")


def main():
    environment = deployment_environment()
    prefix = f"furniture/{environment}/"
    sha = required("RELEASE_SHA", r"[0-9a-f]{40}")
    digest = required("IMAGE_DIGEST", r"sha256:[0-9a-f]{64}")
    run_id = required("GITHUB_RUN_ID", r"[1-9][0-9]{0,19}")
    attempt = required("GITHUB_RUN_ATTEMPT", r"[1-9][0-9]{0,19}")
    bucket = required("OSS_BUCKET")
    command_id = required("COMMAND_ID", r"c-[a-zA-Z0-9_-]+")
    instance_id = required("INSTANCE_ID", r"i-[a-zA-Z0-9_-]+")
    archive = Path(f"frontend-{sha}.tar.gz").read_bytes()
    if not archive:
        raise SystemExit("Empty frontend archive")
    frontend_sha256 = hashlib.sha256(archive).hexdigest()
    if environment == "production" or "FRONTEND_SHA256" in os.environ:
        if frontend_sha256 != required("FRONTEND_SHA256", r"[0-9a-f]{64}"):
            raise SystemExit("Frontend archive does not match FRONTEND_SHA256")

    credentials = (
        required("ALIBABA_CLOUD_ACCESS_KEY_ID"),
        required("ALIBABA_CLOUD_ACCESS_KEY_SECRET"),
        required("ALIBABA_CLOUD_SECURITY_TOKEN"),
    )
    config = oss.config.load_default()
    config.region = REGION
    config.credentials_provider = oss.credentials.StaticCredentialsProvider(*credentials)
    storage = oss.Client(config)
    ecs = AcsClient(
        region_id=REGION, credential=StsTokenCredential(*credentials),
        port=443, connect_timeout=10, timeout=30,
    )

    release = f"{run_id}-{attempt}"
    print(f"Uploading {environment} frontend", flush=True)
    storage.put_object(oss.PutObjectRequest(
        bucket=bucket, key=f"{prefix}releases/{release}/frontend.tar.gz",
        body=archive, content_type="application/gzip",
    ))
    manifest = json.dumps({
        "sha": sha,
        "run_id": run_id,
        "attempt": attempt,
        "digest": digest,
        "frontend_sha256": frontend_sha256,
        "created_at": int(time.time()),
    }).encode("utf-8")
    print(f"Publishing {environment} manifest", flush=True)
    storage.put_object(oss.PutObjectRequest(
        bucket=bucket, key=f"{prefix}pending.json",
        body=manifest, content_type="application/json",
    ))

    print(f"Invoking {environment} command", flush=True)
    request = InvokeCommandRequest()
    request.set_CommandId(command_id)
    request.set_InstanceIds([instance_id])
    request.set_Username(USERNAME)
    request.set_RepeatMode("Once")
    request.set_Timeout(COMMAND_TIMEOUT)
    request.set_ClientToken(f"furniture-{environment}-{release}")
    invoke_id = call_ecs(ecs, request).get("InvokeId")
    if not invoke_id:
        raise SystemExit("Cloud Assistant returned no invocation ID")
    print(f"Waiting for {environment} receipt, invocation {invoke_id}", flush=True)
    expected = f"{environment.upper()}_OK {sha} {run_id} {attempt} {digest}"
    wait_for_receipt(ecs, command_id, instance_id, invoke_id, expected)
    if environment == "staging":
        Path("staging-receipt.json").write_bytes(manifest)
    print(expected)


if __name__ == "__main__":
    # SDK logs and exception messages may contain signed URLs or command output.
    logging.disable(logging.CRITICAL)
    try:
        main()
    except Exception as error:
        if isinstance(error, oss.exceptions.OperationError):
            error = error.unwrap()
        code = error.get_error_code() if hasattr(error, "get_error_code") else getattr(error, "code", None)
        if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,79}", code):
            code = type(error).__name__
        raise SystemExit(f"Release publish failed ({code})") from None

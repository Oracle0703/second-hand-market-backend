"""Offline publisher checks using the real OSS and ECS request classes."""

import hashlib
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import publish


SHA = "a" * 40
DIGEST = "sha256:" + "b" * 64
RECEIPT = f"STAGING_OK {SHA} 123 2 {DIGEST}"
TARGET = {"CommandId": "c-stage", "InstanceId": "i-stage", "InvokeId": "t-stage"}


def response(**changes):
    row = {
        **TARGET, "Username": "yu", "InvocationStatus": "Success", "ExitCode": 0,
        "Dropped": 0, "Output": f"health passed\n{RECEIPT}\n", **changes,
    }
    return json.dumps({"Invocation": {"InvocationResults": {"InvocationResult": [row]}}}).encode()


class PublishTests(unittest.TestCase):
    def setUp(self):
        self.ecs = Mock()
        self.storage = Mock()
        self.enterContext(patch.object(publish, "AcsClient", return_value=self.ecs))
        self.enterContext(patch.object(publish.oss, "Client", return_value=self.storage))
        self.enterContext(patch.dict(os.environ, {
            "RELEASE_SHA": SHA, "IMAGE_DIGEST": DIGEST, "GITHUB_RUN_ID": "123",
            "GITHUB_RUN_ATTEMPT": "2", "OSS_BUCKET": "test-staging",
            "COMMAND_ID": TARGET["CommandId"], "INSTANCE_ID": TARGET["InstanceId"],
            "ALIBABA_CLOUD_ACCESS_KEY_ID": "fake-id",
            "ALIBABA_CLOUD_ACCESS_KEY_SECRET": "fake-secret",
            "ALIBABA_CLOUD_SECURITY_TOKEN": "fake-token",
        }, clear=True))
        self.enterContext(patch.object(Path, "read_bytes", return_value=b"archive"))
        self.clock = self.enterContext(patch.object(publish, "time"))
        self.clock.time.return_value = 1796803200
        self.clock.monotonic.return_value = 0

    def test_upload_then_invoke_and_wait_for_matching_receipt(self):
        def invoke(request):
            self.assertIsInstance(request, publish.InvokeCommandRequest)
            self.assertEqual(request.get_query_params()["InstanceId.1"], "i-stage")
            self.assertEqual(request.get_CommandId(), "c-stage")
            self.assertEqual(request.get_Username(), "yu")
            self.assertEqual(request.get_RepeatMode(), "Once")
            self.assertEqual(request.get_ClientToken(), "furniture-staging-123-2")
            package, manifest = [call.args[0] for call in self.storage.put_object.call_args_list]
            self.assertEqual((package.bucket, manifest.bucket), ("test-staging", "test-staging"))
            self.assertEqual(package.key, "furniture/staging/releases/123-2/frontend.tar.gz")
            self.assertEqual(package.body, b"archive")
            self.assertEqual(manifest.key, "furniture/staging/pending.json")
            self.assertEqual(json.loads(manifest.body), {
                "sha": SHA, "run_id": "123", "attempt": "2", "digest": DIGEST,
                "frontend_sha256": hashlib.sha256(package.body).hexdigest(),
                "created_at": 1796803200,
            })
            return b'{"InvokeId":"t-stage"}'

        replies = iter([response(InvocationStatus="Running", Output=""), response()])

        def send(request):
            if isinstance(request, publish.InvokeCommandRequest):
                return invoke(request)
            self.assertIsInstance(request, publish.DescribeInvocationResultsRequest)
            self.assertEqual(request.get_query_params(), {**TARGET, "ContentEncoding": "PlainText"})
            return next(replies)

        self.ecs.do_action_with_exception.side_effect = send
        publish.main()
        self.clock.sleep.assert_called_once()

    def test_failed_upload_does_not_dispatch(self):
        self.storage.put_object.side_effect = OSError("upload failed")
        with self.assertRaises(OSError):
            publish.main()
        self.storage.put_object.assert_called_once()
        self.ecs.do_action_with_exception.assert_not_called()

    def test_rejects_bad_results_and_other_targets(self):
        cases = [
            {"InvocationStatus": "Failed"}, {"ExitCode": 1}, {"Dropped": 1},
            {"Username": "root"}, {"ContainerName": "other"}, {"ContainerId": "other"},
            {"InvokeId": "t-other"}, {"CommandId": "c-other"}, {"InstanceId": "i-other"},
            {"Output": "prefix " + RECEIPT}, {"Output": RECEIPT + " extra"},
        ]
        for index, replacement in enumerate(["c" * 40, "124", "3", "sha256:" + "d" * 64], 1):
            parts = RECEIPT.split()
            parts[index] = replacement
            cases.append({"Output": " ".join(parts)})
        for changes in cases:
            with self.subTest(changes=changes), self.assertRaises(SystemExit):
                self.clock.monotonic.side_effect = [0, 1, 2000]
                self.ecs.do_action_with_exception.return_value = response(**changes)
                publish.wait_for_receipt(self.ecs, "c-stage", "i-stage", "t-stage", RECEIPT)


if __name__ == "__main__":
    unittest.main()

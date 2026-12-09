"""Production promotion must fail closed before emitting a staging run ID."""

import os
from pathlib import Path
import sys
import unittest
from unittest.mock import mock_open, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import promotion


SHA = "a" * 40
REPO = {"full_name": promotion.REPOSITORY}
RUN = {
    "id": 123, "run_number": 10, "run_attempt": 2, "head_sha": SHA, "head_branch": "main",
    "path": ".github/workflows/deploy.yml", "repository": REPO, "head_repository": REPO,
    "event": "workflow_run", "status": "completed", "conclusion": "success",
}
JOB = {
    "name": "staging", "run_id": 123, "run_attempt": 2, "head_sha": SHA,
    "status": "completed", "conclusion": "success",
}


def artifact(prefix):
    return {"name": f"{prefix}-{SHA}", "expired": False, "workflow_run": {"id": 123, "head_sha": SHA}}


class PromotionTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "REVISION": SHA, "GITHUB_REPOSITORY": promotion.REPOSITORY,
            "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main",
            "GITHUB_TOKEN": "test-token", "GITHUB_OUTPUT": "test-output",
        }, clear=True))
        self.get = self.enterContext(patch.object(promotion, "get"))
        self.output = self.enterContext(patch("builtins.open", mock_open()))
        self.enterContext(patch("builtins.print"))

    def test_uses_latest_successful_staging_job_with_matching_artifacts(self):
        self.get.side_effect = [
            {"workflow_runs": [{**RUN, "id": 122, "run_number": 9}, RUN,
                               {**RUN, "id": 124, "run_number": 11}]},
            {"jobs": [{**JOB, "run_id": 124, "conclusion": "skipped"}]},
            {"jobs": [JOB]},
            {"artifacts": [artifact("staging-receipt"), artifact("frontend")]},
        ]
        promotion.main()
        self.assertIn(f"head_sha={SHA}&branch=main&event=workflow_run&status=success",
                      self.get.call_args_list[0].args[0])
        self.output().write.assert_called_once_with("run_id=123\n")

    def test_rejects_wrong_context_and_untrusted_inputs_before_lookup(self):
        for change in ({"GITHUB_REPOSITORY": "other/repo"}, {"GITHUB_EVENT_NAME": "pull_request"},
                       {"GITHUB_REF": "refs/tags/main"}, {"REVISION": SHA.upper()},
                       {"REVISION": SHA + "\nrun_id=1"}, {"REVISION": "abc123"}):
            with self.subTest(change=change), patch.dict(os.environ, change), self.assertRaises(SystemExit):
                promotion.main()
        self.get.assert_not_called()
        self.output.assert_not_called()

    def test_wrong_source_or_attempt(self):
        for change in ({"path": ".github/workflows/other.yml"}, {"head_sha": "b" * 40},
                       {"head_repository": {"full_name": "other/repo"}}, {"id": "123\nkey=x"},
                       {"event": "workflow_dispatch"}, {"head_branch": "other"}, {"conclusion": "failure"}):
            with self.subTest(change=change):
                self.assertFalse(promotion.verified_run({**RUN, **change}, SHA))
        self.get.assert_not_called()
        self.get.return_value = {"jobs": [{**JOB, "run_attempt": 1}]}
        self.assertFalse(promotion.verified_run(RUN, SHA))

    def test_missing_expired_ambiguous_or_mixed_run_artifacts(self):
        frontend, receipt = artifact("frontend"), artifact("staging-receipt")
        for items in ([frontend], [receipt], [frontend, {**receipt, "expired": True}],
                      [receipt, {**frontend, "expired": True}], [frontend, receipt, receipt],
                      [frontend, {**receipt, "workflow_run": {"id": 456, "head_sha": SHA}}]):
            self.get.side_effect = [{"workflow_runs": [RUN]}, {"jobs": [JOB]}, {"artifacts": items}]
            with self.subTest(items=items), self.assertRaises(SystemExit):
                promotion.main()
        self.output.assert_not_called()


if __name__ == "__main__":
    unittest.main()

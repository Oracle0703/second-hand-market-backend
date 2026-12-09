"""Guard the shared host and reject malformed OSS data before activation."""

import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import deploy_from_oss as deploy


def frontend(name="./index.html", kind=tarfile.REGTYPE):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as archive:
        entry = tarfile.TarInfo(name)
        entry.type = kind
        entry.size = 4
        archive.addfile(entry, io.BytesIO(b"test"))
    return data.getvalue()


class StagingTest(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(deploy, "ROOT", Path(temp)))
        self.body = frontend()
        self.release = {
            "sha": "a" * 40, "digest": "sha256:" + "b" * 64,
            "run_id": "123", "attempt": "1", "created_at": int(time.time()),
            "frontend_sha256": hashlib.sha256(self.body).hexdigest(),
        }

    def test_manifest_is_data_only(self):
        deploy.validate(self.release)
        for change in ({"sha": "../release"}, {"digest": "other/api:latest"}, {"attempt": "1;id"},
                       {"run_id": "0"}, {"created_at": 1}, {"target": "other"}):
            with self.subTest(change=change), self.assertRaises(SystemExit):
                deploy.validate({**self.release, **change})

    def test_frontend_integrity_and_paths(self):
        self.assertEqual(deploy.check_archive(self.body, self.release), b"test")
        with self.assertRaises(SystemExit):
            deploy.check_archive(self.body + b"bad", self.release)
        for data in (frontend("../escape"), frontend("/outside"), frontend(kind=tarfile.SYMTYPE)):
            with self.assertRaises(SystemExit):
                deploy.check_archive(data, {"sha": self.release["sha"],
                                           "frontend_sha256": hashlib.sha256(data).hexdigest()})
        existing = deploy.ROOT / "frontend/releases" / self.release["sha"]
        existing.mkdir(parents=True)
        (existing / "index.html").write_bytes(b"old")
        with self.assertRaises(SystemExit):
            deploy.check_archive(self.body, self.release)

    def test_stale_or_conflicting_release_cannot_activate(self):
        receipt = deploy.ROOT / "last-oss-release.json"
        with patch.object(deploy, "check_target"), patch.object(deploy, "storage") as storage:
            storage.return_value.return_value = json.dumps(self.release).encode()
            for change in ({"run_id": "124"}, {"attempt": "2"}, {"sha": "d" * 40}):
                receipt.write_text(json.dumps({**self.release, **change}))
                with self.assertRaisesRegex(SystemExit, "Obsolete"):
                    deploy.deploy()


if __name__ == "__main__":
    unittest.main()

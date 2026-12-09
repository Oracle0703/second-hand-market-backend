"""Guard the shared host and reject malformed OSS data before activation."""

import hashlib
import io
import json
import os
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


class DeploymentTest(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(deploy, "SERVICES", Path(temp).resolve()))
        self.staging = self.install("staging")
        self.production = self.install("production")
        self.body = frontend()
        self.release = {
            "sha": "a" * 40, "digest": "sha256:" + "b" * 64,
            "run_id": "123", "attempt": "1", "created_at": int(time.time()),
            "frontend_sha256": hashlib.sha256(self.body).hexdigest(),
        }

    def install(self, name):
        entry = deploy.SERVICES / f"secondhand-market-cd-{name}/bin/deploy-from-oss"
        entry.parent.mkdir(parents=True)
        entry.touch()
        with patch.object(deploy, "__file__", str(entry)), patch.object(sys, "argv", [str(entry)]):
            return deploy.installed_target()

    def test_target_is_fixed_by_independent_installation(self):
        entry = self.production.root / "bin/deploy-from-oss"
        with patch.object(deploy, "__file__", str(entry)), patch.object(sys, "argv", [str(entry)]), \
                patch.dict(os.environ, {"DEPLOY_ROOT": str(self.staging.root), "PROFILE": "staging"}):
            self.assertEqual(deploy.installed_target(), self.production)
            sys.argv.append("staging")
            with self.assertRaises(SystemExit):
                deploy.installed_target()
            sys.argv.pop()
            entry.unlink()
            os.link(self.staging.root / "bin/deploy-from-oss", entry)
            with self.assertRaises(SystemExit):
                deploy.installed_target()
        with self.assertRaises(SystemExit):
            deploy.installed_target()

    def test_isolated_activation_settings(self):
        for target, api, web, network, external in (
            (self.staging, "8083", "8084", "secondhand-market-cd-staging_default", "false"),
            (self.production, "8082", "8081", "deploy_default", "true"),
        ):
            with self.subTest(profile=target.name):
                env = deploy.activation_env(target, "sha", "image", "archive")
                self.assertEqual((env["API_HOST_PORT"], env["WEB_HOST_PORT"]), (api, web))
                self.assertEqual((env["API_NETWORK_NAME"], env["API_NETWORK_EXTERNAL"]), (network, external))
                self.assertEqual(env["COMPOSE_PROJECT_NAME"], target.root.name)
                self.assertEqual(env["REQUIRE_READY"], "true")
                self.assertNotIn("LEGACY_COMPOSE_FILE", env)
        runtime = deploy.SERVICES / "secondhand-market/runtime"
        self.assertEqual(self.production.runtime, runtime / "uploads")
        self.assertEqual(self.production.runtime_mount, "/data/uploads")
        self.assertEqual(self.production.videos, runtime / "public/videos")
        self.assertEqual(self.staging.runtime, self.staging.root / "data/runtime")

    def test_manifest_is_data_only(self):
        deploy.validate(self.release)
        for change in ({"sha": "../release"}, {"digest": "other/api:latest"}, {"attempt": "1;id"},
                       {"run_id": "0"}, {"created_at": 1}, {"target": "other"}):
            with self.subTest(change=change), self.assertRaises(SystemExit):
                deploy.validate({**self.release, **change})

    def test_frontend_integrity_and_paths(self):
        root = self.staging.root
        self.assertEqual(deploy.check_archive(root, self.body, self.release), b"test")
        with self.assertRaises(SystemExit):
            deploy.check_archive(root, self.body + b"bad", self.release)
        for data in (frontend("../escape"), frontend("/outside"), frontend(kind=tarfile.SYMTYPE)):
            with self.assertRaises(SystemExit):
                deploy.check_archive(root, data, {"sha": self.release["sha"],
                                                 "frontend_sha256": hashlib.sha256(data).hexdigest()})
        existing = root / "frontend/releases" / self.release["sha"]
        existing.mkdir(parents=True)
        (existing / "index.html").write_bytes(b"old")
        with self.assertRaises(SystemExit):
            deploy.check_archive(root, self.body, self.release)

    def test_stale_or_conflicting_release_cannot_activate(self):
        receipt = self.staging.root / "last-oss-release.json"
        with patch.object(deploy, "check_target", return_value=("db", "image")), \
                patch.object(deploy, "storage") as storage:
            storage.return_value.return_value = json.dumps(self.release).encode()
            for change in ({"run_id": "124"}, {"attempt": "2"}, {"sha": "d" * 40}):
                receipt.write_text(json.dumps({**self.release, **change}))
                with self.assertRaisesRegex(SystemExit, "Obsolete"):
                    deploy.deploy(self.staging)

    def compose_config(self, target):
        services = {}
        for name, port, internal in (("api", target.api_port, 8080), ("web", target.web_port, 80)):
            services[name] = {
                "image": "image" if name == "api" else "nginx:1.27-alpine",
                "networks": {"default": None},
                "ports": [{"host_ip": "127.0.0.1", "published": port, "target": internal}],
                "volumes": [{"type": "bind", "source": source, "target": dest, "read_only": readonly}
                            for dest, (source, readonly) in target.mounts(name).items()],
            }
        services["api"]["environment"] = {
            "DB_DRIVER": target.driver, "DB_DSN": "fake-dsn", "AUTO_MIGRATE": "false", "SEED_DEFAULTS": "false",
        }
        network = {"name": target.network, "external": target == self.production}
        return {"name": target.project, "networks": {"default": network}, "services": services}

    def test_preflight_rejects_candidate_drift_without_exposing_credentials(self):
        for target in (self.production, self.staging):
            env = deploy.activation_env(target, "sha", "image", "archive")
            config = self.compose_config(target)
            with patch.object(deploy, "docker_json", return_value=config):
                deploy.check_candidate(target, env, "fake-dsn")
                api = config["services"]["api"]
                for obj, key, value in (
                    (config, "name", "other"), (config["networks"]["default"], "name", "other"),
                    (api["ports"][0], "published", "80"), (api["volumes"][0], "source", "/"),
                    (api["environment"], "DB_DRIVER", "wrong"), (api["environment"], "DB_DSN", "secret=new"),
                    (api["environment"], "AUTO_MIGRATE", "true"), (api["environment"], "SEED_DEFAULTS", "true"),
                ):
                    with self.subTest(profile=target.name, key=key), patch.dict(obj, {key: value}):
                        with self.assertRaises(SystemExit) as failure:
                            deploy.check_candidate(target, env, "fake-dsn")
                        self.assertNotIn("secret", str(failure.exception))

    def test_wrong_database_stops_before_activation(self):
        target = self.production
        config = self.compose_config(target)
        config["services"]["api"]["image"] = f"{deploy.IMAGE}@{self.release['digest']}"
        with patch.object(deploy, "check_target", return_value=("current-dsn", "old-image")), \
                patch.object(deploy, "storage") as storage, patch.object(deploy, "docker_json", return_value=config), \
                patch.object(deploy, "write_atomic") as write, patch.object(deploy.subprocess, "run") as run:
            storage.return_value.side_effect = [json.dumps(self.release).encode(), self.body]
            with self.assertRaisesRegex(SystemExit, "Database target changed"):
                deploy.deploy(target)
            write.assert_not_called()
            run.assert_not_called()

    def test_receipt_requires_ready_database_and_exact_target(self):
        sha, digest = self.release["sha"], self.release["digest"]
        for target in (self.production, self.staging):
            (target.root / "incoming").mkdir()
            manifest = json.dumps(self.release).encode()
            active = ("fake-dsn", f"{deploy.IMAGE}@{digest}")
            with patch.object(deploy, "check_target", return_value=active), \
                    patch.object(deploy, "storage") as storage, patch.object(deploy, "check_candidate") as check, \
                    patch.object(deploy.subprocess, "run") as run, patch.object(os, "readlink", return_value="releases/" + sha), \
                    patch.object(deploy.HTTP, "open") as get, patch("builtins.print") as output:
                storage.return_value.side_effect = [manifest, self.body, manifest, self.body]
                get.side_effect = [io.BytesIO(json.dumps({"data": {"status": s}}).encode())
                                   for s in ("ok", "unavailable", "ok", "ready", "ok")] + [io.BytesIO(b"test")]
                with self.assertRaisesRegex(SystemExit, "Bad health"):
                    deploy.deploy(target)
                self.assertFalse((target.root / "last-oss-release.json").exists())
                output.assert_not_called()
                deploy.deploy(target)
                self.assertEqual(check.call_args.args, (target, run.call_args.kwargs["env"], "fake-dsn"))
                self.assertEqual(get.call_args_list[1].args[0], f"http://127.0.0.1:{target.api_port}/readyz")
                output.assert_called_once_with(f"{target.name.upper()}_OK {sha} 123 1 {digest}")


if __name__ == "__main__":
    unittest.main()

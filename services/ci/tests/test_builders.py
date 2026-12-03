import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "hive-ui"))
import backend
import ui


class BuilderVerification(unittest.TestCase):
    def setUp(self):
        self.state = {"machines": {}, "systems": {}}
        self.handler = object.__new__(ui.Handler)
        self.handler.redirect = lambda path, message: message
        self.key = "ssh-ed25519 " + "A" * 68
        self.form = {"name": "worker", "address": "worker.example", "enabled": "on"}
        self.posts = []
        self.records = []
        self.native = "aarch64-linux"
        for mock in (patch.object(ui, "load", return_value=self.state),
                     patch.object(ui, "save"), patch.object(backend, "api", self.api)):
            mock.start()
            self.addCleanup(mock.stop)

    def api(self, method, path, body=None):
        if method == "GET" and path.endswith("/capabilities"):
            return self.records
        self.posts.append((path.rsplit("/", 1)[-1], body))
        if path.endswith("/inspect"):
            return {"profile": {"package_system": self.native}}

    def test_new_machine_and_address_change(self):
        with patch.object(ui, "fetch_host_key", return_value=self.key) as fetch:
            self.handler.builders("machine", {**self.form, "system": "aarch64-linux"})
            self.state["systems"]["x86_64-linux"] = "worker"
            self.posts.clear()
            self.handler.builders("machine", {**self.form, "address": "new.example"})
            fetch.assert_called_once_with("worker.example")
        self.assertEqual(self.state["machines"]["worker"]["hostKey"], self.key)
        self.assertEqual(self.posts, [
            ("inspect", None),
            ("probe", {"system": self.native, "native_system": self.native, "mode": "native"}),
            ("probe", {"system": "x86_64-linux", "native_system": self.native, "mode": "emulated"}),
        ])

    def test_assignment_skips_ready_or_pending_generations(self):
        self.state["systems"][self.native] = "existing"
        self.handler.builders("machine", {**self.form, "hostkey": self.key + " worker"})
        self.assertEqual(self.posts, [("inspect", None)])
        self.assertEqual(self.state["systems"][self.native], "existing")
        self.handler.builders("system", {"system": self.native, "machine": "worker"})
        self.assertEqual(self.posts[-1][0], "probe")
        for status in ("verified", "queued", "running"):
            self.posts.clear()
            self.records = [{"system": self.native, "current": True, "status": status, "ready": status == "verified"}]
            self.handler.builders("machine", self.form)
            self.assertEqual(self.posts, [])
        self.records[0]["current"] = False
        self.handler.builders("machine", self.form)
        self.assertEqual([action for action, _ in self.posts], ["inspect", "cancel", "probe"])

    def test_draft_disable_and_recovery(self):
        with patch.object(ui, "fetch_host_key", return_value=None):
            message = self.handler.builders("machine", {**self.form, "system": self.native})
        self.assertIn("No SSH host key", message)
        self.assertEqual(self.posts, [])
        self.handler.builders("machine", {**self.form, "enabled": "", "hostkey": self.key})
        self.assertEqual(self.posts, [])
        self.handler.builders("machine", self.form)
        self.assertEqual(self.posts[-1][0], "probe")

    def test_new_machine_keeps_other_assignments(self):
        self.state["systems"][self.native] = "existing"
        self.handler.builders("machine", {**self.form, "system": self.native})
        self.assertEqual(self.state["systems"][self.native], "existing")
        self.assertEqual(self.state["machines"], {})

    def test_auto_detects_an_unassigned_native_platform(self):
        self.handler.builders("machine", {**self.form, "hostkey": self.key})
        self.assertEqual(self.state["systems"], {self.native: "worker"})
        self.assertEqual([action for action, _ in self.posts], ["inspect", "probe"])


if __name__ == "__main__":
    unittest.main()

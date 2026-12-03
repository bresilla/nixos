import importlib.util
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import site_ui

ROOT = Path(__file__).resolve().parents[2]
ARTIFACTS = ROOT / "ui/artifacts"


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class SharedUI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pages = []
        ci_dir = ROOT / "ci/hive-ui"
        sys.path.insert(0, str(ci_dir))
        os.environ["CI_STYLE"] = str(ci_dir / "ui.css")
        cls.ci = load_module("svc_ci", ci_dir / "ui.py")
        sys.path.pop(0)

        cls.cache = load_module("svc_cache", ROOT / "cache/ui.py")
        cls.status = load_module("svc_status", ROOT / "status/status.py")
        cls.net = load_module("svc_net", ROOT / "net/net.py")
        cls.search = load_module("svc_search", ROOT / "search/search.py")
        cls.work = load_module("svc_work", ROOT / "work/work.py")

        sample_body = (
            site_ui.band("Overview", "overview", summary='<span class="pill ok">ready</span>', items=[
                ("/", "Main", "overview", 3, "ok", True),
                ("/settings", "Settings", "settings", 0, "", False),
            ])
            + '<div class=grid>'
            + site_ui.tile("Node", [("disk", site_ui.bar(0.45)[0]), ("state", site_ui.pill("ok", "healthy"))], "ok")
            + '</div>'
            + site_ui.section(
                "Controls",
                '<form class=row><select><option value="a">Alpha</option><option value="b">Beta</option></select>'
                '<input value="value"><button>Save</button><button class=ghost type=button>Check</button></form>'
                + site_ui.table(["name", "status"], [["example", site_ui.pill("ok", "succeeded")]]),
            )
        )

        # Render specimen pages for all six Python services.
        cls.ci.VIEW.name = "alice"
        cls.ci.VIEW.path = "/test"
        cls.pages.append({"name": "build", "site": "build", "html": cls.ci.layout("repositories", sample_body, True, "notice", "repos")})

        cls.cache.VIEW.name = "alice"
        cls.cache.VIEW.path = "/test"
        cls.pages.append({"name": "cache", "site": "cache", "html": cls.cache.layout("caches", sample_body, True, "notice", "caches")})

        cls.pages.append({
            "name": "status",
            "site": "status",
            "html": site_ui.page(
                site="status",
                title="Overview · hive",
                body=sample_body,
                links=[("hive", "/hive", "hive"), ("nest", "/nest", "nest")],
                active="hive",
                name="alice",
                style=cls.status.STYLE,
                script=cls.status.SCRIPT,
                account_extra=site_ui.segmented([("/-/view/machine", "by machine", True), ("/-/view/function", "by function", False)]),
            ),
        })

        cls.net.VIEW.name = "alice"
        cls.net.VIEW.path = "/skynet0/"
        cls.net.VIEW.net = "skynet0"
        with patch.object(cls.net, "network", return_value=("10.20.0.0/16", "gate.bresilla.com:51820")):
            net_body = cls.net.head("Peers", site_ui.btn("/-/new", "New peer", "plus", primary=True)) + sample_body
        cls.pages.append({"name": "net", "site": "net", "html": cls.net.layout("peers", net_body, "peers", "notice")})

        cls.pages.append({
            "name": "search",
            "site": "search",
            "html": site_ui.page(
                site="search",
                title="search",
                body=sample_body,
                links=cls.search.LINKS,
                active="search",
                name="alice",
                style=cls.search.STYLE,
                script=cls.search.SCRIPT,
            ),
        })

        cls.pages.append({
            "name": "work",
            "site": "work",
            "html": cls.work.page("Projects", sample_body, "alice", "/", "projects"),
        })

        ARTIFACTS.mkdir(exist_ok=True)
        (ARTIFACTS / "pages.json").write_text(json.dumps(cls.pages))

    def test_all_python_services_render_shared_shell(self):
        for page in self.pages:
            with self.subTest(service=page["name"]):
                doc = page["html"]
                self.assertIn("data-site-switcher", doc)
                self.assertIn("BresillaUI", doc)
                self.assertIn("--site-font:", doc)
                self.assertIn("--page:", doc)

    def test_shared_code_escapes_text_and_keeps_trusted_body(self):
        page = site_ui.page(
            site='<img onerror="x">',
            title="<&>",
            body="<b>body</b>",
            links=[("x", '/"<', "<&>")],
            active="x",
            name="<&>",
            here='/?next="<',
            flash="<&>",
        )
        self.assertIn("&lt;img onerror=&quot;x&quot;&gt;", page)
        self.assertIn("<b>body</b>", page)
        self.assertNotIn('<img onerror="x">', page)

    def test_promoted_helpers(self):
        self.assertIn('class="btn primary sm"', site_ui.btn("/new", "New", "plus", primary=True, small=True))
        self.assertIn("<div class=seg>", site_ui.segmented([("/a", "A", True), ("/b", "B", False)]))
        self.assertIn("<div class=box>", site_ui.box("Title", "<p>x</p>", "repo", "1"))
        self.assertIn("<span class=chip>nix</span>", site_ui.chips(["nix"]))
        self.assertIn("https://gate.bresilla.com/", [service["url"] for service in site_ui.SERVICES])

    def test_logo_and_assets_have_one_source(self):
        self.assertEqual((site_ui.ROOT / "logo.svg").read_bytes(), (ROOT.parent / "configs/assets/bresilla.svg").read_bytes())
        self.assertIn('fill="#1a1a1a"', (site_ui.ROOT / "logo-black.svg").read_text())
        self.assertIn("BresillaUI.header(", (ROOT / "id/hue.js").read_text())
        self.assertIn("BresillaUI.header(", (ROOT / "vault/adapter.js").read_text())
        self.assertIn("data-site-switcher", (ROOT / "s3/theme/components/site-header.tsx").read_text())

    def test_net_uses_shared_status_dots_and_band(self):
        word, _ = self.net.status(False, True, 0, 10**12)
        self.assertIn("st ok", word)
        word, _ = self.net.status(True, True, 0, 0)
        self.assertIn("st fail", word)

    def test_ci_manual_trigger_controls_and_dispatch(self):
        for enabled in (True, False):
            repo = {
                "forge": "pull_based",
                "owner": "team",
                "name": "project",
                "enabled": enabled,
                "url": "https://example.test/team/project",
                "default_branch": "main",
                "private": False,
            }

            def service(method, path, user=None):
                return [repo] if path == "/api/repos" else {"items": [], "enabled": enabled}

            with patch.object(self.ci, "service_api", service):
                for user in (None, "alice"):
                    self.assertIn("/-/repo/pull_based/team", self.ci.repos_page(user, ""))
                    html_out = self.ci.repo_page(user, "pull_based", "team", "project", "")
                    self.assertEqual('action="/-/repo/pull_based/team/project/trigger"' in html_out, bool(user and enabled))

        handler = object.__new__(self.ci.Handler)
        handler.redirect = lambda path, message: (path, message)
        with patch.object(self.ci, "service_api", return_value={"number": 17, "action": "queued"}) as service:
            result = handler.manage("/-/repo/pull_based/team/project/trigger", {}, "alice")
            service.assert_called_once_with("POST", "/api/repos/pull_based/team/project/trigger", "alice")
            self.assertEqual(result, ("/-/repo/pull_based/team/project/17", "build #17: queued"))

    def test_ci_repository_rule_fields_and_file_precedence(self):
        data = {
            "config": {
                "trigger": {"mode": "tag", "branches": ["main"], "tags": ["v*"]},
                "cache": {"pin": True, "pin_name": "{name}-{system}"},
            },
            "source": ".muros.lua",
            "effective": {"trigger": {"mode": "manual"}},
            "default_branch": "main",
            "decision": "file policy",
        }
        with patch.object(self.ci, "service_api", return_value=data):
            html_out = self.ci.repo_rules.page(self.ci, "alice", "pull_based", "team", "project", "")
        self.assertIn("Source: .muros.lua", html_out)
        self.assertIn("overrides these fallback settings", html_out)
        self.assertIn('value="tag" selected', html_out)
        self.assertIn("name=pin value=yes checked", html_out)
        parsed = self.ci.repo_rules.parse({
            "mode": "tag",
            "branches": "main\nrelease/*",
            "tags": "v*",
            "pin": "yes",
            "manual": "yes",
            "cache_rules": "morf*=packages",
        })
        self.assertEqual(parsed["trigger"]["branches"], ["main", "release/*"])
        self.assertEqual(parsed["cache"]["rules"], [["morf*", "packages"]])
        self.assertTrue(parsed["cache"]["pin"])


if __name__ == "__main__":
    unittest.main()

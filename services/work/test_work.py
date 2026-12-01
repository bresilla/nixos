"""work.py against a scratch database: storage, the pages, the forms and the CLI's API.

git and build are pointed at a closed port, so nothing here leaves the machine.
"""

import base64
import contextlib
import http.client
import io
import json
import os
import sqlite3
import sys
import tarfile
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer

SCRATCH = tempfile.mkdtemp(prefix="work-test-")
os.environ.update(WORK_DATABASE=os.path.join(SCRATCH, "work.db"), WORK_GITEA="http://127.0.0.1:9",
                  WORK_MUROS="http://127.0.0.1:9", WORK_DOMAIN="work.test")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import work  # noqa: E402

work.initialize()
SERVER = ThreadingHTTPServer(("127.0.0.1", 0), work.Handler)
threading.Thread(target=SERVER.serve_forever, daemon=True).start()
PORT = SERVER.server_address[1]


def call(method, path, body=None, headers=None, form=None):
    connection = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    headers = dict(headers or {})
    if form is not None:
        from urllib.parse import urlencode
        body = urlencode(form, doseq=True)
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif isinstance(body, (dict, list)):
        body = json.dumps(body)
    connection.request(method, path, body=body, headers=headers)
    response = connection.getresponse()
    data = response.read()
    connection.close()
    return response.status, data, dict(response.getheaders())


def token():
    return {"Authorization": "Bearer " + work.make_token("test")}


class Storage(unittest.TestCase):
    def test_quick_text(self):
        self.assertEqual(work.quick_text("fix it +v1 !high"), {"title": "fix it", "plan": "v1", "priority": 2})
        self.assertEqual(work.quick_text("later !low")["priority"], 0)

    def test_numbers_are_per_project_and_go_with_it(self):
        work.save_project({"name": "alpha"})
        work.save_project({"name": "beta"})
        a1 = work.save_task("alpha", {"title": "one"})
        a2 = work.save_task("alpha", {"title": "two"})
        b1 = work.save_task("beta", {"title": "uno"})
        self.assertEqual((a1["number"], a2["number"], b1["number"]), (1, 2, 1))
        work.delete_project("beta")
        self.assertEqual([t["project_name"] for t in work.tasks()].count("beta"), 0)

    def test_plan_by_number_or_title(self):
        work.save_project({"name": "gamma"})
        plan = work.save_plan("gamma", {"title": "release"})
        task = work.save_task("gamma", work.quick_text("ship +release"))
        self.assertEqual(task["plan_number"], plan["number"])
        task = work.save_task("gamma", {"plan": str(plan["number"])}, task["number"])
        self.assertEqual(work.plan("gamma", plan["number"])["total"], 1)
        with self.assertRaises(ValueError):
            work.save_task("gamma", {"title": "x", "plan": "nope"})

    def test_done_keeps_its_time(self):
        work.save_project({"name": "delta"})
        t = work.save_task("delta", {"title": "x", "state": "done"})
        again = work.save_task("delta", {"notes": "later"}, t["number"])
        self.assertEqual(again["done_at"], t["done_at"])
        self.assertEqual(work.save_task("delta", {"state": "todo"}, t["number"])["done_at"], "")

    def test_checkouts_are_merged_per_machine(self):
        work.save_project({"name": "eps", "checkout": {"machine": "core", "path": "/a"}})
        p = work.save_project({"name": "eps", "checkout": {"machine": "tron", "path": "/b"}})
        self.assertEqual(sorted(p["checkouts"]), ["core", "tron"])
        self.assertEqual(work.save_project({"name": "eps", "description": "d"})["checkouts"]["core"]["path"], "/a")

    def test_template_files(self):
        work.create_bundle("template", "tpl", "a test")
        self.assertIsNotNone(work.bundle_file("template", "tpl", "template.lua"))
        work.save_bundle_file("template", "tpl", "base/a.txt", b"hello")
        work.save_bundle_file("template", "tpl", "base/a.txt", b"hello", rename="base/b.txt")
        self.assertIsNone(work.bundle_file("template", "tpl", "base/a.txt"))
        for bad in ("../x", "/", "a/../../b"):
            with self.assertRaises(ValueError):
                work.save_bundle_file("template", "tpl", bad, b"")
        work.delete_bundle_file("template", "tpl", "base")
        self.assertEqual([f["path"] for f in work.bundle_files("template", "tpl")], ["template.lua"])

    def test_push_is_checked_before_anything_is_made(self):
        with self.assertRaises(ValueError):
            work.replace_bundle("template", "bad", [{"path": "../evil", "data": ""}])
        self.assertIsNone(work.bundle_row("template", "bad"))

    def test_hash_follows_content(self):
        files = [{"path": "a", "data": base64.b64encode(b"1").decode()}]
        first = work.replace_bundle("template", "h", files)["hash"]
        self.assertEqual(first, work.replace_bundle("template", "h", files)["hash"])
        files[0]["data"] = base64.b64encode(b"2").decode()
        self.assertNotEqual(first, work.replace_bundle("template", "h", files)["hash"])

    def test_description_comes_from_template_lua(self):
        lua = b'work.template("d", { description = "from lua" })'
        work.replace_bundle("template", "desc", [{"path": "template.lua", "data": base64.b64encode(lua).decode()}])
        self.assertEqual(work.bundle_row("template", "desc")["description"], "from lua")

    def test_old_database_gains_checkouts(self):
        path = os.path.join(SCRATCH, "old.db")
        vault_dir = os.path.join(SCRATCH, "migrated-old-vault")
        sec_path = os.path.join(SCRATCH, "migrated-old-secrets.json")
        with contextlib.closing(sqlite3.connect(path)) as c, c:
            c.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, namespace TEXT NOT NULL DEFAULT '',"
                      " description TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',"
                      " remotes TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, updated TEXT NOT NULL)")
            c.execute("INSERT INTO projects VALUES (1, 'legacy', '', 'desc', 'nim', '[]', '[]', 'x', 'x')")
        saved = (work.DATABASE, work.VAULT, work.SECRETS_FILE)
        work.DATABASE, work.VAULT, work.SECRETS_FILE = path, vault_dir, sec_path
        try:
            work.initialize()
            self.assertEqual(work.project("legacy")["checkouts"], {})
            self.assertEqual(work.save_project({"name": "old"})["checkouts"], {})
        finally:
            work.DATABASE, work.VAULT, work.SECRETS_FILE = saved
            work._vault_invalidate()

    def test_old_template_tables_move_into_bundles(self):
        path = os.path.join(SCRATCH, "old-templates.db")
        vault_dir = os.path.join(SCRATCH, "migrated-tpl-vault")
        sec_path = os.path.join(SCRATCH, "migrated-tpl-secrets.json")
        with contextlib.closing(sqlite3.connect(path)) as c, c:
            c.executescript("""
              CREATE TABLE templates (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '',
                created TEXT NOT NULL, updated TEXT NOT NULL);
              CREATE TABLE template_files (id INTEGER PRIMARY KEY, template INTEGER NOT NULL, path TEXT NOT NULL, data BLOB NOT NULL,
                mode INTEGER NOT NULL DEFAULT 420, updated TEXT NOT NULL, UNIQUE (template, path));
              INSERT INTO templates VALUES (1, 'kept', 'from before', 'x', 'x');
              INSERT INTO template_files VALUES (1, 1, 'template.lua', X'2D2D', 420, 'x');""")
        saved = (work.DATABASE, work.VAULT, work.SECRETS_FILE)
        work.DATABASE, work.VAULT, work.SECRETS_FILE = path, vault_dir, sec_path
        try:
            work.initialize()
            self.assertEqual(work.bundle_file("template", "kept", "template.lua")["data"], b"--")
            work.initialize()
            self.assertEqual(len(work.bundles_all("template")), 1)
        finally:
            work.DATABASE, work.VAULT, work.SECRETS_FILE = saved
            work._vault_invalidate()

    def test_seed_imports_each_name_once(self):
        source = os.path.join(SCRATCH, "seed-skills")
        for name in ("s1", "s2"):
            os.makedirs(os.path.join(source, name, ".git"), exist_ok=True)
            with open(os.path.join(source, name, "SKILL.md"), "w") as f:
                f.write(f"---\nname: {name}\ndescription: seeded {name}\n---\n")
        os.makedirs(os.path.join(source, "not-a-skill"), exist_ok=True)
        self.assertEqual(work.seed("skill", source), ["s1", "s2"])
        self.assertEqual([f["path"] for f in work.bundle_files("skill", "s1")], ["SKILL.md"])
        work.delete_bundle("skill", "s1")
        self.assertEqual(work.seed("skill", source), [])
        self.assertIsNone(work.bundle_row("skill", "s1"), "deleted on the page stays deleted")

    def test_skills_beside_templates(self):
        work.create_bundle("template", "twin")
        skill = work.create_bundle("skill", "twin", "does a thing")
        self.assertEqual(skill["description"], "does a thing")
        md = work.bundle_file("skill", "twin", "SKILL.md")["data"].decode()
        self.assertTrue(md.startswith("---\nname: twin\n"))
        work.save_bundle_file("skill", "twin", "SKILL.md", b"---\nname: twin\ndescription: >\n  folded over\n  two lines\n---\nbody")
        self.assertEqual(work.bundle_row("skill", "twin")["description"], "folded over two lines")
        work.delete_bundle("skill", "twin")
        self.assertIsNotNone(work.bundle_row("template", "twin"))


class Agents(unittest.TestCase):
    def test_presets_are_there(self):
        names = {b["name"] for b in work.bundles_all("agent")}
        self.assertTrue({"reviewer", "planner", "implementer", "releaser"} <= names)
        self.assertIn("never changes", work.bundle_row("agent", "reviewer")["description"])

    def test_reviewer_in_every_tool(self):
        out = work.agent_render("reviewer")["targets"]
        claude = out["claude"]["content"]
        self.assertIn("Read", claude)
        self.assertIn("Bash(git diff *)", claude)
        self.assertIn("disallowedTools:", claude)
        self.assertIn("Edit", claude.split("disallowedTools:")[1].splitlines()[0])
        opencode = work.split_front(out["opencode"]["content"])[0]["permission"]
        self.assertEqual(opencode["edit"], "deny")
        self.assertEqual(opencode["bash"]["git diff *"], "allow")
        self.assertEqual(opencode["bash"]["*"], "deny", "a bash rule for some commands does not open the shell")
        gemini = work.split_front(out["gemini"]["content"])[0]
        self.assertNotIn("run_shell_command", gemini["tools"], "Gemini cannot limit the shell, so it gets none")
        self.assertTrue(any("shell left out" in n for n in out["gemini"]["notes"]))
        self.assertIn('sandbox_mode = "read-only"', out["codex"]["content"])
        self.assertEqual(out["claude"]["path"], ".claude/agents/reviewer.md")
        self.assertEqual(out["muse"]["path"], ".config/muse/agents/reviewer.md")
        self.assertEqual(out["muse"]["content"], claude, "muse reads the claude format")

    def test_profile_form_and_pages(self):
        work.create_bundle("agent", "tester", "runs the tests")
        work.save_bundle_file("skill", "pickme", "SKILL.md", b"---\nname: pickme\n---\n") if work.bundle_row("skill", "pickme") else \
            work.create_bundle("skill", "pickme")
        status, _, _ = call("POST", "/agents/tester/profile", form={
            "description": "Runs the tests", "model": "sonnet", "allow": "read\nbash(make test*)", "deny": "edit\nwrite",
            "default": "deny", "skills": ["pickme"], "prompt": "You **test**."})
        self.assertEqual(status, 303)
        text = work.bundle_file("agent", "tester", "AGENT.md")["data"].decode()
        self.assertEqual(set(work.split_front(text)[0]), {"name", "description", "model", "skills", "tools", "default"},
                         "one schema, nothing about any particular tool")
        p = work.agent_render("tester")["profile"]
        self.assertEqual((p["skills"], p["model"], p["deny"]), (["pickme"], "sonnet", ["edit", "write"]))
        for path in ["/agents", "/agents/new", "/agents/tester", "/agents/tester?v=edit",
                     "/agents/tester?v=files", "/agents/tester?v=settings", "/agents/tester/f/AGENT.md"]:
            self.assertEqual(call("GET", path)[0], 200, path)
        page = call("GET", "/agents/tester")[1] + call("GET", "/agents/tester?v=edit")[1]
        self.assertIn(b"<strong>test</strong>", page)
        for tool in (b"Claude", b"OpenCode", b"Gemini", b"Codex", b"Muse"):
            self.assertNotIn(tool, page, "the agent pages are generic")
        auth = token()
        rendered = json.loads(call("GET", "/api/agents/tester/render", headers=auth)[1])
        self.assertIn("skills:", rendered["targets"]["claude"]["content"])

    def test_broken_front_matter_is_said(self):
        work.create_bundle("agent", "broken")
        work.save_bundle_file("agent", "broken", "AGENT.md", b"---\ntools: [unclosed\n---\nx")
        status, body, _ = call("GET", "/agents/broken")
        self.assertEqual(status, 200)
        self.assertIn(b"not valid YAML", body)


class Rules(unittest.TestCase):
    def test_global_and_project_rules(self):
        self.assertEqual(call("GET", "/rules/global")[0], 200)
        self.assertIsNotNone(work.bundle_file("rule", "global", "AGENTS.md"), "global rules start on first look")
        work.save_project({"name": "ruled", "agents": ["reviewer", "gone"]})
        self.assertEqual(call("GET", "/p/ruled/rules")[0], 200)
        work.save_bundle_file("rule", "ruled", "AGENTS.md", b"# ruled\n\nUse make.\n")
        out = work.rules_render("ruled")["content"]
        self.assertIn("Use make.", out)
        self.assertIn("## Agents for this project", out)
        self.assertIn("**reviewer**: Reviews", out)
        self.assertIn("- **gone**", out, "an agent that is no longer there is still named")
        self.assertNotIn("Agents for this project", work.rules_render("global")["content"])
        self.assertFalse(work.rules_render("global")["write"], "the global starter goes to no tool")
        work.save_bundle_file("rule", "global", "AGENTS.md", b"# Rules\n\nUse make.\n")
        self.assertTrue(work.rules_render("global")["write"])
        self.assertTrue(work.rules_render("ruled")["write"])
        work.save_project({"name": "blank"})
        call("GET", "/p/blank/rules")
        self.assertFalse(work.rules_render("blank")["write"], "a starter nobody edited goes into no checkout")
        with self.assertRaises(ValueError):
            work.save_project({"name": "global"})
        work.delete_project("ruled")
        self.assertIsNone(work.bundle_row("rule", "ruled"))

    def test_project_agents_from_settings(self):
        work.save_project({"name": "teamed"})
        call("POST", "/p/teamed", form={"agents_form": "1", "agents": ["planner", "reviewer"], "remotes": ""})
        self.assertEqual(work.project("teamed")["agents"], ["planner", "reviewer"])
        self.assertIn(b"/agents/planner", call("GET", "/p/teamed")[1])

    def test_mcp_is_not_a_rule(self):
        self.assertNotIn("mcp", " ".join(work.VOCABULARY))


class Search(unittest.TestCase):
    def test_finds_everything(self):
        work.save_project({"name": "findme", "description": "the zebrafish project"})
        work.save_task("findme", {"title": "feed the zebrafish"})
        work.save_plan("findme", {"title": "zebrafish plan"})
        work.ensure_project_bundle("doc", "findme")
        work.save_bundle_file("doc", "findme", "notes.md", b"all about zebrafish care")
        found = work.search("zebrafish")
        self.assertEqual([p["name"] for p in found["projects"]], ["findme"])
        self.assertEqual(found["tasks"][0]["title"], "feed the zebrafish")
        self.assertEqual(found["plans"][0]["title"], "zebrafish plan")
        self.assertTrue(any(f["path"] == "notes.md" and "zebrafish" in f["snippet"] for f in found["files"]))
        self.assertIn(b"<mark>zebrafish</mark>", call("GET", "/search?q=zebrafish")[1])
        auth = token()
        self.assertEqual(json.loads(call("GET", "/api/search?q=zebrafish", headers=auth)[1])["projects"][0]["name"], "findme")
        self.assertEqual(work.search("z"), {"projects": [], "tasks": [], "plans": [], "files": []})


class Tokens(unittest.TestCase):
    def test_read_tokens_only_read(self):
        read = {"Authorization": "Bearer " + work.make_token("viewer", "read"), "X-Work-Machine": "lama"}
        self.assertEqual(call("GET", "/api/projects", headers=read)[0], 200)
        self.assertEqual(call("POST", "/api/projects", {"name": "nope"}, read)[0], 403)
        row = next(t for t in work.list_tokens() if t["name"] == "viewer")
        self.assertEqual(row["machine"], "lama")

    def test_expired_tokens_stop(self):
        raw = work.make_token("short", "full", 30)
        sec = work._secrets_load()
        for t in sec["tokens"]:
            if t["name"] == "short":
                t["expires"] = "2000-01-01T00:00:00Z"
        work._secrets_save(sec)
        self.assertEqual(call("GET", "/api/projects", headers={"Authorization": "Bearer " + raw})[0], 401)
        self.assertIn(b"expired", call("GET", "/settings")[1])

    def test_settings_form_makes_scoped_tokens(self):
        body = call("POST", "/settings", form={"token": "ro", "scope": "read", "days": "90"})[1]
        self.assertIn(b"work_", body)
        row = next(t for t in work.list_tokens() if t["name"] == "ro")
        self.assertEqual(row["scope"], "read")
        self.assertTrue(row["expires"] > work.now())


class Git(unittest.TestCase):
    def test_issue_on_tasks(self):
        work.save_project({"name": "issued"})
        t = work.save_task("issued", {"title": "x", "issue": "#12"})
        self.assertEqual(t["issue"], 12)
        with self.assertRaises(ValueError):
            work.save_task("issued", {"title": "y", "issue": "twelve"})
        self.assertIn(b"issue #12", call("GET", "/p/issued")[1])
        self.assertEqual(work.save_task("issued", {"state": "done"}, t["number"])["state"], "done",
                         "no forge to tell is not an error")

    def test_forge_changes_need_a_token(self):
        work.save_project({"name": "unforged"})
        with self.assertRaises(ValueError):
            work.create_repo("unforged")
        self.assertIn(b"Create on git.bresilla.com", call("GET", "/p/unforged?v=edit")[1])
        with self.assertRaises(ValueError):
            work.import_issues("unforged")


class Web(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work.save_project({"name": "web", "remotes": [{"name": "origin", "url": "https://example.com/x/web.git"}]})
        work.save_task("web", {"title": "a task", "due": "2000-01-01"})
        work.save_plan("web", {"title": "a plan"})
        work.create_bundle("template", "webtpl")
        work.save_bundle_file("template", "webtpl", "bin.dat", b"\0\1\2")
        work.create_bundle("skill", "webskill", "a skill")

    def test_every_page_draws(self):
        for path in ["/", "/?q=web", "/new", "/import", "/tasks", "/tasks?show=done", "/tasks?project=web", "/settings",
                     "/p/web", "/p/web?show=done", "/p/web?v=builds", "/p/web?v=git", "/p/web?v=edit", "/p/web/plans",
                     "/p/web/plans/1", "/p/web/plans/1?v=edit", "/p/web/t/1", "/templates", "/templates/new",
                     "/templates/webtpl", "/templates/webtpl?v=settings", "/templates/webtpl/f/template.lua",
                     "/templates/webtpl/f/bin.dat", "/skills", "/skills/new", "/skills/webskill",
                     "/skills/webskill?v=settings", "/skills/webskill/f/SKILL.md"]:
            status, body, _ = call("GET", path)
            self.assertEqual(status, 200, path)
            self.assertIn(b"<main>", body, path)
        self.assertEqual(call("GET", "/p/nope")[0], 404)

    def test_docs_belong_to_their_project(self):
        status, body, _ = call("GET", "/p/web/docs")
        self.assertEqual(status, 200)
        self.assertIsNotNone(work.bundle_file("doc", "web", "README.md"), "docs start with a README")
        self.assertIn(b"Docs", body)
        self.assertEqual(call("GET", "/p/nope/docs")[0], 404)
        self.assertEqual(call("GET", "/docs")[0], 303)
        status, _, head = call("POST", "/p/web/docs/new", form={"path": "notes/plan.md"})
        self.assertEqual(status, 303)
        self.assertIn("/p/web/docs/f/notes/plan.md?edit=1", head["Location"])
        call("POST", "/p/web/docs/new", form={"path": "drafts/"})
        self.assertIsNotNone(work.bundle_file("doc", "web", "drafts/.keep"), "a folder is kept by .keep")
        call("POST", "/p/web/docs/f/notes/plan.md", form={"content": "# Plan\n\n- [x] done\n- [ ] next", "rename": "notes/plan.md"})
        status, body, _ = call("GET", "/p/web/docs/f/notes/plan.md")
        self.assertIn(b"<h1", body)
        self.assertIn(b"checkbox", body)
        self.assertIn(b"Split", call("GET", "/p/web/docs/f/notes/plan.md?edit=1")[1])
        work.save_project({"name": "gone"})
        call("GET", "/p/gone/docs")
        work.delete_project("gone")
        self.assertIsNone(work.bundle_row("doc", "gone"), "a project's docs go with it")

    def test_render_and_viewers(self):
        status, body, _ = call("POST", "/render", form={"text": "**bold** and `code`\n\n| a | b |\n|---|---|\n| 1 | 2 |"})
        self.assertEqual(status, 200)
        self.assertIn(b"<strong>bold</strong>", body)
        self.assertIn(b"<table>", body)
        work.save_bundle_file("template", "webtpl", "src/main.py", b"def main():\n    return 'hi'\n")
        body = call("GET", "/templates/webtpl/f/src/main.py")[1]
        self.assertIn(b'class="hl code"', body, "code is shown with its colours")
        work.save_bundle_file("template", "webtpl", "logo.png", b"\x89PNG\r\n\x1a\n\0\0")
        self.assertIn(b"<img class=picture", call("GET", "/templates/webtpl/f/logo.png")[1])
        status, _, head = call("GET", "/templates/webtpl/f/logo.png?raw=1")
        self.assertEqual(head["Content-Type"], "image/png")
        self.assertIn("sandbox", head["Content-Security-Policy"], "raw files never run as the site")

    def test_notes_are_markdown(self):
        work.save_plan("web", {"title": "md plan", "notes": "## Goal\n\n*soon*"})
        number = [l for l in work.plans("web") if l["title"] == "md plan"][0]["number"]
        body = call("GET", f"/p/web/plans/{number}")[1]
        self.assertIn(b"<h2", body)
        self.assertIn(b"<em>soon</em>", body)
        self.assertIn(b"data-md", call("GET", "/p/web/t/1")[1], "task notes have the markdown editor")

    def test_overdue_is_flagged(self):
        self.assertIn(b"overdue", call("GET", "/p/web")[1])

    def test_forms(self):
        status, _, head = call("POST", "/p/web/tasks", form={"quick": "from the form !high"})
        self.assertEqual(status, 303)
        self.assertTrue(any(t["title"] == "from the form" and t["priority"] == 2 for t in work.tasks("web")))
        self.assertEqual(call("POST", "/p/web/tasks", form={"quick": "x"}, headers={"Origin": "https://evil.example"})[0], 403)
        self.assertEqual(call("POST", "/tasks", form={"quick": "no project"})[0], 400)

    def test_upload_and_archive(self):
        boundary = "XyZ"
        body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"dir\"\r\n\r\nbase\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"up.txt\"\r\n"
                f"Content-Type: text/plain\r\n\r\nuploaded\r\n--{boundary}--\r\n").encode()
        status, _, _ = call("POST", "/templates/webtpl/upload", body=body,
                            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
        self.assertEqual(status, 303)
        self.assertEqual(work.bundle_file("template", "webtpl", "base/up.txt")["data"], b"uploaded")
        status, data, _ = call("GET", "/templates/webtpl.tar.gz")
        self.assertEqual(status, 200)
        names = tarfile.open(fileobj=io.BytesIO(data)).getnames()
        self.assertIn("webtpl/base/up.txt", names)

    def test_editor_saves_and_renames(self):
        status, _, head = call("POST", "/templates/webtpl/f/template.lua", form={"content": "-- edited\r\n", "rename": "template.lua", "exec": "1"})
        self.assertEqual(status, 303)
        f = work.bundle_file("template", "webtpl", "template.lua")
        self.assertEqual(f["data"], b"-- edited\n")
        self.assertTrue(f["mode"] & 0o111)

    def test_gitea_token_setting(self):
        call("POST", "/settings", form={"gitea": "1", "gitea_token": "secret1234"})
        self.assertEqual(work.setting("gitea_token"), "secret1234")
        self.assertNotIn(b"secret1234", call("GET", "/settings")[1])
        call("POST", "/settings", form={"gitea": "1", "gitea_token": ""})
        self.assertEqual(work.setting("gitea_token"), "")

    def test_skill_git_import(self):
        import subprocess
        from urllib.parse import parse_qs, urlsplit

        parsed = work.parse_skill_git_source("https://github.com/cathrynlavery/diagram-design")
        self.assertEqual((parsed["url"], parsed["ref"], parsed["subpath"], parsed["repo_name"]),
                         ("https://github.com/cathrynlavery/diagram-design", "", "", "diagram-design"))
        tree = work.parse_skill_git_source("https://github.com/acme/pack/tree/main/skills/foo")
        self.assertEqual((tree["url"], tree["ref"], tree["subpath"]), ("https://github.com/acme/pack", "main", "skills/foo"))
        short = work.parse_skill_git_source("acme/pack@v2")
        self.assertEqual((short["url"], short["ref"]), ("https://github.com/acme/pack", "v2"))
        with self.assertRaises(ValueError):
            work.parse_skill_git_source("file:///tmp/nope")

        status, body, _ = call("GET", "/skills/import")
        self.assertEqual(status, 200)
        self.assertIn(b"Inspect repository", body)

        repo = os.path.join(SCRATCH, "import-skills-repo")
        os.makedirs(os.path.join(repo, "skills", "diagram-design", "references"), exist_ok=True)
        os.makedirs(os.path.join(repo, "skills", "diagram-design", "scripts"), exist_ok=True)
        os.makedirs(os.path.join(repo, "skills", "chart-craft"), exist_ok=True)
        os.makedirs(os.path.join(repo, "extra"), exist_ok=True)
        with open(os.path.join(repo, "skills", "diagram-design", "SKILL.md"), "w") as h:
            h.write("---\nname: diagram-design\ndescription: Diagram skill\n---\n# Diagram\n")
        with open(os.path.join(repo, "skills", "diagram-design", "references", "style.md"), "w") as h:
            h.write("style guide\n")
        script_path = os.path.join(repo, "skills", "diagram-design", "scripts", "render.py")
        with open(script_path, "w") as h:
            h.write("#!/usr/bin/env python3\n")
        os.chmod(script_path, 0o755)
        with open(os.path.join(repo, "skills", "chart-craft", "SKILL.md"), "w") as h:
            h.write("---\nname: chart-craft\ndescription: Chart skill\n---\n# Chart\n")
        with open(os.path.join(repo, "extra", "notes.md"), "w") as h:
            h.write("extra notes\n")
        git_env = {**os.environ, "GIT_CONFIG_GLOBAL": "/dev/null"}
        subprocess.run(["git", "-C", repo, "init", "-q"], check=True, env=git_env)
        subprocess.run(["git", "-C", repo, "config", "user.email", "t@example.com"], check=True, env=git_env)
        subprocess.run(["git", "-C", repo, "config", "user.name", "Test"], check=True, env=git_env)
        subprocess.run(["git", "-C", repo, "add", "-f", "."], check=True, env=git_env)
        subprocess.run(["git", "-C", repo, "commit", "-qm", "init"], check=True, env=git_env)

        plain_repo = os.path.join(SCRATCH, "import-plain-repo")
        os.makedirs(os.path.join(plain_repo, "extra"), exist_ok=True)
        with open(os.path.join(plain_repo, "extra", "notes.md"), "w") as h:
            h.write("extra notes\n")
        subprocess.run(["git", "-C", plain_repo, "init", "-q"], check=True, env=git_env)
        subprocess.run(["git", "-C", plain_repo, "config", "user.email", "t@example.com"], check=True, env=git_env)
        subprocess.run(["git", "-C", plain_repo, "config", "user.name", "Test"], check=True, env=git_env)
        subprocess.run(["git", "-C", plain_repo, "add", "-f", "."], check=True, env=git_env)
        subprocess.run(["git", "-C", plain_repo, "commit", "-qm", "init"], check=True, env=git_env)

        os.environ["WORK_ALLOW_FILE_IMPORT"] = "1"
        try:
            # Repo with skills/: shows only skills/ (both skills), not unrelated repo files.
            status, _, headers = call("POST", "/skills/import/inspect", form={"url": "file://" + repo})
            self.assertEqual(status, 303)
            loc = headers["Location"]
            self.assertTrue(loc.startswith("/skills/import?token="), loc)
            tok = parse_qs(urlsplit(loc).query)["token"][0]

            status, page_html, _ = call("GET", loc)
            self.assertEqual(status, 200)
            self.assertIn(b"diagram-design", page_html)
            self.assertIn(b"chart-craft", page_html)
            self.assertIn(b"references/style.md", page_html)
            self.assertIn(b"scripts/render.py", page_html)
            self.assertNotIn(b"extra/notes.md", page_html)
            self.assertNotIn(b"Repository files", page_html)

            # Import both skills at once, excluding scripts/ from diagram-design.
            status, _, headers = call("POST", "/skills/import", form={
                "token": tok,
                "skill_id": ["s0", "s1"],
                "name_s0": "chart-craft",
                "pick_s0": ["SKILL.md"],
                "name_s1": "diagram-design",
                "pick_s1": ["SKILL.md", "references/style.md"],
            })
            self.assertEqual(status, 303)
            self.assertEqual(headers["Location"], "/skills")
            self.assertEqual([f["path"] for f in work.bundle_files("skill", "diagram-design")],
                             [".work-origin.json", "SKILL.md", "references/style.md"])
            self.assertEqual(work.bundle_row("skill", "diagram-design")["description"], "Diagram skill")
            self.assertEqual([f["path"] for f in work.bundle_files("skill", "chart-craft")],
                             [".work-origin.json", "SKILL.md"])
            self.assertEqual(call("GET", loc)[0], 400)

            # Skill page shows Refresh from git button and refreshes upstream updates.
            skill_html = call("GET", "/skills/diagram-design")[1]
            self.assertIn(b"Refresh from git", skill_html)
            with open(os.path.join(repo, "skills", "diagram-design", "SKILL.md"), "w") as h:
                h.write("---\nname: diagram-design\ndescription: Diagram skill v2\n---\n# v2\n")
            subprocess.run(["git", "-C", repo, "add", "-f", "."], check=True, env=git_env)
            subprocess.run(["git", "-C", repo, "commit", "-qm", "v2"], check=True, env=git_env)
            self.assertEqual(call("POST", "/skills/diagram-design/refresh")[0], 303)
            self.assertEqual(work.bundle_row("skill", "diagram-design")["description"], "Diagram skill v2")

            # Repo with no skills/ or SKILL.md: falls back to full directory tree.
            status, _, headers = call("POST", "/skills/import/inspect", form={"url": "file://" + plain_repo})
            self.assertEqual(status, 303)
            loc2 = headers["Location"]
            tok2 = parse_qs(urlsplit(loc2).query)["token"][0]
            status, plain_html, _ = call("GET", loc2)
            self.assertEqual(status, 200)
            self.assertIn(b"Repository files", plain_html)
            self.assertIn(b"extra/notes.md", plain_html)

            status, _, headers = call("POST", "/skills/import", form={
                "token": tok2,
                "custom_pick": ["extra/notes.md"],
            })
            self.assertEqual(status, 303)
            self.assertEqual(headers["Location"], "/skills/extra")
            self.assertEqual([f["path"] for f in work.bundle_files("skill", "extra")],
                             [".work-origin.json", "notes.md"])

            # Agents hub tabs & webhook route work cleanly.
            agents_html = call("GET", "/agents")[1]
            self.assertIn(b"Profiles", agents_html)
            self.assertIn(b"Skills", agents_html)
            self.assertIn(b"Rules", agents_html)
            self.assertEqual(call("POST", "/webhook/vault", body=b"{}")[0], 200)
        finally:
            os.environ.pop("WORK_ALLOW_FILE_IMPORT", None)


class Api(unittest.TestCase):
    def test_needs_a_token(self):
        self.assertEqual(call("GET", "/api/projects")[0], 401)
        self.assertEqual(call("GET", "/api/projects", headers={"Authorization": "Bearer work_nope"})[0], 401)

    def test_project_summaries_and_import(self):
        auth = token()
        call("POST", "/api/projects", {"name": "summed"}, auth)
        call("POST", "/api/projects/summed/tasks", {"quick": "x"}, auth)
        listing = json.loads(call("GET", "/api/projects?summary=1", headers=auth)[1])
        row = next(p for p in listing if p["name"] == "summed")
        self.assertEqual((row["todo"], row["doing"]), (1, 0))
        self.assertIn("version", row)
        self.assertEqual(call("GET", "/api/import", headers=auth)[0], 200)
        self.assertEqual(json.loads(call("POST", "/api/import", {"repos": ["nobody/none"]}, auth)[1]), {"imported": []})
        self.assertEqual(call("POST", "/api/import", {"repos": "x"}, auth)[0], 400)

    def test_tasks_round_trip(self):
        auth = token()
        self.assertEqual(call("POST", "/api/projects", {"name": "api", "checkout": {"machine": "core", "path": "/p"}}, auth)[0], 200)
        status, data, _ = call("POST", "/api/projects/api/tasks", {"quick": "do it !high"}, auth)
        self.assertEqual(status, 201)
        number = json.loads(data)["number"]
        status, data, _ = call("PATCH", f"/api/projects/api/tasks/{number}", {"state": "done"}, auth)
        self.assertEqual(json.loads(data)["state"], "done")
        self.assertEqual(call("GET", "/api/projects/nope/tasks", headers=auth)[0], 404)
        self.assertEqual(call("POST", "/api/projects/api/tasks", [1], auth)[0], 400)

    def test_templates_round_trip(self):
        auth = token()
        files = [{"path": "template.lua", "data": base64.b64encode(b"x").decode(), "mode": 0o755}]
        self.assertEqual(call("PUT", "/api/templates/apitpl", {"files": files}, auth)[0], 200)
        listing = json.loads(call("GET", "/api/templates", headers=auth)[1])
        self.assertIn("apitpl", [t["name"] for t in listing])
        full = json.loads(call("GET", "/api/templates/apitpl", headers=auth)[1])
        self.assertEqual(full["files"][0]["mode"], 0o755)
        self.assertEqual(call("PUT", "/api/templates/new", {"files": []}, auth)[0], 400)
        self.assertEqual(call("DELETE", "/api/templates/apitpl", headers=auth)[0], 200)
        self.assertEqual(call("GET", "/api/templates/apitpl", headers=auth)[0], 404)

    def test_skills_round_trip(self):
        auth = token()
        md = b"---\nname: apiskill\ndescription: pushed skill\n---\n"
        files = [{"path": "SKILL.md", "data": base64.b64encode(md).decode()}]
        self.assertEqual(call("PUT", "/api/skills/apiskill", {"files": files}, auth)[0], 200)
        listing = json.loads(call("GET", "/api/skills", headers=auth)[1])
        self.assertEqual([s["description"] for s in listing if s["name"] == "apiskill"], ["pushed skill"])
        self.assertNotIn("apiskill", [t["name"] for t in json.loads(call("GET", "/api/templates", headers=auth)[1])])


if __name__ == "__main__":
    unittest.main(verbosity=1)

"""work.bresilla.com: projects, tasks, plans, docs, agents, skills, rules, and templates.

Backed by a pure Files + Git vault (no SQLite at runtime). The vault is cloned/initialized at
WORK_VAULT and synced with WORK_VAULT_REMOTE when configured; local server secrets (API tokens,
gitea token) live in WORK_SECRETS outside git.
"""

import base64
import contextlib
import email.parser
import email.policy
import hmac
import io
import hashlib
import html
import http.client
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlencode, urlparse, urlsplit

import site_ui

env = os.environ.get
LISTEN = env("WORK_LISTEN", "127.0.0.1:8098")
DOMAIN = env("WORK_DOMAIN", "work.bresilla.com")
DATABASE = env("WORK_DATABASE", "/var/lib/work/work.db")
VAULT = env("WORK_VAULT") or os.path.join(os.path.dirname(DATABASE), "vault")
VAULT_REMOTE = env("WORK_VAULT_REMOTE", "")
SECRETS_FILE = env("WORK_SECRETS") or os.path.join(os.path.dirname(VAULT), "secrets.json")
WEBHOOK_SECRET = env("WORK_WEBHOOK_SECRET", "")
GITEA = env("WORK_GITEA", "https://git.bresilla.com")
MUROS = env("WORK_MUROS", "https://build.bresilla.com")
SITE = "work"
STATES = [("todo", "To do"), ("doing", "Doing"), ("done", "Done")]
STATE_NAMES = dict(STATES)
PRIORITIES = {0: "low", 1: "normal", 2: "high"}
LINKS = [("projects", "/", "Projects"), ("tasks", "/tasks", "Tasks"), ("agents", "/agents", "Agents"),
         ("templates", "/templates", "Templates"), ("search", "/search", "Search"),
         ("settings", "/settings", "Settings")]
e = html.escape

VAULT_LOCK = threading.RLock()
_VAULT_GEN = 0
_VAULT_CACHE = {"key": None, "projects": None}


# --- Pure Files + Git Vault storage. --------------------------------------------------

def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _vault_env():
    return {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_GLOBAL": "/dev/null"}


def _vault_git(args, cwd=None, timeout=30):
    target = cwd or VAULT
    return subprocess.run(["git", "-C", target, *args], env=_vault_env(),
                          capture_output=True, text=True, timeout=timeout)


def _vault_has_remote():
    if not os.path.isdir(os.path.join(VAULT, ".git")):
        return False
    return _vault_git(["remote", "get-url", "origin"], timeout=5).returncode == 0


def _vault_invalidate():
    global _VAULT_GEN
    _VAULT_GEN += 1
    _VAULT_CACHE["key"] = None
    _VAULT_CACHE["projects"] = None


def _vault_push_bg():
    def run():
        with VAULT_LOCK:
            if not _vault_has_remote():
                return
            res = _vault_git(["push", "--quiet"], timeout=45)
            if res.returncode != 0:
                _vault_git(["pull", "--rebase", "--autostash", "--quiet"], timeout=45)
                if _vault_git(["push", "--quiet"], timeout=45).returncode != 0:
                    _vault_git(["push", "-u", "origin", "HEAD", "--quiet"], timeout=45)
                _vault_invalidate()
    threading.Thread(target=run, daemon=True).start()


def vault_commit(message):
    with VAULT_LOCK:
        _vault_invalidate()
        if not os.path.isdir(os.path.join(VAULT, ".git")):
            return
        _vault_git(["add", "-f", "-A"])
        if not _vault_git(["status", "--porcelain"]).stdout.strip():
            return
        _vault_git(["-c", "user.name=work", "-c", f"user.email=work@{DOMAIN}",
                    "commit", "-q", "-m", message])
        if _vault_has_remote():
            _vault_push_bg()


def vault_pull():
    with VAULT_LOCK:
        if not _vault_has_remote():
            return False
        res = _vault_git(["pull", "--rebase", "--autostash", "--quiet"], timeout=45)
        if res.returncode == 0:
            _vault_invalidate()
            return True
        return False


def _ensure_vault_dirs(root):
    for sub in ("projects", "skills", "agents", "rules", "templates", "machines", "rsync"):
        os.makedirs(os.path.join(root, sub), exist_ok=True)
    marker = os.path.join(root, "work-vault.toml")
    if not os.path.isfile(marker):
        with open(marker, "w", encoding="utf-8") as handle:
            handle.write("schema_version = 2\n")


def _atomic_write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}.{threading.get_ident()}"
    mode = "wb" if isinstance(data, (bytes, bytearray)) else "w"
    kwargs = {} if isinstance(data, (bytes, bytearray)) else {"encoding": "utf-8"}
    with open(tmp, mode, **kwargs) as handle:
        handle.write(data)
    os.replace(tmp, path)


def _secrets_load():
    if not os.path.isfile(SECRETS_FILE):
        return {"settings": {}, "tokens": [], "next_token_id": 1}
    try:
        with open(SECRETS_FILE, encoding="utf-8") as handle:
            data = json.load(handle)
        data.setdefault("settings", {})
        data.setdefault("tokens", [])
        data.setdefault("next_token_id", max((t.get("id", 0) for t in data["tokens"]), default=0) + 1)
        return data
    except (OSError, ValueError):
        return {"settings": {}, "tokens": [], "next_token_id": 1}


def _secrets_save(data):
    _atomic_write(SECRETS_FILE, json.dumps(data, indent=2) + "\n")
    try:
        os.chmod(SECRETS_FILE, 0o600)
    except OSError:
        pass


def migrate_sqlite_to_vault(db_path, target_vault=None, target_secrets=None):
    """One-shot export from legacy work.db into the pure Files + Git vault layout."""
    import sqlite3
    if not db_path or not os.path.isfile(db_path):
        return False
    prev_vault, prev_secrets = VAULT, SECRETS_FILE
    globals()["VAULT"] = target_vault or VAULT
    globals()["SECRETS_FILE"] = target_secrets or SECRETS_FILE
    try:
        _ensure_vault_dirs(VAULT)
        if not os.path.isdir(os.path.join(VAULT, ".git")):
            _vault_git(["init", "-q"])
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            sec = _secrets_load()
            if "settings" in tables:
                for row in conn.execute("SELECT key, value FROM settings"):
                    sec["settings"][row["key"]] = row["value"]
            if "tokens" in tables:
                tcols = {r[1] for r in conn.execute("PRAGMA table_info(tokens)")}
                for row in conn.execute("SELECT * FROM tokens ORDER BY id"):
                    rec = dict(row)
                    sec["tokens"].append({
                        "id": rec["id"], "name": rec["name"], "hash": rec["hash"], "created": rec["created"],
                        "used": rec.get("used", ""), "scope": rec.get("scope", "full") if "scope" in tcols else "full",
                        "expires": rec.get("expires", "") if "expires" in tcols else "",
                        "machine": rec.get("machine", "") if "machine" in tcols else "",
                    })
                sec["next_token_id"] = max((t["id"] for t in sec["tokens"]), default=0) + 1
            _secrets_save(sec)

            pid_to_name = {}
            plan_id_to_num = {}
            if "projects" in tables:
                pcols = {r[1] for r in conn.execute("PRAGMA table_info(projects)")}
                for row in conn.execute("SELECT * FROM projects"):
                    r = dict(row)
                    pname = r["name"]
                    pid_to_name[r["id"]] = pname
                    pdir = os.path.join(VAULT, "projects", pname)
                    os.makedirs(pdir, exist_ok=True)
                    pobj = {
                        "name": pname, "namespace": r.get("namespace", ""), "description": r.get("description", ""),
                        "language": r.get("language", ""), "tags": json.loads(r.get("tags") or "[]"),
                        "remotes": json.loads(r.get("remotes") or "[]"),
                        "agents": json.loads(r.get("agents") or "[]") if "agents" in pcols else [],
                        "created": r.get("created") or now(), "updated": r.get("updated") or now(),
                    }
                    _atomic_write(os.path.join(pdir, "project.json"), json.dumps(pobj, indent=2) + "\n")
                    checkouts = json.loads(r.get("checkouts") or "{}") if "checkouts" in pcols else {}
                    for machine, info in checkouts.items():
                        if machine and BUNDLE_NAME.fullmatch(machine):
                            _atomic_write(os.path.join(pdir, "checkouts", f"{machine}.json"),
                                          json.dumps(info, indent=2) + "\n")

            if "plans" in tables:
                for row in conn.execute("SELECT * FROM plans"):
                    r = dict(row)
                    pname = pid_to_name.get(r["project"])
                    if not pname:
                        continue
                    plan_id_to_num[r["id"]] = r["number"]
                    _write_plan_file(pname, {
                        "number": r["number"], "title": r["title"], "state": r["state"],
                        "notes": r.get("notes", ""), "created": r["created"], "updated": r["updated"],
                    })

            if "tasks" in tables:
                for row in conn.execute("SELECT * FROM tasks"):
                    r = dict(row)
                    pname = pid_to_name.get(r["project"])
                    if not pname:
                        continue
                    _write_task_file(pname, {
                        "number": r["number"], "title": r["title"], "state": r["state"],
                        "priority": r.get("priority", 1), "plan_number": plan_id_to_num.get(r.get("plan"), 0),
                        "due": r.get("due", ""), "issue": r.get("issue", 0), "notes": r.get("notes", ""),
                        "created": r["created"], "updated": r["updated"], "done_at": r.get("done_at", ""),
                    })

            if "bundles" in tables and "bundle_files" in tables:
                for b in conn.execute("SELECT * FROM bundles"):
                    bdir = _bundle_dir(b["kind"], b["name"])
                    os.makedirs(bdir, exist_ok=True)
                    for f in conn.execute("SELECT path, data, mode FROM bundle_files WHERE bundle = ?", (b["id"],)):
                        try:
                            rel = clean_path(f["path"])
                        except ValueError:
                            continue
                        full = os.path.join(bdir, rel)
                        _atomic_write(full, bytes(f["data"]))
                        os.chmod(full, 0o755 if (f["mode"] & 0o111) else 0o644)
            elif "templates" in tables and "template_files" in tables:
                for t in conn.execute("SELECT * FROM templates"):
                    bdir = _bundle_dir("template", t["name"])
                    os.makedirs(bdir, exist_ok=True)
                    for f in conn.execute("SELECT path, data, mode FROM template_files WHERE template = ?", (t["id"],)):
                        try:
                            rel = clean_path(f["path"])
                        except ValueError:
                            continue
                        full = os.path.join(bdir, rel)
                        _atomic_write(full, bytes(f["data"]))
                        os.chmod(full, 0o755 if (f["mode"] & 0o111) else 0o644)
        finally:
            conn.close()
        vault_commit("chore:migrate from sqlite")
        return True
    finally:
        globals()["VAULT"] = prev_vault
        globals()["SECRETS_FILE"] = prev_secrets


def initialize():
    with VAULT_LOCK:
        if VAULT_REMOTE and not os.path.isdir(os.path.join(VAULT, ".git")):
            os.makedirs(os.path.dirname(VAULT), exist_ok=True)
            res = subprocess.run(["git", "clone", "--quiet", "--", VAULT_REMOTE, VAULT],
                                 env=_vault_env(), capture_output=True, text=True, timeout=60)
            if res.returncode != 0:
                os.makedirs(VAULT, exist_ok=True)
                _vault_git(["init", "-q"])
                _vault_git(["remote", "add", "origin", VAULT_REMOTE])
        fresh = not os.path.isfile(os.path.join(VAULT, "work-vault.toml"))
        _ensure_vault_dirs(VAULT)
        if not os.path.isdir(os.path.join(VAULT, ".git")):
            _vault_git(["init", "-q"])
            vault_commit("chore:init work vault")
        if fresh and DATABASE and os.path.isfile(DATABASE):
            migrate_sqlite_to_vault(DATABASE)
        _vault_invalidate()
    seed_agent_presets()


def setting(key, default=""):
    with VAULT_LOCK:
        return _secrets_load()["settings"].get(key, default)


def set_setting(key, value):
    with VAULT_LOCK:
        sec = _secrets_load()
        if value:
            sec["settings"][key] = value
        else:
            sec["settings"].pop(key, None)
        _secrets_save(sec)


def _quote_front(s):
    clean = str(s or "").replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")
    return f'"{clean}"'


def _parse_md_front(text):
    meta = {}
    if not text.startswith("---"):
        return meta, text.rstrip()
    head, sep, body = text[3:].partition("\n---")
    if not sep:
        return meta, text.rstrip()
    for line in head.splitlines():
        s = line.strip()
        if not s or s.startswith("#") or ":" not in s:
            continue
        k, v = s.split(":", 1)
        k, v = k.strip(), v.strip()
        if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
            meta[k] = v[1:-1].replace('\\"', '"').replace("\\\\", "\\")
        elif v.isdigit():
            meta[k] = int(v)
        else:
            meta[k] = v
    return meta, body.lstrip("\n").rstrip()


def _write_task_file(pname, t):
    lines = [
        "---",
        f"number: {int(t['number'])}",
        f"title: {_quote_front(t['title'])}",
        f"state: {t.get('state', 'todo')}",
        f"priority: {int(t.get('priority', 1))}",
        f"plan: {int(t.get('plan_number') or 0)}",
        f"due: {_quote_front(t.get('due', ''))}",
        f"issue: {int(t.get('issue') or 0)}",
        f"created: {_quote_front(t.get('created', ''))}",
        f"updated: {_quote_front(t.get('updated', ''))}",
        f"done_at: {_quote_front(t.get('done_at', ''))}",
        "---",
    ]
    notes = str(t.get("notes") or "").rstrip()
    if notes:
        lines.extend(["", notes])
    path = os.path.join(VAULT, "projects", pname, "tasks", f"{int(t['number'])}.md")
    _atomic_write(path, "\n".join(lines) + "\n")


def _write_plan_file(pname, l):
    lines = [
        "---",
        f"number: {int(l['number'])}",
        f"title: {_quote_front(l['title'])}",
        f"state: {l.get('state', 'open')}",
        f"created: {_quote_front(l.get('created', ''))}",
        f"updated: {_quote_front(l.get('updated', ''))}",
        "---",
    ]
    notes = str(l.get("notes") or "").rstrip()
    if notes:
        lines.extend(["", notes])
    path = os.path.join(VAULT, "projects", pname, "plans", f"{int(l['number'])}.md")
    _atomic_write(path, "\n".join(lines) + "\n")


def _read_project(pname):
    pdir = os.path.join(VAULT, "projects", pname)
    pfile = os.path.join(pdir, "project.json")
    if not os.path.isfile(pfile):
        return None
    with open(pfile, encoding="utf-8") as handle:
        p = json.load(handle)
    p["id"] = pname
    p["name"] = pname
    p.setdefault("namespace", "")
    p.setdefault("description", "")
    p.setdefault("language", "")
    p.setdefault("tags", [])
    p.setdefault("remotes", [])
    p.setdefault("agents", [])
    p.setdefault("created", "")
    p.setdefault("updated", "")
    checkouts = {}
    co_dir = os.path.join(pdir, "checkouts")
    if os.path.isdir(co_dir):
        for fname in sorted(os.listdir(co_dir)):
            if fname.endswith(".json"):
                try:
                    with open(os.path.join(co_dir, fname), encoding="utf-8") as handle:
                        checkouts[fname[:-5]] = json.load(handle)
                except (OSError, ValueError):
                    pass
    p["checkouts"] = checkouts
    p["gitea"] = next((g for g in map(gitea_key, (r["url"] for r in p["remotes"])) if g), None)
    return p


def projects():
    with VAULT_LOCK:
        cache_key = (VAULT, _VAULT_GEN)
        if _VAULT_CACHE["key"] == cache_key and _VAULT_CACHE["projects"] is not None:
            return [dict(p) for p in _VAULT_CACHE["projects"]]
        p_root = os.path.join(VAULT, "projects")
        out = []
        if os.path.isdir(p_root):
            for pname in sorted(os.listdir(p_root)):
                p = _read_project(pname)
                if p:
                    out.append(p)
        out.sort(key=lambda p: (p["namespace"], p["name"]))
        _VAULT_CACHE["key"] = cache_key
        _VAULT_CACHE["projects"] = out
        return [dict(p) for p in out]


def project(name):
    if not name or "/" in name or name in (".", ".."):
        return None
    with VAULT_LOCK:
        return _read_project(name)


def need_project(name):
    p = project(name)
    if not p:
        raise LookupError(f"no project named {name}")
    return p


def clean_remotes(remotes):
    out = []
    for r in remotes or []:
        if isinstance(r, str):
            r = {"name": "origin" if not out else f"remote{len(out)}", "url": r}
        url = str(r.get("url", "")).strip()
        if url:
            out.append({"name": str(r.get("name") or "origin").strip(), "url": url})
    return out


def save_project(data):
    """Create or update a project by name; fields left out keep their value."""
    name = str(data.get("name", "")).strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,100}", name):
        raise ValueError("a project name is letters, digits, . _ or -")
    if name == GLOBAL_RULES:
        raise ValueError(f"{GLOBAL_RULES} is the name of the rules for every project")
    with VAULT_LOCK:
        old = _read_project(name)
        keep = lambda key, default: data[key] if key in data else (old[key] if old else default)
        t = now()
        pobj = {
            "name": name,
            "namespace": str(keep("namespace", "")).strip(),
            "description": str(keep("description", "")).strip(),
            "language": str(keep("language", "")).strip(),
            "tags": [str(x) for x in keep("tags", [])],
            "remotes": clean_remotes(data["remotes"]) if "remotes" in data else (old["remotes"] if old else []),
            "agents": [str(a) for a in keep("agents", [])],
            "created": old["created"] if old else t,
            "updated": t,
        }
        pdir = os.path.join(VAULT, "projects", name)
        _atomic_write(os.path.join(pdir, "project.json"), json.dumps(pobj, indent=2) + "\n")
        checkout = data.get("checkout")
        if isinstance(checkout, dict) and str(checkout.get("machine", "")).strip():
            machine = sanitize_skill_name(str(checkout["machine"]).strip()[:100])
            co = {"path": str(checkout.get("path", ""))[:500], "seen": t}
            _atomic_write(os.path.join(pdir, "checkouts", f"{machine}.json"), json.dumps(co, indent=2) + "\n")
        vault_commit(f"project({name}):update")
        return _read_project(name)


def delete_project(name):
    with VAULT_LOCK:
        pdir = os.path.join(VAULT, "projects", name)
        if os.path.isdir(pdir):
            shutil.rmtree(pdir)
            vault_commit(f"project({name}):delete")


def _raw_plans(pname):
    pdir = os.path.join(VAULT, "projects", pname, "plans")
    out = []
    if not os.path.isdir(pdir):
        return out
    for fname in sorted(os.listdir(pdir)):
        if not fname.endswith(".md"):
            continue
        with open(os.path.join(pdir, fname), encoding="utf-8", errors="replace") as handle:
            meta, body = _parse_md_front(handle.read())
        num = int(meta.get("number") or 0)
        if num <= 0:
            continue
        out.append({
            "id": num, "project": pname, "project_name": pname, "number": num,
            "title": str(meta.get("title", "")), "notes": body, "state": str(meta.get("state", "open")),
            "created": str(meta.get("created", "")), "updated": str(meta.get("updated", "")),
        })
    return out


def _raw_tasks(pname):
    tdir = os.path.join(VAULT, "projects", pname, "tasks")
    out = []
    if not os.path.isdir(tdir):
        return out
    pmap = {l["number"]: l["title"] for l in _raw_plans(pname)}
    for fname in sorted(os.listdir(tdir)):
        if not fname.endswith(".md"):
            continue
        with open(os.path.join(tdir, fname), encoding="utf-8", errors="replace") as handle:
            meta, body = _parse_md_front(handle.read())
        num = int(meta.get("number") or 0)
        if num <= 0:
            continue
        pnum = int(meta.get("plan") or 0)
        if pnum not in pmap:
            pnum = 0
        out.append({
            "id": num, "project": pname, "project_name": pname, "number": num,
            "plan": pnum or None, "plan_number": pnum or None, "plan_title": pmap.get(pnum),
            "title": str(meta.get("title", "")), "notes": body, "state": str(meta.get("state", "todo")),
            "priority": int(meta.get("priority", 1)), "due": str(meta.get("due", "")),
            "issue": int(meta.get("issue") or 0), "created": str(meta.get("created", "")),
            "updated": str(meta.get("updated", "")), "done_at": str(meta.get("done_at", "")),
        })
    return out


def tasks(pname=None, *, plan=None, state=None):
    with VAULT_LOCK:
        pnames = [pname] if pname else [p["name"] for p in projects()]
        out = []
        for name in pnames:
            for t in _raw_tasks(name):
                if plan is not None and t["plan_number"] != int(plan):
                    continue
                if state and t["state"] != state:
                    continue
                out.append(t)
        out.sort(key=lambda t: (-t["priority"], 1 if not t["due"] else 0, t["due"], t["number"]))
        return out


def task(pname, number):
    with VAULT_LOCK:
        for t in _raw_tasks(pname):
            if t["number"] == int(number):
                return t
        return None


def plan_id(pname, value):
    """A plan of this project, by number or title."""
    if value in (None, ""):
        return None
    all_plans = _raw_plans(pname)
    if isinstance(value, int) or str(value).isdigit():
        for l in all_plans:
            if l["number"] == int(value):
                return l["number"]
    else:
        for l in all_plans:
            if l["title"].lower() == str(value).lower():
                return l["number"]
    raise ValueError(f"this project has no plan {value}")


def save_task(pname, data, number=None):
    with VAULT_LOCK:
        need_project(pname)
        old = task(pname, number) if number else None
        if number and not old:
            raise LookupError("no such task")
        pick = lambda key, default: data[key] if key in data else (old[key] if old else default)
        title = str(pick("title", "")).strip()
        if not title:
            raise ValueError("a task needs a title")
        state = str(pick("state", "todo"))
        if state not in STATE_NAMES:
            raise ValueError("state is todo, doing or done")
        priority = int(pick("priority", 1))
        if priority not in PRIORITIES:
            raise ValueError("priority is 0, 1 or 2")
        issue = str(pick("issue", 0) or 0).strip().lstrip("#")
        if not issue.isdigit():
            raise ValueError("an issue is its number")
        t = now()
        pnum = plan_id(pname, data["plan"]) if "plan" in data else (old["plan_number"] if old else None)
        num = old["number"] if old else (max((x["number"] for x in _raw_tasks(pname)), default=0) + 1)
        done_at = (old["done_at"] if old and old["state"] == "done" else t) if state == "done" else ""
        rec = {
            "number": num, "title": title, "notes": str(pick("notes", "")), "state": state,
            "priority": priority, "due": str(pick("due", "")).strip(), "plan_number": pnum or 0,
            "issue": int(issue), "created": old["created"] if old else t, "updated": t, "done_at": done_at,
        }
        _write_task_file(pname, rec)
        vault_commit(f"todo({pname}):#{num}")
        saved = task(pname, num)
    if saved["issue"] and old and (old["state"] == "done") != (state == "done"):
        sync_issue(saved, state)
    return saved


def delete_task(pname, number):
    with VAULT_LOCK:
        path = os.path.join(VAULT, "projects", pname, "tasks", f"{int(number)}.md")
        if os.path.isfile(path):
            os.remove(path)
            vault_commit(f"todo({pname}):delete #{int(number)}")


def quick_text(text, defaults=None):
    """A task from one line: +plan (a number or one word), !high or !low."""
    data = dict(defaults or {})
    words = []
    for word in text.split():
        if word.startswith("+") and len(word) > 1:
            data["plan"] = word[1:]
        elif word in ("!", "!!", "!high"):
            data["priority"] = 2
        elif word == "!low":
            data["priority"] = 0
        else:
            words.append(word)
    data["title"] = " ".join(words)
    return data


def plans(pname):
    with VAULT_LOCK:
        all_tasks = _raw_tasks(pname)
        out = []
        for l in _raw_plans(pname):
            mine = [t for t in all_tasks if t["plan_number"] == l["number"]]
            l["total"] = len(mine)
            l["done"] = sum(1 for t in mine if t["state"] == "done")
            out.append(l)
        out.sort(key=lambda l: (l["state"] != "open", -l["number"]))
        return out


def plan(pname, number):
    with VAULT_LOCK:
        for l in plans(pname):
            if l["number"] == int(number):
                return l
        return None


def save_plan(pname, data, number=None):
    with VAULT_LOCK:
        need_project(pname)
        old = plan(pname, number) if number else None
        if number and not old:
            raise LookupError("no such plan")
        pick = lambda key, default: data[key] if key in data else (old[key] if old else default)
        title = str(pick("title", "")).strip()
        if not title:
            raise ValueError("a plan needs a title")
        state = str(pick("state", "open"))
        if state not in ("open", "closed"):
            raise ValueError("a plan is open or closed")
        t = now()
        num = old["number"] if old else (max((x["number"] for x in _raw_plans(pname)), default=0) + 1)
        rec = {
            "number": num, "title": title, "notes": str(pick("notes", "")), "state": state,
            "created": old["created"] if old else t, "updated": t,
        }
        _write_plan_file(pname, rec)
        vault_commit(f"plan({pname}):#{num}")
        return plan(pname, num)


def delete_plan(pname, number):
    with VAULT_LOCK:
        path = os.path.join(VAULT, "projects", pname, "plans", f"{int(number)}.md")
        if os.path.isfile(path):
            os.remove(path)
            vault_commit(f"plan({pname}):delete #{int(number)}")


TOKEN_SCOPES = {"full": "read and change", "read": "read only"}


def list_tokens():
    with VAULT_LOCK:
        return list(_secrets_load()["tokens"])


def revoke_token(tid):
    with VAULT_LOCK:
        sec = _secrets_load()
        sec["tokens"] = [t for t in sec["tokens"] if t["id"] != int(tid)]
        _secrets_save(sec)


def make_token(name, scope="full", days=0):
    """A token for the CLI. A read token can only ask; days > 0 makes it stop working after that."""
    raw = "work_" + secrets.token_urlsafe(32)
    expires = (datetime.now(timezone.utc) + timedelta(days=int(days))).strftime("%Y-%m-%dT%H:%M:%SZ") if int(days or 0) > 0 else ""
    with VAULT_LOCK:
        sec = _secrets_load()
        tid = sec["next_token_id"]
        sec["next_token_id"] = tid + 1
        sec["tokens"].append({
            "id": tid, "name": name.strip() or "cli", "hash": hashlib.sha256(raw.encode()).hexdigest(),
            "created": now(), "used": "", "scope": scope if scope in TOKEN_SCOPES else "full",
            "expires": expires, "machine": "",
        })
        _secrets_save(sec)
    return raw


def check_token(raw, machine=""):
    """The token's scope, or None when it is unknown or expired. Notes when and from where it was used."""
    digest = hashlib.sha256(raw.encode()).hexdigest()
    with VAULT_LOCK:
        sec = _secrets_load()
        for tok in sec["tokens"]:
            if tok["hash"] == digest:
                if tok.get("expires") and tok["expires"] < now():
                    return None
                tok["used"] = now()
                tok["machine"] = machine[:64] or ""
                _secrets_save(sec)
                return tok.get("scope", "full")
        return None


# --- What the forge and the builder say about a project. ------------------------------

GITEA_HOST = urlsplit(GITEA).hostname


def gitea_key(url):
    """owner/name of a remote on our gitea, over HTTPS or SSH."""
    match = (re.match(rf"^(?:https?://|ssh://(?:[^@/]+@)?){re.escape(GITEA_HOST)}(?::\d+)?/([^/]+)/([^/]+?)(?:\.git)?/?$", url)
             or re.match(rf"^[^@/]+@{re.escape(GITEA_HOST)}:([^/]+)/([^/]+?)(?:\.git)?$", url))
    return f"{match[1]}/{match[2]}" if match else None


def fetch(base, path, timeout=8):
    parts = urlsplit(base)
    kind = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    connection = kind(parts.hostname, parts.port, timeout=timeout)
    headers = {"Accept": "application/json", "User-Agent": "work"}
    # A git token from the settings page lets private repositories in.
    token = setting("gitea_token") if base == GITEA else ""
    if token:
        headers["Authorization"] = f"token {token}"
    try:
        connection.request("GET", path, headers=headers)
        response = connection.getresponse()
        data = response.read()
        return json.loads(data) if response.status == 200 and data else None
    except (OSError, ValueError, http.client.HTTPException):
        return None
    finally:
        connection.close()


def gitea_call(method, path, body=None):
    """A change on the forge, with the settings page's token; its answer, or a ValueError saying why not."""
    token = setting("gitea_token")
    if not token:
        raise ValueError("no git.bresilla.com token: add one with write access on the settings page")
    parts = urlsplit(GITEA)
    kind = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    connection = kind(parts.hostname, parts.port, timeout=15)
    headers = {"Accept": "application/json", "User-Agent": "work", "Authorization": f"token {token}",
               "Content-Type": "application/json"}
    try:
        connection.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
        response = connection.getresponse()
        data = response.read()
    except (OSError, http.client.HTTPException) as error:
        raise ValueError(f"git.bresilla.com did not answer: {error}")
    finally:
        connection.close()
    answer = json.loads(data) if data else {}
    if response.status >= 400:
        said = answer.get("message") if isinstance(answer, dict) else ""
        raise ValueError(f"git.bresilla.com said {response.status}: {said or 'refused'}")
    with CACHE.lock:
        CACHE.items.clear()
    return answer


def create_repo(name, owner="", private=True):
    """The project's repository on the forge, made its origin; under an organisation when owner is one."""
    p = need_project(name)
    if p["gitea"]:
        raise ValueError(f"{name} already has a repository: {p['gitea']}")
    me = gitea_call("GET", "/api/v1/user").get("login", "")
    body = {"name": name, "description": p["description"], "private": private, "auto_init": False}
    path = "/api/v1/user/repos" if not owner or owner == me else f"/api/v1/orgs/{quote(owner)}/repos"
    repo = gitea_call("POST", path, body)
    save_project({"name": name, "remotes": [{"name": "origin", "url": repo["html_url"]}] + p["remotes"]})
    return {"html_url": repo["html_url"], "ssh_url": repo.get("ssh_url", ""), "clone_url": repo.get("clone_url", "")}


def sync_issue(t, state):
    """A task linked to an issue closes it when done and opens it again when reopened."""
    p = project(t["project_name"])
    if not t.get("issue") or not p or not p["gitea"] or not setting("gitea_token"):
        return
    owner, repo = p["gitea"].split("/", 1)
    try:
        gitea_call("PATCH", f"/api/v1/repos/{quote(owner)}/{quote(repo)}/issues/{int(t['issue'])}",
                   {"state": "closed" if state == "done" else "open"})
    except ValueError as error:
        print(f"issue #{t['issue']} of {p['gitea']} not changed: {error}", flush=True)


def import_issues(name):
    """Every open issue of the project's repository that no task follows yet, as a task."""
    p = need_project(name)
    if not p["gitea"]:
        raise ValueError(f"{name} has no repository on git.bresilla.com")
    owner, repo = p["gitea"].split("/", 1)
    linked = {t["issue"] for t in tasks(name) if t["issue"]}
    made = []
    pageno = 1
    while pageno < 20:
        batch = gitea_call("GET", f"/api/v1/repos/{quote(owner)}/{quote(repo)}/issues?state=open&type=issues&limit=50&page={pageno}") \
            if setting("gitea_token") else fetch(GITEA, f"/api/v1/repos/{quote(owner)}/{quote(repo)}/issues?state=open&type=issues&limit=50&page={pageno}")
        if not batch:
            break
        for issue in batch:
            if issue["number"] not in linked:
                made.append(save_task(name, {"title": issue["title"], "notes": issue.get("body") or "", "issue": issue["number"]}))
        if len(batch) < 50:
            break
        pageno += 1
    return made


class Cache:
    def __init__(self, ttl):
        self.ttl, self.items, self.lock = ttl, {}, threading.Lock()

    def get(self, key, make):
        with self.lock:
            hit = self.items.get(key)
        if hit and time.time() - hit[0] < self.ttl:
            return hit[1]
        value = make()
        with self.lock:
            self.items[key] = (time.time(), value)
        return value


CACHE = Cache(90)
POOL = ThreadPoolExecutor(8)


def repo_api(key, rest="", **params):
    owner, name = key.split("/", 1)
    path = f"/api/v1/repos/{quote(owner, safe='')}/{quote(name, safe='')}{rest}"
    if params:
        path += "?" + urlencode(params)
    return CACHE.get(("gitea", path), lambda: fetch(GITEA, path))


def builds_of(key):
    owner, name = key.split("/", 1)
    path = f"/api/v1/repos/{quote(owner, safe='')}/{quote(name, safe='')}/runs"
    runs = CACHE.get(("muros", path), lambda: fetch(MUROS, path)) or []
    return sorted(runs, key=lambda r: r.get("created_at") or 0, reverse=True)


def muros_repos():
    found = CACHE.get(("muros", "repos"), lambda: fetch(MUROS, "/api/v1/repos")) or []
    return {f"{r['owner']}/{r['name']}" for r in found if isinstance(r, dict)}


def build_key(p):
    """The repository build.bresilla.com builds this project as, if any."""
    known = muros_repos()
    keys = [p["gitea"]] if p["gitea"] else []
    for r in p["remotes"]:
        m = re.search(r"[/:]([^/:]+)/([^/]+?)(?:\.git)?/?$", r["url"])
        if m:
            keys.append(f"{m[1]}/{m[2]}")
    return next((k for k in keys if k in known), None)


def summary(p):
    """The facts a project's tile shows: version, last push, build state."""
    out = {"version": None, "pushed": None, "build": None, "issues": 0, "pulls": 0}
    if p["gitea"]:
        repo = repo_api(p["gitea"]) or {}
        tags = repo_api(p["gitea"], "/tags", limit=1) or []
        out.update(version=tags[0]["name"] if tags else None, pushed=repo.get("updated_at"),
                   issues=repo.get("open_issues_count", 0), pulls=repo.get("open_pr_counter", 0),
                   web=repo.get("html_url"), description=repo.get("description"))
    key = build_key(p)
    if key:
        runs = builds_of(key)
        out["build"] = runs[0]["status"] if runs else "none"
        out["build_url"] = f"{MUROS}/-/repo/pull_based/{key}"
    return out


def summaries(items):
    return dict(zip((p["name"] for p in items), POOL.map(summary, items)))


BUILD_STATE = {"succeeded": "ok", "failed": "fail", "errored": "fail", "cancelled": "warn", "running": "warn",
               "pending": "warn", "queued": "warn", "none": "none"}


def ago(stamp):
    if not stamp:
        return ""
    if isinstance(stamp, (int, float)):
        moment = datetime.fromtimestamp(stamp / 1000, timezone.utc)
    else:
        moment = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
    seconds = (datetime.now(timezone.utc) - moment).total_seconds()
    for size, unit in ((86400 * 365, "y"), (86400 * 30, "mo"), (86400, "d"), (3600, "h"), (60, "m")):
        if seconds >= size:
            return f"{int(seconds // size)}{unit} ago"
    return "just now"


# --- Pages. ---------------------------------------------------------------------------
# Laid out as git.bresilla.com (gitea) lays out a repository: the band with the project's
# "namespace / name" and its tabs, a toolbar of equal-height controls, an open/closed
# switch, then boxes of rows; a side column of boxes on the detail pages.

STYLE = site_ui.STYLE + """
main { max-width: 1280px; }
:root { --h: 34px; }
.band .title a { color: inherit; text-decoration: none; } .band .title a:hover { color: var(--accent-ink); }
.band .title .sep { color: var(--mute); }
.band .summary { display: flex; gap: var(--s2); align-items: center; flex-wrap: wrap; }
.btn, .tb button, .foot button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: var(--h);
  padding: 0 14px; box-sizing: border-box; white-space: nowrap; line-height: 1; font-size: var(--site-font-small); margin: 0; }
.btn { border-radius: var(--site-radius); border: 1px solid var(--line-strong); color: var(--fg); text-decoration: none; background: var(--raised);
  transition: background-color .12s ease, border-color .12s ease; }
.btn:hover { background: var(--hover); border-color: var(--accent); }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.btn.primary:hover { filter: brightness(1.08); }
.btn svg, .tb button svg, .foot button svg, .seg svg { width: 15px; height: 15px; flex: none; }
.btn.sm { height: 28px; padding: 0 10px; }
.tb { display: flex; gap: var(--s2); align-items: center; margin: 0 0 var(--s3); flex-wrap: wrap; }
.tb .spacer { flex: 1; }
.tb input, .tb select { height: var(--h); margin: 0; font-size: var(--site-font-small); }
.tb select { max-width: 200px; }
.joined { display: flex; flex: 1 1 320px; min-width: 0; }
.joined input { flex: 1; min-width: 0; border-top-right-radius: 0; border-bottom-right-radius: 0; }
.joined button { border-top-left-radius: 0; border-bottom-left-radius: 0; }
.seg { display: inline-flex; border: 1px solid var(--line-strong); border-radius: var(--site-radius); overflow: hidden; }
.seg a { display: inline-flex; align-items: center; gap: 6px; height: calc(var(--h) - 2px); padding: 0 12px; color: var(--mute);
  text-decoration: none; font-size: var(--site-font-small); }
.seg a + a { border-left: 1px solid var(--line-strong); }
.seg a:hover { color: var(--fg); background: var(--hover); }
.seg a.on { color: var(--fg); background: color-mix(in srgb, var(--accent) 16%, transparent); }
.box { border: 1px solid var(--line); border-radius: var(--site-radius); background: var(--raised); overflow: hidden; min-width: 0; }
.box + .box { margin-top: var(--s3); }
.bh { display: flex; align-items: center; gap: var(--s2); min-height: 38px; padding: 0 var(--s4); box-sizing: border-box;
  background: color-mix(in srgb, var(--accent) 7%, var(--raised)); border-bottom: 1px solid var(--line); font-size: var(--site-font-small); }
.bh b { font-weight: 600; } .bh .end { margin-left: auto; color: var(--mute); display: flex; gap: var(--s2); align-items: center; }
.bh svg { width: 15px; height: 15px; color: var(--mute); }
.bb { padding: var(--s4); }
.it { display: flex; gap: var(--s3); align-items: center; padding: 10px var(--s4); min-width: 0; transition: background-color .15s ease;
  animation: rise .3s cubic-bezier(.2, .7, .2, 1) both; animation-delay: calc(var(--i, 0) * 18ms); }
.it + .it { border-top: 1px solid var(--line); }
.it:hover { background: var(--hover); }
.it > .ic { flex: none; width: 16px; height: 16px; display: grid; place-items: center; color: var(--mute); align-self: flex-start; margin-top: 2px; }
.it > .ic svg { width: 16px; height: 16px; }
.it .main { flex: 1; min-width: 0; display: grid; gap: 3px; }
.it .ttl { color: var(--fg); text-decoration: none; font-weight: 600; overflow-wrap: anywhere; }
a.ttl:hover { color: var(--accent-ink); }
.it .sub { color: var(--mute); font-size: var(--site-font-tiny); display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.it .sub a { color: var(--mute); text-decoration: none; } .it .sub a:hover { color: var(--accent-ink); }
.it .aside { flex: none; display: flex; gap: var(--s2); align-items: center; color: var(--mute); font-size: var(--site-font-small); }
.it .aside form { margin: 0; }
.it.done .ttl { color: var(--mute); font-weight: normal; }
.empty-it { padding: var(--s6) var(--s4); text-align: center; color: var(--mute); }
.ic.todo { color: var(--accent-ink); } .ic.doing { color: var(--warn); } .ic.done { color: var(--ok); }
.ic.ok { color: var(--ok); } .ic.fail { color: var(--bad); } .ic.warn { color: var(--warn); } .ic.none { color: var(--mute); }
.list { border-top: 1px solid var(--line); }
.list .it { padding-left: 0; padding-right: 0; border-bottom: 1px solid var(--line); }
.list .it + .it { border-top: 0; }
.list .it:hover { background: transparent; }
.list .ttl { color: var(--accent-ink); font-size: 15px; }
.list .desc { color: var(--fg); font-size: var(--site-font-small); opacity: .8; }
.cols { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: var(--s4); align-items: start; }
.side { display: grid; gap: var(--s3); } .side .box + .box { margin: 0; }
.side .it .ttl { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block; }
.kv { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 8px var(--s3); font-size: var(--site-font-small); align-items: center; }
.kv dt { color: var(--mute); } .kv dd { margin: 0; text-align: right; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prio { font-size: var(--site-font-tiny); }
.chip { display: inline-flex; align-items: center; height: 20px; border: 1px solid var(--line-strong); border-radius: 4px; padding: 0 6px;
  font-size: var(--site-font-tiny); color: var(--mute); text-decoration: none; }
a.chip:hover { color: var(--accent-ink); border-color: var(--accent); }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.bar { margin: 0; width: 100%; max-width: 260px; }
.progress { display: flex; align-items: center; gap: var(--s2); font-size: var(--site-font-tiny); color: var(--mute); min-width: 180px; }
.notes { white-space: pre-wrap; overflow-wrap: anywhere; }
.title-row { display: flex; align-items: center; gap: var(--s3); flex-wrap: wrap; margin: 0 0 var(--s2); }
.title-row h2 { margin: 0; font-size: 22px; font-weight: normal; overflow-wrap: anywhere; } .title-row h2 .num { color: var(--mute); }
.title-row .end { margin-left: auto; display: flex; gap: var(--s2); }
.meta-row { display: flex; gap: var(--s2); align-items: center; flex-wrap: wrap; color: var(--mute); font-size: var(--site-font-small);
  padding: 0 0 var(--s4); margin: 0 0 var(--s4); border-bottom: 1px solid var(--line); }
.form { display: grid; gap: var(--s4); }
.form label { display: grid; gap: 6px; font-size: var(--site-font-small); color: var(--mute); }
.form label > * { color: var(--fg); font-size: var(--site-font-size); width: 100%; margin: 0; box-sizing: border-box; }
.form input, .form select { height: var(--h); }
.form .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: var(--s4); }
.form .foot { display: flex; justify-content: space-between; gap: var(--s2); }
.picks { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 0 var(--s4); }
.picks label { display: flex; gap: var(--s2); align-items: center; padding: 6px 0; cursor: pointer; min-width: 0; font-size: var(--site-font-small); }
.picks label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picks input { margin: 0; flex: none; }
.form .picks label { display: flex; gap: var(--s2); color: var(--fg); }
.form .picks label > * { width: auto; height: auto; font-size: var(--site-font-small); }
.form .group { display: grid; gap: 6px; font-size: var(--site-font-small); color: var(--mute); }
.token { font-family: var(--site-font-mono, monospace); padding: var(--s3); border: 1px dashed var(--accent); border-radius: var(--site-radius); overflow-wrap: anywhere; }
.it .sub svg, .it .aside svg { width: 13px; height: 13px; vertical-align: -2px; }
.it .aside > span { display: inline-flex; align-items: center; gap: 4px; }
.pick .pick-button { height: var(--h); padding-top: 0; padding-bottom: 0; font-size: var(--site-font-small); }
.form .pick .pick-button { font-size: var(--site-font-size); }
.side button { height: var(--h); padding: 0 14px; }
.title-row h2 { color: var(--fg); }
.joined .pick { flex: none; width: 170px; } .joined .pick .pick-button { border-top-right-radius: 0; border-bottom-right-radius: 0; border-right: 0; }
@keyframes rise { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .it { animation: none; } }
@media (max-width: 900px) { .cols { grid-template-columns: 1fr; } .tb select { max-width: none; flex: 1 1 100%; }
  .it { flex-wrap: wrap; } .it .aside { width: 100%; padding-left: 28px; flex-wrap: wrap; } .list .it .aside { padding-left: 28px; }
  .joined { flex-basis: 100%; } .tb > .btn { flex: 1; }
  .progress { min-width: 0; } .it .aside { box-sizing: border-box; } }
@media (max-width: 520px) { header > a, header .who .mute { display: none; } header nav a { padding-left: 8px; padding-right: 8px; }
  header nav { min-width: 0; flex: 1 1 auto; overflow-x: auto; scrollbar-width: none; } header .who { flex: none; }
  .upload { width: 100%; } .upload input { flex: 1 1 100%; max-width: none !important; width: auto !important; } }
"""

_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">{}</svg>'
STATE_ICON = {
    "todo": _SVG.format('<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/>'),
    "doing": _SVG.format('<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/>'),
    "done": _SVG.format('<circle cx="8" cy="8" r="6"/><path d="M5.5 8.2l1.8 1.8 3.4-3.6"/>'),
}
PLAN_ICON = _SVG.format('<path d="M3 13V3"/><path d="M3 3h8l-1.5 2.5L11 8H3"/>')


def page(title, body, name, here, active="projects"):
    out = site_ui.page(site=SITE, title=title, body=body, links=LINKS, active=active, name=name, here=here, style=STYLE + BUNDLE_STYLE)
    return out.replace("</title>", '</title><link rel=icon href="/favicon.svg">', 1)


def options(items, chosen, blank="—"):
    out = f'<option value="">{e(blank)}</option>' if blank is not None else ""
    for value, label in items:
        out += f'<option value="{e(str(value))}"{" selected" if str(value) == str(chosen or "") else ""}>{e(label)}</option>'
    return out


def purl(pname, rest=""):
    return f"/p/{quote(pname)}{rest}"


def btn(href, label, ico="", primary=False, small=False):
    kind = "btn" + (" primary" if primary else "") + (" sm" if small else "")
    return f'<a class="{kind}" href="{e(href)}">{site_ui.icon(ico)}{e(label)}</a>'


def box(title, body, ico="", end="", padded=True):
    head = f'<div class=bh>{site_ui.icon(ico)}<b>{e(title)}</b>{f"<span class=end>{end}</span>" if end else ""}</div>' if title else ""
    return f'<div class=box>{head}{f"<div class=bb>{body}</div>" if padded else body}</div>'


def items(rows, empty):
    return "".join(rows) if rows else f'<div class=empty-it>{e(empty)}</div>'


def item(ic, title, sub="", aside="", href=None, i=0, kind="", ic_class=""):
    ttl = f'<a class=ttl href="{e(href)}">{title}</a>' if href else f'<span class=ttl>{title}</span>'
    return (f'<div class="it {kind}" style="--i:{i}"><span class="ic {ic_class}">{ic}</span><div class=main>{ttl}'
            f'{f"<div class=sub>{sub}</div>" if sub else ""}</div>{f"<div class=aside>{aside}</div>" if aside else ""}</div>')


def seg(choices):
    """choices: (href, icon html, label, on)."""
    return '<div class=seg>' + "".join(f'<a href="{e(h)}" class="{"on" if on else ""}">{ic}{e(label)}</a>' for h, ic, label, on in choices) + "</div>"


def field(label, control):
    return f"<label>{e(label)}{control}</label>"


def md_editor(name, value, placeholder=""):
    """A markdown field with Write / Split / Preview, as the file editor has."""
    modes = ('<div class=modes><button type=button data-mode=write>Write</button><button type=button data-mode=split>Split</button>'
             '<button type=button data-mode=preview>Preview</button><span class=spacer></span><span class=hint>markdown · Ctrl+S saves</span></div>')
    return (f'<div>{modes}<div class="panes short" data-md><textarea class=editor name={name} placeholder="{e(placeholder)}">'
            f'{e(value)}</textarea><div class="preview md"></div></div></div>{EDITOR_SCRIPT}')


def form(action, fields, save="Save", delete=None):
    remove = (f'<button class=danger name=delete value=1 formnovalidate onclick="return confirm({e(json.dumps(delete))})">'
              f'{site_ui.icon("trash")}Delete</button>') if delete else ""
    return f'<form method=post action="{e(action)}" class=form>{fields}<div class=foot><button>{e(save)}</button>{remove}</div></form>'


def adder(action, placeholder, hidden=None, label="Add", pick=""):
    extra = "".join(f'<input type=hidden name="{k}" value="{e(str(v))}">' for k, v in (hidden or {}).items())
    return (f'<form method=post action="{e(action)}" class="joined">{extra}{pick}'
            f'<input name=quick placeholder="{e(placeholder)}" autocomplete=off required>'
            f'<button>{site_ui.icon("plus")}{e(label)}</button></form>')


def progress(l):
    share = l["done"] / l["total"] if l["total"] else 0
    return (f'<span class=progress><span class=bar><i class=ok style="width:{share * 100:.0f}%"></i></span>'
            f'{share:.0%}</span>')


def short(url):
    return re.sub(r"^https?://", "", url).removesuffix(".git")


# Tasks as rows ---------------------------------------------------------------------------

def due_pill(t):
    """Overdue, due today, or due within three days: what a list should make you see."""
    if not t["due"] or t["state"] == "done":
        return ""
    try:
        days = (datetime.strptime(t["due"], "%Y-%m-%d").date() - datetime.now(timezone.utc).date()).days
    except ValueError:
        return ""
    if days < 0:
        return site_ui.pill("fail", f"overdue {-days}d")
    if days == 0:
        return site_ui.pill("warn", "due today")
    if days <= 3:
        return site_ui.pill("warn", f"due in {days}d")
    return ""


NEXT = {"todo": [("doing", "Start")], "doing": [("done", "Done"), ("todo", "Stop")], "done": [("todo", "Reopen")]}


def p_gitea(t):
    p = project(t["project_name"])
    return p["gitea"] if p else None


def task_row(t, i=0, back="", every=False):
    base = purl(t["project_name"])
    sub = []
    if every:
        sub.append(f'<a class=chip href="{base}">{e(t["project_name"])}</a>')
    sub.append(f'#{t["number"]}')
    if t["plan_title"]:
        sub.append(f'<a href="{base}/plans/{t["plan_number"]}">{PLAN_ICON} {e(t["plan_title"])}</a>')
    if t["issue"] and p_gitea(t):
        sub.append(f'<a href="{GITEA}/{p_gitea(t)}/issues/{t["issue"]}">issue #{t["issue"]}</a>')
    elif t["issue"]:
        sub.append(f"issue #{t['issue']}")
    if t["due"]:
        sub.append(f'due {e(t["due"])}')
    sub.append(e(("done " + ago(t["done_at"])) if t["state"] == "done" and t["done_at"] else "updated " + ago(t["updated"])))
    moves = "".join(f'<form method=post action="{base}/t/{t["number"]}"><input type=hidden name=state value={to}>'
                    f'<input type=hidden name=back value="{e(back or base)}"><button class="ghost small">{label}</button></form>'
                    for to, label in NEXT[t["state"]])
    prio = {2: site_ui.pill("fail", "high"), 0: site_ui.pill("none", "low")}.get(t["priority"], "")
    prio = due_pill(t) + prio
    return item(STATE_ICON[t["state"]], e(t["title"]), " · ".join(sub), f'{prio}<span class=hide-sm style="display:contents">{moves}</span>',
                f'{base}/t/{t["number"]}', i, t["state"], t["state"])


def task_box(all_items, show, back, every=False, filters=""):
    """show: open or done. Open lists what is being done first."""
    open_items = [t for t in all_items if t["state"] != "done"]
    done_items = sorted([t for t in all_items if t["state"] == "done"], key=lambda t: t["done_at"], reverse=True)
    shown = done_items if show == "done" else sorted(open_items, key=lambda t: t["state"] != "doing")
    clean = re.sub(r"[?&]show=\w+", "", back)
    join = "&" if "?" in clean else "?"
    switch = seg([(clean, STATE_ICON["todo"], f"{len(open_items)} Open", show != "done"),
                  (f"{clean}{join}show=done", STATE_ICON["done"], f"{len(done_items)} Done", show == "done")])
    rows = [task_row(t, i, back, every) for i, t in enumerate(shown[:200])]
    return f'<div class=tb>{switch}<span class=spacer></span>{filters}</div><div class=box>{items(rows, "nothing here")}</div>'


# Projects --------------------------------------------------------------------------------

def open_counts():
    counts = {}
    for t in tasks():
        if t["state"] != "done":
            counts.setdefault(t["project_name"], {"todo": 0, "doing": 0})[t["state"]] += 1
    return counts


def projects_page(name, query):
    items_ = projects()
    spaces = sorted({p["namespace"] for p in items_ if p["namespace"]})
    chosen = (query.get("ns") or [""])[0]
    needle = (query.get("q") or [""])[0].strip().lower()
    shown = [p for p in items_ if (not chosen or p["namespace"] == chosen)
             and (not needle or needle in f'{p["namespace"]}/{p["name"]} {p["description"]}'.lower())]
    info = summaries(shown)
    counts = open_counts()
    tabs = [("/", "All", "folder", len(items_), None, not chosen)] + \
           [(f"/?ns={quote(s)}", s, "org", sum(p["namespace"] == s for p in items_), None, s == chosen) for s in spaces]
    band = site_ui.band("Projects", "folder", items=tabs)
    keep = f'<input type=hidden name=ns value="{e(chosen)}">' if chosen else ""
    bar = (f'<div class=tb><form method=get class=joined>{keep}<input name=q value="{e(needle)}" placeholder="Search projects…">'
           f'<button class=ghost>{site_ui.icon("search")}</button></form>'
           f'{btn("/import", "Import from git", "download")}{btn("/new", "New project", "plus", primary=True)}</div>')
    rows = []
    for i, p in enumerate(sorted(shown, key=lambda p: info[p["name"]]["pushed"] or p["updated"], reverse=True)):
        s = info[p["name"]]
        c = counts.get(p["name"], {"todo": 0, "doing": 0})
        ns = f'{e(p["namespace"])} <span class=sep>/</span> ' if p["namespace"] else ""
        desc = p["description"] or s.get("description") or ""
        sub = (f'<span class=desc>{e(desc)}</span>' if desc else "")
        when = f'Updated {e(ago(s["pushed"] or p["updated"]))}'
        state = BUILD_STATE.get(s["build"]) if s["build"] else None
        aside = ((f'<span class=chip>{e(p["language"])}</span>' if p["language"] else "")
                 + (f'<span class=chip>{e(s["version"])}</span>' if s["version"] else "")
                 + f'<span title="doing / to do">{STATE_ICON["doing"]} {c["doing"]} · {STATE_ICON["todo"]} {c["todo"]}</span>'
                 + (site_ui.pill(state, s["build"]) if state else ""))
        rows.append(f'<div class=it style="--i:{i}"><span class="ic">{site_ui.icon("repo")}</span><div class=main>'
                    f'<a class=ttl href="{purl(p["name"])}">{ns}{e(p["name"])}</a>{sub}<div class=sub>{when}</div></div>'
                    f'<div class=aside>{aside}</div></div>')
    listing = f'<div class=list>{"".join(rows)}</div>' if rows else \
        '<div class=empty-it>No projects yet: register one with <code>work project add</code>, make one, or import from git.</div>'
    return page("projects", band + bar + listing, name, "/")


def new_project_page(name):
    band = site_ui.band("New project", "plus", crumbs=[("/", "projects")])
    fields = (field("Name", '<input name=name required pattern="[A-Za-z0-9._-]+" autofocus>')
              + '<div class=two>' + field("Namespace", "<input name=namespace>") + field("Language", "<input name=language>") + "</div>"
              + field("Description", "<input name=description>")
              + field("Remote", '<input name=remote placeholder="https://git.bresilla.com/owner/name">'))
    return page("new project", band + f'<div class=cols><div>{box("Project", form("/projects", fields, "Create"), "folder")}</div></div>', name, "/new")


def gitea_repos():
    found, pageno = [], 1
    while pageno < 20:
        chunk = fetch(GITEA, f"/api/v1/repos/search?limit=50&page={pageno}") or {}
        data = chunk.get("data") or []
        found += data
        if len(data) < 50:
            break
        pageno += 1
    return found


def import_page(name):
    have = {p["gitea"] for p in projects() if p["gitea"]}
    repos = [r for r in CACHE.get(("gitea", "all"), gitea_repos) if r["full_name"] not in have]
    band = site_ui.band("Import from git", "download", crumbs=[("/", "projects")])
    if not repos:
        return page("import", band + '<div class=box><div class=empty-it>Every repository on git is registered.</div></div>', name, "/import")
    owners = {}
    for r in sorted(repos, key=lambda r: r["full_name"].lower()):
        owners.setdefault(r["owner"]["login"], []).append(r)
    groups = "".join(box(owner, '<div class=picks>' + "".join(
        f'<label><input type=checkbox name=repo value="{e(r["full_name"])}"><span>{e(r["name"])}</span></label>' for r in rs) + "</div>",
        "org", f"{len(rs)}") for owner, rs in owners.items())
    bar = (f'<div class=tb><span class=mute>{len(repos)} repositories on git are not projects here yet.</span><span class=spacer></span>'
           f'<button>{site_ui.icon("download")}Import selected</button></div>')
    return page("import", band + f'<form method=post action="/import">{bar}{groups}</form>', name, "/import")


def import_from_gitea(keys):
    known = {r["full_name"]: r for r in CACHE.get(("gitea", "all"), gitea_repos)}
    for key in keys:
        r = known.get(key)
        if r:
            name = r["name"] if not project(r["name"]) else key.replace("/", "-")
            save_project({"name": name, "namespace": r["owner"]["login"], "description": r.get("description") or "",
                          "language": r.get("language") or "", "remotes": [{"name": "origin", "url": r["html_url"]}]})


# One project -----------------------------------------------------------------------------

def project_band(p, s, view):
    base = purl(p["name"])
    mine = tasks(p["name"])
    ps = plans(p["name"])
    tabs = [(base, "Tasks", "check", sum(t["state"] != "done" for t in mine), None, view == "tasks"),
            (base + "/plans", "Plans", "pin", sum(l["state"] == "open" for l in ps), None, view == "plans"),
            (base + "/docs", "Docs", "news", None, None, view == "docs"),
            (base + "/rules", "Rules", "check", None, None, view == "rules"),
            (base + "?v=builds", "Builds", "builds", None, None, view == "builds"),
            (base + "?v=git", "Git", "code", None, None, view == "git"),
            (base + "?v=edit", "Settings", "settings", None, None, view == "edit")]
    ns = f'<a href="/?ns={quote(p["namespace"])}">{e(p["namespace"])}</a> <span class=sep>/</span> ' if p["namespace"] else ""
    state = BUILD_STATE.get(s["build"]) if s["build"] else None
    links = (site_ui.pill(state, s["build"]) if state else "") + \
            (f'<span class=chip>{e(s["version"])}</span>' if s["version"] else "") + \
            (btn(f'{GITEA}/{p["gitea"]}', "git", "repo", small=True) if p["gitea"] else "") + \
            (btn(s["build_url"], "build", "builds", small=True) if s.get("build_url") else "")
    head = (f'<div class=head><div class=title>{site_ui.icon("repo")}{ns}<a href="{base}">{e(p["name"])}</a></div>'
            f'<div class=summary>{links}</div></div>')
    return f'<div class=band>{head}{site_ui.tabs(tabs)}</div>'


def project_side(p, s):
    about = p["description"] or s.get("description") or ""
    facts = [("language", p["language"]), ("version", s["version"]), ("pushed", ago(s["pushed"])),
             ("issues", f'{s["issues"]} open' if p["gitea"] else ""), ("pulls", f'{s["pulls"]} open' if p["gitea"] else "")]
    kv = "".join(f"<dt>{k}</dt><dd>{e(str(v))}</dd>" for k, v in facts if v)
    tags = f'<div class=chips style="margin-top:var(--s3)">{"".join(f"<span class=chip>{e(t)}</span>" for t in p["tags"])}</div>' if p["tags"] else ""
    body = (f'<div class=notes style="margin-bottom:var(--s3)">{e(about)}</div>' if about else "") + f"<dl class=kv>{kv}</dl>{tags}"
    checkouts = [item(site_ui.icon("drive"), e(machine), f'<code>{e(c["path"])}</code> · seen {e(ago(c["seen"]))}')
                 for machine, c in sorted(p["checkouts"].items(), key=lambda kv: kv[1]["seen"], reverse=True)]
    where = box("Checkouts", items(checkouts, "not checked out by work yet"), "drive", padded=False)
    chips = "".join(f'<a class=chip href="/agents/{quote(a)}">{e(a)}</a>' for a in p["agents"])
    team = box("Agents", f'<div class=chips>{chips}</div>' if chips else
               f'<span class=mute>none chosen · <a href="{purl(p["name"], "?v=edit")}">pick in settings</a></span>', "user")
    return (f'<div class=side>{box("About", body, "book")}{team}{box("Remotes", remotes_view(p, s), "globe", padded=False)}'
            f'{where}</div>')


def remotes_view(p, s):
    rows = []
    for r in p["remotes"]:
        url = r["url"]
        web = f"{GITEA}/{gitea_key(url)}" if gitea_key(url) else url if url.startswith("http") else None
        rows.append(item(site_ui.icon("globe"), e(short(url)), e(r["name"]), href=web))
    if s.get("build_url"):
        rows.append(item(site_ui.icon("builds"), e(short(s["build_url"])), "build", href=s["build_url"]))
    return items(rows, "no remotes")


def frame(name, p, view, main, title, here, side=True):
    s = summary(p)
    inner = f'<div class=cols><div>{main}</div>{project_side(p, s)}</div>' if side else main
    return page(title, project_band(p, s, view) + inner, name, here)


def project_page(name, pname, query):
    p = project(pname)
    if not p:
        return None
    view = (query.get("v") or ["tasks"])[0]
    base = purl(pname)
    if view == "builds":
        return frame(name, p, view, builds_view(p), f"builds · {pname}", base + "?v=builds")
    if view == "git":
        return frame(name, p, view, git_view(p), f"git · {pname}", base + "?v=git")
    if view == "edit":
        return frame(name, p, view, edit_project(p), f"settings · {pname}", base + "?v=edit")
    show = (query.get("show") or ["open"])[0]
    here = base + ("?show=done" if show == "done" else "")
    bar = f'<div class=tb>{adder(base + "/tasks", "New task — +plan !high", {"back": here})}{btn(base + "/plans", "Plans", "pin")}</div>'
    return frame(name, p, "tasks", bar + task_box(tasks(pname), show, here), pname, here)


def builds_view(p):
    key = build_key(p)
    if not key:
        return box("Builds", '<div class=empty-it>build.bresilla.com does not build this project.</div>', "builds", padded=False)
    rows = []
    for i, r in enumerate(builds_of(key)[:20]):
        st = BUILD_STATE.get(r["status"], "none")
        sub = f'<code>{e(r["commit"][:8])}</code> · {e(r.get("branch", ""))} · {e(ago(r.get("created_at")))}'
        rows.append(item(STATE_ICON["done"] if st == "ok" else site_ui.icon("x") if st == "fail" else STATE_ICON["doing"],
                         e(r["status"]), sub, e((r.get("error") or "")[:80]), i=i, ic_class=st))
    return box("Builds", items(rows, "no builds yet"), "builds", f'<a href="{e(MUROS)}/-/repo/pull_based/{e(key)}">{e(key)}</a>', padded=False)


def git_view(p):
    key = p["gitea"]
    if not key:
        return box("Git", f'<div class=empty-it>No repository on git.bresilla.com yet · '
                          f'<a href="{purl(p["name"], "?v=edit")}">create it in settings</a></div>', "code", padded=False)
    repo = repo_api(key) or {}
    branch = repo.get("default_branch", "main")
    commits = repo_api(key, "/commits", limit=10, sha=branch, stat="false", verification="false", files="false") or []
    tags = repo_api(key, "/tags", limit=12) or []
    issues = repo_api(key, "/issues", state="open", type="issues", limit=10) or []
    pulls = repo_api(key, "/pulls", state="open", limit=10) or []
    web = f"{GITEA}/{key}"
    log = [item(site_ui.icon("history"), e(c["commit"]["message"].splitlines()[0] if c["commit"]["message"] else ""),
                f'<code>{e(c["sha"][:10])}</code> · {e(c["commit"]["author"]["name"])} · {e(ago(c["commit"]["author"]["date"]))}',
                href=f"{web}/commit/{c['sha']}", i=i) for i, c in enumerate(commits)]
    numbered = lambda rs, ico: [item(ico, e(r["title"]), f'#{r["number"]} · {e(ago(r["updated_at"]))}', href=r["html_url"], i=i) for i, r in enumerate(rs)]
    chips = "".join(f'<a class=chip href="{e(web)}/src/tag/{quote(t["name"])}">{e(t["name"])}</a>' for t in tags)
    return (box("Commits", items(log, "no commits"), "history", f'<a href="{e(web)}/commits/branch/{quote(branch)}">{e(branch)}</a>', padded=False)
            + box("Tags", f"<div class=chips>{chips}</div>" if tags else '<span class=mute>no tags</span>', "pin")
            + box("Issues", items(numbered(issues, STATE_ICON["todo"]), "no open issues"), "news",
                  f'<form method=post action="{purl(p["name"], "/import-issues")}" style="display:inline"><button class="ghost small">'
                  f'Import as tasks</button></form> <a href="{e(web)}/issues">all</a>', padded=False)
            + box("Pull requests", items(numbered(pulls, site_ui.icon("pull")), "no open pull requests"), "pull", f'<a href="{e(web)}/pulls">all</a>', padded=False))


def edit_project(p):
    remotes = "\n".join(f'{r["name"]} {r["url"]}' for r in p["remotes"])
    fields = ('<div class=two>' + field("Namespace", f'<input name=namespace value="{e(p["namespace"])}">')
              + field("Language", f'<input name=language value="{e(p["language"])}">') + "</div>"
              + field("Description", f'<input name=description value="{e(p["description"])}">')
              + field("Tags", f'<input name=tags value="{e(", ".join(p["tags"]))}" placeholder="comma, separated">')
              + field("Remotes, one per line: name url", f'<textarea name=remotes rows=4 placeholder="origin https://git.bresilla.com/owner/name">{e(remotes)}</textarea>'))
    agents = sorted(b["name"] for b in bundles_all("agent"))
    picks = "".join(f'<label><input type=checkbox name=agents value="{e(a)}"{" checked" if a in p["agents"] else ""}><span>{e(a)}</span></label>'
                    for a in sorted(set(agents) | set(p["agents"])))
    fields += (f'<div class=group>Agents for this project — named in its AGENTS.md<div class=picks>'
               f'{picks or "<span class=mute>no agents yet</span>"}</div></div><input type=hidden name=agents_form value=1>')
    out = box("Settings", form(purl(p["name"]), fields, delete=f'Delete {p["name"]} with all its tasks and plans?'), "settings")
    if not p["gitea"]:
        # Starts the project's repository on the forge, and makes it the project's origin.
        repo_fields = ('<div class=two>' + field("Owner — you, or an organisation", f'<input name=owner value="{e(p["namespace"])}" placeholder="your name">')
                       + f'<label>Visibility<span style="display:flex;align-items:center;gap:8px;height:var(--h)">'
                       f'<input type=checkbox name=private value=1 style="width:auto" checked> private</span></label></div>')
        hint = ('<p class=mute style="margin-top:0">Needs a git.bresilla.com token with write access, on the Settings page.</p>'
                if not setting("gitea_token") else "")
        out += '<div style="height:var(--s4)"></div>' + box("Repository", hint + form(purl(p["name"], "/repo"), repo_fields,
                                                                                         "Create on git.bresilla.com"), "repo")
    return out


def task_page(name, pname, number):
    p = project(pname)
    t = task(pname, number) if p else None
    if not t:
        return None
    base = purl(pname)
    here = f"{base}/t/{t['number']}"
    state = site_ui.pill({"done": "ok", "doing": "warn"}.get(t["state"], "none"), STATE_NAMES[t["state"]])
    title = (f'<div class=title-row><h2>{e(t["title"])} <span class=num>#{t["number"]}</span></h2>'
             f'<span class=end>{btn(base, "All tasks", "check")}</span></div>'
             f'<div class=meta-row>{state}<span>opened {e(ago(t["created"]))} · updated {e(ago(t["updated"]))}'
             f'{" · done " + e(ago(t["done_at"])) if t["done_at"] else ""}</span></div>')
    fields = (field("Title", f'<input name=title value="{e(t["title"])}" required>')
              + field("Notes — markdown", md_editor("notes", t["notes"], "What it takes, links, decisions…"))
              + '<div class=two>' + field("State", f'<select name=state>{options(STATES, t["state"], None)}</select>')
              + field("Priority", f'<select name=priority>{options(sorted(PRIORITIES.items(), reverse=True), t["priority"], None)}</select>')
              + field("Plan", f'<select name=plan>{options([(l["number"], l["title"]) for l in plans(pname)], t["plan_number"])}</select>')
              + field("Due", f'<input type=date name=due value="{e(t["due"])}">')
              + field("Issue on git — closes when done", f'<input name=issue value="{t["issue"] or ""}" placeholder="#" inputmode=numeric>') + "</div>"
              + f'<input type=hidden name=back value="{e(here)}">')
    moves = "".join(f'<form method=post action="{here}"><input type=hidden name=state value={to}><input type=hidden name=back value="{e(here)}">'
                    f'<button class="ghost" style="width:100%">{label}</button></form>' for to, label in NEXT[t["state"]])
    side_facts = [("state", STATE_NAMES[t["state"]]), ("priority", PRIORITIES[t["priority"]]),
                  ("plan", t["plan_title"] or "none"), ("due", t["due"] or "none")]
    side = (box("Status", f'<dl class=kv>{"".join(f"<dt>{k}</dt><dd>{e(v)}</dd>" for k, v in side_facts)}</dl>'
                f'<div style="display:grid;gap:var(--s2);margin-top:var(--s4)">{moves}</div>', "check"))
    body = title + f'<div class=cols><div>{box("", form(here, fields, delete=f"Delete task #{number}?"))}</div><div class=side>{side}</div></div>'
    return page(f'#{t["number"]} {t["title"]} · {pname}', project_band(p, summary(p), "tasks") + body, name, here)


def plans_page(name, pname, query):
    p = project(pname)
    if not p:
        return None
    base = purl(pname)
    show = (query.get("show") or ["open"])[0]
    every = plans(pname)
    open_ = [l for l in every if l["state"] == "open"]
    closed = [l for l in every if l["state"] == "closed"]
    switch = seg([(base + "/plans", PLAN_ICON, f"{len(open_)} Open", show != "closed"),
                  (base + "/plans?show=closed", STATE_ICON["done"], f"{len(closed)} Closed", show == "closed")])
    rows = [item(PLAN_ICON, e(l["title"]), f'{l["total"] - l["done"]} open · {l["done"]} done · updated {e(ago(l["updated"]))}',
                 progress(l), f'{base}/plans/{l["number"]}', i) for i, l in enumerate(closed if show == "closed" else open_)]
    bar = (f'<div class=tb><form method=post action="{base}/plans" class=joined><input name=title placeholder="New plan — a title; notes after" '
           f'autocomplete=off required><button>{site_ui.icon("plus")}Create</button></form></div>')
    main = bar + f'<div class=tb>{switch}</div><div class=box>{items(rows, "no plans here")}</div>'
    return frame(name, p, "plans", main, f"plans · {pname}", base + "/plans")


def plan_page(name, pname, number, query):
    p = project(pname)
    l = plan(pname, number) if p else None
    if not l:
        return None
    base = purl(pname)
    here = f"{base}/plans/{l['number']}"
    state = site_ui.pill("ok" if l["state"] == "closed" else "warn", l["state"])
    editing = (query.get("v") or [""])[0] == "edit"
    title = (f'<div class=title-row><h2>{e(l["title"])}</h2><span class=end>'
             f'{btn(here, "Back to plan") if editing else btn(here + "?v=edit", "Edit", "settings")}{btn(base + "/plans", "All plans", "pin")}</span></div>'
             f'<div class=meta-row>{state}{progress(l)}<span>{l["total"] - l["done"]} open · {l["done"]} done · updated {e(ago(l["updated"]))}</span></div>')
    if editing:
        fields = (field("Title", f'<input name=title value="{e(l["title"])}" required>')
                  + field("State", f'<select name=state>{options([("open", "open"), ("closed", "closed")], l["state"], None)}</select>')
                  + field("Notes — markdown", md_editor("notes", l["notes"], "Why this plan, what done looks like…")))
        main = title + box("", form(here, fields, delete="Delete this plan? Its tasks stay."))
        return frame(name, p, "plans", main, f"edit {l['title']} · {pname}", here + "?v=edit", side=False)
    show = (query.get("show") or ["open"])[0]
    view = here + ("?show=done" if show == "done" else "")
    notes = box("Notes", f'<div class=md>{render_md(l["notes"])}</div>', "book") if l["notes"] else ""
    bar = f'<div class=tb>{adder(base + "/tasks", "New task in this plan — !high", {"plan": l["number"], "back": view})}</div>'
    main = title + notes + (f'<div style="height:var(--s4)"></div>' if notes else "") + bar + task_box(tasks(pname, plan=l["number"]), show, view)
    return frame(name, p, "plans", main, f"{l['title']} · {pname}", view, side=False)


# Everything else -------------------------------------------------------------------------

def all_tasks_page(name, query):
    chosen = (query.get("project") or [""])[0]
    show = (query.get("show") or ["open"])[0]
    every = tasks()
    names = [p["name"] for p in projects()]
    open_by = {}
    for t in every:
        if t["state"] != "done":
            open_by[t["project_name"]] = open_by.get(t["project_name"], 0) + 1
    tabs = [("/tasks", "All", "check", sum(open_by.values()), None, not chosen)] + \
           [(f"/tasks?project={quote(n)}", n, "folder", open_by[n], None, n == chosen) for n in names if open_by.get(n) or n == chosen]
    here = "/tasks" + (f"?project={quote(chosen)}" if chosen else "")
    view = here + (("&" if chosen else "?") + "show=done" if show == "done" else "")
    band = site_ui.band("Tasks", "check", summary=btn(purl(chosen), chosen, "repo", small=True) if chosen else "", items=tabs)
    bar = ""
    if names:
        if chosen:
            bar = f'<div class=tb>{adder(purl(chosen, "/tasks"), f"New task in {chosen} — +plan !high", {"back": view})}</div>'
        else:
            pick = f'<select name=project required style="border-radius:var(--site-radius) 0 0 var(--site-radius);border-right:0;max-width:180px">{options([(n, n) for n in names], "", "project…")}</select>'
            bar = f'<div class=tb>{adder("/tasks", "New task — +plan !high", {"back": view}, pick=pick)}</div>'
    shown = [t for t in every if not chosen or t["project_name"] == chosen]
    return page("tasks", band + bar + task_box(shown, show, view, every=not chosen), name, view, "tasks")


def settings_page(name, fresh=None):
    def token_row(i, r):
        used = f'used {e(ago(r["used"]))}' + (f' from {e(r["machine"])}' if r["machine"] else "") if r["used"] else "never used"
        expired = r["expires"] and r["expires"] < now()
        expiry = ("expired" if expired else f'expires {e(r["expires"][:10])}') if r["expires"] else "never expires"
        badges = (site_ui.pill("none", TOKEN_SCOPES[r["scope"]]) if r["scope"] == "read" else "") + \
            (site_ui.pill("fail", "expired") if expired else "")
        return item(site_ui.icon("key"), e(r["name"]), f'made {e(ago(r["created"]))} · {used} · {expiry}',
                    f'{badges}<form method=post action="/settings"><input type=hidden name=revoke value={r["id"]}>'
                    f'<button class="danger small">Revoke</button></form>', i=i)
    rows = [token_row(i, r) for i, r in enumerate(list_tokens())]
    shown = (box("New token", f'<p style="margin-top:0">Copy it now; it is not shown again.</p><div class=token>{e(fresh)}</div>'
                 f'<p class=mute style="margin-bottom:0">On your machine: <code>work server login https://{e(DOMAIN)} --token …</code></p>', "key")
             + '<div style="height:var(--s4)"></div>') if fresh else ""
    scopes = options([(k, v) for k, v in TOKEN_SCOPES.items()], "full", None)
    lasts = options([("0", "never expires"), ("30", "30 days"), ("90", "90 days"), ("365", "a year")], "0", None)
    bar = (f'<div class=tb><form method=post action="/settings" class=joined><input name=token placeholder="Token name — the machine, e.g. core" '
           f'autocomplete=off required><select name=scope style="max-width:170px;border-radius:0">{scopes}</select>'
           f'<select name=days style="max-width:150px;border-radius:0">{lasts}</select>'
           f'<button>{site_ui.icon("key")}Make a token</button></form></div>')
    git = setting("gitea_token")
    state = (f'<span class=chip>set, ending {e(git[-4:])}</span>' if git else '<span class=mute>not set: only public repositories are seen</span>')
    clear = ('<form method=post action="/settings"><input type=hidden name=gitea_token value=""><input type=hidden name=gitea value=1>'
             '<button class="danger small">Clear</button></form>') if git else ""
    gitbox = box("git.bresilla.com", f'<p style="margin-top:0">A token from git.bresilla.com (Settings → Applications, read access to '
                 f'repositories) lets projects show private repositories: version, commits, issues.</p>'
                 f'<div class=tb style="margin-bottom:var(--s3)">{state}<span class=spacer></span>{clear}</div>'
                 f'<form method=post action="/settings" class=joined><input type=hidden name=gitea value=1>'
                 f'<input type=password name=gitea_token placeholder="Paste a token" autocomplete=off required>'
                 f'<button>{site_ui.icon("key")}Save</button></form>', "repo")
    body = (site_ui.band("Settings", "settings") + shown + bar + box("Tokens for the work CLI", items(rows, "no tokens yet"), "key", padded=False)
            + '<div style="height:var(--s5)"></div>' + gitbox)
    return page("settings", body, name, "/settings", "settings")


# --- Templates and skills. ------------------------------------------------------------
# Both are folders of files the work CLI pulls: a template is what projects are made from
# (template.lua, init.lua, base/, flavours/ ...; common/ is shared by all of them), a skill is
# what coding agents load (SKILL.md and what it points at). Stored alike, as bundles of files.

KINDS = {
    "template": {"plural": "templates", "title": "Templates", "icon": "box", "manifest": "template.lua",
                 "shared": "common", "hint": "base/src/main.rs, flavours/uv/pyproject.toml"},
    "skill": {"plural": "skills", "title": "Skills", "icon": "book", "manifest": "SKILL.md",
              "shared": None, "hint": "references/guide.md, scripts/check.sh"},
    # A project's own files: notes, designs, whatever is worth keeping beside its tasks.
    "doc": {"plural": "docs", "title": "Docs", "icon": "news", "manifest": "README.md",
            "shared": None, "hint": "notes/design.md, ideas.md, diagrams/flow.svg"},
    # A coding agent's profile: its role, model, skills, and the tools it may and may not call.
    "agent": {"plural": "agents", "title": "Agents", "icon": "user", "manifest": "AGENT.md",
              "shared": None, "hint": "references/checklist.md"},
    # Standing instructions for coding agents: "global" for everywhere, or one project's.
    "rule": {"plural": "rules", "title": "Rules", "icon": "check", "manifest": "AGENTS.md",
             "shared": None, "hint": "notes kept beside the rules"},
}
GLOBAL_RULES = "global"
GLOBAL_ABOUT = "How agents work everywhere: say it once here."
BY_PLURAL = {k["plural"]: kind for kind, k in KINDS.items()}
BUNDLE_NAME = re.compile(r"[A-Za-z0-9._-]{1,100}")
MAX_FILE = 4 << 20
STARTERS = {
    "template": '''local work = require("work")

work.template("{name}", {{
  description = "{description}",
  language = "",
  tags = {{ }},
}})
''',
    "skill": '''---
name: {name}
description: {description}
---

# {name}

What this skill is for, and the steps an agent follows when it is used.
''',
    "doc": '''# {name}

{description}
''',
    "agent": '''---
name: {name}
description: {description}
tools:
  allow: [read, grep, glob]
  deny: [bash(rm *), bash(git push*)]
default: ask
---

You are {name}. Say what you are for, how you work, and what you never do.
''',
    "rule": '''# Rules

{description}
''',
}


def _bundle_dir(kind, name):
    if kind in ("template", "skill", "agent"):
        return os.path.join(VAULT, KINDS[kind]["plural"], name)
    if kind == "doc":
        return os.path.join(VAULT, "projects", name, "docs")
    if kind == "rule":
        if name == GLOBAL_RULES:
            return os.path.join(VAULT, "rules", GLOBAL_RULES)
        return os.path.join(VAULT, "projects", name, "rules")
    raise ValueError(f"unknown bundle kind: {kind}")


def _bundle_names(kind):
    if kind in ("template", "skill", "agent"):
        root = os.path.join(VAULT, KINDS[kind]["plural"])
        if not os.path.isdir(root):
            return []
        return sorted(d for d in os.listdir(root) if not d.startswith(".") and os.path.isdir(os.path.join(root, d)))
    if kind == "doc":
        proot = os.path.join(VAULT, "projects")
        if not os.path.isdir(proot):
            return []
        return sorted(d for d in os.listdir(proot) if os.path.isdir(os.path.join(proot, d, "docs")))
    if kind == "rule":
        out = []
        if os.path.isdir(os.path.join(VAULT, "rules", GLOBAL_RULES)):
            out.append(GLOBAL_RULES)
        proot = os.path.join(VAULT, "projects")
        if os.path.isdir(proot):
            out.extend(d for d in sorted(os.listdir(proot)) if os.path.isdir(os.path.join(proot, d, "rules")))
        return sorted(set(out))
    return []


def clean_path(path):
    """A relative file path inside a bundle; nothing that climbs out of it."""
    parts = [p for p in str(path).replace("\\", "/").split("/") if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts) or len("/".join(parts)) > 400:
        raise ValueError(f"not a usable file path: {path!r}")
    return "/".join(parts)


def frontmatter_description(text):
    """description: from a SKILL.md's YAML front matter, one line or a folded block."""
    if not text.startswith("---"):
        return ""
    head = text[3:].split("\n---", 1)[0]
    lines = head.splitlines()
    for i, line in enumerate(lines):
        match = re.match(r"description:\s*(.*)$", line)
        if not match:
            continue
        value = match[1].strip()
        if value in ("", ">", "|", ">-", "|-"):
            more = []
            for follow in lines[i + 1:]:
                if follow.strip() and not follow.startswith((" ", "\t")):
                    break
                more.append(follow.strip())
            value = " ".join(m for m in more if m)
        return value.strip("'\"")
    return ""


def described(kind, files):
    manifest = next((f["data"] for f in files if f["path"] == KINDS[kind]["manifest"]), b"")
    if kind in ("skill", "agent"):
        return frontmatter_description(manifest.decode(errors="replace"))
    if kind in ("doc", "rule"):
        for line in manifest.decode(errors="replace").splitlines():
            if line.strip() and not line.lstrip().startswith(("#", "<", "!", "---")):
                return line.strip()[:200]
        return ""
    match = re.search(rb'description\s*=\s*"((?:[^"\\]|\\.)*)"', manifest)
    return match[1].decode(errors="replace") if match else ""


def _iso_mtime(path):
    try:
        return datetime.fromtimestamp(os.path.getmtime(path), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except OSError:
        return now()


def bundle_files(kind, name, with_data=False):
    with VAULT_LOCK:
        bdir = _bundle_dir(kind, name)
        if not os.path.isdir(bdir):
            return []
        out = []
        for root, dirs, names in os.walk(bdir):
            dirs[:] = sorted(d for d in dirs if d != ".git")
            for fname in sorted(names):
                full = os.path.join(root, fname)
                if os.path.islink(full) or not os.path.isfile(full):
                    continue
                rel = os.path.relpath(full, bdir).replace("\\", "/")
                st = os.stat(full)
                entry = {
                    "path": rel,
                    "mode": 0o755 if (st.st_mode & 0o111) else 0o644,
                    "updated": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "size": st.st_size,
                }
                if with_data:
                    with open(full, "rb") as handle:
                        entry["data"] = handle.read()
                out.append(entry)
        out.sort(key=lambda f: f["path"])
        return out


def bundle_row(kind, name):
    if not name or "/" in name or name in (".", ".."):
        return None
    with VAULT_LOCK:
        bdir = _bundle_dir(kind, name)
        if not os.path.isdir(bdir):
            return None
        files = bundle_files(kind, name, with_data=False)
        manifest_path = os.path.join(bdir, KINDS[kind]["manifest"])
        desc = ""
        if os.path.isfile(manifest_path):
            with open(manifest_path, "rb") as handle:
                desc = described(kind, [{"path": KINDS[kind]["manifest"], "data": handle.read()}])
        updated = max((f["updated"] for f in files), default=_iso_mtime(bdir))
        return {
            "id": f"{kind}:{name}", "kind": kind, "name": name, "description": desc,
            "created": updated, "updated": updated,
            "files": len(files), "size": sum(f["size"] for f in files),
        }


def bundles_all(kind):
    with VAULT_LOCK:
        out = []
        for name in _bundle_names(kind):
            row = bundle_row(kind, name)
            if row:
                out.append(row)
        return out


def bundle_file(kind, name, path):
    with VAULT_LOCK:
        bdir = _bundle_dir(kind, name)
        if not os.path.isdir(bdir):
            return None
        try:
            clean = clean_path(path)
        except ValueError:
            return None
        full = os.path.join(bdir, clean)
        if os.path.islink(full) or not os.path.isfile(full):
            return None
        st = os.stat(full)
        with open(full, "rb") as handle:
            data = handle.read()
        return {
            "path": clean,
            "data": data,
            "mode": 0o755 if (st.st_mode & 0o111) else 0o644,
            "updated": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "size": len(data),
        }


def bundle_hash(files):
    digest = hashlib.sha256()
    for f in sorted(files, key=lambda f: f["path"]):
        digest.update(f["path"].encode() + b"\0" + str(f["mode"]).encode() + b"\0" + hashlib.sha256(f["data"]).digest())
    return digest.hexdigest()


def need_bundle(kind, name):
    b = bundle_row(kind, name)
    if not b:
        raise LookupError(f"no {kind} named {name}")
    return b


def check_name(kind, name):
    if not BUNDLE_NAME.fullmatch(name or ""):
        raise ValueError(f"a {kind} name is letters, digits, . _ or -")
    if name == "new":
        raise ValueError(f"new is taken by the page that makes {KINDS[kind]['plural']}")
    if kind == "skill" and name == "import":
        raise ValueError("import is taken by the page that imports skills")


def create_bundle(kind, name, description=""):
    check_name(kind, name)
    with VAULT_LOCK:
        if bundle_row(kind, name):
            raise ValueError(f"there is already a {kind} named {name}")
        bdir = _bundle_dir(kind, name)
        os.makedirs(bdir, exist_ok=True)
        if name != KINDS[kind]["shared"]:
            starter = STARTERS[kind].format(name=name, description=description.replace('"', "'") or "What it does, and when to use it")
            _atomic_write(os.path.join(bdir, KINDS[kind]["manifest"]), starter.encode())
            os.chmod(os.path.join(bdir, KINDS[kind]["manifest"]), 0o644)
        vault_commit(f"{kind}({name}):create")
        return bundle_row(kind, name)


def save_bundle_file(kind, name, path, data, mode=None, rename=None):
    with VAULT_LOCK:
        need_bundle(kind, name)
        path = clean_path(path)
        if len(data) > MAX_FILE:
            raise ValueError("a file is at most 4 MB")
        target = clean_path(rename) if rename else path
        bdir = _bundle_dir(kind, name)
        old_full = os.path.join(bdir, path)
        new_full = os.path.join(bdir, target)
        old_mode = 0o755 if (os.path.isfile(old_full) and os.access(old_full, os.X_OK)) else 0o644
        keep = (0o755 if (mode & 0o111) else 0o644) if mode is not None else old_mode
        if target != path:
            if os.path.isfile(new_full):
                raise ValueError(f"{target} already exists")
            if os.path.isfile(old_full):
                os.remove(old_full)
        _atomic_write(new_full, data)
        os.chmod(new_full, keep)
        vault_commit(f"{kind}({name}):save {target}")
        return target


def delete_bundle_file(kind, name, path):
    with VAULT_LOCK:
        need_bundle(kind, name)
        clean = clean_path(path)
        bdir = _bundle_dir(kind, name)
        full = os.path.join(bdir, clean)
        if os.path.isdir(full):
            shutil.rmtree(full)
        elif os.path.isfile(full):
            os.remove(full)
        vault_commit(f"{kind}({name}):delete {clean}")


def replace_bundle(kind, name, files):
    """Every file at once, as the CLI pushes it; checked whole before anything is written."""
    check_name(kind, name)
    clean = []
    for f in files:
        data = base64.b64decode(f.get("data", ""))
        if len(data) > MAX_FILE:
            raise ValueError(f"{f.get('path')} is over 4 MB")
        clean.append((clean_path(f["path"]), data, 0o755 if (int(f.get("mode", 420)) & 0o111) else 0o644))
    with VAULT_LOCK:
        bdir = _bundle_dir(kind, name)
        if os.path.isdir(bdir):
            shutil.rmtree(bdir)
        os.makedirs(bdir, exist_ok=True)
        for rel, data, mode in clean:
            full = os.path.join(bdir, rel)
            _atomic_write(full, data)
            os.chmod(full, mode)
        vault_commit(f"{kind}({name}):update")
        return bundle_view(kind, name)


def rename_bundle(kind, name, new):
    with VAULT_LOCK:
        need_bundle(kind, name)
        check_name(kind, new)
        if new != name and bundle_row(kind, new):
            raise ValueError(f"there is already a {kind} named {new}")
        if new != name:
            os.rename(_bundle_dir(kind, name), _bundle_dir(kind, new))
            vault_commit(f"{kind}({name}):rename to {new}")


def delete_bundle(kind, name):
    with VAULT_LOCK:
        bdir = _bundle_dir(kind, name)
        if os.path.isdir(bdir):
            shutil.rmtree(bdir)
            vault_commit(f"{kind}({name}):delete")


def bundle_view(kind, name, with_data=False):
    b = need_bundle(kind, name)
    files = bundle_files(kind, name, with_data=True)
    out = {"name": b["name"], "description": b["description"], "updated": b["updated"], "hash": bundle_hash(files)}
    out["files"] = [{"path": f["path"], "mode": f["mode"], "size": f["size"],
                     **({"data": base64.b64encode(f["data"]).decode()} if with_data else {})} for f in files]
    return out


def bundle_archive(kind, name):
    need_bundle(kind, name)
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        for f in bundle_files(kind, name, with_data=True):
            info = tarfile.TarInfo(f"{name}/{f['path']}")
            info.size, info.mode, info.mtime = len(f["data"]), f["mode"], time.time()
            tar.addfile(info, io.BytesIO(f["data"]))
    return buffer.getvalue()


def is_text(data):
    if b"\0" in data[:8192]:
        return False
    try:
        data.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


def size_text(n):
    for unit in ("B", "KB", "MB"):
        if n < 1024 or unit == "MB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024


# --- Skill imports from git repositories. -------------------------------------------

SKILL_IMPORT_DIR = os.path.join(tempfile.gettempdir(), "work-skill-imports")
SKILL_SKIP_DIRS = {".git", "node_modules", ".venv", "__pycache__", "target", "dist", "build"}
SKILL_IMPORT_TOKEN = re.compile(r"[0-9a-f]{24,64}")


def sanitize_skill_name(raw):
    clean = re.sub(r"[^A-Za-z0-9._-]+", "-", (raw or "").strip()).strip("-.")[:100]
    if not clean or clean in ("new", "import"):
        return "skill"
    return clean


def frontmatter_field(text, field_name):
    if not text.startswith("---"):
        return ""
    head = text[3:].split("\n---", 1)[0]
    lines = head.splitlines()
    pattern = re.compile(rf"^{re.escape(field_name)}:\s*(.*)$")
    for i, line in enumerate(lines):
        match = pattern.match(line)
        if not match:
            continue
        value = match[1].strip()
        if value in ("", ">", "|", ">-", "|-"):
            more = []
            for follow in lines[i + 1:]:
                if follow.strip() and not follow.startswith((" ", "\t")):
                    break
                if follow.strip():
                    more.append(follow.strip())
            value = " ".join(more)
        return value.strip("'\"")
    return ""


def parse_skill_git_source(raw, ref_override="", path_override=""):
    word = (raw or "").strip()
    if not word:
        raise ValueError("enter a git repository URL")
    if word.startswith("-"):
        raise ValueError("not a usable git repository URL")
    parsed = urlsplit(word)
    url, git_ref, subpath = "", "", ""
    if parsed.scheme in ("http", "https") and parsed.hostname:
        parts = [p for p in parsed.path.split("/") if p]
        base = f"{parsed.scheme}://{parsed.netloc}/" + "/".join(parts[:2]) if len(parts) >= 2 else word
        if len(parts) >= 4 and parts[2] == "tree":
            url, git_ref, subpath = base, parts[3], "/".join(parts[4:])
        elif len(parts) >= 5 and parts[2] == "-" and parts[3] == "tree":
            url, git_ref, subpath = base, parts[4], "/".join(parts[5:])
        elif len(parts) >= 5 and parts[2] == "src" and parts[3] in ("branch", "tag", "commit"):
            url, git_ref, subpath = base, parts[4], "/".join(parts[5:])
    if not url:
        remote = word
        if remote.startswith("github:"):
            remote = "https://github.com/" + remote[len("github:"):]
        elif re.fullmatch(r"[A-Za-z0-9._-]+/[A-Za-z0-9._-]+(?:@[^\s/]+)?", remote):
            remote = "https://github.com/" + remote
        elif not remote.startswith(("https://", "http://", "ssh://", "git@", "file://")):
            raise ValueError(f"not a git repository URL: {word}")
        if remote.startswith("file://") and env("WORK_ALLOW_FILE_IMPORT") != "1":
            raise ValueError("local file:// repositories are disabled")
        at = remote.rfind("@")
        sep = max(remote.rfind("/"), remote.rfind(":"))
        if at > sep and at + 1 < len(remote):
            url, git_ref = remote[:at], remote[at + 1:]
        else:
            url = remote
        url = url.rstrip("/")
    git_ref = (ref_override or "").strip() or git_ref
    subpath = (path_override or "").strip().strip("/") or subpath
    if subpath:
        subpath = clean_path(subpath)
    if git_ref.startswith("-"):
        raise ValueError("not a usable git ref")
    tail = url.rstrip("/").rsplit("/", 1)[-1].rsplit(":", 1)[-1]
    if tail.endswith(".git"):
        tail = tail[:-4]
    return {"url": url, "ref": git_ref, "subpath": subpath, "repo_name": sanitize_skill_name(tail)}


def cleanup_skill_imports(max_age=1800):
    if not os.path.isdir(SKILL_IMPORT_DIR):
        return
    cutoff = time.time() - max_age
    for entry in os.listdir(SKILL_IMPORT_DIR):
        full = os.path.join(SKILL_IMPORT_DIR, entry)
        try:
            if os.path.getmtime(full) < cutoff:
                shutil.rmtree(full, ignore_errors=True)
        except OSError:
            pass


def stage_skill_repo(raw_url, ref_override="", path_override=""):
    cleanup_skill_imports()
    src = parse_skill_git_source(raw_url, ref_override, path_override)
    os.makedirs(SKILL_IMPORT_DIR, mode=0o700, exist_ok=True)
    token = secrets.token_hex(16)
    stage_dir = os.path.join(SKILL_IMPORT_DIR, token)
    repo_dir = os.path.join(stage_dir, "repo")
    os.makedirs(stage_dir, mode=0o700, exist_ok=True)
    git_env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    try:
        if src["ref"]:
            res = subprocess.run(["git", "clone", "--depth", "1", "--branch", src["ref"], "--quiet", "--", src["url"], repo_dir],
                                 env=git_env, capture_output=True, text=True, timeout=60)
            if res.returncode != 0:
                shutil.rmtree(repo_dir, ignore_errors=True)
                res = subprocess.run(["git", "clone", "--quiet", "--", src["url"], repo_dir],
                                     env=git_env, capture_output=True, text=True, timeout=60)
                if res.returncode != 0:
                    raise ValueError(f"git clone failed: {(res.stderr or res.stdout).strip()}")
                co = subprocess.run(["git", "-C", repo_dir, "checkout", "--quiet", src["ref"]],
                                    env=git_env, capture_output=True, text=True, timeout=30)
                if co.returncode != 0:
                    raise ValueError(f"git checkout {src['ref']} failed: {(co.stderr or co.stdout).strip()}")
        else:
            res = subprocess.run(["git", "clone", "--depth", "1", "--quiet", "--", src["url"], repo_dir],
                                 env=git_env, capture_output=True, text=True, timeout=60)
            if res.returncode != 0:
                raise ValueError(f"git clone failed: {(res.stderr or res.stdout).strip()}")
        base_dir = os.path.join(repo_dir, src["subpath"]) if src["subpath"] else repo_dir
        if not os.path.isdir(base_dir) or os.path.islink(base_dir):
            raise ValueError(f"subpath not found in repository: {src['subpath']}")
        head = subprocess.run(["git", "-C", repo_dir, "rev-parse", "--short", "HEAD"],
                              env=git_env, capture_output=True, text=True, timeout=10)
        meta = {**src, "commit": head.stdout.strip(), "created": now()}
        with open(os.path.join(stage_dir, "meta.json"), "w", encoding="utf-8") as handle:
            json.dump(meta, handle)
    except Exception:
        shutil.rmtree(stage_dir, ignore_errors=True)
        raise
    return token


def staged_import(token):
    if not SKILL_IMPORT_TOKEN.fullmatch(token or ""):
        raise LookupError("import session expired or invalid; inspect the repository again")
    stage_dir = os.path.join(SKILL_IMPORT_DIR, token)
    meta_path = os.path.join(stage_dir, "meta.json")
    repo_dir = os.path.join(stage_dir, "repo")
    if not os.path.isfile(meta_path) or not os.path.isdir(repo_dir):
        raise LookupError("import session expired; inspect the repository again")
    with open(meta_path, encoding="utf-8") as handle:
        meta = json.load(handle)
    base_dir = os.path.join(repo_dir, meta["subpath"]) if meta.get("subpath") else repo_dir
    return stage_dir, base_dir, meta


def collect_dir_files(folder):
    out = []
    for root, dirs, names in os.walk(folder):
        dirs[:] = sorted(d for d in dirs if d not in SKILL_SKIP_DIRS and not os.path.islink(os.path.join(root, d)))
        for fname in sorted(names):
            full = os.path.join(root, fname)
            if os.path.islink(full) or not os.path.isfile(full):
                continue
            rel = os.path.relpath(full, folder).replace("\\", "/")
            out.append({"path": rel, "size": os.path.getsize(full)})
    return out


def find_skill_dirs(root):
    found = []
    if not os.path.isdir(root):
        return found
    for cur, dirs, names in os.walk(root):
        if "SKILL.md" in names:
            found.append(cur)
            dirs[:] = []
            continue
        dirs[:] = sorted(d for d in dirs if d not in SKILL_SKIP_DIRS and not os.path.islink(os.path.join(cur, d)))
    return found


def discover_staged_skills(base_dir, fallback_name):
    dirs = find_skill_dirs(os.path.join(base_dir, "skills"))
    if not dirs:
        for candidate in (".agents/skills", ".claude/skills", ".codex/skills"):
            dirs.extend(find_skill_dirs(os.path.join(base_dir, candidate)))
    if not dirs and os.path.isfile(os.path.join(base_dir, "SKILL.md")):
        dirs = [base_dir]
    if not dirs:
        dirs = find_skill_dirs(base_dir)
    existing = {b["name"] for b in bundles_all("skill")}
    used, out = set(), []
    for idx, folder in enumerate(dirs):
        rel = os.path.relpath(folder, base_dir).replace("\\", "/")
        rel_dir = "" if rel == "." else rel
        manifest_path = os.path.join(folder, "SKILL.md")
        text = ""
        if os.path.isfile(manifest_path):
            with open(manifest_path, encoding="utf-8", errors="replace") as handle:
                text = handle.read()
        desc = frontmatter_description(text)
        fm_name = frontmatter_field(text, "name")
        base_name = sanitize_skill_name(os.path.basename(folder) if rel_dir else (fm_name or fallback_name))
        name, n = base_name, 2
        while name in used:
            name = f"{base_name}-{n}"
            n += 1
        used.add(name)
        out.append({"id": f"s{idx}", "name": name, "rel_dir": rel_dir, "description": desc,
                    "files": collect_dir_files(folder), "exists": name in existing})
    return out


def build_file_tree(files):
    root = {"name": "", "path": "", "dirs": {}, "files": []}
    for f in files:
        parts = f["path"].split("/")
        cur = root
        acc = []
        for part in parts[:-1]:
            acc.append(part)
            cur = cur["dirs"].setdefault(part, {"name": part, "path": "/".join(acc), "dirs": {}, "files": []})
        cur["files"].append(f)
    return root


def read_selected_bundle_files(base_dir, rel_files):
    base_real = os.path.realpath(base_dir)
    out = []
    seen = set()
    for rel in rel_files:
        clean = clean_path(rel)
        if clean in seen:
            continue
        seen.add(clean)
        full = os.path.join(base_dir, clean)
        if os.path.islink(full) or not os.path.isfile(full):
            raise ValueError(f"missing file in repository: {clean}")
        real = os.path.realpath(full)
        if real != base_real and not real.startswith(base_real + os.sep):
            raise ValueError(f"path escapes repository: {clean}")
        with open(full, "rb") as handle:
            data = handle.read()
        if len(data) > MAX_FILE:
            raise ValueError(f"{clean} is over 4 MB")
        out.append({"path": clean, "mode": 0o755 if os.access(full, os.X_OK) else 0o644,
                    "data": base64.b64encode(data).decode()})
    return out


def group_custom_picks(base_dir, picks, fallback_name, custom_name=""):
    """Group arbitrary selected repo paths into skill bundles by their top checked folder."""
    clean_picks = sorted({clean_path(p) for p in picks if p.strip()})
    if not clean_picks:
        return []
    if custom_name.strip():
        return [(sanitize_skill_name(custom_name), base_dir, clean_picks)]
    by_top = {}
    root_files = []
    for p in clean_picks:
        if "/" in p:
            top, rest = p.split("/", 1)
            by_top.setdefault(top, []).append(rest)
        else:
            root_files.append(p)
    groups = []
    for top in sorted(by_top):
        sub_dir = os.path.join(base_dir, top)
        sub_picks = by_top[top]
        # Descend through single-folder prefixes when only a nested subfolder was chosen.
        cur_name, cur_dir, cur_picks = top, sub_dir, sub_picks
        while cur_picks and all("/" in x for x in cur_picks):
            heads = {x.split("/", 1)[0] for x in cur_picks}
            if len(heads) != 1:
                break
            only = next(iter(heads))
            cur_name = only
            cur_dir = os.path.join(cur_dir, only)
            cur_picks = [x.split("/", 1)[1] for x in cur_picks]
        groups.append((sanitize_skill_name(cur_name), cur_dir, cur_picks))
    if root_files:
        groups.append((sanitize_skill_name(fallback_name), base_dir, root_files))
    return groups


def _origin_entry(meta, rel_subpath, picked_files):
    payload = json.dumps({
        "url": meta.get("url", ""),
        "ref": meta.get("ref", ""),
        "subpath": rel_subpath,
        "files": sorted(picked_files),
    }, indent=2) + "\n"
    return {"path": ".work-origin.json", "mode": 0o644, "data": base64.b64encode(payload.encode()).decode()}


def import_staged_skills(token, raw):
    stage_dir, base_dir, meta = staged_import(token)
    repo_root = os.path.join(stage_dir, "repo")
    fallback = sanitize_skill_name(os.path.basename(meta["subpath"])) if meta.get("subpath") else meta["repo_name"]
    discovered = {sk["id"]: sk for sk in discover_staged_skills(base_dir, fallback)}
    imported = []
    try:
        for sid in raw.get("skill_id", []):
            sk = discovered.get(sid)
            if not sk:
                continue
            picked = raw.get(f"pick_{sid}", [])
            if not picked:
                continue
            target_name = (raw.get(f"name_{sid}") or [sk["name"]])[-1].strip() or sk["name"]
            check_name("skill", target_name)
            skill_dir = os.path.join(base_dir, sk["rel_dir"]) if sk["rel_dir"] else base_dir
            files = read_selected_bundle_files(skill_dir, picked)
            rel_sub = os.path.relpath(skill_dir, repo_root).replace("\\", "/")
            files.append(_origin_entry(meta, "" if rel_sub == "." else rel_sub, [f["path"] for f in files]))
            replace_bundle("skill", target_name, files)
            imported.append(target_name)

        custom_picks = raw.get("custom_pick", [])
        custom_name = (raw.get("custom_name") or [""])[-1].strip()
        for cname, cdir, cfiles in group_custom_picks(base_dir, custom_picks, fallback, custom_name):
            check_name("skill", cname)
            files = read_selected_bundle_files(cdir, cfiles)
            rel_sub = os.path.relpath(cdir, repo_root).replace("\\", "/")
            files.append(_origin_entry(meta, "" if rel_sub == "." else rel_sub, [f["path"] for f in files]))
            replace_bundle("skill", cname, files)
            imported.append(cname)

        if not imported:
            raise ValueError("select at least one file or folder to import")
    finally:
        if imported:
            shutil.rmtree(stage_dir, ignore_errors=True)
    return imported


def refresh_skill_from_origin(name):
    need_bundle("skill", name)
    orig = bundle_file("skill", name, ".work-origin.json")
    if not orig:
        raise ValueError(f"{name} was not imported from a git repository")
    meta = json.loads(orig["data"].decode(errors="replace"))
    token = stage_skill_repo(meta.get("url", ""), meta.get("ref", ""), meta.get("subpath", ""))
    stage_dir, base_dir, staged_meta = staged_import(token)
    try:
        all_files = [f["path"] for f in collect_dir_files(base_dir)]
        files = read_selected_bundle_files(base_dir, all_files)
        files.append(_origin_entry(staged_meta, meta.get("subpath", ""), [f["path"] for f in files]))
        replace_bundle("skill", name, files)
    finally:
        shutil.rmtree(stage_dir, ignore_errors=True)


# --- Agents: profiles for coding agents, written once, translated for each tool. -----
# An agent is a folder with an AGENT.md: front matter (role, model, skills, tool rules) and
# the prompt as its body. The rules use work's own names; each tool gets its native file, and
# what a tool cannot express is said, never quietly loosened.

try:
    import yaml as _yaml
except ImportError:
    _yaml = None

AGENT_TARGETS = ["claude", "opencode", "gemini", "codex", "muse"]
ACTIONS = ["allow", "ask", "deny"]
VOCABULARY = ["read", "grep", "glob", "edit", "write", "bash", "bash(PATTERN)", "web.search", "web.fetch", "task"]
CLAUDE_TOOLS = {"read": ["Read"], "grep": ["Grep"], "glob": ["Glob"], "edit": ["Edit", "MultiEdit", "NotebookEdit"],
                "write": ["Write"], "bash": ["Bash"], "web.search": ["WebSearch"], "web.fetch": ["WebFetch"], "task": ["Task"]}
GEMINI_TOOLS = {"read": ["read_file", "read_many_files"], "grep": ["search_file_content"], "glob": ["glob"],
                "edit": ["replace"], "write": ["write_file"], "bash": ["run_shell_command"], "web.fetch": ["web_fetch"],
                "web.search": ["google_web_search"]}


def split_front(text):
    """(front matter as a dict, body) of a markdown file; no front matter is an empty dict."""
    if text.startswith("---"):
        head, sep, body = text[3:].partition("\n---")
        if sep:
            meta = {}
            if _yaml:
                try:
                    meta = _yaml.safe_load(head) or {}
                except _yaml.YAMLError as error:
                    raise ValueError(f"the front matter is not valid YAML: {error}")
            return (meta if isinstance(meta, dict) else {}), body.lstrip("\n").removeprefix("\n")
    return {}, text


def rule(text):
    """'bash(git *)' as ('bash', 'git *'); 'read' as ('read', '')."""
    text = str(text).strip()
    match = re.fullmatch(r"([a-z.]+)\((.*)\)", text)
    return (match[1], match[2].strip()) if match else (text, "")


def as_list(value):
    if value is None:
        return []
    if isinstance(value, str):
        return [v.strip() for v in value.split(",") if v.strip()]
    return [str(v) for v in value]


def agent_profile(text, name=""):
    """An AGENT.md in the one schema: name, description, model, skills, tools (allow, ask, deny),
    default, and the prompt as the body."""
    meta, body = split_front(text)
    tools = meta.get("tools") or {}
    if not isinstance(tools, dict):
        tools = {"allow": tools}
    default = str(meta.get("default", "ask"))
    return {
        "name": str(meta.get("name") or name), "description": str(meta.get("description") or "").strip(),
        "model": str(meta.get("model") or ""), "skills": as_list(meta.get("skills")),
        "default": default if default in ACTIONS else "ask",
        "allow": as_list(tools.get("allow")), "ask": as_list(tools.get("ask")), "deny": as_list(tools.get("deny")),
        "prompt": body.strip(),
    }


def action_for(profile, tool):
    """What a profile says about a tool as a whole: deny over ask over allow, then the default.
    A rule for some commands (bash(git *)) is not a rule for the tool."""
    for action in ("deny", "ask", "allow"):
        if any(rule(r) == (tool, "") for r in profile[action]):
            return action
    return profile["default"]


def model_for(profile, target):
    return profile["model"]


def yaml_text(value):
    """Front matter as people write it: one key per line, short lists inline, maps as blocks."""
    if not _yaml:
        return json.dumps(value)
    lines = []
    for key, item in value.items():
        if isinstance(item, list):
            lines.append(f"{key}: " + _yaml.safe_dump(item, allow_unicode=True, width=1000, default_flow_style=True).strip())
        else:
            lines.append(_yaml.safe_dump({key: item}, sort_keys=False, allow_unicode=True, width=1000,
                                         default_flow_style=False).strip())
    return "\n".join(lines)


def to_claude(p):
    notes, allowed, banned = [], [], []
    for action, bucket in (("allow", allowed), ("ask", allowed), ("deny", banned)):
        for r in p[action]:
            kind, pat = rule(r)
            if kind in CLAUDE_TOOLS:
                bucket.extend([f"{t}({pat})" for t in CLAUDE_TOOLS[kind]] if pat else CLAUDE_TOOLS[kind])
            else:
                notes.append(f"{r}: no such tool here; left out")
    if p["ask"]:
        notes.append("ask rules are listed as allowed: Claude Code asks according to your own permission settings")
    meta = {"name": p["name"], "description": p["description"] or p["name"]}
    if p["default"] == "deny":
        meta["tools"] = ", ".join(dict.fromkeys(allowed)) or "Read"
    elif p["default"] == "ask":
        notes.append("default ask: every tool not denied is available; Claude Code asks per your settings")
    if banned:
        meta["disallowedTools"] = ", ".join(dict.fromkeys(banned))
    if model_for(p, "claude"):
        meta["model"] = model_for(p, "claude")
    if p["skills"]:
        meta["skills"] = p["skills"]
    return {"path": f".claude/agents/{p['name']}.md", "content": f"---\n{yaml_text(meta)}\n---\n\n{p['prompt']}\n", "notes": notes}


def to_opencode(p):
    notes = []
    permission = {}
    edit_actions = [action_for(p, t) for t in ("edit", "write")]
    permission["edit"] = "deny" if "deny" in edit_actions else "ask" if "ask" in edit_actions else "allow"
    bash = {}
    for action in ("allow", "ask", "deny"):
        for r in p[action]:
            kind, pat = rule(r)
            if kind == "bash" and pat:
                bash.setdefault(pat, action)
    bash["*"] = action_for(p, "bash")
    permission["bash"] = bash if len(bash) > 1 else bash["*"]
    permission["webfetch"] = action_for(p, "web.fetch")
    for r in p["allow"] + p["ask"] + p["deny"]:
        kind, _ = rule(r)
        if kind in ("read", "grep", "glob", "web.search", "task"):
            notes.append(f"{r}: OpenCode has no per-agent rule for it; its own defaults apply")
    meta = {"description": p["description"] or p["name"], "mode": "subagent", "permission": permission}
    model = model_for(p, "opencode")
    if model and "/" in model:
        meta["model"] = model
    elif model:
        notes.append(f"model {model!r} left out: OpenCode wants provider/model; it uses its own default")
    if p["skills"]:
        notes.append("skills are not limited per agent in OpenCode; every linked skill is available")
    return {"path": f".config/opencode/agents/{p['name']}.md", "content": f"---\n{yaml_text(meta)}\n---\n\n{p['prompt']}\n",
            "notes": notes}


def to_gemini(p):
    notes, tools = [], []
    for kind, names in GEMINI_TOOLS.items():
        action = action_for(p, kind)
        patterned = [r for r in p["allow"] + p["ask"] if rule(r)[0] == kind and rule(r)[1]]
        if action in ("allow", "ask"):
            tools.extend(names)
        elif kind == "bash" and patterned:
            notes.append("shell left out: Gemini CLI cannot limit it to " + ", ".join(rule(r)[1] for r in patterned))
    if p["ask"]:
        notes.append("ask rules are allowed: Gemini CLI confirms tool calls per its own settings")
    for r in p["allow"] + p["ask"]:
        if rule(r)[0] == "task":
            notes.append(f"{r}: not listed; Gemini CLI subagents name built-in tools only")
    meta = {"name": p["name"], "description": p["description"] or p["name"], "kind": "local", "tools": tools}
    model = model_for(p, "gemini")
    if model.startswith("gemini"):
        meta["model"] = model
    elif model:
        notes.append(f"model {model!r} left out: not a Gemini model; it uses its own default")
    if p["skills"]:
        notes.append("skills are not limited per agent in Gemini CLI")
    return {"path": f".gemini/agents/{p['name']}.md", "content": f"---\n{yaml_text(meta)}\n---\n\n{p['prompt']}\n", "notes": notes}


def toml_string(text):
    return '"""\n' + text.replace("\\", "\\\\").replace('"""', '\\"\\"\\"') + '\n"""'


def to_muse(p):
    made = to_claude(p)
    made["path"] = f".config/muse/agents/{p['name']}.md"
    made["notes"] = [n.replace("Claude Code", "Muse") for n in made["notes"]]
    return made


def to_codex(p):
    writes = [action_for(p, t) for t in ("edit", "write")]
    sandbox = "read-only" if "deny" in writes else "workspace-write"
    notes = [f"Codex has no per-tool rules: this profile runs with sandbox_mode = {sandbox!r} and asks before commands",
             f"use it with: codex --profile {p['name']}"]
    lines = [f"# {p['name']}: {p['description']}".rstrip(": "), "# Written by work from AGENT.md; edit it on the work server."]
    model = model_for(p, "codex")
    if model and not model.startswith(("opus", "sonnet", "haiku", "claude", "gemini", "inherit")):
        lines.append(f'model = "{model}"')
    elif model:
        notes.append(f"model {model!r} left out: not a Codex model; it uses its own default")
    lines += [f'sandbox_mode = "{sandbox}"', 'approval_policy = "on-request"']
    if p["prompt"]:
        lines.append(f"developer_instructions = {toml_string(p['prompt'])}")
    return {"path": f".codex/{p['name']}.config.toml", "content": "\n".join(lines) + "\n", "notes": notes}


TRANSLATORS = {"claude": to_claude, "opencode": to_opencode, "gemini": to_gemini, "codex": to_codex, "muse": to_muse}


def agent_render(name):
    """Every target's file for one agent, and what each could not express."""
    f = bundle_file("agent", name, "AGENT.md")
    if not f:
        raise LookupError(f"no agent named {name}")
    profile = agent_profile(f["data"].decode(errors="replace"), name)
    profile["name"] = name
    return {"profile": profile, "targets": {t: TRANSLATORS[t](profile) for t in AGENT_TARGETS}}


def compose_agent(fields):
    """AGENT.md from the profile form, in the one schema."""
    meta = {"name": fields["name"], "description": fields.get("description", "").strip()}
    if fields.get("model", "").strip():
        meta["model"] = fields["model"].strip()
    if fields.get("skills"):
        meta["skills"] = fields["skills"]
    meta["tools"] = {a: [l.strip() for l in fields.get(a, "").splitlines() if l.strip()] for a in ACTIONS}
    meta["tools"] = {a: v for a, v in meta["tools"].items() if v}
    meta["default"] = fields.get("default") if fields.get("default") in ACTIONS else "ask"
    return f"---\n{yaml_text(meta)}\n---\n\n{fields.get('prompt', '').strip()}\n"


PRESETS = {
    "reviewer": ("Reviews a change for bugs, risky edits and unclear code; never changes anything.",
                 {"allow": ["read", "grep", "glob", "bash(git diff *)", "bash(git log *)", "bash(git show *)", "web.search"],
                  "deny": ["edit", "write", "bash(git push*)", "bash(rm *)"]}, "deny",
                 "You review changes. Read the diff and the code around it, then report: bugs first, with the failing "
                 "input; then risks; then anything unclear. Quote file:line. Change nothing."),
    "planner": ("Turns a goal into a plan of small, ordered steps; reads and researches, writes only plans.",
                {"allow": ["read", "grep", "glob", "web.search", "web.fetch", "bash(git log *)"],
                 "ask": ["write"], "deny": ["edit", "bash(rm *)", "bash(git push*)"]}, "deny",
                "You plan. Read what exists, research what is unclear, then write the plan: steps small enough to "
                "check, in order, each with how you will know it is done. Do not implement."),
    "implementer": ("Implements a planned change and runs the tests; does not push or release.",
                    {"allow": ["read", "grep", "glob", "edit", "write", "bash(make *)", "bash(git status*)", "bash(git diff *)"],
                     "ask": ["bash"], "deny": ["bash(git push*)", "bash(rm -rf *)", "bash(sudo *)"]}, "ask",
                    "You implement. Make the smallest change that does what was asked, keep the code's style, run the "
                    "tests, and say what you changed and what you did not check."),
    "releaser": ("Cuts a release: changelog, version, tag and push, after the checks pass.",
                 {"allow": ["read", "grep", "bash(git *)", "bash(make *)"], "ask": ["bash(git push*)", "bash(git tag *)"],
                  "deny": ["edit", "bash(rm *)", "bash(sudo *)"]}, "deny",
                 "You release. Check that the tree is clean and the checks pass, then cut the release with the "
                 "project's own release recipe. Stop and say why if anything is off."),
}


def seed_agent_presets():
    if setting("seeded_agent"):
        return
    for name, (description, tools, default, prompt) in PRESETS.items():
        if not bundle_row("agent", name):
            fields = {"name": name, "description": description, "default": default, "prompt": prompt,
                      **{a: "\n".join(tools.get(a, [])) for a in ACTIONS}}
            replace_bundle("agent", name, [{"path": "AGENT.md", "data": base64.b64encode(compose_agent(fields).encode()).decode()}])
    set_setting("seeded_agent", json.dumps(sorted(PRESETS)))


def rules_render(name):
    """The AGENTS.md a machine writes: the rules as written, and for a project the agents it uses.
    write says whether there is anything to write: rules someone edited, or agents chosen."""
    p = project(name) if name != GLOBAL_RULES else None
    if name == GLOBAL_RULES:
        ensure_project_bundle("rule", name)
    elif not p:
        raise LookupError(f"no project named {name}")
    f = bundle_file("rule", name, "AGENTS.md")
    text = f["data"].decode(errors="replace").rstrip() if f else f"# {name}"
    about = GLOBAL_ABOUT if name == GLOBAL_RULES else f"How agents work in {name}."
    starter = STARTERS["rule"].format(name=name, description=about).rstrip()
    edited = bool(f) and text != starter
    if p and p["agents"]:
        lines = ["", "", "## Agents for this project", ""]
        for agent in p["agents"]:
            manifest = bundle_file("agent", agent, "AGENT.md")
            role = agent_profile(manifest["data"].decode(errors="replace"), agent)["description"] if manifest else ""
            lines.append(f"- **{agent}**" + (f": {role}" if role else ""))
        text += "\n".join(lines)
    return {"name": name, "content": text + "\n", "project": bool(p), "write": edited or bool(p and p["agents"])}


# --- Search: one box over everything the site holds. ----------------------------------

def search(q, limit=40):
    """Projects, tasks, plans and the files of docs, rules, agents, skills and templates that mention q."""
    needle = q.strip().lower()
    out = {"projects": [], "tasks": [], "plans": [], "files": []}
    if len(needle) < 2:
        return out
    for p in projects():
        if needle in p["name"].lower() or needle in p["description"].lower():
            if len(out["projects"]) < limit:
                out["projects"].append({"name": p["name"], "namespace": p["namespace"], "description": p["description"]})
        for t in tasks(p["name"]):
            if needle in t["title"].lower() or needle in t["notes"].lower():
                if len(out["tasks"]) < limit:
                    out["tasks"].append({"number": t["number"], "title": t["title"], "state": t["state"], "project": p["name"]})
        for l in plans(p["name"]):
            if needle in l["title"].lower() or needle in l["notes"].lower():
                if len(out["plans"]) < limit:
                    out["plans"].append({"number": l["number"], "title": l["title"], "state": l["state"], "project": p["name"]})
    out["tasks"].sort(key=lambda t: (t["state"] == "done", -t["number"]))
    for kind in ("doc", "rule", "agent", "skill", "template"):
        for b in bundles_all(kind):
            for f in bundle_files(kind, b["name"], with_data=True):
                if len(out["files"]) >= limit:
                    break
                text = f["data"].decode(errors="replace") if f["size"] < 1048576 and is_text(f["data"]) else ""
                at = text.lower().find(needle)
                if needle in f["path"].lower() or at >= 0:
                    snippet = re.sub(r"\s+", " ", text[max(0, at - 60): at + 100]).strip() if at >= 0 else ""
                    out["files"].append({"kind": kind, "name": b["name"], "path": f["path"], "snippet": snippet})
    return out


def search_page(name, query):
    q = (query.get("q") or [""])[0].strip()
    band = site_ui.band("Search", "search")
    bar = (f'<div class=tb><form method=get class=joined><input name=q value="{e(q)}" placeholder="Search projects, tasks, plans, '
           f'docs, rules, agents, skills, templates…" autofocus><button>{site_ui.icon("search")}Search</button></form></div>')
    if len(q) < 2:
        return page("search", band + bar + '<div class=empty-it>Two letters or more.</div>', name, "/search", "search")
    found = search(q)
    mark = lambda text: re.sub(re.escape(e(q)), lambda m: f"<mark>{m[0]}</mark>", e(text), flags=re.I)
    sections = []
    if found["projects"]:
        sections.append(box("Projects", items([item(site_ui.icon("repo"), mark(p["name"]), mark(p["description"] or p["namespace"]),
                                                     href=purl(p["name"]), i=i) for i, p in enumerate(found["projects"])], ""), "folder", padded=False))
    if found["tasks"]:
        sections.append(box("Tasks", items([item(STATE_ICON[t["state"]], mark(t["title"]), f'{e(t["project"])} · #{t["number"]}',
                                                  href=purl(t["project"], f"/t/{t['number']}"), i=i, ic_class=t["state"])
                                             for i, t in enumerate(found["tasks"])], ""), "check", padded=False))
    if found["plans"]:
        sections.append(box("Plans", items([item(PLAN_ICON, mark(l["title"]), f'{e(l["project"])} · plan #{l["number"]}',
                                                  href=purl(l["project"], f"/plans/{l['number']}"), i=i) for i, l in enumerate(found["plans"])], ""),
                            "pin", padded=False))
    if found["files"]:
        sections.append(box("Files", items([item(file_icon(f["path"]), f'{e(f["name"])} / {mark(f["path"])}',
                                                  f'{KINDS[f["kind"]]["title"]}' + (f' · …{mark(f["snippet"])}…' if f["snippet"] else ""),
                                                  href=burl(f["kind"], f["name"], "/f/" + quote(f["path"])), i=i)
                                             for i, f in enumerate(found["files"])], ""), "box", padded=False))
    total = sum(len(v) for v in found.values())
    body = band + bar + (f'<p class=mute style="margin:0 0 var(--s3)">{total} found</p>' + '<div style="display:grid;gap:var(--s3)">'
                         + "".join(sections) + "</div>" if total else '<div class=empty-it>Nothing mentions that.</div>')
    return page(f"{q} · search", body, name, f"/search?q={quote(q)}", "search")


# --- Rendering: markdown, and code with its colours. ----------------------------------

try:
    import markdown as _markdown
    from pygments import highlight as _highlight
    from pygments.formatters import HtmlFormatter
    from pygments.lexers import TextLexer, get_lexer_for_filename, guess_lexer
    from pygments.util import ClassNotFound
except ImportError:  # the page still works, as plain text
    _markdown = None

MARKDOWN_EXT = {".md", ".markdown", ".mdx"}
IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
               ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon"}


def render_md(text):
    """Markdown as HTML: tables, fenced code with colours, task lists. Only the owner writes it."""
    if not _markdown:
        return f"<pre>{e(text)}</pre>"
    out = _markdown.markdown(text, extensions=["fenced_code", "tables", "codehilite", "sane_lists", "toc", "nl2br"],
                             extension_configs={"codehilite": {"css_class": "hl", "guess_lang": False}})
    # [ ] and [x] at the start of a list item, as checkboxes.
    out = re.sub(r"<li>\[ \]", '<li class=task><input type=checkbox disabled>', out)
    return re.sub(r"<li>\[[xX]\]", '<li class=task><input type=checkbox checked disabled>', out)


def render_code(path, text):
    """A file's text with its language's colours and line numbers."""
    if not _markdown:
        return f"<pre>{e(text)}</pre>"
    try:
        lexer = get_lexer_for_filename(path, stripnl=False)
    except ClassNotFound:
        try:
            lexer = guess_lexer(text[:4000], stripnl=False) if text.startswith("#!") else TextLexer(stripnl=False)
        except ClassNotFound:
            lexer = TextLexer(stripnl=False)
    return _highlight(text, lexer, HtmlFormatter(cssclass="hl code", linenos="table"))


# --- Files in the page: the tree, the viewer, the editor. -----------------------------

FILE_ICON = _SVG.format('<path d="M9 1.8H4.2a1 1 0 0 0-1 1v10.4a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.6z"/><path d="M9 1.8v3.8h3.8"/>')
FOLDER_ICON = _SVG.format('<path d="M1.8 4.2a1 1 0 0 1 1-1h3.4l1.4 1.6h5.6a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z"/>')
MD_ICON = _SVG.format('<rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/><path d="M4 10V6l2 2 2-2v4M11 6v4m-1.5-1.5L11 10l1.5-1.5"/>')

BUNDLE_STYLE = """
.tree .it { padding-top: 7px; padding-bottom: 7px; min-height: 36px; box-sizing: border-box; }
.tree .reveal-hover { opacity: 0; transition: opacity .15s ease; } .tree .it:hover .reveal-hover, .tree .it:focus-within .reveal-hover { opacity: 1; }
.tree .it .ttl { font-weight: normal; }
.tree .it.dir .ttl { color: var(--mute); }
.tree .it.dir > .ic { color: var(--accent-ink); }
.tree .it.drop { background: color-mix(in srgb, var(--accent) 16%, transparent); outline: 1px dashed var(--accent); outline-offset: -1px; }
.dropzone { position: relative; }
.dropzone.over::after { content: "Drop to upload"; position: absolute; inset: 0; display: grid; place-items: center; font-size: 15px;
  color: var(--accent-ink); background: color-mix(in srgb, var(--accent) 12%, var(--raised)); border: 2px dashed var(--accent);
  border-radius: var(--site-radius); pointer-events: none; }
.editor { width: 100%; min-height: 64vh; box-sizing: border-box; font-family: var(--site-font-mono, ui-monospace, monospace);
  font-size: 13px; line-height: 1.6; tab-size: 4; white-space: pre; resize: vertical; margin: 0; border-radius: 0 0 var(--site-radius) var(--site-radius); }
.crumbpath { font-family: var(--site-font-mono, ui-monospace, monospace); font-size: var(--site-font-small); color: var(--mute); }
.crumbpath a { color: var(--mute); text-decoration: none; } .crumbpath a:hover { color: var(--accent-ink); }
.crumbpath b { color: var(--fg); font-weight: normal; }
.modes { display: flex; gap: 0; border: 1px solid var(--line-strong); border-bottom: 0; border-radius: var(--site-radius) var(--site-radius) 0 0;
  background: color-mix(in srgb, var(--accent) 7%, var(--raised)); }
.modes button { background: transparent; border: 0; border-right: 1px solid var(--line); border-radius: 0; color: var(--mute);
  height: 36px; padding: 0 16px; font-size: var(--site-font-small); }
.modes button.on { color: var(--fg); background: var(--raised); box-shadow: inset 0 -2px 0 var(--accent); }
.modes .spacer { flex: 1; } .modes .hint { align-self: center; padding: 0 12px; color: var(--mute); font-size: var(--site-font-tiny); }
.panes { display: grid; grid-template-columns: 1fr; border: 1px solid var(--line-strong); border-radius: 0 0 var(--site-radius) var(--site-radius); overflow: hidden; }
.panes .editor { border: 0; border-radius: 0; min-height: 64vh; }
.panes .preview { padding: var(--s4) var(--s5); min-height: 64vh; overflow: auto; background: var(--raised); display: none; }
.panes.short .editor, .panes.short .preview { min-height: 260px; }
.panes.split { grid-template-columns: 1fr 1fr; } .panes.split .preview { display: block; border-left: 1px solid var(--line); }
.panes.preview-only .editor { display: none; } .panes.preview-only .preview { display: block; }
.viewer { border: 1px solid var(--line); border-radius: var(--site-radius); background: var(--raised); overflow: auto; }
.viewer .md { padding: var(--s5) var(--s6); }
.viewer img.picture { display: block; max-width: 100%; margin: var(--s5) auto; background: repeating-conic-gradient(var(--line) 0 25%, transparent 0 50%) 0 0 / 16px 16px; }
.md { line-height: 1.65; overflow-wrap: anywhere; }
.md > :first-child { margin-top: 0; } .md > :last-child { margin-bottom: 0; }
.md h1, .md h2 { border-bottom: 1px solid var(--line); padding-bottom: .3em; font-weight: 600; }
.md h1 { font-size: 1.6em; } .md h2 { font-size: 1.3em; } .md h3 { font-size: 1.1em; }
.md code { background: color-mix(in srgb, var(--accent) 10%, transparent); padding: .1em .35em; border-radius: 4px; font-size: .9em; }
.md pre { background: var(--bg); padding: var(--s3) var(--s4); border-radius: var(--site-radius); overflow: auto; border: 1px solid var(--line); }
.md pre code { background: none; padding: 0; }
.md blockquote { margin: 0; padding: 0 var(--s4); border-left: 3px solid var(--accent); color: var(--mute); }
.md table { border-collapse: collapse; margin: var(--s3) 0; } .md th, .md td { border: 1px solid var(--line); padding: 6px 12px; }
.md img { max-width: 100%; } .md hr { border: 0; border-top: 1px solid var(--line); }
.md li.task { list-style: none; margin-left: -1.3em; }
.md input[type=checkbox] { width: auto !important; height: auto !important; margin: 0 8px 0 0; vertical-align: -1px; display: inline-block; }
.hl.code { font-size: 13px; line-height: 1.6; }
.hl.code table { border-collapse: collapse; width: 100%; margin: 0; } .hl.code td { padding: 0; border: 0; vertical-align: top; }
.hl.code td.linenos { width: 1%; user-select: none; color: var(--mute); text-align: right; background: color-mix(in srgb, var(--accent) 5%, transparent); }
.hl.code td.linenos pre, .hl.code td.code pre { margin: 0; padding: var(--s3) var(--s4); background: none; border: 0; white-space: pre;
  font-family: var(--site-font-mono, ui-monospace, monospace); font-size: 13px; line-height: 1.6; overflow: visible; }
.hl.code td.code { overflow-x: auto; max-width: 0; width: 100%; } .hl.code td.linenos pre span { display: inline; }
.hl .c, .hl .c1, .hl .cm, .hl .cs, .hl .ch, .hl .cp { color: var(--mute); font-style: italic; }
.hl .k, .hl .kd, .hl .kn, .hl .kr, .hl .kc, .hl .kt, .hl .ow { color: var(--accent-ink); }
.hl .s, .hl .s1, .hl .s2, .hl .sb, .hl .sd, .hl .sh, .hl .si, .hl .sx, .hl .se, .hl .sc { color: var(--ok); }
.hl .m, .hl .mi, .hl .mf, .hl .mh, .hl .mo, .hl .il { color: var(--warn); }
.hl .nf, .hl .fm, .hl .nc, .hl .nn { color: var(--info, var(--accent)); font-weight: 600; }
.hl .nb, .hl .bp, .hl .nt, .hl .na { color: var(--warn); }
.hl .gh, .hl .gu { color: var(--accent-ink); font-weight: 600; } .hl .gd { color: var(--bad); } .hl .gi { color: var(--ok); }
.hl .err { color: var(--bad); background: none; }
.imp-head { display: flex; align-items: center; gap: var(--s2); flex-wrap: wrap; }
.imp-head input[type=checkbox], .imp-row input[type=checkbox] { width: auto; height: auto; margin: 0; flex: none; cursor: pointer; }
.imp-name { height: 28px !important; width: 220px !important; max-width: 100%; font-size: var(--site-font-small) !important;
  font-family: var(--site-font-mono, ui-monospace, monospace); }
.imp-tree { border-top: 1px solid var(--line); }
.imp-group.collapsed .imp-tree { display: none; }
.imp-row { display: flex; align-items: center; gap: var(--s2); padding: 7px var(--s4); font-size: var(--site-font-small);
  border-top: 1px solid var(--line); min-width: 0; }
.imp-tree > .imp-node:first-child > .imp-row { border-top: 0; }
.imp-row:hover { background: var(--hover); }
.imp-row .ic { width: 15px; height: 15px; flex: none; display: grid; place-items: center; color: var(--mute); }
.imp-row .ic svg { width: 15px; height: 15px; }
.imp-row .lbl { flex: 1; min-width: 0; overflow-wrap: anywhere; cursor: pointer; display: flex; align-items: center; gap: 6px; }
.imp-row .aside { margin-left: auto; color: var(--mute); font-size: var(--site-font-tiny); flex: none; }
.imp-tog { background: none; border: 0; color: var(--mute); width: 20px; height: 20px; padding: 0; cursor: pointer;
  display: inline-grid; place-items: center; flex: none; font-size: 11px; }
.imp-tog:hover { color: var(--fg); background: none; }
.imp-node.collapsed > .imp-kids { display: none; }
.imp-hide { display: none !important; }
@media (max-width: 900px) { .panes.split { grid-template-columns: 1fr; } .panes.split .preview { border-left: 0; border-top: 1px solid var(--line); }
  .tree .it { flex-wrap: nowrap; } .tree .it .aside { width: auto; padding-left: 0; } .tree .hide-sm, .tree .reveal-hover { display: none; } }
"""

EDITOR_SCRIPT = """<script>
(() => {
  // The editor: Tab indents, Ctrl+S saves, markdown has Write / Split / Preview.
  document.querySelectorAll('textarea.editor').forEach(t => {
    t.addEventListener('keydown', ev => {
      if (ev.key === 'Tab' && !ev.shiftKey) { ev.preventDefault(); t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end'); }
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); t.form.requestSubmit(); }
    });
    let dirty = false;
    t.addEventListener('input', () => { dirty = true; });
    t.form.addEventListener('submit', () => { dirty = false; });
    window.addEventListener('beforeunload', ev => { if (dirty) { ev.preventDefault(); ev.returnValue = ''; } });
  });
  const panes = document.querySelector('.panes[data-md]');
  if (panes) {
    const text = panes.querySelector('textarea'), out = panes.querySelector('.preview');
    let timer = null, last = null;
    const render = () => {
      if (text.value === last) return;
      last = text.value;
      const body = new URLSearchParams({text: text.value});
      fetch('/render', {method: 'POST', body, credentials: 'same-origin'}).then(r => r.text()).then(h => { out.innerHTML = h; });
    };
    const mode = m => {
      panes.classList.toggle('split', m === 'split');
      panes.classList.toggle('preview-only', m === 'preview');
      document.querySelectorAll('.modes button[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
      if (m !== 'write') render();
      try { localStorage.setItem('work-md-mode', m); } catch (e) {}
    };
    document.querySelectorAll('.modes button[data-mode]').forEach(b => b.addEventListener('click', ev => { ev.preventDefault(); mode(b.dataset.mode); }));
    text.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(render, 250); });
    let saved = 'split';
    try { saved = localStorage.getItem('work-md-mode') || 'split'; } catch (e) {}
    mode(saved);
  }
  // Files dropped on the list go up into the folder they were dropped on.
  document.querySelectorAll('.dropzone[data-upload]').forEach(zone => {
    const send = (files, dir) => {
      const body = new FormData();
      body.append('dir', dir || '');
      for (const f of files) body.append('files', f, f.name);
      fetch(zone.dataset.upload, {method: 'POST', body, credentials: 'same-origin'}).then(() => location.reload());
    };
    zone.addEventListener('dragover', ev => { ev.preventDefault(); zone.classList.add('over');
      zone.querySelectorAll('.it.drop').forEach(r => r.classList.remove('drop'));
      const row = ev.target.closest('.it[data-dir]'); if (row) row.classList.add('drop'); });
    zone.addEventListener('dragleave', ev => { if (!zone.contains(ev.relatedTarget)) zone.classList.remove('over'); });
    zone.addEventListener('drop', ev => { ev.preventDefault(); zone.classList.remove('over');
      const row = ev.target.closest('.it[data-dir]');
      if (ev.dataTransfer.files.length) send(ev.dataTransfer.files, row ? row.dataset.dir : ''); });
  });
  document.querySelectorAll('input[type=file][data-auto]').forEach(i => i.addEventListener('change', () => i.form.requestSubmit()));
})();
</script>"""


def burl(kind, name, rest=""):
    if kind == "doc" or (kind == "rule" and name != GLOBAL_RULES):
        return f"/p/{quote(name)}/{KINDS[kind]['plural']}{rest}"
    return f"/{KINDS[kind]['plural']}/{quote(name)}{rest}"


def bpage(kind, title, body, name, here):
    if kind == "doc":
        active = "projects"
    elif kind in ("agent", "skill", "rule"):
        active = "agents"
    else:
        active = KINDS[kind]["plural"]
    return page(title, body + EDITOR_SCRIPT, name, here, active)


def agents_hub_band(active_kind):
    tabs = [
        ("/agents", "Profiles", "user", len(bundles_all("agent")), None, active_kind == "agent"),
        ("/skills", "Skills", "book", len(bundles_all("skill")), None, active_kind == "skill"),
        ("/rules", "Rules", "check", len(bundles_all("rule")), None, active_kind == "rule"),
    ]
    head = f'<div class=head><div class=title>{site_ui.icon("user")}<span>Agents</span></div></div>'
    return f'<div class=band>{head}{site_ui.tabs(tabs)}</div>'


def shared_note(kind, bname):
    return f"files every {kind} shares" if bname == KINDS[kind]["shared"] else ""


def bundles_page(kind, name, query):
    k = KINDS[kind]
    every = bundles_all(kind)
    needle = (query.get("q") or [""])[0].strip().lower()
    shown = [b for b in every if not needle or needle in (b["name"] + " " + b["description"]).lower()]
    band = agents_hub_band(kind) if kind in ("agent", "skill", "rule") else site_ui.band(
        k["title"], k["icon"], summary=e(f"{len(every)} {k['plural']}"))
    extra = btn("/skills/import", "Import", "download") if kind == "skill" else ""
    make = extra + btn(f"/{k['plural']}/new", f"New {kind}", "plus", primary=True)
    bar = (f'<div class=tb><form method=get class=joined><input name=q value="{e(needle)}" placeholder="Search {k["plural"]}…">'
           f'<button class=ghost>{site_ui.icon("search")}</button></form>{make}</div>')
    rows = []
    for i, b in enumerate(shown):
        sub = f'{b["files"]} files · {size_text(b["size"])} · updated {e(ago(b["updated"]))}'
        desc = shared_note(kind, b["name"]) or b["description"]
        rows.append(f'<div class=it style="--i:{i}"><span class=ic>{site_ui.icon(k["icon"])}</span><div class=main>'
                    f'<a class=ttl href="{burl(kind, b["name"])}">{e(b["name"])}</a>'
                    f'{f"<span class=desc>{e(desc)}</span>" if desc else ""}<div class=sub>{sub}</div></div>'
                    f'<div class=aside>{btn(burl(kind, b["name"], ".tar.gz"), "", "download", small=True)}</div></div>')
    empty = f'No {k["plural"]} yet. Push the ones you have with <code>work {kind} push --all DIR</code>, or make one.'
    listing = f'<div class=list>{"".join(rows)}</div>' if rows else f'<div class=empty-it>{empty}</div>'
    return bpage(kind, k["plural"], band + bar + listing, name, f"/{k['plural']}")


def new_bundle_page(kind, name):
    k = KINDS[kind]
    band = site_ui.band(f"New {kind}", "plus", crumbs=[(f"/{k['plural']}", k["plural"])])
    example = "rust-cli" if kind == "template" else "release-notes"
    fields = (field("Name", f'<input name=name required pattern="[A-Za-z0-9._-]+" autofocus placeholder="e.g. {example}">')
              + field("Description", "<input name=description>"))
    note = f'<p class=mute style="margin:0">It starts with a <code>{k["manifest"]}</code>; add more files after.</p>'
    inner = box(kind.capitalize(), note + "<br>" + form(f"/{k['plural']}", fields, "Create"), k["icon"])
    return bpage(kind, f"new {kind}", band + f'<div class=cols><div>{inner}</div></div>', name, f"/{k['plural']}/new")


IMPORT_TREE_SCRIPT = """<script>
(() => {
  const root = document.querySelector('[data-skill-import]');
  if (!root) return;
  const syncNode = node => {
    const boxes = [...node.querySelectorAll(':scope > .imp-kids input[data-file], :scope > .imp-kids .imp-node > .imp-row input[data-dir]')];
    const dirBox = node.querySelector(':scope > .imp-row input[data-dir]');
    if (!dirBox || !boxes.length) return;
    const files = [...node.querySelectorAll('input[data-file]')];
    const checked = files.filter(f => f.checked).length;
    dirBox.checked = checked === files.length && files.length > 0;
    dirBox.indeterminate = checked > 0 && checked < files.length;
  };
  const syncGroup = group => {
    [...group.querySelectorAll('.imp-node[data-isdir]')].reverse().forEach(syncNode);
    const master = group.querySelector('input[data-group]');
    const files = [...group.querySelectorAll('input[data-file]')];
    const checked = files.filter(f => f.checked).length;
    if (master) {
      master.checked = checked === files.length && files.length > 0;
      master.indeterminate = checked > 0 && checked < files.length;
    }
    const badge = group.querySelector('[data-count]');
    if (badge) badge.textContent = checked + '/' + files.length + ' files';
  };
  const syncSummary = () => {
    let groups = 0, files = 0;
    root.querySelectorAll('.imp-group').forEach(g => {
      syncGroup(g);
      const picked = g.querySelectorAll('input[data-file]:checked').length;
      if (picked > 0) { groups += 1; files += picked; }
    });
    const btn = root.querySelector('[data-submit]');
    if (btn) btn.textContent = files ? `Import selected (${groups} ${groups === 1 ? 'skill' : 'skills'} · ${files} files)` : 'Import selected';
  };
  root.addEventListener('change', ev => {
    const t = ev.target;
    if (t.matches('input[data-group]')) {
      t.closest('.imp-group').querySelectorAll('input[data-file]').forEach(f => { f.checked = t.checked; });
      syncSummary();
    } else if (t.matches('input[data-dir]')) {
      t.closest('.imp-node').querySelectorAll('input[data-file]').forEach(f => { f.checked = t.checked; });
      syncSummary();
    } else if (t.matches('input[data-file]')) {
      syncSummary();
    }
  });
  root.addEventListener('click', ev => {
    const tog = ev.target.closest('.imp-tog');
    if (tog) {
      ev.preventDefault();
      const target = tog.closest('.imp-node') || tog.closest('.imp-group');
      const collapsed = target.classList.toggle('collapsed');
      tog.textContent = collapsed ? '▸' : '▾';
      return;
    }
    const act = ev.target.closest('[data-act]');
    if (!act) return;
    ev.preventDefault();
    const kind = act.dataset.act;
    if (kind === 'all' || kind === 'none') {
      const scope = root.querySelectorAll(kind === 'all' ? '.imp-group[data-discovered] input[data-file]' : 'input[data-file]');
      const targets = scope.length ? scope : root.querySelectorAll('input[data-file]');
      targets.forEach(f => { f.checked = kind === 'all'; });
      syncSummary();
    } else if (kind === 'expand' || kind === 'collapse') {
      const col = kind === 'collapse';
      root.querySelectorAll('.imp-group, .imp-node[data-isdir]').forEach(el => {
        el.classList.toggle('collapsed', col);
        const b = el.querySelector(':scope > .bh .imp-tog, :scope > .imp-row .imp-tog');
        if (b) b.textContent = col ? '▸' : '▾';
      });
    }
  });
  const filter = root.querySelector('[data-filter]');
  if (filter) {
    filter.addEventListener('input', () => {
      const q = filter.value.trim().toLowerCase();
      root.querySelectorAll('.imp-node').forEach(node => {
        if (!q) { node.classList.remove('imp-hide'); return; }
        const hay = (node.dataset.path || '').toLowerCase();
        const match = hay.includes(q) || [...node.querySelectorAll('.imp-node')].some(c => (c.dataset.path || '').toLowerCase().includes(q));
        node.classList.toggle('imp-hide', !match);
        if (match && node.dataset.isdir) node.classList.remove('collapsed');
      });
    });
  }
  syncSummary();
})();
</script>"""


def render_import_tree(node, input_name, checked=True, depth=0, open_depth=1):
    chunks = []
    for dname in sorted(node["dirs"], key=str.lower):
        sub = node["dirs"][dname]
        collapsed = depth >= open_depth
        arrow = "▸" if collapsed else "▾"
        indent = f"calc(var(--s4) + {depth * 18}px)"
        kids = render_import_tree(sub, input_name, checked, depth + 1, open_depth)
        chunks.append(
            f'<div class="imp-node{" collapsed" if collapsed else ""}" data-isdir=1 data-path="{e(sub["path"])}">'
            f'<div class=imp-row style="padding-left:{indent}">'
            f'<button type=button class=imp-tog aria-label="Toggle folder">{arrow}</button>'
            f'<input type=checkbox data-dir{" checked" if checked else ""}>'
            f'<span class=ic>{FOLDER_ICON}</span>'
            f'<span class=lbl><b>{e(dname)}/</b></span></div>'
            f'<div class=imp-kids>{kids}</div></div>')
    for f in sorted(node["files"], key=lambda x: x["path"].lower()):
        fname = f["path"].rsplit("/", 1)[-1]
        indent = f"calc(var(--s4) + {depth * 18 + 20}px)"
        chunks.append(
            f'<div class=imp-node data-path="{e(f["path"])}">'
            f'<label class=imp-row style="padding-left:{indent}">'
            f'<input type=checkbox data-file name="{e(input_name)}" value="{e(f["path"])}"{" checked" if checked else ""}>'
            f'<span class=ic>{file_icon(f["path"])}</span>'
            f'<span class=lbl>{e(fname)}</span>'
            f'<span class=aside>{size_text(f["size"])}</span></label></div>')
    return "".join(chunks)


def skill_import_page(name, query):
    token = (query.get("token") or [""])[0].strip()
    band = site_ui.band("Import skills", "download", crumbs=[("/skills", "skills")])
    if not token:
        fields = (field("Git repository URL",
                        '<input name=url required autofocus placeholder="https://github.com/owner/repo or owner/repo">')
                  + '<div class=two>'
                  + field("Branch, tag, or commit (optional)", '<input name=ref placeholder="default branch">')
                  + field("Subpath (optional)", '<input name=subpath placeholder="e.g. skills/diagram-design">')
                  + '</div>')
        note = ('<p class=mute style="margin:0">Checks <code>skills/</code> first (plus <code>.agents/skills</code> '
                'and root <code>SKILL.md</code>), then lets you pick all or specific folders, subfolders, and files.</p>')
        inner = box("From a git repository", note + "<br>" + form("/skills/import/inspect", fields, "Inspect repository"), "download")
        return bpage("skill", "import skills", band + f'<div class=cols><div>{inner}</div></div>', name, "/skills/import")

    _, base_dir, meta = staged_import(token)
    fallback = sanitize_skill_name(os.path.basename(meta["subpath"])) if meta.get("subpath") else meta["repo_name"]
    discovered = discover_staged_skills(base_dir, fallback)
    repo_files = collect_dir_files(base_dir)
    if not repo_files:
        raise ValueError("no files found in that repository")

    meta_bits = [e(meta["url"])]
    if meta.get("ref"):
        meta_bits.append(f'ref <code>{e(meta["ref"])}</code>')
    if meta.get("commit"):
        meta_bits.append(f'<code>{e(meta["commit"])}</code>')
    if meta.get("subpath"):
        meta_bits.append(f'path <code>{e(meta["subpath"])}</code>')
    summary_line = (f'<p class=mute style="margin:0 0 var(--s3)">{" · ".join(meta_bits)} · '
                    f'{len(discovered)} discovered skill{"s" if len(discovered) != 1 else ""}</p>')

    bar = (f'<div class=tb><input type=search data-filter placeholder="Filter folders and files…" style="flex:1 1 220px">'
           f'<button type=button class=ghost data-act=all>Select all</button>'
           f'<button type=button class=ghost data-act=none>None</button>'
           f'<button type=button class=ghost data-act=expand>Expand</button>'
           f'<button type=button class=ghost data-act=collapse>Collapse</button>'
           f'<button data-submit>{site_ui.icon("download")}Import selected</button></div>')

    groups = []
    if discovered:
        single = len(discovered) == 1
        for sk in discovered:
            tree = build_file_tree(sk["files"])
            total_bytes = sum(f["size"] for f in sk["files"])
            exists_chip = '<span class=chip>updates existing</span>' if sk["exists"] else ""
            rel_chip = f'<span class=chip>{e(sk["rel_dir"])}/</span>' if sk["rel_dir"] else '<span class=chip>root</span>'
            desc_row = f'<div class="bb mute" style="padding-top:8px;padding-bottom:8px;font-size:var(--site-font-small)">{e(sk["description"])}</div>' if sk["description"] else ""
            head = (f'<div class="bh imp-head">'
                    f'<button type=button class=imp-tog aria-label="Toggle skill">{"▾" if single else "▸"}</button>'
                    f'<input type=checkbox data-group checked>'
                    f'<input type=hidden name=skill_id value="{e(sk["id"])}">'
                    f'<input class=imp-name name="name_{e(sk["id"])}" value="{e(sk["name"])}" required pattern="[A-Za-z0-9._-]+">'
                    f'{rel_chip}{exists_chip}'
                    f'<span class=end><span data-count>{len(sk["files"])}/{len(sk["files"])} files</span> · {size_text(total_bytes)}</span></div>')
            tree_html = render_import_tree(tree, f"pick_{sk['id']}", checked=True, depth=0, open_depth=0)
            groups.append(f'<div class="box imp-group{"" if single else " collapsed"}" data-discovered=1>{head}{desc_row}<div class=imp-tree>{tree_html}</div></div>')
    else:
        custom_tree = build_file_tree(repo_files)
        custom_head = (f'<div class="bh imp-head">'
                       f'<button type=button class=imp-tog aria-label="Toggle repository tree">▾</button>'
                       f'<input type=checkbox data-group>'
                       f'<b>Repository files</b>'
                       f'<input class=imp-name name=custom_name placeholder="skill name (optional)" pattern="[A-Za-z0-9._-]*">'
                       f'<span class=end><span data-count>0/{len(repo_files)} files</span></span></div>')
        custom_body = render_import_tree(custom_tree, "custom_pick", checked=False, depth=0, open_depth=1)
        groups.append(f'<div class="box imp-group">{custom_head}<div class=imp-tree>{custom_body}</div></div>')

    body = (band + summary_line
            + f'<form method=post action="/skills/import" data-skill-import>'
            + f'<input type=hidden name=token value="{e(token)}">'
            + bar + "".join(groups) + '</form>' + IMPORT_TREE_SCRIPT)
    return bpage("skill", "import skills", body, name, "/skills/import")


def bundle_band(kind, b, view, files):
    k = KINDS[kind]
    if kind in ("doc", "rule") and b["name"] != GLOBAL_RULES:
        p = project(b["name"])
        if p:
            return project_band(p, summary(p), KINDS[kind]["plural"])
    base = burl(kind, b["name"])
    tabs = [(base, "Files", k["icon"], len(files), None, view == "files"),
            (base + "?v=settings", "Settings", "settings", None, None, view == "settings")]
    if kind == "agent":
        tabs = [(base, "Profile", "user", None, None, view in ("profile", "edit")),
                (base + "?v=files", "Files", "box", len(files), None, view == "files"),
                (base + "?v=settings", "Settings", "settings", None, None, view == "settings")]
    head = (f'<div class=head><div class=title>{site_ui.icon(k["icon"])}<a href="/{k["plural"]}">{k["plural"]}</a> <span class=sep>/</span> '
            f'<a href="{base}">{e(b["name"])}</a></div><div class=summary>'
            f'<span class=chip>{size_text(sum(f["size"] for f in files))}</span>'
            f'{btn(base + ".tar.gz", "Download", "download", small=True)}</div></div>')
    return f'<div class=band>{head}{site_ui.tabs(tabs)}</div>'


def file_icon(path):
    return MD_ICON if os.path.splitext(path)[1].lower() in MARKDOWN_EXT else FILE_ICON


def tree_rows(kind, name, files):
    rows, seen = [], set()
    for f in files:
        parts = f["path"].split("/")
        for depth in range(1, len(parts)):
            folder = "/".join(parts[:depth])
            if folder not in seen:
                seen.add(folder)
                remove = (f'<form method=post action="{burl(kind, name, "/f/" + quote(folder))}"><button class="ghost small" name=delete value=1 '
                          f'onclick="return confirm({e(json.dumps(f"Delete {folder}/ and everything in it?"))})">Delete</button></form>')
                rows.append(f'<div class="it dir" data-dir="{e(folder)}" style="padding-left:calc(var(--s4) + {(depth - 1) * 18}px)">'
                            f'<span class=ic>{FOLDER_ICON}</span><div class=main><span class=ttl>{e(parts[depth - 1])}/</span></div>'
                            f'<div class="aside reveal-hover">{remove}</div></div>')
        if parts[-1] == ".keep":
            continue
        indent = (len(parts) - 1) * 18
        aside = (f'<span class=hide-sm>{size_text(f["size"])} · {e(ago(f["updated"]))}</span>'
                 + (' <span class=chip>exec</span>' if f["mode"] & 0o111 else ""))
        edit = (f'<a class="btn sm reveal-hover" href="{burl(kind, name, "/f/" + quote(f["path"]) + "?edit=1")}">Edit</a>'
                if f["size"] < MAX_FILE else "")
        rows.append(f'<div class=it style="padding-left:calc(var(--s4) + {indent}px)"><span class=ic>{file_icon(f["path"])}</span><div class=main>'
                    f'<a class=ttl href="{burl(kind, name, "/f/" + quote(f["path"]))}">{e(parts[-1])}</a></div><div class=aside>{edit}{aside}</div></div>')
    return rows


def ensure_project_bundle(kind, bname):
    """A project's docs and rules start the first time they are looked at; the global rules too."""
    if bundle_row(kind, bname):
        return
    if kind == "rule" and bname == GLOBAL_RULES:
        create_bundle("rule", bname, GLOBAL_ABOUT)
    elif project(bname):
        about = project(bname)["description"] if kind == "doc" else f"How agents work in {bname}."
        create_bundle(kind, bname, about)


def ensure_docs(bname):
    ensure_project_bundle("doc", bname)


def bundle_page(kind, name, bname, query):
    k = KINDS[kind]
    if kind in ("doc", "rule"):
        ensure_project_bundle(kind, bname)
    b = bundle_row(kind, bname)
    if not b:
        return None
    files = bundle_files(kind, bname)
    base = burl(kind, bname)
    if (query.get("v") or [""])[0] == "settings" and kind != "doc":
        fields = (field("Name", f'<input name=rename value="{e(b["name"])}" required pattern="[A-Za-z0-9._-]+">')
                  + f'<p class=mute style="margin:0">The description comes from <code>{k["manifest"]}</code>.</p>')
        main = box("Settings", form(base, fields, delete=f'Delete the {kind} {bname} and all its files?'), "settings")
        return bpage(kind, f"settings · {bname}", bundle_band(kind, b, "settings", files) + f'<div class=cols><div>{main}</div></div>',
                     name, base + "?v=settings")
    add = (f'<form method=post action="{base}/new" class=joined><input name=path placeholder="New file — {e(k["hint"])} · end with / for a folder" '
           f'required autocomplete=off><button>{site_ui.icon("plus")}New</button></form>')
    upload = (f'<form method=post action="{base}/upload" enctype="multipart/form-data">'
              f'<label class=btn style="cursor:pointer">{site_ui.icon("download")}Upload'
              f'<input type=file name=files multiple data-auto hidden></label></form>')
    refresh = ""
    if kind == "skill" and any(f["path"] == ".work-origin.json" for f in files):
        refresh = f'<form method=post action="{base}/refresh"><button class=ghost>{site_ui.icon("download")}Refresh from git</button></form>'
    about = shared_note(kind, bname) or b["description"]
    head = f'<p class=mute style="margin:0 0 var(--s4)">{e(about)}</p>' if about and kind != "doc" else ""
    tree = (f'<div class="box tree dropzone" data-upload="{base}/upload">'
            f'<div class=bh>{FOLDER_ICON}<b>{len([f for f in files if not f["path"].endswith(".keep")])} files</b>'
            f'<span class=end>drop files here, or on a folder</span></div>{items(tree_rows(kind, bname, files), "no files yet")}</div>')
    readme = next((f for f in files if f["path"].lower() in ("readme.md", "skill.md")), None)
    shown = ""
    if readme:
        data = bundle_file(kind, bname, readme["path"])["data"].decode(errors="replace")
        edit_link = f'<a href="{burl(kind, bname, "/f/" + quote(readme["path"]) + "?edit=1")}">edit</a>'
        shown = (f'<div class=box style="margin-top:var(--s4)"><div class=bh>{MD_ICON}<b>{e(readme["path"])}</b>'
                 f'<span class=end>{edit_link}</span></div><div class="md bb">{render_md(data)}</div></div>')
    body = bundle_band(kind, b, "files", files) + head + f'<div class=tb>{add}{upload}{refresh}</div>' + tree + shown
    return bpage(kind, bname, body, name, base)


def bundle_file_page(kind, name, bname, path, query):
    b = bundle_row(kind, bname)
    f = bundle_file(kind, bname, path) if b else None
    if not f:
        return None
    files = bundle_files(kind, bname)
    base = burl(kind, bname)
    here = burl(kind, bname, "/f/" + quote(path))
    editing = bool(query.get("edit"))
    ext = os.path.splitext(path)[1].lower()
    text = f["data"].decode() if is_text(f["data"]) else None
    folders = path.split("/")[:-1]
    trail = f'<a href="{base}">{e(bname)}</a> / ' + "".join(f'{e(p)} / ' for p in folders)
    actions = (btn(here, "View", "search", small=True) if editing else
               (btn(here + "?edit=1", "Edit", "settings", small=True) if text is not None else "")) + \
        btn(here + "?raw=1", "Raw", "download", small=True) + btn(base, "All files", KINDS[kind]["icon"], small=True)
    title = (f'<div class=title-row><div class=crumbpath>{trail}<b>{e(path.split("/")[-1])}</b></div>'
             f'<span class=end>{actions}</span></div>')
    meta = (f'<div class=meta-row><span>{size_text(len(f["data"]))} · updated {e(ago(f["updated"]))}'
            f'{" · Ctrl+S saves" if editing else ""}</span></div>')
    if editing and text is not None:
        executable = " checked" if f["mode"] & 0o111 else ""
        path_input = f'<input name=rename value="{e(path)}" required>'
        common = (f'<div class=two>{field("Path — change it to rename or move", path_input)}'
                  f'<label>Executable<span style="display:flex;align-items:center;gap:8px;height:var(--h)">'
                  f'<input type=checkbox name=exec value=1{executable} style="width:auto"> run as a program</span></label></div>')
        area = f'<textarea class=editor name=content spellcheck={"true" if ext in MARKDOWN_EXT else "false"}>{e(text)}</textarea>'
        if ext in MARKDOWN_EXT:
            modes = ('<div class=modes><button type=button data-mode=write>Write</button><button type=button data-mode=split>Split</button>'
                     '<button type=button data-mode=preview>Preview</button><span class=spacer></span><span class=hint>markdown</span></div>')
            area = f'{modes}<div class=panes data-md>{area}<div class="preview md"></div></div>'
        body = box("", form(here, area + common, "Save", delete=f"Delete {path}?"))
    elif text is not None and ext in MARKDOWN_EXT:
        body = f'<div class=viewer><div class=md>{render_md(text)}</div></div>'
    elif text is not None:
        body = f'<div class=viewer>{render_code(path, text)}</div>'
    elif ext in IMAGE_TYPES:
        body = f'<div class=viewer><img class=picture src="{here}?raw=1" alt="{e(path)}"></div>'
    else:
        body = box("", f'<p style="margin-top:0">A binary file of {size_text(len(f["data"]))}: Raw downloads it; '
                       f'uploading a file of the same name replaces it.</p>'
                       + form(here, f'<input type=hidden name=rename value="{e(path)}">', "Keep", delete=f"Delete {path}?"))
    return bpage(kind, f"{path} · {bname}", bundle_band(kind, b, "files", files) + title + meta + body, name,
                 here + ("?edit=1" if editing else ""))


def rule_chip(r, action):
    kind = {"allow": "ok", "ask": "warn", "deny": "fail"}[action]
    return f'<span class="pill {kind}" style="font-family:var(--site-font-mono,monospace)">{e(r)}</span>'


def agent_page(name, aname, query):
    b = bundle_row("agent", aname)
    if not b:
        return None
    files = bundle_files("agent", aname)
    view = (query.get("v") or ["profile"])[0]
    base = burl("agent", aname)
    manifest = bundle_file("agent", aname, "AGENT.md")
    try:
        if not manifest:
            raise ValueError("this agent has no AGENT.md")
        p = agent_profile(manifest["data"].decode(errors="replace"), aname)
    except ValueError as error:
        body = bundle_band("agent", b, "profile", files) + box("AGENT.md", f'<div class=flash>{e(str(error))}</div>'
            f'<p><a href="{burl("agent", aname, "/f/AGENT.md?edit=1")}">Edit AGENT.md</a></p>', "user")
        return bpage("agent", aname, body, name, base)
    if view == "edit":
        skills = [s["name"] for s in bundles_all("skill")]
        picks = "".join(f'<label><input type=checkbox name=skills value="{e(s)}"{" checked" if s in p["skills"] else ""}><span>{e(s)}</span></label>'
                        for s in sorted(set(skills) | set(p["skills"])))
        rules = "".join(field(f"{a.capitalize()} — one rule per line", f'<textarea name={a} rows=7 spellcheck=false '
                              f'style="font-family:var(--site-font-mono,monospace)">{e(chr(10).join(p[a]))}</textarea>')
                        for a in ACTIONS)
        fields = (f'<input type=hidden name=name value="{e(aname)}">'
                  + field("Role — when to use this agent", f'<input name=description value="{e(p["description"])}" required>')
                  + field("Model", f'<input name=model value="{e(p["model"])}" placeholder="empty: the default model">')
                  + f'<div class=two>{rules}' + field("Anything not listed", f'<select name=default>{options([(a, a) for a in ACTIONS], p["default"], None)}</select>')
                  + "</div>"
                  + f'<p class=mute style="margin:0">Rules: {", ".join(f"<code>{e(v)}</code>" for v in VOCABULARY)}. Deny wins over ask, ask over allow.</p>'
                  + f'<div class=group>Skills it loads<div class=picks>{picks or "<span class=mute>no skills yet</span>"}</div></div>'
                  + field("Prompt — markdown", md_editor("prompt", p["prompt"], "Who it is, how it works, what it never does…")))
        body = bundle_band("agent", b, "edit", files) + box("Profile", form(base + "/profile", fields, "Save profile"), "user")
        return bpage("agent", f"edit · {aname}", body, name, base + "?v=edit")
    columns = "".join(f'<div><div class=mute style="margin-bottom:6px">{a}</div><div class=chips>'
                      f'{"".join(rule_chip(r, a) for r in p[a]) or "<span class=mute>—</span>"}</div></div>' for a in ACTIONS)
    tools = (f'<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s4)">{columns}</div>'
             f'<p class=mute style="margin:var(--s4) 0 0">Anything not listed: {rule_chip(p["default"], p["default"])}</p>')
    have = {s["name"] for s in bundles_all("skill")}
    skills = "".join(f'<a class=chip href="/skills/{quote(s)}">{e(s)}</a>' if s in have else
                     f'<span class=chip title="not on the server" style="color:var(--bad)">{e(s)} ?</span>' for s in p["skills"])
    side = (box("Model", f'<span>{e(p["model"]) if p["model"] else "<span class=mute>the default</span>"}</span>', "user")
            + box("Skills", f"<div class=chips>{skills or '<span class=mute>none</span>'}</div>", "book"))
    main = (box("Tools", tools, "check") + '<div style="height:var(--s3)"></div>'
            + box("Prompt", f'<div class=md>{render_md(p["prompt"]) if p["prompt"] else "<span class=mute>no prompt</span>"}</div>', "news"))
    head = (f'<div class=title-row><h2>{e(aname)}</h2><span class=end>{btn(base + "?v=edit", "Edit profile", "settings")}'
            f'{btn(burl("agent", aname, "/f/AGENT.md?edit=1"), "AGENT.md", "news")}</span></div>'
            f'<div class=meta-row><span>{e(p["description"])}</span></div>')
    body = bundle_band("agent", b, "profile", files) + head + f'<div class=cols><div>{main}</div><div class=side>{side}</div></div>'
    return bpage("agent", aname, body, name, base)


def parse_upload(headers, body):
    """The files of a multipart form, as (name, filename, bytes), and its plain fields."""
    message = email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(
        b"Content-Type: " + headers.get("Content-Type", "").encode() + b"\r\n\r\n" + body)
    files, fields = [], {}
    for part in message.iter_parts():
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        if filename:
            files.append((part.get_param("name", header="content-disposition"), filename, payload))
        else:
            fields[part.get_param("name", header="content-disposition")] = payload.decode(errors="replace")
    return files, fields


# --- Requests. ------------------------------------------------------------------------

def segments(path):
    return [unquote(p) for p in urlparse(path).path.split("/") if p]


def docs_parts(parts):
    """/p/NAME/docs/... is the docs bundle of that project, served like /docs/NAME/...; rules alike."""
    if len(parts) >= 3 and parts[0] == "p" and parts[2] in ("docs", "docs.tar.gz", "rules", "rules.tar.gz"):
        plural = parts[2].removesuffix(".tar.gz")
        return [plural, parts[1] + (".tar.gz" if parts[2].endswith(".tar.gz") else "")] + parts[3:]
    return parts


class Handler(BaseHTTPRequestHandler):
    server_version = "work"

    def reply(self, code, body, kind="text/html; charset=utf-8", headers=()):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def json(self, code, value):
        self.reply(code, json.dumps(value, indent=1), "application/json")

    def go(self, where):
        self.reply(303, "", headers=[("Location", where if where.startswith("/") and not where.startswith("//") else "/")])

    def raw_body(self):
        size = int(self.headers.get("Content-Length") or 0)
        if size > 64 << 20:
            raise ValueError("a request is at most 64 MB")
        return self.rfile.read(size)

    def body(self):
        return self.raw_body().decode(errors="replace")

    def handle_any(self):
        try:
            if self.path.startswith("/api/"):
                return self.api()
            if self.command in ("GET", "HEAD"):
                return self.get()
            if self.command == "POST":
                return self.post()
            self.reply(405, "method not allowed", "text/plain")
        except Exception as error:
            traceback.print_exception(error)
            self.reply(500, page("error", '<div class=empty>Something went wrong drawing this page.</div>', None, "/"))

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = handle_any

    def get(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        name = self.headers.get("X-Forwarded-Preferred-Username")
        parts = docs_parts(segments(self.path))
        out = None
        if not parts:
            out = projects_page(name, query)
        elif parts == ["new"]:
            out = new_project_page(name)
        elif parts == ["import"]:
            out = import_page(name)
        elif parts == ["tasks"]:
            out = all_tasks_page(name, query)
        elif parts == ["search"]:
            out = search_page(name, query)
        elif parts == ["settings"]:
            out = settings_page(name)
        elif parts[0] in BY_PLURAL:
            kind = BY_PLURAL[parts[0]]
            if kind == "rule" and parts[1:] == ["new"]:
                return self.go(burl("rule", GLOBAL_RULES))
            if kind == "doc" and (len(parts) == 1 or parts[1:] == ["new"]):
                return self.go("/")
            if len(parts) == 1:
                out = bundles_page(kind, name, query)
            elif parts[1:] == ["new"]:
                out = new_bundle_page(kind, name)
            elif kind == "skill" and parts[1:] == ["import"]:
                try:
                    out = skill_import_page(name, query)
                except (ValueError, LookupError) as error:
                    return self.reply(400, bpage("skill", "import skills",
                                                 f'<div class=flash>{e(str(error))}</div><p><a href="/skills/import">Try another repository</a></p>',
                                                 name, "/skills/import"))
            elif len(parts) == 2 and parts[1].endswith(".tar.gz"):
                bname = parts[1][:-len(".tar.gz")]
                if not bundle_row(kind, bname):
                    return self.reply(404, f"no such {kind}", "text/plain")
                return self.reply(200, bundle_archive(kind, bname), "application/gzip",
                                  [("Content-Disposition", f'attachment; filename="{bname}.tar.gz"')])
            elif len(parts) == 2 and kind == "agent" and (query.get("v") or [""])[0] not in ("files", "settings"):
                out = agent_page(name, parts[1], query)
            elif len(parts) == 2:
                out = bundle_page(kind, name, parts[1], query)
            elif len(parts) >= 4 and parts[2] == "f":
                path = "/".join(parts[3:])
                if query.get("raw"):
                    f = bundle_file(kind, parts[1], path)
                    if not f:
                        return self.reply(404, "no such file", "text/plain")
                    ext = os.path.splitext(path)[1].lower()
                    mime = IMAGE_TYPES.get(ext) or ("text/plain; charset=utf-8" if is_text(f["data"]) else "application/octet-stream")
                    # Served as what it is, but never able to run anything as this site.
                    return self.reply(200, f["data"], mime, [("Content-Disposition", f'inline; filename="{path.split("/")[-1]}"'),
                                                             ("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'")])
                out = bundle_file_page(kind, name, parts[1], path, query)
        elif parts == ["favicon.svg"]:
            return self.reply(200, site_ui.logo(), "image/svg+xml")
        elif parts == ["healthz"]:
            return self.reply(200, "ok", "text/plain")
        elif parts[0] == "p" and len(parts) >= 2:
            rest = parts[2:]
            if not rest:
                out = project_page(name, parts[1], query)
            elif rest == ["plans"]:
                out = plans_page(name, parts[1], query)
            elif len(rest) == 2 and rest[0] == "t" and rest[1].isdigit():
                out = task_page(name, parts[1], rest[1])
            elif len(rest) == 2 and rest[0] == "plans" and rest[1].isdigit():
                out = plan_page(name, parts[1], rest[1], query)
        if out is None:
            return self.reply(404, page("not found", '<div class=empty>Nothing here.</div>', name, url.path))
        self.reply(200, out)

    def post(self):
        # Forms come only from this site's own pages.
        origin = self.headers.get("Origin")
        if origin and urlsplit(origin).hostname not in (DOMAIN, "127.0.0.1", "localhost"):
            return self.reply(403, "cross-site form refused", "text/plain")
        name = self.headers.get("X-Forwarded-Preferred-Username")
        parts = docs_parts(segments(self.path))
        body = self.raw_body()
        if parts == ["webhook", "vault"]:
            if WEBHOOK_SECRET:
                sig = self.headers.get("X-Gitea-Signature", "")
                want = hmac.new(WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()
                if not hmac.compare_digest(sig, want):
                    return self.reply(403, "invalid signature", "text/plain")
            pulled = vault_pull()
            return self.json(200, {"pulled": pulled})
        if parts == ["render"]:
            text = (parse_qs(body.decode(errors="replace")).get("text") or [""])[0]
            return self.reply(200, render_md(text))
        try:
            if len(parts) == 3 and parts[0] in BY_PLURAL and parts[2] == "upload":
                kind = BY_PLURAL[parts[0]]
                files, fields = parse_upload(self.headers, body)
                folder = fields.get("dir", "").strip().strip("/")
                for _, filename, data in files:
                    save_bundle_file(kind, parts[1], f"{folder}/{filename}" if folder else filename, data)
                return self.go(burl(kind, parts[1]))
        except (ValueError, LookupError) as error:
            return self.reply(400, page("error", f'<div class=flash>{e(str(error))}</div>', name, "/"))
        raw = parse_qs(body.decode(errors="replace"), keep_blank_values=True)
        form_data = {k: v[-1] for k, v in raw.items()}
        back = form_data.pop("back", "")
        f = form_data
        try:
            kind = BY_PLURAL.get(parts[0]) if parts else None
            if kind == "skill" and parts[1:] == ["import", "inspect"]:
                token = stage_skill_repo(f.get("url", ""), f.get("ref", ""), f.get("subpath", ""))
                return self.go(f"/skills/import?token={quote(token)}")
            if kind == "skill" and parts[1:] == ["import"]:
                imported = import_staged_skills(f.get("token", ""), raw)
                if len(imported) == 1:
                    return self.go(burl("skill", imported[0]))
                return self.go("/skills")
            if kind == "skill" and len(parts) == 3 and parts[2] == "refresh":
                refresh_skill_from_origin(parts[1])
                return self.go(burl("skill", parts[1]))
            if kind == "agent" and len(parts) == 3 and parts[2] == "profile":
                need_bundle("agent", parts[1])
                fields = {**f, "name": parts[1], "skills": raw.get("skills", [])}
                text = compose_agent(fields)
                agent_profile(text, parts[1])
                save_bundle_file("agent", parts[1], "AGENT.md", text.encode())
                return self.go(burl("agent", parts[1]))
            if kind in ("doc", "rule") and len(parts) <= 2:
                raise ValueError("docs and rules come and go with their project")
            if kind and len(parts) == 1:
                return self.go(burl(kind, create_bundle(kind, f.get("name", "").strip(), f.get("description", "").strip())["name"]))
            if kind and len(parts) == 2:
                if f.get("delete"):
                    delete_bundle(kind, parts[1])
                    return self.go(f"/{parts[0]}")
                new = f.get("rename", "").strip()
                rename_bundle(kind, parts[1], new)
                return self.go(burl(kind, new, "?v=settings"))
            if kind and len(parts) == 3 and parts[2] == "new":
                if kind in ("doc", "rule"):
                    ensure_project_bundle(kind, parts[1])
                wanted = f.get("path", "").strip()
                # "notes/" is a folder: it is kept by a .keep file until something else is in it.
                path = clean_path(wanted + ".keep" if wanted.endswith("/") else wanted)
                if bundle_file(kind, parts[1], path):
                    raise ValueError(f"{path} already exists")
                save_bundle_file(kind, parts[1], path, b"")
                if wanted.endswith("/"):
                    return self.go(burl(kind, parts[1]))
                return self.go(burl(kind, parts[1], "/f/" + quote(path) + "?edit=1"))
            if kind in ("doc", "rule") and len(parts) >= 4:
                ensure_project_bundle(kind, parts[1])
            if kind and len(parts) >= 4 and parts[2] == "f":
                path = "/".join(parts[3:])
                old = bundle_file(kind, parts[1], path)
                if f.get("delete"):
                    delete_bundle_file(kind, parts[1], path)
                    return self.go(burl(kind, parts[1]))
                if not old:
                    raise LookupError("no such file")
                data = f["content"].replace("\r\n", "\n").encode() if "content" in f else old["data"]
                mode = (old["mode"] | 0o111) if f.get("exec") else (old["mode"] & ~0o111)
                target = save_bundle_file(kind, parts[1], path, data, mode, f.get("rename", "").strip() or None)
                return self.go(burl(kind, parts[1], "/f/" + quote(target)))
            if parts == ["projects"]:
                remote = f.pop("remote", "").strip()
                if remote:
                    f["remotes"] = [{"name": "origin", "url": remote}]
                return self.go(purl(save_project(f)["name"]))
            if parts == ["import"]:
                import_from_gitea(raw.get("repo", []))
                return self.go("/")
            if parts == ["tasks"]:
                pname = f.pop("project", "")
                save_task(pname, quick_text(f.pop("quick", ""), {k: v for k, v in f.items() if v}))
                return self.go(back or "/tasks")
            if parts == ["settings"]:
                if f.get("gitea"):
                    set_setting("gitea_token", f.get("gitea_token", "").strip())
                    with CACHE.lock:
                        CACHE.items.clear()
                    return self.go("/settings")
                if f.get("revoke"):
                    revoke_token(int(f["revoke"]))
                    return self.go("/settings")
                days = f.get("days", "0")
                return self.reply(200, settings_page(name, make_token(f.get("token", ""), f.get("scope", "full"), int(days) if days.isdigit() else 0)))
            if parts[:1] == ["p"] and len(parts) >= 2:
                pname, rest = parts[1], parts[2:]
                base = purl(pname)
                if not rest:
                    if f.get("delete"):
                        delete_project(pname)
                        return self.go("/")
                    remotes = [line.split(None, 1) for line in f.pop("remotes", "").splitlines() if line.strip()]
                    f["remotes"] = [{"name": r[0], "url": r[1]} if len(r) == 2 else {"name": "origin", "url": r[0]} for r in remotes]
                    f["tags"] = [t.strip() for t in f.get("tags", "").split(",") if t.strip()]
                    if f.pop("agents_form", ""):
                        f["agents"] = raw.get("agents", [])
                    save_project({**f, "name": pname})
                    return self.go(base + "?v=edit")
                if rest == ["repo"]:
                    create_repo(pname, f.get("owner", "").strip(), bool(f.get("private")))
                    return self.go(base + "?v=git")
                if rest == ["import-issues"]:
                    import_issues(pname)
                    return self.go(base)
                if rest == ["tasks"]:
                    save_task(pname, quick_text(f.pop("quick", ""), {k: v for k, v in f.items() if v}))
                    return self.go(back or base)
                if len(rest) == 2 and rest[0] == "t":
                    if f.get("delete"):
                        delete_task(pname, rest[1])
                        return self.go(base)
                    if "priority" in f:
                        f["priority"] = int(f["priority"])
                    save_task(pname, f, rest[1])
                    return self.go(back or f"{base}/t/{rest[1]}")
                if rest == ["plans"]:
                    return self.go(f"{base}/plans/{save_plan(pname, f)['number']}")
                if len(rest) == 2 and rest[0] == "plans":
                    if f.get("delete"):
                        delete_plan(pname, rest[1])
                        return self.go(base + "/plans")
                    save_plan(pname, f, rest[1])
                    return self.go(f"{base}/plans/{rest[1]}")
        except (ValueError, LookupError) as error:
            return self.reply(400, page("error", f'<div class=flash>{e(str(error).strip("'"))}</div>'
                                        f'<p><a href="javascript:history.back()">back</a></p>', name, "/"))
        self.reply(404, "not found", "text/plain")

    # The CLI's JSON interface, with a token from the settings page.
    def api(self):
        auth = self.headers.get("Authorization", "")
        scope = check_token(auth[7:].strip(), self.headers.get("X-Work-Machine", "")) if auth.startswith("Bearer ") else None
        if not scope:
            return self.json(401, {"error": "a token from the settings page is needed (this one is unknown or expired)"})
        if scope == "read" and self.command != "GET":
            return self.json(403, {"error": "this token can only read"})
        query = {k: v[-1] for k, v in parse_qs(urlparse(self.path).query).items()}
        try:
            data = json.loads(self.body() or "{}") if self.command in ("POST", "PATCH", "PUT") else {}
            if not isinstance(data, dict):
                raise ValueError("send a JSON object")
            return self.json(*api_route(self.command, segments(self.path)[1:], query, data))
        except LookupError as error:
            return self.json(404, {"error": str(error).strip("'\"")})
        except (ValueError, TypeError) as error:
            return self.json(400, {"error": str(error)})

    def log_message(self, *args):
        pass


def api_route(method, parts, query, data):
    """/tasks, /templates[/<name>], /skills[/<name>], /projects[/<name>[/tasks[/<n>] | /plans[/<n>]]]"""
    if parts == ["tasks"] and method == "GET":
        return 200, tasks(state=query.get("state"))
    kind = BY_PLURAL.get(parts[0]) if parts else None
    if parts == ["search"] and method == "GET":
        return 200, search(query.get("q", ""))
    if kind == "rule" and len(parts) == 3 and parts[2] == "render" and method == "GET":
        return 200, rules_render(parts[1])
    if kind in ("doc", "rule") and len(parts) == 2:
        ensure_project_bundle(kind, parts[1])
    if kind == "agent" and len(parts) == 3 and parts[2] == "render" and method == "GET":
        return 200, agent_render(parts[1])
    if kind and len(parts) == 1 and method == "GET":
        return 200, [{k: v for k, v in bundle_view(kind, b["name"]).items() if k != "files"} | {"files": b["files"]}
                     for b in bundles_all(kind)]
    if kind and len(parts) == 2:
        if method == "GET":
            return 200, bundle_view(kind, parts[1], with_data=not query.get("meta"))
        if method == "PUT":
            files = data.get("files")
            if not isinstance(files, list):
                raise ValueError(f"send the {kind}'s files as a list")
            return 200, {k: v for k, v in replace_bundle(kind, parts[1], files).items() if k != "files"}
        if method == "DELETE":
            need_bundle(kind, parts[1])
            delete_bundle(kind, parts[1])
            return 200, {"deleted": parts[1]}
    if parts == ["projects"]:
        if method == "GET":
            items = projects()
            if query.get("summary"):
                info, open_by = summaries(items), open_counts()
                items = [{**p, **info[p["name"]], **open_by.get(p["name"], {"todo": 0, "doing": 0})} for p in items]
            return 200, items
        if method == "POST":
            return 200, save_project(data)
    if parts == ["import"]:
        have = {p["gitea"] for p in projects() if p["gitea"]}
        repos = [r for r in CACHE.get(("gitea", "all"), gitea_repos) if r["full_name"] not in have]
        if method == "GET":
            return 200, [{"repo": r["full_name"], "description": r.get("description") or ""} for r in repos]
        if method == "POST":
            wanted = data.get("repos")
            if not isinstance(wanted, list):
                raise ValueError("send the repositories to import as a list")
            before = {p["name"] for p in projects()}
            import_from_gitea([str(r) for r in wanted])
            return 200, {"imported": sorted({p["name"] for p in projects()} - before)}
    if len(parts) < 2 or parts[0] != "projects":
        raise LookupError("no such route")
    pname, rest = parts[1], parts[2:]
    if not rest:
        if method in ("PATCH", "PUT"):
            return 200, save_project({**data, "name": pname})
        p = need_project(pname)
        if method == "GET":
            return 200, {**p, **summary(p), "tasks": tasks(pname), "plans": plans(pname)}
        if method == "DELETE":
            delete_project(pname)
            return 200, {"deleted": pname}
    need_project(pname)
    if rest == ["repo"] and method == "POST":
        return 201, create_repo(pname, str(data.get("owner", "")).strip(), bool(data.get("private", True)))
    if rest == ["import-issues"] and method == "POST":
        return 200, {"imported": [t["number"] for t in import_issues(pname)]}
    if rest == ["tasks"]:
        if method == "GET":
            return 200, tasks(pname, plan=query.get("plan"), state=query.get("state"))
        if method == "POST":
            return 201, save_task(pname, quick_text(data.pop("quick"), data) if "quick" in data else data)
    if len(rest) == 2 and rest[0] == "tasks" and rest[1].isdigit():
        if method == "GET":
            t = task(pname, rest[1])
            if not t:
                raise LookupError("no such task")
            return 200, t
        if method in ("PATCH", "PUT"):
            return 200, save_task(pname, data, rest[1])
        if method == "DELETE":
            delete_task(pname, rest[1])
            return 200, {"deleted": int(rest[1])}
    if rest == ["plans"]:
        if method == "GET":
            return 200, plans(pname)
        if method == "POST":
            return 201, save_plan(pname, data)
    if len(rest) == 2 and rest[0] == "plans" and rest[1].isdigit():
        if method == "GET":
            l = plan(pname, rest[1])
            if not l:
                raise LookupError("no such plan")
            return 200, {**l, "tasks": tasks(pname, plan=rest[1])}
        if method in ("PATCH", "PUT"):
            return 200, save_plan(pname, data, rest[1])
        if method == "DELETE":
            delete_plan(pname, rest[1])
            return 200, {"deleted": int(rest[1])}
    raise LookupError("no such route")


def folder_files(folder):
    """A folder's files as the API carries them; .git and links are not part of it."""
    out = []
    for root, dirs, names in os.walk(folder):
        dirs[:] = [d for d in dirs if d != ".git"]
        for name in names:
            full = os.path.join(root, name)
            if os.path.islink(full):
                continue
            with open(full, "rb") as handle:
                data = handle.read()
            out.append({"path": os.path.relpath(full, folder), "mode": 0o755 if os.access(full, os.X_OK) else 0o644,
                        "data": base64.b64encode(data).decode()})
    return out


def seed(kind, source):
    """Import each folder under source once: a name seeded before is never brought back, so what is
    edited or deleted on the page stays that way."""
    if not source or not os.path.isdir(source):
        return []
    done = set(json.loads(setting(f"seeded_{kind}") or "[]"))
    made = []
    for name in sorted(os.listdir(source)):
        folder = os.path.join(source, name)
        if name.startswith(".") or not os.path.isdir(folder) or name in done:
            continue
        if kind == "skill" and not os.path.isfile(os.path.join(folder, "SKILL.md")):
            continue
        if not bundle_row(kind, name):
            replace_bundle(kind, name, folder_files(folder))
            made.append(name)
        done.add(name)
    set_setting(f"seeded_{kind}", json.dumps(sorted(done)))
    return made


def start_vault_poller(interval=60):
    def loop():
        while True:
            time.sleep(interval)
            try:
                vault_pull()
            except Exception:
                pass
    threading.Thread(target=loop, daemon=True).start()


if __name__ == "__main__":
    if sys.argv[1:2] == ["export-vault"] and len(sys.argv) >= 4:
        ok = migrate_sqlite_to_vault(sys.argv[2], sys.argv[3])
        print("exported" if ok else "nothing to export")
        sys.exit(0)
    initialize()
    if sys.argv[1:2] == ["seed"]:
        # work.py seed KIND DIR [KIND DIR ...]
        pairs = sys.argv[2:]
        for kind, source in zip(pairs[0::2], pairs[1::2]):
            made = seed(kind, source)
            print(f"{kind}: {len(made)} imported" + (f" ({', '.join(made)})" if made else ""))
        sys.exit(0)
    if _vault_has_remote():
        start_vault_poller()
    host, port = LISTEN.rsplit(":", 1)
    ThreadingHTTPServer((host, int(port)), Handler).serve_forever()

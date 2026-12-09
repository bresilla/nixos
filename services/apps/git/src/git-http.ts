import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Identity } from "../../../lib";
import { safeDecodeSegment } from "../../../lib";
import type { LiveGitBackend } from "./live-backend";
import { isValidNamespacePath, isValidSegment, rootOwnerOf, splitNamespace, type GitRepo, type GitSnapshot } from "./types";

export interface GitHttpRoute {
  owner: string;
  repoName: string;
  gitRelPath: string;
  subPath: string;
  isWrite: boolean;
}

export function matchGitHttpRoute(pathname: string, searchParams: URLSearchParams, method: string): GitHttpRoute | null {
  const m = /^\/(.+?)\/(info\/refs|git-upload-pack|git-receive-pack|HEAD|objects\/.+)$/.exec(pathname);
  if (!m) return null;
  const rawRepo = m[1]!;
  const subPath = m[2]!;

  if (subPath === "info/refs") {
    const svc = searchParams.get("service");
    if (method !== "GET" || (svc !== "git-upload-pack" && svc !== "git-receive-pack")) return null;
  } else if (subPath === "git-upload-pack" || subPath === "git-receive-pack") {
    if (method !== "POST") return null;
  } else if (!rawRepo.endsWith(".git")) {
    return null;
  }

  const stripped = rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo;
  const segs = stripped.split("/").filter(Boolean).map(safeDecodeSegment);
  if (segs.length < 2) return null;
  const repoName = segs[segs.length - 1]!;
  const owner = segs.slice(0, -1).join("/");
  if (!isValidNamespacePath(owner) || !isValidSegment(repoName)) return null;

  const isWrite =
    subPath === "git-receive-pack" ||
    (subPath === "info/refs" && searchParams.get("service") === "git-receive-pack");

  return {
    owner,
    repoName,
    gitRelPath: `${splitNamespace(owner).join("/")}/${repoName}.git`,
    subPath,
    isWrite,
  };
}

export function canWriteRepo(snap: GitSnapshot, repo: GitRepo, user: string | null, admin: boolean): boolean {
  if (!user) return false;
  if (admin) return true;
  const u = user.toLowerCase();
  const rootOwner = rootOwnerOf(repo.owner).toLowerCase();
  if (rootOwner === u || repo.owner.toLowerCase() === u) return true;
  if (repo.collaborators.some((c) => c.username.toLowerCase() === u && (c.permission === "write" || c.permission === "admin"))) {
    return true;
  }
  const org = snap.orgs.find((o) => o.name.toLowerCase() === rootOwner);
  if (
    org &&
    org.teams.some(
      (t) =>
        (t.permission === "write" || t.permission === "admin" || t.name.toLowerCase() === "owners") &&
        t.members.some((m) => m.toLowerCase() === u),
    )
  ) {
    return true;
  }
  return false;
}

function extractToken(req: Request): { userHint: string | null; token: string | null } {
  const auth = req.headers.get("authorization") ?? "";
  if (auth.startsWith("Bearer ")) {
    return { userHint: null, token: auth.slice(7).trim() };
  }
  if (auth.startsWith("Basic ")) {
    const decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
    const idx = decoded.indexOf(":");
    if (idx === -1) return { userHint: null, token: decoded.trim() || null };
    const user = decoded.slice(0, idx).trim();
    const pass = decoded.slice(idx + 1).trim();
    if (pass) return { userHint: user || null, token: pass };
    return { userHint: null, token: user || null };
  }
  return { userHint: null, token: null };
}

function parseCgiOutput(raw: Buffer): { status: number; headers: Headers; body: Uint8Array } {
  let sepIdx = raw.indexOf(Buffer.from("\r\n\r\n"));
  let sepLen = 4;
  if (sepIdx === -1) {
    sepIdx = raw.indexOf(Buffer.from("\n\n"));
    sepLen = 2;
  }
  if (sepIdx === -1) {
    return { status: 500, headers: new Headers({ "content-type": "text/plain" }), body: new Uint8Array(raw) };
  }
  const headerText = raw.subarray(0, sepIdx).toString("utf8");
  const body = new Uint8Array(raw.subarray(sepIdx + sepLen));
  const headers = new Headers();
  let status = 200;
  for (const line of headerText.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key.toLowerCase() === "status") {
      const code = Number.parseInt(val.split(/\s+/)[0] ?? "200", 10);
      if (Number.isFinite(code)) status = code;
    } else {
      headers.append(key, val);
    }
  }
  return { status, headers, body };
}

export async function handleGitHttp(
  req: Request,
  url: URL,
  identity: Identity,
  isProxyAdmin: boolean,
  backend: LiveGitBackend,
  canRead: (snap: GitSnapshot, repo: GitRepo, user: string | null, admin: boolean) => boolean,
): Promise<Response | null> {
  const route = matchGitHttpRoute(url.pathname, url.searchParams, req.method);
  if (!route) return null;

  const snap = await backend.snapshot(req.signal);
  const repo = snap.repos.find(
    (r) => r.owner.toLowerCase() === route.owner.toLowerCase() && r.name.toLowerCase() === route.repoName.toLowerCase(),
  );

  let callerUser: string | null = identity.user;
  let callerAdmin = isProxyAdmin;
  const { userHint, token } = extractToken(req);
  if (token) {
    const verified = backend.verifyAccessToken(token);
    if (verified && (!userHint || userHint.toLowerCase() === verified.username.toLowerCase() || userHint === "git" || userHint === "oauth2")) {
      callerUser = verified.username;
      callerAdmin = verified.is_admin;
    } else if (route.isWrite || (repo && repo.private)) {
      return new Response("Invalid credentials\n", {
        status: 401,
        headers: { "www-authenticate": 'Basic realm="git"' },
      });
    }
  }

  if (!repo) {
    if (!callerUser) {
      return new Response("Authentication required\n", {
        status: 401,
        headers: { "www-authenticate": 'Basic realm="git"' },
      });
    }
    return new Response("Repository not found\n", { status: 404 });
  }

  if (route.isWrite) {
    if (!callerUser) {
      return new Response("Authentication required\n", {
        status: 401,
        headers: { "www-authenticate": 'Basic realm="git"' },
      });
    }
    if (!canWriteRepo(snap, repo, callerUser, callerAdmin)) {
      return new Response("Forbidden\n", { status: 403 });
    }
  } else if (!canRead(snap, repo, callerUser, callerAdmin)) {
    if (!callerUser) {
      return new Response("Authentication required\n", {
        status: 401,
        headers: { "www-authenticate": 'Basic realm="git"' },
      });
    }
    return new Response("Forbidden\n", { status: 403 });
  }

  const reposDir = backend.getReposDir();
  const gitDir = join(reposDir, ...splitNamespace(route.owner), `${route.repoName}.git`);
  if (!existsSync(gitDir)) {
    return new Response("Repository not found\n", { status: 404 });
  }
  if (route.isWrite) {
    backend.installHooks(gitDir);
  }

  const httpBackendBin =
    process.env.GIT_HTTP_BACKEND_BIN ??
    Bun.which("git-http-backend") ??
    "/run/current-system/sw/bin/git-http-backend";

  const bodyBuf = req.method === "POST" ? Buffer.from(await req.arrayBuffer()) : Buffer.alloc(0);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/run/current-system/sw/bin:/usr/bin:/bin",
    GIT_PROJECT_ROOT: reposDir,
    GIT_HTTP_EXPORT_ALL: "1",
    PATH_INFO: `/${route.gitRelPath}/${route.subPath}`,
    QUERY_STRING: url.search.startsWith("?") ? url.search.slice(1) : "",
    REQUEST_METHOD: req.method,
    CONTENT_TYPE: req.headers.get("content-type") ?? "",
    CONTENT_LENGTH: String(bodyBuf.byteLength),
    REMOTE_USER: callerUser ?? "",
    FORGE_ACTOR: callerUser ?? "",
    FORGE_REPO_OWNER: route.owner,
    FORGE_REPO_NAME: route.repoName,
    GIT_REPOS_DIR: reposDir,
    GIT_STATE_DIR: backend.getStateDir(),
  };
  if (process.env.MIRROR_CONFIG) env.MIRROR_CONFIG = process.env.MIRROR_CONFIG;
  if (process.env.FORGE_PUSH_LOG) env.FORGE_PUSH_LOG = process.env.FORGE_PUSH_LOG;
  const gitProto = req.headers.get("git-protocol");
  if (gitProto) env.HTTP_GIT_PROTOCOL = gitProto;

  const proc = Bun.spawn([httpBackendBin], {
    env,
    stdin: bodyBuf.byteLength ? bodyBuf : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [outBytes, errBytes, exitCode] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).arrayBuffer(),
    proc.exited,
  ]);
  if (exitCode !== 0 && outBytes.byteLength === 0) {
    const errText = Buffer.from(errBytes).toString("utf8");
    return new Response(errText || "git-http-backend failed\n", { status: 500 });
  }
  const parsed = parseCgiOutput(Buffer.from(outBytes));
  return new Response(parsed.body, { status: parsed.status, headers: parsed.headers });
}

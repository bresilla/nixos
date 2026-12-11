import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import type { AuditFn, BaseConfig, CsrfManager, SiteUiAssets } from "../../../lib";
import {
  DEFAULT_PORT,
  checkSameOrigin,
  createCsrfManager,
  createWebHandler,
  isAdmin,
  jsonResponse,
  loadBaseConfig,
  loadSiteUi,
  readBoundedText,
  safeDecodeSegment,
  safeRedirectPath,
  sanitizeDispositionFilename,
  secureHtmlResponse,
  serveWebApp,
} from "../../../lib";
import { buildTarGz, buildZip } from "./archive";
import { FixtureGitBackend, GiteaServerBackend, LiveGitBackend, VecoGitBackend, type GitBackend } from "./backend";
import { handleGitHttp } from "./git-http";
import {
  folderHref,
  joinOwnerPath,
  normalizeNamespace,
  repoActionHref,
  repoHref,
  rootOwnerOf,
  splitNamespace,
  type GitOrg,
  type GitRepo,
  type GitSnapshot,
  type IssuedTokenResult,
  type MirrorMode,
} from "./types";
import {
  renderAdminPage,
  renderBookOrWikiPage,
  renderExplorePage,
  renderGlobalIssuesPage,
  renderGlobalPatchesPage,
  renderIssueDetailPage,
  renderIssuesPage,
  renderMessagePage,
  renderMirrorsHubPage,
  renderOrgDetailPage,
  renderOrgSettingsPage,
  renderOrgsPage,
  renderPatchDetailPage,
  renderPatchesPage,
  renderRadicleHubPage,
  renderReleasesPage,
  renderRepoCodePage,
  renderRepoSettingsPage,
  renderUserProfilePage,
  renderUserSettingsPage,
  type ViewContext,
} from "./views";

export interface GitAppDeps {
  config: BaseConfig;
  assets: SiteUiAssets;
  backend: GitBackend;
  csrf?: CsrfManager;
  origin?: string;
  audit?: AuditFn;
}

function htmlReply(body: string, status = 200, setCookie: string | null = null): Response {
  return secureHtmlResponse(body, status, setCookie);
}

function safeBack(raw: string | undefined, fallback: string): string {
  return safeRedirectPath(raw, fallback);
}

export function canAdminOrg(_snap: GitSnapshot, org: GitOrg, user: string | null, admin: boolean): boolean {
  if (!user) return false;
  if (admin) return true;
  const u = user.toLowerCase();
  return org.teams.some(
    (t) =>
      (t.permission === "admin" || t.name.toLowerCase() === "owners") &&
      t.members.some((m) => m.toLowerCase() === u),
  );
}

export function canReadRepo(snap: GitSnapshot, repo: GitRepo, user: string | null, admin: boolean): boolean {
  if (!repo.private) return true;
  if (!user) return false;
  if (admin) return true;
  const u = user.toLowerCase();
  const rootOwner = rootOwnerOf(repo.owner).toLowerCase();
  if (rootOwner === u || repo.owner.toLowerCase() === u) return true;
  if (repo.collaborators.some((c) => c.username.toLowerCase() === u)) return true;
  const org = snap.orgs.find((o) => o.name.toLowerCase() === rootOwner);
  if (
    org &&
    (org.members.some((m) => m.toLowerCase() === u) ||
      org.teams.some((t) => t.members.some((m) => m.toLowerCase() === u)))
  ) {
    return true;
  }
  return false;
}

export function canAdminRepo(snap: GitSnapshot, repo: GitRepo, user: string | null, admin: boolean): boolean {
  if (!user) return false;
  if (admin) return true;
  const u = user.toLowerCase();
  const rootOwner = rootOwnerOf(repo.owner).toLowerCase();
  if (rootOwner === u || repo.owner.toLowerCase() === u) return true;
  if (repo.collaborators.some((c) => c.username.toLowerCase() === u && c.permission === "admin")) return true;
  const org = snap.orgs.find((o) => o.name.toLowerCase() === rootOwner);
  if (org && canAdminOrg(snap, org, user, admin)) return true;
  return false;
}

function stripTokenHashes(users: GitSnapshot["users"]): GitSnapshot["users"] {
  return users.map((entry) => ({
    ...entry,
    tokens: entry.tokens.map(({ token_hash: _drop, ...rest }) => rest),
  }));
}

function filterSnapshotForCaller(rawSnap: GitSnapshot, user: string | null, admin: boolean): GitSnapshot {
  const safeUsers = stripTokenHashes(rawSnap.users);
  if (admin) return { ...rawSnap, users: safeUsers };
  const u = user?.toLowerCase() ?? "";
  const visibleRepos = rawSnap.repos
    .filter((r) => canReadRepo(rawSnap, r, user, false))
    .map((r) => (canAdminRepo(rawSnap, r, user, false) ? r : { ...r, webhooks: [], deploy_keys: [] }));
  const visibleRepoKeys = new Set(visibleRepos.map((r) => `${r.owner.toLowerCase()}/${r.name.toLowerCase()}`));
  return {
    ...rawSnap,
    users: safeUsers.map((entry) =>
      u && entry.username.toLowerCase() === u
        ? entry
        : { ...entry, email: "", ssh_keys: [], gpg_keys: [], tokens: [] },
    ),
    repos: visibleRepos,
    activity: (rawSnap.activity ?? []).filter((a) =>
      visibleRepoKeys.has(`${a.repo_owner.toLowerCase()}/${a.repo_name.toLowerCase()}`),
    ),
    probes: [],
  };
}

const LEGACY_REPO_SEGMENTS = new Set([
  "issues",
  "patches",
  "pulls",
  "blob",
  "blame",
  "src",
  "raw",
  "commits",
  "commit",
  "branches",
  "tags",
  "compare",
  "activity",
  "releases",
  "wiki",
  "book",
  "settings",
  "archive",
  "rss",
  "rss.xml",
  "search",
]);

function splitRepoActionPath(path: string): { owner: string; repoName: string; rest: string } | null {
  const sepIdx = path.indexOf("/-/");
  if (sepIdx <= 0) return null;
  const prefix = path.slice(1, sepIdx);
  const rest = path.slice(sepIdx + 3);
  const segs = prefix.split("/").filter(Boolean).map(safeDecodeSegment);
  if (segs.length < 2) return null;
  const repoName = segs[segs.length - 1]!;
  const owner = segs.slice(0, -1).join("/");
  return { owner, repoName, rest };
}

function redirect302(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location, "x-frame-options": "DENY", "cache-control": "no-store" },
  });
}

function redirectTo(path: string, flash = "", issuedId = ""): Response {
  const qs = new URLSearchParams();
  if (flash) qs.set("msg", flash);
  if (issuedId) qs.set("issued", issuedId);
  const sep = path.includes("?") ? "&" : "?";
  const location = qs.toString() ? `${path}${sep}${qs.toString()}` : path;
  return new Response(null, {
    status: 303,
    headers: { location, "x-frame-options": "DENY", "cache-control": "no-store" },
  });
}

async function readForm(req: Request): Promise<Record<string, string>> {
  const text = await readBoundedText(req, 65_536);
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v.trim();
  return out;
}

function splitCsv(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

export function createGitApp(deps: GitAppDeps): (req: Request) => Promise<Response> {
  const csrf = deps.csrf ?? createCsrfManager("git-ui");
  const issuedStore = new Map<string, { user: string; value: IssuedTokenResult; expiresAt: number }>();

  function stashIssued(user: string, value: IssuedTokenResult): string {
    const id = randomBytes(12).toString("hex");
    issuedStore.set(id, { user: user.toLowerCase(), value, expiresAt: Date.now() + 120_000 });
    return id;
  }

  function consumeIssued(id: string | null, user: string | null): IssuedTokenResult | null {
    if (!id || !user) return null;
    const entry = issuedStore.get(id);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      issuedStore.delete(id);
      return null;
    }
    if (entry.user !== user.toLowerCase()) return null;
    issuedStore.delete(id);
    return entry.value;
  }

  return createWebHandler(
    deps.config,
    async ({ req, url, identity, audit }) => {
      const admin = isAdmin(identity, "veco_admin") || isAdmin(identity, "git_admin");
      const signedIn = Boolean(identity.user);

      if (deps.backend instanceof LiveGitBackend) {
        const gitHttpRes = await handleGitHttp(req, url, identity, admin, deps.backend, canReadRepo);
        if (gitHttpRes) return gitHttpRes;
        if (signedIn && identity.user) {
          deps.backend.ensureSignedInUser(identity.user, admin);
        }
      } else if (deps.backend instanceof VecoGitBackend && signedIn && identity.user) {
        await deps.backend.ensureSignedInUser(identity.user, admin, req.signal);
      }
      const secure = (deps.origin ?? url.origin).startsWith("https:");
      const flash = url.searchParams.get("msg") ?? "";
      const csrfState = signedIn ? csrf.forRequest(req, identity.user, secure) : { token: "", setCookie: null };

      const ctx: ViewContext = {
        assets: deps.assets,
        identity,
        isAdmin: admin,
        csrfToken: csrfState.token,
        here: url.pathname + url.search,
        flash,
        issued: signedIn ? consumeIssued(url.searchParams.get("issued"), identity.user) : null,
      };

      const path = url.pathname.replace(/\/+$/, "") || "/";

      if (req.method === "GET") {
        const rawSnap = await deps.backend.snapshot(req.signal);
        const snap = filterSnapshotForCaller(rawSnap, identity.user, admin);

        if (path === "/") {
          if (signedIn && identity.user) {
            const self = snap.users.find((u) => u.username.toLowerCase() === identity.user!.toLowerCase());
            if (self) {
              const rawTab = url.searchParams.get("tab");
              const tab = rawTab === "activity" || rawTab === "stars" ? rawTab : "repos";
              const activeFolder = normalizeNamespace(url.searchParams.get("folder") ?? "");
              return htmlReply(
                renderUserProfilePage(ctx, snap, self, tab, activeFolder, { baseHref: "/", activeNav: "profile" }),
                200,
                csrfState.setCookie,
              );
            }
          }
          const q = (url.searchParams.get("q") ?? "").trim();
          const rawKind = url.searchParams.get("kind");
          const kind =
            rawKind === "mirrored" || rawKind === "radicle" || rawKind === "books" || rawKind === "private" ? rawKind : "all";
          const rawSort = url.searchParams.get("sort");
          const sort = rawSort === "stars" || rawSort === "name" ? rawSort : "updated";
          return htmlReply(renderExplorePage(ctx, snap, { q, kind, sort }), 200, csrfState.setCookie);
        }

        if (path === "/explore" || path === "/explore/repos") {
          const q = (url.searchParams.get("q") ?? "").trim();
          const rawKind = url.searchParams.get("kind");
          const kind =
            rawKind === "mirrored" || rawKind === "radicle" || rawKind === "books" || rawKind === "private" ? rawKind : "all";
          const rawSort = url.searchParams.get("sort");
          const sort = rawSort === "stars" || rawSort === "name" ? rawSort : "updated";
          return htmlReply(renderExplorePage(ctx, snap, { q, kind, sort }), 200, csrfState.setCookie);
        }

        if (path === "/explore/orgs") {
          return htmlReply(renderOrgsPage(ctx, snap), 200, csrfState.setCookie);
        }

        if (path === "/issues") {
          const st = url.searchParams.get("state");
          const state = st === "closed" || st === "all" ? st : "open";
          const q = (url.searchParams.get("q") ?? "").trim();
          return htmlReply(renderGlobalIssuesPage(ctx, snap, { state, q }), 200, csrfState.setCookie);
        }

        if (path === "/pulls" || path === "/patches") {
          const st = url.searchParams.get("state");
          const state = st === "merged" || st === "closed" || st === "all" ? st : "open";
          const q = (url.searchParams.get("q") ?? "").trim();
          return htmlReply(renderGlobalPatchesPage(ctx, snap, { state, q }), 200, csrfState.setCookie);
        }

        if (path === "/api/snapshot") {
          if (!signedIn) return jsonResponse({ error: "sign in required" }, 403);
          return jsonResponse(snap);
        }

        if (path === "/orgs") {
          return htmlReply(renderOrgsPage(ctx, snap), 200, csrfState.setCookie);
        }

        const orgSettingsMatch = /^\/orgs\/([^/]+)\/settings(?:\/(mirrors|members))?$/.exec(path);
        if (orgSettingsMatch) {
          if (!signedIn) return htmlReply(renderMessagePage(ctx, "sign in", "Sign in to manage organization settings."), 403);
          const name = safeDecodeSegment(orgSettingsMatch[1]!);
          const org = snap.orgs.find((o) => o.name.toLowerCase() === name.toLowerCase());
          if (!org) return htmlReply(renderMessagePage(ctx, "not found", "Organization not found."), 404, csrfState.setCookie);
          if (!canAdminOrg(rawSnap, org, identity.user, admin)) {
            return htmlReply(renderMessagePage(ctx, "forbidden", "Organization administrator access required."), 403, csrfState.setCookie);
          }
          const sub = (orgSettingsMatch[2] as "mirrors" | "members" | undefined) ?? "options";
          return htmlReply(renderOrgSettingsPage(ctx, snap, org, sub), 200, csrfState.setCookie);
        }

        const orgMatch = /^\/orgs\/([^/]+)$/.exec(path);
        if (orgMatch) {
          const name = safeDecodeSegment(orgMatch[1]!);
          const org = snap.orgs.find((o) => o.name.toLowerCase() === name.toLowerCase());
          if (!org) return htmlReply(renderMessagePage(ctx, "not found", "Organization not found."), 404, csrfState.setCookie);
          const rawTab = url.searchParams.get("tab");
          const tab = rawTab === "members" || rawTab === "teams" ? rawTab : "repos";
          const activeFolder = normalizeNamespace(url.searchParams.get("folder") ?? "");
          return htmlReply(renderOrgDetailPage(ctx, snap, org, tab, activeFolder), 200, csrfState.setCookie);
        }

        const userMatch = /^\/u\/([^/]+)$/.exec(path);
        if (userMatch) {
          const uname = safeDecodeSegment(userMatch[1]!);
          const activeFolder = normalizeNamespace(url.searchParams.get("folder") ?? "");
          const org = snap.orgs.find((o) => o.name.toLowerCase() === uname.toLowerCase());
          if (org) {
            const rawTab = url.searchParams.get("tab");
            const tab = rawTab === "members" || rawTab === "teams" ? rawTab : "repos";
            return htmlReply(renderOrgDetailPage(ctx, snap, org, tab, activeFolder), 200, csrfState.setCookie);
          }
          const user = snap.users.find((u) => u.username.toLowerCase() === uname.toLowerCase());
          if (!user) return htmlReply(renderMessagePage(ctx, "not found", "User not found."), 404, csrfState.setCookie);
          const rawTab = url.searchParams.get("tab");
          const tab = rawTab === "activity" || rawTab === "stars" ? rawTab : "repos";
          const activeNav = identity.user && user.username.toLowerCase() === identity.user.toLowerCase() ? "profile" : "";
          return htmlReply(renderUserProfilePage(ctx, snap, user, tab, activeFolder, { activeNav }), 200, csrfState.setCookie);
        }

        if (path === "/-/mirrors") {
          return htmlReply(renderMirrorsHubPage(ctx, snap), 200, csrfState.setCookie);
        }
        if (path === "/-/radicle") {
          return htmlReply(renderRadicleHubPage(ctx, snap), 200, csrfState.setCookie);
        }

        const userSettingsMatch = /^\/(?:-|user)\/settings(?:\/(mirrors|keys|tokens))?$/.exec(path);
        if (userSettingsMatch) {
          if (!signedIn) return htmlReply(renderMessagePage(ctx, "sign in", "Sign in to manage user settings."), 403);
          const user = snap.users.find((u) => u.username.toLowerCase() === identity.user!.toLowerCase());
          if (!user) return htmlReply(renderMessagePage(ctx, "not found", "User record not found."), 404, csrfState.setCookie);
          const sub = (userSettingsMatch[1] as "mirrors" | "keys" | "tokens" | undefined) ?? "profile";
          return htmlReply(renderUserSettingsPage(ctx, snap, user, sub), 200, csrfState.setCookie);
        }

        const adminMatch = /^\/(?:-\/)?admin(?:\/(users|orgs|repos|mirrors|radicle))?$/.exec(path);
        if (adminMatch) {
          if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", "Restricted to git administrators."), 403);
          const sub = (adminMatch[1] as "users" | "orgs" | "repos" | "mirrors" | "radicle" | undefined) ?? "overview";
          return htmlReply(renderAdminPage(ctx, snap, sub), 200, csrfState.setCookie);
        }

        // Repository routes: /:ownerPath/:repo (home) and /:ownerPath/:repo/-/<action> (GitLab-style separator)
        const findRepoByPath = (ownerPath: string, name: string) =>
          rawSnap.repos.find(
            (r) => r.owner.toLowerCase() === ownerPath.toLowerCase() && r.name.toLowerCase() === name.toLowerCase(),
          );

        const actionMatch = splitRepoActionPath(path);
        let matchedRepo: ReturnType<typeof findRepoByPath> | undefined;
        let rest = "";

        if (actionMatch) {
          matchedRepo = findRepoByPath(actionMatch.owner, actionMatch.repoName);
          rest = actionMatch.rest;
          if (!matchedRepo) {
            return htmlReply(renderMessagePage(ctx, "not found", "Repository not found."), 404, csrfState.setCookie);
          }
        } else if (path !== "/" && !path.startsWith("/-/")) {
          const segs = path.slice(1).split("/").filter(Boolean).map(safeDecodeSegment);
          if (segs.length >= 2) {
            const directOwner = segs.slice(0, -1).join("/");
            const directName = segs[segs.length - 1]!;
            matchedRepo = findRepoByPath(directOwner, directName);
          }
          // 302 compatibility fallback for legacy /:owner/:repo/<action> links without /-/
          if (!matchedRepo && segs.length >= 3) {
            for (let i = segs.length - 1; i >= 2; i--) {
              if (!LEGACY_REPO_SEGMENTS.has(segs[i]!)) continue;
              const candOwner = segs.slice(0, i - 1).join("/");
              const candName = segs[i - 1]!;
              const legacyRepo = findRepoByPath(candOwner, candName);
              if (legacyRepo) {
                if (!canReadRepo(rawSnap, legacyRepo, identity.user, admin)) {
                  return htmlReply(renderMessagePage(ctx, signedIn ? "forbidden" : "sign in", "This repository is private."), 403, csrfState.setCookie);
                }
                const legacyRest = segs.slice(i).map(encodeURIComponent).join("/");
                return redirect302(`${repoActionHref(legacyRepo.owner, legacyRepo.name, legacyRest)}${url.search}`);
              }
            }
          }
        }

        if (matchedRepo) {
          if (!canReadRepo(rawSnap, matchedRepo, identity.user, admin)) {
            return htmlReply(renderMessagePage(ctx, signedIn ? "forbidden" : "sign in", "This repository is private."), 403, csrfState.setCookie);
          }
          const hydrated = deps.backend.hydrateRepo ? await deps.backend.hydrateRepo(matchedRepo, req.signal) : matchedRepo;
          const repo = canAdminRepo(rawSnap, matchedRepo, identity.user, admin)
            ? hydrated
            : { ...hydrated, webhooks: [], deploy_keys: [] };

          const ref = (url.searchParams.get("ref") ?? "").trim() || repo.default_branch;
          const showTree = url.searchParams.get("tree") === "1";
          const diffStyle = url.searchParams.get("style") === "split" ? "split" : "unified";

          const repoForRef = async (targetRef: string) => {
            if (!targetRef || targetRef === repo.default_branch || !deps.backend.readFilesAtRef) return repo;
            try {
              const files = await deps.backend.readFilesAtRef(repo.owner, repo.name, targetRef, req.signal);
              return { ...repo, files };
            } catch {
              return repo;
            }
          };

          if (!rest) {
            const viewRepo = await repoForRef(ref);
            return htmlReply(renderRepoCodePage(ctx, snap, viewRepo, { ref, dirPath: "", showTree }), 200, csrfState.setCookie);
          }

          if (rest === "search") {
            const q = (url.searchParams.get("q") ?? "").trim();
            const viewRepo = await repoForRef(ref);
            return htmlReply(
              renderRepoCodePage(ctx, snap, viewRepo, { ref, dirPath: "", searchQuery: q }),
              200,
              csrfState.setCookie,
            );
          }

          const archiveMatch = /^archive\/([^/]+)\.(tar\.gz|zip)$/.exec(rest);
          if (archiveMatch) {
            const archiveRef = safeDecodeSegment(archiveMatch[1]!);
            const ext = archiveMatch[2] as "tar.gz" | "zip";
            const safeRef = archiveRef.replace(/[^A-Za-z0-9._-]+/g, "-") || repo.default_branch;
            const rootName = safeRef.startsWith(`${repo.name}-`) ? safeRef : `${repo.name}-${safeRef}`;
            const fileName = sanitizeDispositionFilename(`${rootName}.${ext}`, `archive.${ext}`);
            const headers = {
              "content-type": ext === "zip" ? "application/zip" : "application/gzip",
              "content-disposition": `attachment; filename="${fileName}"`,
              "x-content-type-options": "nosniff",
              "cache-control": "no-store",
            };
            if (deps.backend.archiveRepo) {
              const stream = deps.backend.archiveRepo(repo.owner, repo.name, archiveRef, ext, rootName, req.signal);
              return new Response(stream, { status: 200, headers });
            }
            const payload = ext === "zip" ? buildZip(rootName, repo.files) : buildTarGz(rootName, repo.files);
            return new Response(new Uint8Array(payload), { status: 200, headers });
          }

          if (rest === "rss" || rest === "rss.xml") {
            const items = repo.commits
              .slice(0, 20)
              .map(
                (c) =>
                  `<item><title>${c.message.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</title>` +
                  `<link>${url.origin}${repoActionHref(repo.owner, repo.name, `commit/${encodeURIComponent(c.sha)}`)}</link>` +
                  `<guid>${c.sha}</guid><pubDate>${new Date(c.date).toUTCString()}</pubDate></item>`,
              )
              .join("");
            const xml =
              `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>` +
              `<title>${repo.owner}/${repo.name}</title>` +
              `<link>${url.origin}${repoHref(repo.owner, repo.name)}</link>` +
              `<description>${repo.description.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</description>` +
              `${items}</channel></rss>`;
            return new Response(xml, {
              status: 200,
              headers: { "content-type": "application/rss+xml; charset=utf-8", "cache-control": "no-store" },
            });
          }

          const loadBlobContent = async (targetRef: string, file: { path: string; content: string }) => {
            if (!file.content && deps.backend.readFileContent) {
              const content = await deps.backend.readFileContent(repo.owner, repo.name, targetRef, file.path, req.signal);
              return { ...file, content };
            }
            return file;
          };

          const srcMatch = /^src\/(?:(?:branch|tag|commit)\/)?([^/]+)(?:\/(.*))?$/.exec(rest);
          if (srcMatch) {
            const srcRef = safeDecodeSegment(srcMatch[1]!);
            const srcPath = (srcMatch[2] ?? "").replace(/^\/+|\/+$/g, "");
            const viewRepo = await repoForRef(srcRef);
            const exactFile = srcPath ? viewRepo.files.find((f) => f.path === srcPath) : undefined;
            if (exactFile) {
              const hydratedFile = await loadBlobContent(srcRef, exactFile);
              const blobView = url.searchParams.get("view") === "code" ? "code" : "rendered";
              return htmlReply(
                renderRepoCodePage(ctx, snap, viewRepo, {
                  ref: srcRef,
                  dirPath: "",
                  blob: hydratedFile,
                  blame: false,
                  blobView,
                }),
                200,
                csrfState.setCookie,
              );
            }
            return htmlReply(
              renderRepoCodePage(ctx, snap, viewRepo, {
                ref: srcRef,
                dirPath: srcPath,
                showTree,
              }),
              200,
              csrfState.setCookie,
            );
          }

          const blobMatch = /^(blob|blame)\/(?:(?:branch|tag|commit)\/)?([^/]+)\/(.+)$/.exec(rest);
          if (blobMatch) {
            const blobRef = safeDecodeSegment(blobMatch[2]!);
            const viewRepo = await repoForRef(blobRef);
            const file = viewRepo.files.find((f) => f.path === blobMatch[3]);
            if (!file) return htmlReply(renderMessagePage(ctx, "not found", "File not found."), 404, csrfState.setCookie);
            const hydratedFile = await loadBlobContent(blobRef, file);
            const blobView = url.searchParams.get("view") === "code" ? "code" : "rendered";
            return htmlReply(
              renderRepoCodePage(ctx, snap, viewRepo, {
                ref: blobRef,
                dirPath: "",
                blob: hydratedFile,
                blame: blobMatch[1] === "blame",
                blobView,
              }),
              200,
              csrfState.setCookie,
            );
          }

          const rawMatch = /^raw\/(?:(?:branch|tag|commit)\/)?([^/]+)\/(.+)$/.exec(rest);
          if (rawMatch) {
            const rawRef = safeDecodeSegment(rawMatch[1]!);
            const viewRepo = await repoForRef(rawRef);
            const file = viewRepo.files.find((f) => f.path === rawMatch[2]);
            if (!file) return new Response("Not found", { status: 404 });
            const hydratedFile = await loadBlobContent(rawRef, file);
            return new Response(hydratedFile.content, {
              status: 200,
              headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" },
            });
          }

          const commitsMatch = /^commits(?:\/(?:(?:branch|tag)\/)?([^/]+))?$/.exec(rest);
          if (commitsMatch) {
            return htmlReply(
              renderRepoCodePage(ctx, snap, repo, {
                ref: commitsMatch[1] ? safeDecodeSegment(commitsMatch[1]) : repo.default_branch,
                dirPath: "",
                commitsView: true,
              }),
              200,
              csrfState.setCookie,
            );
          }

          const commitMatch = /^commit\/([^/]+)$/.exec(rest);
          if (commitMatch) {
            const sha = safeDecodeSegment(commitMatch[1]!);
            const commit = repo.commits.find((c) => c.sha.startsWith(sha));
            if (!commit) return htmlReply(renderMessagePage(ctx, "not found", "Commit not found."), 404, csrfState.setCookie);
            return htmlReply(
              renderRepoCodePage(ctx, snap, repo, { ref: repo.default_branch, dirPath: "", commitDetail: commit, diffStyle }),
              200,
              csrfState.setCookie,
            );
          }

          if (rest === "branches") {
            return htmlReply(renderRepoCodePage(ctx, snap, repo, { ref, dirPath: "", branchesView: true }), 200, csrfState.setCookie);
          }
          if (rest === "tags") {
            return htmlReply(renderRepoCodePage(ctx, snap, repo, { ref, dirPath: "", tagsView: true }), 200, csrfState.setCookie);
          }
          const compareSpecMatch = /^compare(?:\/(.+))?$/.exec(rest);
          if (compareSpecMatch) {
            let baseBranch = (url.searchParams.get("base") ?? "").trim();
            let headBranch = (url.searchParams.get("head") ?? "").trim();
            const spec = compareSpecMatch[1] ? safeDecodeSegment(compareSpecMatch[1]) : "";
            if (spec && !baseBranch && !headBranch) {
              const sep = spec.includes("...") ? "..." : spec.includes("..") ? ".." : "";
              if (sep) {
                const idx = spec.indexOf(sep);
                baseBranch = spec.slice(0, idx).trim();
                headBranch = spec.slice(idx + sep.length).trim();
              } else {
                headBranch = spec.trim();
              }
            }
            baseBranch = baseBranch || repo.default_branch;
            headBranch = headBranch || repo.branches.find((b) => b !== baseBranch) || repo.default_branch;
            return htmlReply(
              renderRepoCodePage(ctx, snap, repo, {
                ref,
                dirPath: "",
                compare: { base: baseBranch, head: headBranch },
                diffStyle,
              }),
              200,
              csrfState.setCookie,
            );
          }
          if (rest === "activity") {
            return htmlReply(renderRepoCodePage(ctx, snap, repo, { ref, dirPath: "", activityView: true }), 200, csrfState.setCookie);
          }

          if (rest === "issues") {
            const st = url.searchParams.get("state");
            const state = st === "closed" || st === "all" ? st : "open";
            const q = (url.searchParams.get("q") ?? "").trim();
            const label = (url.searchParams.get("label") ?? "").trim();
            const milestone = (url.searchParams.get("milestone") ?? "").trim();
            return htmlReply(renderIssuesPage(ctx, snap, repo, { state, label, milestone, q }), 200, csrfState.setCookie);
          }
          const issueDetail = /^issues\/(\d+)$/.exec(rest);
          if (issueDetail) {
            const issue = repo.issues.find((i) => i.number === Number(issueDetail[1]));
            if (!issue) return htmlReply(renderMessagePage(ctx, "not found", "Issue not found."), 404, csrfState.setCookie);
            return htmlReply(renderIssueDetailPage(ctx, snap, repo, issue), 200, csrfState.setCookie);
          }

          if (rest === "patches" || rest === "pulls") {
            const st = url.searchParams.get("state");
            const state = st === "merged" || st === "closed" || st === "all" ? st : "open";
            const q = (url.searchParams.get("q") ?? "").trim();
            return htmlReply(renderPatchesPage(ctx, snap, repo, { state, q }), 200, csrfState.setCookie);
          }
          const patchDetail = /^(?:patches|pulls)\/(\d+)(?:\/(commits|files))?$/.exec(rest);
          if (patchDetail) {
            const patch = repo.patches.find((p) => p.number === Number(patchDetail[1]));
            if (!patch) return htmlReply(renderMessagePage(ctx, "not found", "Patch not found."), 404, csrfState.setCookie);
            const tab = (patchDetail[2] as "commits" | "files" | undefined) ?? "conversation";
            return htmlReply(renderPatchDetailPage(ctx, snap, repo, patch, tab, diffStyle), 200, csrfState.setCookie);
          }

          if (rest === "releases") {
            return htmlReply(renderReleasesPage(ctx, snap, repo), 200, csrfState.setCookie);
          }

          if (rest === "wiki" || rest.startsWith("wiki/") || rest === "book" || rest.startsWith("book/")) {
            const chapterSlug = rest.includes("/") ? safeDecodeSegment(rest.slice(rest.indexOf("/") + 1)) : "";
            const forceWiki = url.searchParams.get("view") === "pages";
            const wikiSlug = (url.searchParams.get("page") ?? "").trim();
            return htmlReply(renderBookOrWikiPage(ctx, snap, repo, { chapterSlug, forceWiki, wikiSlug }), 200, csrfState.setCookie);
          }

          const settingsMatch = /^settings(?:\/(mirrors|radicle|branches|collaborators|hooks|labels))?$/.exec(rest);
          if (settingsMatch) {
            if (!signedIn) return htmlReply(renderMessagePage(ctx, "sign in", "Sign in to manage repository settings."), 403);
            if (!canAdminRepo(rawSnap, matchedRepo, identity.user, admin)) {
              return htmlReply(renderMessagePage(ctx, "forbidden", "Repository administrator access required."), 403, csrfState.setCookie);
            }
            const sub = (settingsMatch[1] as "mirrors" | "radicle" | "branches" | "collaborators" | "hooks" | "labels" | undefined) ?? "options";
            return htmlReply(renderRepoSettingsPage(ctx, snap, repo, sub), 200, csrfState.setCookie);
          }
        }

        // Direct owner, org, or nested folder routes: /:root[/folder/sub...]
        if (path !== "/" && !path.startsWith("/-/")) {
          const segs = path.slice(1).split("/").filter(Boolean).map(safeDecodeSegment);
          const root = segs[0]!;
          const subFolder = segs.slice(1).join("/");
          const folderFull = subFolder ? `${root}/${subFolder}` : root;
          const folderExists =
            !subFolder ||
            (snap.folders ?? []).some((f) => f.full_path.toLowerCase() === folderFull.toLowerCase()) ||
            snap.repos.some(
              (r) =>
                r.owner.toLowerCase() === folderFull.toLowerCase() ||
                r.owner.toLowerCase().startsWith(`${folderFull.toLowerCase()}/`),
            );
          if (folderExists) {
            const org = snap.orgs.find((o) => o.name.toLowerCase() === root.toLowerCase());
            if (org) {
              const rawTab = url.searchParams.get("tab");
              const tab = rawTab === "members" || rawTab === "teams" ? rawTab : "repos";
              return htmlReply(renderOrgDetailPage(ctx, snap, org, tab, subFolder), 200, csrfState.setCookie);
            }
            const user = snap.users.find((u) => u.username.toLowerCase() === root.toLowerCase());
            if (user) {
              const rawTab = url.searchParams.get("tab");
              const tab = rawTab === "activity" || rawTab === "stars" ? rawTab : "repos";
              return htmlReply(renderUserProfilePage(ctx, snap, user, tab, subFolder), 200, csrfState.setCookie);
            }
          }
        }

        return htmlReply(renderMessagePage(ctx, "not found", "Page not found."), 404, csrfState.setCookie);
      }

      if (req.method === "POST") {
        if (!signedIn) return htmlReply(renderMessagePage(ctx, "forbidden", "Sign in required."), 403);
        const expectedOrigin = deps.origin || url.origin;
        if (!checkSameOrigin(req, expectedOrigin)) {
          return htmlReply(renderMessagePage(ctx, "forbidden", "Cross-origin POST rejected."), 403);
        }
        const form = await readForm(req);
        if (!csrf.verify(req, identity.user, form.csrf ?? "", secure)) {
          return htmlReply(renderMessagePage(ctx, "forbidden", "Invalid CSRF token."), 403);
        }

        const actor = identity.user!;
        const logAudit = (action: string, extra: Record<string, unknown> = {}) =>
          audit({ service: "git", user: actor, action, ...extra });

        let cachedPostSnap: GitSnapshot | null = null;
        const getPostSnap = async (): Promise<GitSnapshot> => {
          if (!cachedPostSnap) cachedPostSnap = await deps.backend.snapshot(req.signal);
          return cachedPostSnap;
        };

        try {
          if (path === "/-/repos/create") {
            const targetOwner = joinOwnerPath(form.owner || actor, form.folder || "");
            const repo = await deps.backend.createRepo(
              targetOwner,
              form.name ?? "",
              form.description ?? "",
              form.private === "1",
              actor,
              req.signal,
            );
            logAudit("repo.create", { repo: `${repo.owner}/${repo.name}` });
            return redirectTo(repoHref(repo.owner, repo.name), `Created ${repo.owner}/${repo.name}`);
          }

          if (path === "/-/folders/create") {
            const root = form.root || actor;
            const folderPath = normalizeNamespace(
              form.path ? form.path : form.parent ? `${form.parent}/${form.name ?? ""}` : (form.name ?? ""),
            );
            await deps.backend.createFolder(root, folderPath, actor, req.signal);
            logAudit("folder.create", { folder: `${root}/${folderPath}` });
            return redirectTo(safeBack(form.back, folderHref(root, folderPath)), `Created folder ${root}/${folderPath}`);
          }

          if (path === "/-/folders/rename") {
            const root = form.root || actor;
            const oldPath = normalizeNamespace(form.old_path ?? "");
            const newPath = normalizeNamespace(form.new_path ?? "");
            await deps.backend.renameFolder(root, oldPath, newPath, actor, req.signal);
            logAudit("folder.rename", { root, from: oldPath, to: newPath });
            return redirectTo(safeBack(form.back, folderHref(root, newPath)), `Renamed folder to ${root}/${newPath}`);
          }

          if (path === "/-/folders/delete") {
            const root = form.root || actor;
            const folderPath = normalizeNamespace(form.path ?? "");
            const parentPath = splitNamespace(folderPath).slice(0, -1).join("/");
            await deps.backend.deleteFolder(root, folderPath, actor, req.signal);
            logAudit("folder.delete", { folder: `${root}/${folderPath}` });
            return redirectTo(safeBack(form.back, folderHref(root, parentPath)), `Deleted folder ${root}/${folderPath}`);
          }

          if (path === "/-/orgs/create") {
            const org = await deps.backend.createOrg(form.name ?? "", form.full_name ?? "", form.description ?? "", actor, req.signal);
            logAudit("org.create", { org: org.name });
            return redirectTo(`/orgs/${encodeURIComponent(org.name)}`, `Created organization ${org.name}`);
          }

          const orgOptPost = /^\/orgs\/([^/]+)\/settings\/options$/.exec(path);
          if (orgOptPost) {
            const orgName = safeDecodeSegment(orgOptPost[1]!);
            const postSnap = await getPostSnap();
            const org = postSnap.orgs.find((o) => o.name.toLowerCase() === orgName.toLowerCase());
            if (!org) return htmlReply(renderMessagePage(ctx, "not found", "Organization not found."), 404);
            if (!canAdminOrg(postSnap, org, actor, admin)) {
              return htmlReply(renderMessagePage(ctx, "forbidden", "Organization administrator access required."), 403);
            }
            const vis = form.visibility === "limited" || form.visibility === "private" ? form.visibility : "public";
            await deps.backend.updateOrg(
              orgName,
              { full_name: form.full_name, description: form.description, website: form.website, visibility: vis },
              actor,
              req.signal,
            );
            logAudit("org.update", { org: orgName });
            return redirectTo(`/orgs/${encodeURIComponent(orgName)}/settings`, "Saved organization options");
          }
          const orgMemAdd = /^\/orgs\/([^/]+)\/settings\/members\/add$/.exec(path);
          if (orgMemAdd) {
            const orgName = safeDecodeSegment(orgMemAdd[1]!);
            const postSnap = await getPostSnap();
            const org = postSnap.orgs.find((o) => o.name.toLowerCase() === orgName.toLowerCase());
            if (!org) return htmlReply(renderMessagePage(ctx, "not found", "Organization not found."), 404);
            if (!canAdminOrg(postSnap, org, actor, admin)) {
              return htmlReply(renderMessagePage(ctx, "forbidden", "Organization administrator access required."), 403);
            }
            await deps.backend.addOrgMember(orgName, form.username ?? "", actor, req.signal);
            logAudit("org.member.add", { org: orgName, username: form.username });
            return redirectTo(`/orgs/${encodeURIComponent(orgName)}/settings/members`, `Added ${form.username}`);
          }
          const orgMemRm = /^\/orgs\/([^/]+)\/settings\/members\/([^/]+)\/remove$/.exec(path);
          if (orgMemRm) {
            const orgName = safeDecodeSegment(orgMemRm[1]!);
            const postSnap = await getPostSnap();
            const org = postSnap.orgs.find((o) => o.name.toLowerCase() === orgName.toLowerCase());
            if (!org) return htmlReply(renderMessagePage(ctx, "not found", "Organization not found."), 404);
            if (!canAdminOrg(postSnap, org, actor, admin)) {
              return htmlReply(renderMessagePage(ctx, "forbidden", "Organization administrator access required."), 403);
            }
            await deps.backend.removeOrgMember(orgName, safeDecodeSegment(orgMemRm[2]!), actor, req.signal);
            return redirectTo(`/orgs/${encodeURIComponent(orgName)}/settings/members`, "Removed member");
          }

          if (path === "/-/mirrors/namespace") {
            const targetOwner = (form.owner || actor).trim();
            let allowed = admin || targetOwner.toLowerCase() === actor.toLowerCase();
            if (!allowed) {
              const postSnap = await getPostSnap();
              const org = postSnap.orgs.find((o) => o.name.toLowerCase() === targetOwner.toLowerCase());
              allowed = Boolean(org && canAdminOrg(postSnap, org, actor, admin));
            }
            if (!allowed) {
              return htmlReply(renderMessagePage(ctx, "forbidden", "Not authorized to configure mirror namespace for this owner."), 403);
            }
            await deps.backend.setOwnerMirrorNamespace(targetOwner, form.namespace ?? "", req.signal);
            logAudit("mirror.namespace", { owner: targetOwner, namespace: form.namespace });
            return redirectTo(safeBack(form.back, "/-/settings/mirrors"), "Updated default mirror namespace");
          }

          if (path === "/-/mirrors/hostkey") {
            if (!admin) return htmlReply(renderMessagePage(ctx, "forbidden", "Only site admins may trust host keys."), 403);
            await deps.backend.trustMirrorHostkey(form.host ?? "", form.key_type ?? "ssh-ed25519", form.fingerprint ?? "", req.signal);
            logAudit("mirror.hostkey.trust", { host: form.host });
            return redirectTo(safeBack(form.back, "/-/admin/mirrors"), `Trusted SSH host key for ${form.host}`);
          }

          if (path === "/-/settings/profile") {
            await deps.backend.updateUserProfile(
              actor,
              {
                full_name: form.full_name,
                bio: form.bio,
                location: form.location,
                website: form.website,
                radicle_did: form.radicle_did !== undefined ? form.radicle_did || null : undefined,
              },
              req.signal,
            );
            logAudit("user.profile.update");
            return redirectTo("/-/settings", "Updated profile");
          }

          if (path === "/-/settings/ssh-keys/add") {
            await deps.backend.addSshKey(actor, form.title ?? "", form.key ?? "", req.signal);
            logAudit("user.ssh_key.add", { title: form.title });
            return redirectTo("/-/settings/keys", `Added SSH key ${form.title}`);
          }
          const sshDel = /^\/-\/settings\/ssh-keys\/([^/]+)\/delete$/.exec(path);
          if (sshDel) {
            await deps.backend.deleteSshKey(actor, decodeURIComponent(sshDel[1]!), req.signal);
            logAudit("user.ssh_key.delete");
            return redirectTo("/-/settings/keys", "Deleted SSH key");
          }
          if (path === "/-/settings/gpg-keys/add") {
            const keyId = form.key_id || form.key || "";
            await deps.backend.addGpgKey(actor, keyId, form.email ?? "", req.signal);
            logAudit("user.gpg_key.add", { key_id: keyId });
            return redirectTo("/-/settings/keys", `Added GPG key ${keyId}`);
          }
          const gpgDel = /^\/-\/settings\/gpg-keys\/([^/]+)\/delete$/.exec(path);
          if (gpgDel) {
            await deps.backend.deleteGpgKey(actor, decodeURIComponent(gpgDel[1]!), req.signal);
            return redirectTo("/-/settings/keys", "Deleted GPG key");
          }
          if (path === "/-/settings/tokens/create") {
            const issued = await deps.backend.createAccessToken(actor, form.name ?? "", splitCsv(form.scopes), req.signal);
            logAudit("user.token.create", { name: form.name });
            return redirectTo("/-/settings/tokens", `Generated token ${form.name}`, stashIssued(actor, issued));
          }
          const tokRev = /^\/-\/settings\/tokens\/([^/]+)\/revoke$/.exec(path);
          if (tokRev) {
            await deps.backend.revokeAccessToken(actor, decodeURIComponent(tokRev[1]!), req.signal);
            logAudit("user.token.revoke");
            return redirectTo("/-/settings/tokens", "Revoked access token");
          }

          // Repository-scoped POST actions: /:ownerPath/:repo/-/<action> (plus legacy /:owner/:repo/<action>)
          const parsedAction = splitRepoActionPath(path);
          let repoPostMatch = parsedAction;
          if (!repoPostMatch && !path.startsWith("/-/")) {
            const legacyPost = /^\/([^/]+)\/([^/]+)\/(.+)$/.exec(path);
            if (legacyPost) {
              repoPostMatch = {
                owner: safeDecodeSegment(legacyPost[1]!),
                repoName: safeDecodeSegment(legacyPost[2]!),
                rest: legacyPost[3]!,
              };
            }
          }
          if (repoPostMatch) {
            const { owner, repoName, rest } = repoPostMatch;
            const postSnap = await getPostSnap();
            const targetRepo = postSnap.repos.find(
              (r) => r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === repoName.toLowerCase(),
            );
            if (rest === "settings" || rest.startsWith("settings/")) {
              if (!targetRepo) {
                return htmlReply(renderMessagePage(ctx, "not found", "Repository not found."), 404);
              }
              if (!canAdminRepo(postSnap, targetRepo, actor, admin)) {
                return htmlReply(renderMessagePage(ctx, "forbidden", "Repository administrator access required."), 403);
              }
            } else if (targetRepo && !canReadRepo(postSnap, targetRepo, actor, admin)) {
              return htmlReply(renderMessagePage(ctx, "forbidden", "This repository is private."), 403);
            }
            const base = repoHref(owner, repoName);
            const sub = `${base}/-`;

            if (rest === "star") {
              await deps.backend.toggleStar(owner, repoName, actor, req.signal);
              return redirectTo(safeBack(form.back, base), "Updated star");
            }
            if (rest === "watch") {
              await deps.backend.toggleWatch(owner, repoName, actor, req.signal);
              return redirectTo(safeBack(form.back, base), "Updated watch subscription");
            }
            if (rest === "fork") {
              const fork = await deps.backend.forkRepo(owner, repoName, actor, req.signal);
              logAudit("repo.fork", { source: `${owner}/${repoName}`, fork: `${fork.owner}/${fork.name}` });
              return redirectTo(repoHref(fork.owner, fork.name), `Forked to ${fork.owner}/${fork.name}`);
            }

            if (rest === "branches/create") {
              const branchName = form.branch || form.name || "";
              const fromRef = form.from_ref || form.from || "main";
              await deps.backend.createBranch(owner, repoName, branchName, fromRef, actor, req.signal);
              logAudit("branch.create", { repo: `${owner}/${repoName}`, branch: branchName });
              return redirectTo(`${sub}/branches`, `Created branch ${branchName}`);
            }
            const brDel = /^branches\/(.+)\/delete$/.exec(rest);
            if (brDel) {
              const b = decodeURIComponent(brDel[1]!);
              await deps.backend.deleteBranch(owner, repoName, b, actor, req.signal);
              logAudit("branch.delete", { repo: `${owner}/${repoName}`, branch: b });
              return redirectTo(`${sub}/branches`, `Deleted branch ${b}`);
            }

            if (rest === "files/save") {
              await deps.backend.saveFile(owner, repoName, form.path ?? "", form.content ?? "", form.message ?? "", actor, req.signal);
              logAudit("file.save", { repo: `${owner}/${repoName}`, path: form.path });
              const snapAfter = await deps.backend.snapshot(req.signal);
              const targetRepo = snapAfter.repos.find(
                (r) => r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === repoName.toLowerCase(),
              );
              const defBranch = targetRepo?.default_branch ?? "main";
              return redirectTo(`${sub}/blob/${encodeURIComponent(defBranch)}/${form.path}`, `Committed ${form.path}`);
            }
            if (rest === "files/delete") {
              await deps.backend.deleteFile(owner, repoName, form.path ?? "", form.message ?? "", actor, req.signal);
              logAudit("file.delete", { repo: `${owner}/${repoName}`, path: form.path });
              return redirectTo(base, `Deleted ${form.path}`);
            }

            if (rest === "issues/create") {
              const issue = await deps.backend.createIssue(
                owner,
                repoName,
                form.title ?? "",
                form.body ?? "",
                splitCsv(form.labels),
                form.milestone || null,
                actor,
                req.signal,
              );
              logAudit("issue.create", { repo: `${owner}/${repoName}`, number: issue.number });
              return redirectTo(`${sub}/issues/${issue.number}`, `Opened issue #${issue.number}`);
            }
            const issueComment = /^issues\/(\d+)\/comment$/.exec(rest);
            if (issueComment) {
              const n = Number(issueComment[1]);
              await deps.backend.commentIssue(owner, repoName, n, form.body ?? "", actor, req.signal);
              logAudit("issue.comment", { repo: `${owner}/${repoName}`, number: n });
              return redirectTo(`${sub}/issues/${n}`, "Added comment");
            }
            const issueState = /^issues\/(\d+)\/(close|reopen)$/.exec(rest);
            if (issueState) {
              const n = Number(issueState[1]);
              const next = issueState[2] === "close" ? "closed" : "open";
              await deps.backend.setIssueState(owner, repoName, n, next, actor, req.signal);
              logAudit(`issue.${issueState[2]}`, { repo: `${owner}/${repoName}`, number: n });
              return redirectTo(`${sub}/issues/${n}`, `Issue #${n} ${next}`);
            }
            const issueMeta = /^issues\/(\d+)\/meta$/.exec(rest);
            if (issueMeta) {
              const n = Number(issueMeta[1]);
              await deps.backend.updateIssueMeta(
                owner,
                repoName,
                n,
                {
                  title: form.title,
                  labels: form.labels !== undefined ? splitCsv(form.labels) : undefined,
                  milestone: form.milestone !== undefined ? form.milestone || null : undefined,
                  assignees: form.assignees !== undefined ? splitCsv(form.assignees) : undefined,
                },
                actor,
                req.signal,
              );
              logAudit("issue.meta.update", { repo: `${owner}/${repoName}`, number: n });
              return redirectTo(`${sub}/issues/${n}`, `Updated issue #${n}`);
            }

            if (rest === "patches/create" || rest === "pulls/create") {
              const patch = await deps.backend.createPatch(
                owner,
                repoName,
                form.title ?? "",
                form.body ?? "",
                form.head_branch ?? "",
                form.base_branch ?? "main",
                actor,
                req.signal,
              );
              logAudit("patch.create", { repo: `${owner}/${repoName}`, number: patch.number });
              return redirectTo(`${sub}/patches/${patch.number}`, `Opened patch #${patch.number}`);
            }
            const patchRev = /^(?:patches|pulls)\/(\d+)\/review$/.exec(rest);
            if (patchRev) {
              const n = Number(patchRev[1]);
              const verdict =
                form.verdict === "approved" || form.verdict === "changes_requested" ? form.verdict : "comment";
              await deps.backend.reviewPatch(
                owner,
                repoName,
                n,
                verdict,
                form.body ?? "",
                form.path || null,
                form.line ? Number(form.line) : null,
                actor,
                req.signal,
              );
              logAudit("patch.review", { repo: `${owner}/${repoName}`, number: n, verdict });
              return redirectTo(safeBack(form.back, `${sub}/patches/${n}`), `Submitted review (${verdict.replace("_", " ")})`);
            }
            const patchMerge = /^(?:patches|pulls)\/(\d+)\/merge$/.exec(rest);
            if (patchMerge) {
              const n = Number(patchMerge[1]);
              const method = form.method === "squash" || form.method === "rebase" ? form.method : "merge";
              await deps.backend.mergePatch(owner, repoName, n, method, actor, req.signal);
              logAudit("patch.merge", { repo: `${owner}/${repoName}`, number: n, method });
              return redirectTo(`${sub}/patches/${n}`, `Merged patch #${n} (${method})`);
            }
            const patchClose = /^(?:patches|pulls)\/(\d+)\/close$/.exec(rest);
            if (patchClose) {
              const n = Number(patchClose[1]);
              await deps.backend.closePatch(owner, repoName, n, actor, req.signal);
              logAudit("patch.close", { repo: `${owner}/${repoName}`, number: n });
              return redirectTo(`${sub}/patches/${n}`, `Closed patch #${n}`);
            }
            const patchReopen = /^(?:patches|pulls)\/(\d+)\/reopen$/.exec(rest);
            if (patchReopen) {
              const n = Number(patchReopen[1]);
              await deps.backend.reopenPatch(owner, repoName, n, actor, req.signal);
              logAudit("patch.reopen", { repo: `${owner}/${repoName}`, number: n });
              return redirectTo(`${sub}/patches/${n}`, `Reopened patch #${n}`);
            }
            const patchMeta = /^(?:patches|pulls)\/(\d+)\/meta$/.exec(rest);
            if (patchMeta) {
              const n = Number(patchMeta[1]);
              await deps.backend.updatePatchMeta(
                owner,
                repoName,
                n,
                {
                  title: form.title,
                  labels: form.labels !== undefined ? splitCsv(form.labels) : undefined,
                },
                actor,
                req.signal,
              );
              logAudit("patch.meta.update", { repo: `${owner}/${repoName}`, number: n });
              return redirectTo(`${sub}/patches/${n}`, `Updated patch #${n}`);
            }

            if (rest === "releases/create") {
              const rel = await deps.backend.createRelease(
                owner,
                repoName,
                form.tag_name ?? "",
                form.title ?? "",
                form.body ?? "",
                form.prerelease === "1",
                form.draft === "1",
                actor,
                req.signal,
              );
              logAudit("release.create", { repo: `${owner}/${repoName}`, tag: rel.tag_name });
              return redirectTo(`${sub}/releases`, `Published release ${rel.tag_name}`);
            }
            const relDel = /^releases\/([^/]+)\/delete$/.exec(rest);
            if (relDel) {
              await deps.backend.deleteRelease(owner, repoName, decodeURIComponent(relDel[1]!), actor, req.signal);
              logAudit("release.delete", { repo: `${owner}/${repoName}` });
              return redirectTo(`${sub}/releases`, "Deleted release");
            }

            if (rest === "wiki/save") {
              const p = await deps.backend.saveWikiPage(owner, repoName, form.slug ?? "", form.title ?? "", form.content ?? "", actor, req.signal);
              logAudit("wiki.save", { repo: `${owner}/${repoName}`, slug: p.slug });
              return redirectTo(`${sub}/wiki?view=pages&page=${encodeURIComponent(p.slug)}`, `Saved wiki page ${p.title}`);
            }
            const wikiDel = /^wiki\/([^/]+)\/delete$/.exec(rest);
            if (wikiDel) {
              await deps.backend.deleteWikiPage(owner, repoName, decodeURIComponent(wikiDel[1]!), actor, req.signal);
              return redirectTo(`${sub}/wiki?view=pages`, "Deleted wiki page");
            }

            if (rest === "settings/options") {
              await deps.backend.updateRepo(
                owner,
                repoName,
                {
                  description: form.description ?? "",
                  website: form.website ?? "",
                  default_branch: form.default_branch,
                  private: form.private === "1",
                  archived: form.archived === "1",
                  topics: splitCsv(form.topics),
                },
                actor,
                req.signal,
              );
              logAudit("repo.update", { repo: `${owner}/${repoName}` });
              return redirectTo(`${sub}/settings`, "Saved repository options");
            }
            if (rest === "settings/move") {
              const dstOwner = joinOwnerPath(form.target_root || owner, form.target_folder || "");
              const dstName = (form.target_name || repoName).trim();
              const moved = await deps.backend.moveRepo(owner, repoName, dstOwner, dstName, actor, req.signal);
              logAudit("repo.move", { from: `${owner}/${repoName}`, to: `${moved.owner}/${moved.name}` });
              return redirectTo(repoHref(moved.owner, moved.name), `Moved to ${moved.owner}/${moved.name}`);
            }
            if (rest === "settings/delete") {
              await deps.backend.deleteRepo(owner, repoName, actor, req.signal);
              logAudit("repo.delete", { repo: `${owner}/${repoName}` });
              return redirectTo("/", `Deleted ${owner}/${repoName}`);
            }

            // Two-Way Mirror mutations
            if (rest === "settings/mirrors/probe") {
              const probe = await deps.backend.probeMirror(owner, repoName, form.url ?? "", req.signal);
              logAudit("mirror.probe", { repo: `${owner}/${repoName}`, url: form.url, kind: probe.kind });
              return redirectTo(`${sub}/settings/mirrors`, `Probe complete: ${probe.reason}`);
            }
            if (rest === "settings/mirrors/save") {
              const mode: MirrorMode = form.mode === "push" || form.mode === "pull" ? form.mode : "two-way";
              await deps.backend.saveMirrorLink(owner, repoName, form.url ?? "", mode, actor, req.signal);
              logAudit("mirror.save", { repo: `${owner}/${repoName}`, url: form.url, mode });
              return redirectTo(`${sub}/settings/mirrors`, `Saved ${mode} mirror target`);
            }
            if (rest === "settings/mirrors/remove") {
              await deps.backend.removeMirrorLink(owner, repoName, form.url ?? "", actor, req.signal);
              logAudit("mirror.remove", { repo: `${owner}/${repoName}`, url: form.url });
              return redirectTo(`${sub}/settings/mirrors`, "Removed mirror target");
            }
            if (rest === "settings/mirrors/sync") {
              await deps.backend.syncMirror(owner, repoName, req.signal);
              logAudit("mirror.sync", { repo: `${owner}/${repoName}` });
              return redirectTo(safeBack(form.back, `${sub}/settings/mirrors`), `Triggered mirror sync for ${owner}/${repoName}`);
            }

            // Radicle settings mutation
            if (rest === "settings/radicle") {
              const scope = form.scope === "followed" ? "followed" : "all";
              await deps.backend.updateRadicleSettings(owner, repoName, form.publish === "1", scope, req.signal);
              logAudit("radicle.settings", { repo: `${owner}/${repoName}`, publish: form.publish === "1", scope });
              return redirectTo(`${sub}/settings/radicle`, "Saved Radicle publishing settings");
            }

            // Labels & Milestones
            if (rest === "settings/labels/add") {
              await deps.backend.createLabel(owner, repoName, form.name ?? "", form.color || "#2f81f7", form.description ?? "", actor, req.signal);
              return redirectTo(`${sub}/settings/labels`, `Created label ${form.name}`);
            }
            const lblDel = /^settings\/labels\/([^/]+)\/delete$/.exec(rest);
            if (lblDel) {
              await deps.backend.deleteLabel(owner, repoName, decodeURIComponent(lblDel[1]!), actor, req.signal);
              return redirectTo(`${sub}/settings/labels`, "Deleted label");
            }
            if (rest === "settings/milestones/add") {
              await deps.backend.createMilestone(owner, repoName, form.title ?? "", form.due_on || null, actor, req.signal);
              return redirectTo(`${sub}/settings/labels`, `Created milestone ${form.title}`);
            }
            const msDel = /^settings\/milestones\/([^/]+)\/delete$/.exec(rest);
            if (msDel) {
              await deps.backend.deleteMilestone(owner, repoName, decodeURIComponent(msDel[1]!), actor, req.signal);
              return redirectTo(`${sub}/settings/labels`, "Deleted milestone");
            }

            // Branch protections, collaborators, webhooks, deploy keys
            if (rest === "settings/branches/add") {
              await deps.backend.addBranchProtection(
                owner,
                repoName,
                form.branch_pattern ?? "",
                form.block_force_push === "1",
                Number(form.require_approvals || 0),
                form.require_ci === "1",
                actor,
                req.signal,
              );
              logAudit("branch_protection.add", { repo: `${owner}/${repoName}`, pattern: form.branch_pattern });
              return redirectTo(`${sub}/settings/branches`, `Protected branch ${form.branch_pattern}`);
            }
            const bpDel = /^settings\/branches\/([^/]+)\/delete$/.exec(rest);
            if (bpDel) {
              await deps.backend.deleteBranchProtection(owner, repoName, decodeURIComponent(bpDel[1]!), actor, req.signal);
              return redirectTo(`${sub}/settings/branches`, "Deleted branch protection");
            }
            if (rest === "settings/collaborators/add") {
              const perm = form.permission === "read" || form.permission === "admin" ? form.permission : "write";
              await deps.backend.addCollaborator(owner, repoName, form.username ?? "", perm, actor, req.signal);
              return redirectTo(`${sub}/settings/collaborators`, `Added collaborator ${form.username}`);
            }
            const colDel = /^settings\/collaborators\/([^/]+)\/remove$/.exec(rest);
            if (colDel) {
              await deps.backend.removeCollaborator(owner, repoName, decodeURIComponent(colDel[1]!), actor, req.signal);
              return redirectTo(`${sub}/settings/collaborators`, "Removed collaborator");
            }
            if (rest === "settings/hooks/add") {
              await deps.backend.addWebhook(owner, repoName, form.url ?? "", splitCsv(form.events), actor, req.signal);
              return redirectTo(`${sub}/settings/hooks`, "Added webhook");
            }
            const hookDel = /^settings\/hooks\/([^/]+)\/delete$/.exec(rest);
            if (hookDel) {
              await deps.backend.deleteWebhook(owner, repoName, decodeURIComponent(hookDel[1]!), actor, req.signal);
              return redirectTo(`${sub}/settings/hooks`, "Deleted webhook");
            }
            if (rest === "settings/keys/add") {
              await deps.backend.addDeployKey(owner, repoName, form.title ?? "", form.key ?? "", form.read_only === "1", actor, req.signal);
              return redirectTo(`${sub}/settings/hooks`, `Added deploy key ${form.title}`);
            }
            const dkDel = /^settings\/keys\/([^/]+)\/delete$/.exec(rest);
            if (dkDel) {
              await deps.backend.deleteDeployKey(owner, repoName, decodeURIComponent(dkDel[1]!), actor, req.signal);
              return redirectTo(`${sub}/settings/hooks`, "Deleted deploy key");
            }
          }

          return htmlReply(renderMessagePage(ctx, "not found", "Unknown action."), 404);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return redirectTo(safeBack(form.back, "/"), `Error: ${msg}`);
        }
      }

      return htmlReply(renderMessagePage(ctx, "method not allowed", "Method not allowed."), 405);
    },
    deps.audit,
  );
}

if (import.meta.main) {
  const fixturesDir = resolve(dirname(import.meta.path), "../fixtures");
  const config = loadBaseConfig("git", DEFAULT_PORT, fixturesDir);
  const assets = loadSiteUi(config.siteUiDir);
  const backend: GitBackend =
    config.mode === "live"
      ? process.env.VECO_SOCKET || process.env.VECO_API
        ? new VecoGitBackend()
        : process.env.GITEA_DB
          ? new GiteaServerBackend()
          : new LiveGitBackend()
      : new FixtureGitBackend(config.fixturesDir);
  const origin = process.env.GIT_ORIGIN || (process.env.GIT_DOMAIN ? `https://${process.env.GIT_DOMAIN}` : undefined);
  if (backend instanceof LiveGitBackend) {
    void backend.syncAuthorizedKeys().catch(() => {});
  }
  const handler = createGitApp({ config, assets, backend, origin });
  serveWebApp(config, handler);
}

import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function sha256Fingerprint(pubKey: string): string {
  const parts = pubKey.trim().split(/\s+/);
  const b64 = parts[1] ?? pubKey.trim();
  const digest = createHash("sha256").update(Buffer.from(b64, "base64")).digest("base64").replace(/=+$/, "");
  return `SHA256:${digest}`;
}

function stableRepoId(owner: string, name: string): number {
  const hex = createHash("sha256").update(`${owner.toLowerCase()}/${name.toLowerCase()}`, "utf8").digest("hex").slice(0, 8);
  return (Number.parseInt(hex, 16) % 899_999) + 100_000;
}

function writeJsonAtomic(path: string, data: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

function writeForgeMeta(gitDir: string, meta: Record<string, unknown>): void {
  const hash = Bun.spawnSync(["git", "--git-dir", gitDir, "hash-object", "-w", "--stdin"], {
    stdin: Buffer.from(JSON.stringify(meta, null, 2), "utf8"),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (hash.exitCode !== 0) {
    throw new Error(`hash-object failed for ${gitDir}: ${hash.stderr.toString("utf8")}`);
  }
  const oid = hash.stdout.toString("utf8").trim();
  const upd = Bun.spawnSync(["git", "--git-dir", gitDir, "update-ref", "refs/forge/meta", oid], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (upd.exitCode !== 0) {
    throw new Error(`update-ref failed for ${gitDir}: ${upd.stderr.toString("utf8")}`);
  }
}

function iso(unix: number | null | undefined): string {
  return unix ? new Date(unix * 1000).toISOString().replace(/\.\d{3}Z$/, "Z") : new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function readJsonSafe<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function migrateGiteaDb(dbPath: string, reposDir: string): { users: number; orgs: number; repos: number } {
  const stateDir = join(reposDir, ".forge");
  mkdirSync(stateDir, { recursive: true });
  const mirrorCfg = process.env.MIRROR_CONFIG || "/var/lib/git-mirror-config";
  const radSync = process.env.RADICLE_SYNC_STATE || "/var/lib/radicle-sync";

  const db = new Database(dbPath, { readonly: true });
  try {
    const userRows = db
      .query(
        "select id, name, lower_name, coalesce(full_name, '') as full_name, coalesce(email, '') as email, " +
          "coalesce(description, '') as bio, coalesce(location, '') as location, coalesce(website, '') as website, " +
          "is_admin, created_unix, type, visibility from user order by id",
      )
      .all() as Array<Record<string, any>>;

    const keyRows = db
      .query("select owner_id, id, name, content, type, mode, created_unix from public_key order by id")
      .all() as Array<Record<string, any>>;

    const users: any[] = [];
    const orgs: any[] = [];
    const userById = new Map<number, string>();
    for (const u of userRows) userById.set(u.id, u.name);

    for (const u of userRows) {
      if (u.type === 1) {
        const members = (
          db.query("select u.name from org_user ou join user u on u.id = ou.uid where ou.org_id = ?").all(u.id) as Array<{ name: string }>
        ).map((m) => m.name);
        const teamRows = db
          .query("select id, name, authorize from team where org_id = ? order by id")
          .all(u.id) as Array<{ id: number; name: string; authorize: number }>;
        const teams = teamRows.map((t) => {
          const tMembers = (
            db.query("select u.name from team_user tu join user u on u.id = tu.uid where tu.team_id = ?").all(t.id) as Array<{ name: string }>
          ).map((m) => m.name);
          const perm = t.authorize >= 3 || t.name.toLowerCase() === "owners" ? "admin" : t.authorize === 2 ? "write" : "read";
          return { name: t.name, permission: perm, members: tMembers };
        });
        const vis = u.visibility === 2 ? "private" : u.visibility === 1 ? "limited" : "public";
        const mirrorNs = readJsonSafe<{ namespace?: string }>(join(mirrorCfg, "owners", `${u.lower_name}.json`), {}).namespace ?? null;
        orgs.push({
          name: u.name,
          full_name: u.full_name,
          description: u.bio,
          website: u.website,
          visibility: vis,
          mirror_namespace: mirrorNs,
          members,
          teams,
        });
      } else if (u.type === 0 && !["git-ui", "git-mirror", "radicle"].includes(u.lower_name)) {
        const sshKeys = keyRows
          .filter((k) => k.owner_id === u.id && k.type === 1)
          .map((k) => {
            const parts = String(k.content || "").trim().split(/\s+/);
            const pub = parts.length >= 2 ? `${parts[0]} ${parts[1]}` : String(k.content || "").trim();
            return {
              id: `ssh-${k.id}`,
              title: k.name,
              fingerprint: sha256Fingerprint(pub),
              key_type: parts[0] || "ssh-ed25519",
              public_key: pub,
              created_at: iso(k.created_unix),
            };
          });
        const mirrorNs = readJsonSafe<{ namespace?: string }>(join(mirrorCfg, "owners", `${u.lower_name}.json`), {}).namespace ?? null;
        users.push({
          username: u.name,
          full_name: u.full_name || u.name,
          email: u.email,
          bio: u.bio,
          location: u.location,
          website: u.website,
          is_admin: Boolean(u.is_admin),
          radicle_did: null,
          mirror_namespace: mirrorNs,
          created_at: iso(u.created_unix),
          ssh_keys: sshKeys,
          gpg_keys: [],
          tokens: [],
        });
      }
    }

    writeJsonAtomic(join(stateDir, "users.json"), users);
    writeJsonAtomic(join(stateDir, "orgs.json"), orgs);

    const repoRows = db
      .query(
        "select id, owner_name, lower_name, name, coalesce(description, '') as description, coalesce(website, '') as website, " +
          "is_private, is_archived, coalesce(topics, '[]') as topics, num_forks from repository order by id",
      )
      .all() as Array<Record<string, any>>;

    let migratedRepos = 0;
    for (const r of repoRows) {
      const gitDir = join(reposDir, r.owner_name.toLowerCase(), `${r.lower_name}.git`);
      if (!existsSync(join(gitDir, "HEAD"))) continue;

      let topics: string[] = [];
      try {
        const parsed = JSON.parse(r.topics || "[]");
        if (Array.isArray(parsed)) topics = parsed.filter((t): t is string => typeof t === "string");
      } catch {}

      const labelRows = db
        .query("select id, name, color, coalesce(description, '') as description from label where repo_id = ?")
        .all(r.id) as Array<{ id: number; name: string; color: string; description: string }>;
      const labelById = new Map(labelRows.map((l) => [l.id, l.name]));

      const msRows = db
        .query("select id, name, is_closed, deadline_unix from milestone where repo_id = ?")
        .all(r.id) as Array<{ id: number; name: string; is_closed: number; deadline_unix: number }>;
      const msById = new Map(msRows.map((m) => [m.id, m.name]));

      const issueRows = db
        .query(
          'select i.id, i."index" as num, i.name as title, coalesce(i.content, \'\') as body, i.is_closed, i.is_pull, ' +
            "i.poster_id, i.milestone_id, i.created_unix, i.updated_unix, p.head_branch, p.base_branch, p.has_merged " +
            "from issue i left join pull_request p on p.issue_id = i.id where i.repo_id = ? order by i.\"index\"",
        )
        .all(r.id) as Array<Record<string, any>>;

      const issues: any[] = [];
      const patches: any[] = [];
      let nextNum = 1;
      for (const i of issueRows) {
        nextNum = Math.max(nextNum, Number(i.num) + 1);
        const iLabels = (
          db.query("select label_id from issue_label where issue_id = ?").all(i.id) as Array<{ label_id: number }>
        )
          .map((x) => labelById.get(x.label_id))
          .filter(Boolean);
        const iComments = (
          db
            .query("select id, poster_id, coalesce(content, '') as body, created_unix from comment where issue_id = ? and type = 0 order by id")
            .all(i.id) as Array<Record<string, any>>
        ).map((c) => ({
          id: `c-${c.id}`,
          author: userById.get(c.poster_id) || "ghost",
          body: c.body,
          created_at: iso(c.created_unix),
        }));
        if (i.is_pull) {
          patches.push({
            number: i.num,
            title: i.title,
            body: i.body,
            state: i.has_merged ? "merged" : i.is_closed ? "closed" : "open",
            author: userById.get(i.poster_id) || "ghost",
            head_branch: i.head_branch || "main",
            base_branch: i.base_branch || "main",
            head_sha: "",
            base_sha: "",
            mergeable: !i.is_closed && !i.has_merged,
            labels: iLabels,
            milestone: msById.get(i.milestone_id) || null,
            assignees: [],
            checks: [],
            reviews: [],
            comments: iComments,
            files: [],
            commits: [],
            created_at: iso(i.created_unix),
            updated_at: iso(i.updated_unix),
          });
        } else {
          issues.push({
            number: i.num,
            title: i.title,
            body: i.body,
            state: i.is_closed ? "closed" : "open",
            author: userById.get(i.poster_id) || "ghost",
            labels: iLabels,
            milestone: msById.get(i.milestone_id) || null,
            assignees: [],
            comments: iComments,
            created_at: iso(i.created_unix),
            updated_at: iso(i.updated_unix),
          });
        }
      }

      const collabs = (
        db.query("select user_id, mode from collaboration where repo_id = ?").all(r.id) as Array<{ user_id: number; mode: number }>
      ).map((c) => ({
        username: userById.get(c.user_id) || "ghost",
        permission: c.mode >= 3 ? "admin" : c.mode === 2 ? "write" : "read",
      }));

      const deployKeys = (
        db
          .query(
            "select dk.id, dk.name, dk.mode, pk.content, dk.created_unix from deploy_key dk join public_key pk on pk.id = dk.key_id where dk.repo_id = ?",
          )
          .all(r.id) as Array<Record<string, any>>
      ).map((dk) => {
        const parts = String(dk.content || "").trim().split(/\s+/);
        const pub = parts.length >= 2 ? `${parts[0]} ${parts[1]}` : String(dk.content || "").trim();
        return {
          id: `dk-${dk.id}`,
          title: dk.name,
          fingerprint: sha256Fingerprint(pub),
          public_key: pub,
          read_only: dk.mode <= 1,
          created_at: iso(dk.created_unix),
        };
      });

      const mirrorRaw = readJsonSafe<{ links?: Array<{ url: string; mode: string; added?: number }> }>(
        join(mirrorCfg, "links", `${r.id}.json`),
        {},
      );
      const mirrorLinks = (mirrorRaw.links ?? []).map((l) => ({
        id: createHash("sha256").update(l.url, "utf8").digest("hex").slice(0, 12),
        url: l.url,
        mode: l.mode === "pull" || l.mode === "two-way" ? l.mode : "push",
        status: "pending",
        message: "migrated from gitea",
        last_sync: null,
        diverged: [],
        ahead: [],
        extra: [],
        added_at: iso(l.added),
      }));

      const ridFile = join(radSync, "repos", String(r.id), "rid");
      const withdrawnFile = join(radSync, "repos", String(r.id), "withdrawn");
      const radSettings = readJsonSafe<{ publish?: boolean; scope?: string }>(join(radSync, "settings", `${r.id}.json`), {});
      const radRid = existsSync(ridFile) ? readFileSync(ridFile, "utf8").trim() || null : null;

      const meta = {
        id: Number(r.id) || stableRepoId(r.owner_name, r.name),
        uuid: randomUUID(),
        owner: r.owner_name,
        name: r.name,
        description: r.description,
        website: r.website,
        private: Boolean(r.is_private),
        archived: Boolean(r.is_archived),
        topics,
        stars: [],
        watchers: [],
        forks: Number(r.num_forks || 0),
        next_issue_number: nextNum,
        issues,
        patches,
        releases_meta: {},
        labels: labelRows.map((l) => {
          const c = String(l.color || "2f81f7");
          return { name: String(l.name || ""), color: c.startsWith("#") ? c : `#${c}`, description: String(l.description || "") };
        }),
        milestones: msRows.map((m) => ({ title: m.name, state: m.is_closed ? "closed" : "open", due_on: m.deadline_unix ? iso(m.deadline_unix) : null })),
        collaborators: collabs,
        branch_protections: [],
        webhooks: [],
        deploy_keys: deployKeys,
        mirror_links: mirrorLinks,
        radicle: {
          publish: radSettings.publish !== false,
          scope: radSettings.scope === "followed" ? "followed" : "all",
          rid: radRid,
          published: Boolean(radRid) && !existsSync(withdrawnFile),
          seeds: [],
          updated: null,
          blocked: [],
        },
      };
      writeForgeMeta(gitDir, meta);
      migratedRepos++;
    }

    const authKeysPath = process.env.GIT_AUTHORIZED_KEYS;
    const sshServeBin = process.env.GIT_SSH_SERVE_BIN;
    if (authKeysPath && sshServeBin) {
      const opts = "no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty";
      const lines: string[] = [];
      for (const u of users) {
        for (const k of u.ssh_keys) {
          if (k.public_key) lines.push(`command="${sshServeBin} user ${u.username}",${opts} ${k.public_key}`);
        }
      }
      mkdirSync(dirname(authKeysPath), { recursive: true });
      const tmp = `${authKeysPath}.tmp.${process.pid}`;
      writeFileSync(tmp, lines.length ? `${lines.join("\n")}\n` : "", { encoding: "utf8", mode: 0o640 });
      renameSync(tmp, authKeysPath);
    }

    return { users: users.length, orgs: orgs.length, repos: migratedRepos };
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const [dbPath, reposDir] = process.argv.slice(2);
  if (!dbPath || !reposDir) {
    console.error("usage: migrate-gitea-db.ts <gitea.db> <repositories-dir>");
    process.exit(2);
  }
  const summary = migrateGiteaDb(dbPath, reposDir);
  console.log(`migrated ${summary.users} users, ${summary.orgs} orgs, ${summary.repos} repos into ${reposDir}`);
}

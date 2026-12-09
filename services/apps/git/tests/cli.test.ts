import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveGitBackend } from "../src/live-backend";

function makeMockRad(dir: string) {
  const bin = join(dir, "rad");
  const log = join(dir, "rad.log");
  const script = `#!/bin/sh
echo "$*" >> ${JSON.stringify(log)}
case "$*" in
  "self --alias")
    echo "hive.radicle"
    ;;
  "self --did")
    echo "did:key:z6MkrLMMsiPWUcNPHcRajuMi9mDfYckSoJyPwwnknocNYPm7"
    ;;
  "ls --all")
    echo "warp rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5 public Mesh VPN"
    ;;
  "node config")
    echo '{"node":{"preferredSeeds":["z6Mkr@seed.radicle.garden:8776"]}}'
    ;;
  "issue list --all --repo"*)
    echo "│ abcdef1 │ CLI created issue │ alice │ open │"
    ;;
  "patch list --all --repo"*)
    echo "│ 1234567 │ CLI created patch │ bob │ open │"
    ;;
  "inspect --rid")
    echo "rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5"
    ;;
  "issue open"*)
    echo "Opened issue 9f8e7d6c5b4a"
    ;;
  *)
    echo "ok"
    ;;
esac
exit 0
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return { bin, log };
}

function makeMockKeyscan(dir: string) {
  const bin = join(dir, "ssh-keyscan");
  const log = join(dir, "keyscan.log");
  const script = `#!/bin/sh
echo "$*" >> ${JSON.stringify(log)}
echo "codeberg.org ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyData123456"
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return { bin, log };
}

function makeMockSsh(dir: string, mirrorTarget: string, gitBin: string) {
  const binDir = join(dir, "ssh-bin");
  const bin = join(binDir, "ssh");
  const script = `#!/bin/sh
cmd=""
for arg in "$@"; do
  cmd="$arg"
done
case "$cmd" in
  git-upload-pack*)
    exec ${JSON.stringify(gitBin)} upload-pack ${JSON.stringify(mirrorTarget)}
    ;;
  git-receive-pack*)
    exec ${JSON.stringify(gitBin)} receive-pack ${JSON.stringify(mirrorTarget)}
    ;;
  *)
    exit 1
    ;;
esac
`;
  Bun.spawnSync(["mkdir", "-p", binDir]);
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return binDir;
}

describe("apps/git bare git + rad + ssh-keyscan LiveGitBackend", () => {
  test("manages real bare git repos, commits, branches, merges, tags, wikis, mirrors, and radicle via CLIs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bare-git-rad-test-"));
    try {
      const reposDir = join(dir, "repos");
      const stateDir = join(dir, "state");
      const mirrorTarget = join(dir, "remote-mirror.git");
      const rad = makeMockRad(dir);
      const keyscan = makeMockKeyscan(dir);

      const gitBin = Bun.which("git") || "/run/current-system/sw/bin/git";
      const backend = new LiveGitBackend({
        reposDir,
        stateDir,
        gitBin,
        radBin: rad.bin,
        sshKeyscanBin: keyscan.bin,
        domain: "git.bresilla.com",
      });

      // Create real bare repo and verify initial commit + README.md.
      const created = await backend.createRepo("bresilla", "warp", "Sovereign mesh", false, "bresilla");
      expect(existsSync(join(reposDir, "bresilla", "warp.git", "HEAD"))).toBe(true);
      expect(created.branches).toEqual(["main"]);
      expect(created.files.map((f) => f.path)).toEqual(["README.md"]);
      expect(created.commits.length).toBe(1);

      // Save and delete files directly in bare repo.
      await backend.saveFile("bresilla", "warp", "src/main.rs", "fn main() {}\n", "feat: add main", "bresilla");
      await backend.saveFile("bresilla", "warp", "tmp.txt", "scratch\n", "chore: add tmp", "bresilla");
      await backend.deleteFile("bresilla", "warp", "tmp.txt", "chore: remove tmp", "bresilla");

      // Branch, commit on branch via bare git, create Patch (PR), review, and merge into main.
      await backend.createBranch("bresilla", "warp", "feat/cli", "main", "bresilla");
      await backend.updateRepo("bresilla", "warp", { default_branch: "feat/cli" }, "bresilla");
      await backend.saveFile("bresilla", "warp", "src/cli.rs", "pub fn run() {}\n", "feat: cli module", "bresilla");
      await backend.updateRepo("bresilla", "warp", { default_branch: "main" }, "bresilla");

      const patch = await backend.createPatch("bresilla", "warp", "Add CLI module", "Implements CLI", "feat/cli", "main", "bresilla");
      expect(patch.mergeable).toBe(true);
      expect(patch.radicle_patch_id).toBeNull();
      expect(patch.files.some((f) => f.path === "src/cli.rs")).toBe(true);

      // Verify reading files from a non-default branch and streaming real git archive (.tar.gz and .zip).
      const branchFiles = await backend.readFilesAtRef("bresilla", "warp", "feat/cli");
      expect(branchFiles.some((f) => f.path === "src/cli.rs")).toBe(true);
      const tgzBytes = new Uint8Array(await new Response(backend.archiveRepo("bresilla", "warp", "feat/cli", "tar.gz", "warp-feat")).arrayBuffer());
      expect(tgzBytes[0]).toBe(0x1f);
      expect(tgzBytes[1]).toBe(0x8b);
      const zipBytes = new Uint8Array(await new Response(backend.archiveRepo("bresilla", "warp", "feat/cli", "zip", "warp-feat")).arrayBuffer());
      expect(zipBytes[0]).toBe(0x50);
      expect(zipBytes[1]).toBe(0x4b);

      // Enable Radicle publishing and sync, then exercise rad issue + patch review + merge + unseed.
      await backend.updateRadicleSettings("bresilla", "warp", true, "followed");
      const issue = await backend.createIssue("bresilla", "warp", "Support IPv6", "Need v6 peers", ["enhancement"], null, "bresilla");
      expect(issue.radicle_id).toBe("9f8e7d6c5b4a");
      await backend.commentIssue("bresilla", "warp", issue.number, "Working on it", "bresilla");
      await backend.updateIssueMeta("bresilla", "warp", issue.number, { labels: ["enhancement", "bug"] }, "bresilla");
      await backend.setIssueState("bresilla", "warp", issue.number, "closed", "bresilla");

      await backend.reviewPatch("bresilla", "warp", patch.number, "approved", "LGTM", null, null, "bresilla");
      await backend.mergePatch("bresilla", "warp", patch.number, "merge", "bresilla");

      // Release (annotated git tag) and Wiki (.wiki.git bare repo).
      const rel = await backend.createRelease("bresilla", "warp", "v1.0.0", "Release 1.0", "Initial release", false, false, "bresilla");
      expect(rel.tag_name).toBe("v1.0.0");
      await backend.saveWikiPage("bresilla", "warp", "Home", "Home", "# Welcome\nDocs here.", "bresilla");
      expect(existsSync(join(reposDir, "bresilla", "warp.wiki.git", "HEAD"))).toBe(true);

      // Fork via real `git clone --bare`.
      const fork = await backend.forkRepo("bresilla", "warp", "alice");
      expect(fork.owner).toBe("alice");
      expect(existsSync(join(reposDir, "alice", "warp.git", "HEAD"))).toBe(true);

      // Mirror: SSH hostkey probe via ssh-keyscan, reject non-SSH paths, and real SSH remote sync.
      const sshUrl = "git@codeberg.org:bresilla/warp.git";
      const hostProbe = await backend.probeMirror("bresilla", "warp", sshUrl);
      expect(hostProbe.kind).toBe("hostkey");
      expect(hostProbe.hostkey_line).toContain("codeberg.org ssh-ed25519");
      await backend.trustMirrorHostkey("codeberg.org", "ssh-ed25519", "AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyData123456");

      Bun.spawnSync([gitBin, "init", "--bare", "--initial-branch=main", mirrorTarget]);
      await expect(backend.probeMirror("bresilla", "warp", mirrorTarget)).rejects.toThrow(/Not a valid SSH URL/i);
      await expect(backend.saveMirrorLink("bresilla", "warp", mirrorTarget, "push", "bresilla")).rejects.toThrow(/Not a valid SSH URL/i);

      const mockSshDir = makeMockSsh(dir, mirrorTarget, gitBin);
      const origPath = process.env.PATH ?? "";
      process.env.PATH = `${mockSshDir}:${origPath}`;
      try {
        const sshProbe = await backend.probeMirror("bresilla", "warp", sshUrl);
        expect(sshProbe.kind).toBe("ok");
        await backend.saveMirrorLink("bresilla", "warp", sshUrl, "push", "bresilla");
        await backend.syncMirror("bresilla", "warp");
      } finally {
        process.env.PATH = origPath;
      }

      // Verify full snapshot hydrates real git tree, merged file, tag, wiki, mirror status, known_hosts, and radicle state.
      const snap = await backend.snapshot();
      const repo = snap.repos.find((r) => r.owner === "bresilla" && r.name === "warp")!;
      expect(repo).toBeDefined();
      expect(repo.files.some((f) => f.path === "src/cli.rs")).toBe(true);
      expect(repo.files.some((f) => f.path === "tmp.txt")).toBe(false);
      expect(repo.tags).toContain("v1.0.0");
      expect(repo.releases[0]!.tag_name).toBe("v1.0.0");
      expect(repo.wiki_pages[0]!.slug).toBe("Home");
      expect(repo.patches[0]!.state).toBe("merged");
      expect(repo.mirror_links[0]!.status).toBe("ok");
      expect(repo.radicle.rid).toBe("rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5");
      expect(repo.issues.some((i) => i.radicle_id === "abcdef1")).toBe(true);
      expect(repo.patches.some((p) => p.radicle_patch_id === "1234567")).toBe(true);
      expect(snap.meta.radicle_alias).toBe("hive.radicle");
      expect(snap.meta.radicle_seeds).toEqual(["seed.radicle.garden"]);
      expect(snap.meta.known_hosts.some((k) => k.host === "codeberg.org")).toBe(true);

      // Verify real mirror target actually received the pushed commits and tag.
      const mirrorHeads = Bun.spawnSync([gitBin, "--git-dir", mirrorTarget, "tag"]).stdout.toString();
      expect(mirrorHeads).toContain("v1.0.0");

      // Unseed Radicle and verify rad + ssh-keyscan CLI invocations.
      await backend.updateRadicleSettings("bresilla", "warp", false, "followed");
      const radCalls = readFileSync(rad.log, "utf8");
      expect(radCalls).toContain("init ");
      expect(radCalls).toContain("inspect --rid");
      expect(radCalls).toContain("seed --scope followed -- rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5");
      expect(radCalls).toContain("publish -- rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5");
      expect(radCalls).toContain("sync --announce -- rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5");
      expect(radCalls).toContain("issue open --repo rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5 --title Support IPv6");
      expect(radCalls).toContain("issue comment --repo rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5 --message Working on it -- 9f8e7d6c5b4a");
      expect(radCalls).toContain("issue state --repo rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5 --closed -- 9f8e7d6c5b4a");
      expect(radCalls).toContain("unseed -- rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5");

      const scanCalls = readFileSync(keyscan.log, "utf8");
      expect(scanCalls).toContain("-p 22 -t ed25519,rsa -- codeberg.org");

      // Deeply nested folders, nested bare git repos, folder rename/delete, atomic repo move, and collision safety.
      await backend.createFolder("bresilla", "infra/nix", "bresilla");
      await backend.createFolder("bresilla", "infra/empty-slot", "bresilla");
      expect(existsSync(join(reposDir, "bresilla", "infra", "nix"))).toBe(true);

      const nested = await backend.createRepo("bresilla/infra/nix", "dot", "Nested NixOS dots", false, "bresilla");
      expect(nested.owner).toBe("bresilla/infra/nix");
      expect(nested.name).toBe("dot");
      expect(existsSync(join(reposDir, "bresilla", "infra", "nix", "dot.git", "HEAD"))).toBe(true);
      await backend.saveWikiPage("bresilla/infra/nix", "dot", "Home", "Home", "# Nested wiki", "bresilla");
      expect(existsSync(join(reposDir, "bresilla", "infra", "nix", "dot.wiki.git", "HEAD"))).toBe(true);

      // Cannot create a folder at the same path as an existing bare repo, and cannot delete a non-empty folder.
      await expect(backend.createFolder("bresilla", "infra/nix/dot", "bresilla")).rejects.toThrow();
      await expect(backend.deleteFolder("bresilla", "infra/nix", "bresilla")).rejects.toThrow();

      // Rename folder containing a bare repo, then move the repo (with its wiki) to another nested path.
      await backend.renameFolder("bresilla", "infra/nix", "infra/nixos", "bresilla");
      expect(existsSync(join(reposDir, "bresilla", "infra", "nixos", "dot.git", "HEAD"))).toBe(true);

      const moved = await backend.moveRepo("bresilla/infra/nixos", "dot", "bresilla/archive/2026", "dot-old", "bresilla");
      expect(moved.owner).toBe("bresilla/archive/2026");
      expect(moved.name).toBe("dot-old");
      expect(existsSync(join(reposDir, "bresilla", "archive", "2026", "dot-old.git", "HEAD"))).toBe(true);
      expect(existsSync(join(reposDir, "bresilla", "archive", "2026", "dot-old.wiki.git", "HEAD"))).toBe(true);
      expect(existsSync(join(reposDir, "bresilla", "infra", "nixos", "dot.git"))).toBe(false);

      // Now empty folders can be deleted cleanly and snapshot discovers both remaining folders and nested repos.
      await backend.deleteFolder("bresilla", "infra/empty-slot", "bresilla");
      const nestedSnap = await backend.snapshot();
      expect(nestedSnap.folders?.some((f) => f.full_path === "bresilla/infra/nixos")).toBe(true);
      expect(nestedSnap.folders?.some((f) => f.full_path === "bresilla/infra/empty-slot")).toBe(false);
      expect(nestedSnap.repos.some((r) => r.owner === "bresilla/archive/2026" && r.name === "dot-old")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

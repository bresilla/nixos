import { applyDumpChange, loadSnapshotFromDirs, saveTargetsFile } from "./engine";

const BOOL_FLAGS = new Set(["json"]);

function parseFlags(argv: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (BOOL_FLAGS.has(key)) {
        flags[key] = true;
      } else {
        const next = argv[i + 1];
        if (next === undefined) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i++;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string {
  const v = flags[key];
  return typeof v === "string" ? v : "";
}

async function writeStdout(text: string): Promise<void> {
  await Bun.write(Bun.stdout, text);
}

async function main(): Promise<number> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const dataDir = strFlag(flags, "data-dir") || process.env.STATUS_DATA || "/var/lib/status";
  const dumpDir = strFlag(flags, "dump-dir") || process.env.STATUS_DUMP || "/var/lib/dump";
  const cmd = positional[0] || "";

  if (cmd === "snapshot") {
    const snap = loadSnapshotFromDirs(dataDir, dumpDir);
    await writeStdout(`${JSON.stringify(snap)}\n`);
    return 0;
  }

  if (cmd === "problems") {
    const snap = loadSnapshotFromDirs(dataDir, dumpDir);
    const host = strFlag(flags, "host");
    const topic = strFlag(flags, "topic");
    const filtered = snap.problems.filter((p) => (!host || p.host === host) && (!topic || p.topic === topic));
    await writeStdout(`${JSON.stringify(filtered)}\n`);
    return 0;
  }

  if (cmd === "dump") {
    const action = positional[1];
    if (action !== "add" && action !== "disk" && action !== "remove" && action !== "forget") {
      await Bun.write(Bun.stderr, `unknown dump action: ${action || "(missing)"}\n`);
      return 2;
    }
    const snap = loadSnapshotFromDirs(dataDir, dumpDir);
    const result = applyDumpChange(snap.targets, snap.manager, action, {
      name: strFlag(flags, "name"),
      kind: strFlag(flags, "kind"),
      host: strFlag(flags, "host"),
      user: strFlag(flags, "user"),
      repository: strFlag(flags, "repository"),
      keep: strFlag(flags, "keep"),
      disk: strFlag(flags, "disk"),
      confirm: strFlag(flags, "confirm"),
      wipe: strFlag(flags, "wipe"),
    });
    if (result.ok) saveTargetsFile(dumpDir, result.targets);
    await writeStdout(`${JSON.stringify({ ok: result.ok, redirect: result.redirect, message: result.message })}\n`);
    return 0;
  }

  await Bun.write(Bun.stderr, "usage: hive-status <snapshot|problems|dump add|disk|remove|forget> [--json]\n");
  return 2;
}

main().then((code) => {
  process.exitCode = code;
});

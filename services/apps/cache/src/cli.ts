import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PinSource, RawPinRecord } from "./types";
import { PIN_NAME_RE, STORE_PATH_RE } from "./types";

function parseFlags(argv: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) flags[key] = true;
      else {
        flags[key] = next;
        i++;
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

function readPins(file: string): Record<string, RawPinRecord> {
  const out: Record<string, RawPinRecord> = Object.create(null);
  if (!existsSync(file)) return out;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, RawPinRecord>)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
        out[k] = v;
      }
    }
    return out;
  } catch {
    return out;
  }
}

function writePins(file: string, pins: Record<string, RawPinRecord>): void {
  mkdirSync(dirname(file), { recursive: true });
  const sorted: Record<string, RawPinRecord> = Object.create(null);
  for (const k of Object.keys(pins).sort()) sorted[k] = pins[k];
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
}

async function main(): Promise<number> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const pinsFile = strFlag(flags, "pins-file") || process.env.CACHE_PINS_FILE || "/var/lib/atticd/pins.json";
  const cmd = positional[0] || "";

  if (cmd === "list") {
    const pins = readPins(pinsFile);
    await Bun.write(Bun.stdout, `${JSON.stringify({ pins })}\n`);
    return 0;
  }

  if (cmd === "export") {
    const pins = readPins(pinsFile);
    const out = Object.entries(pins)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, rec]) => ({ name, lastRevision: { storePath: rec.storePath }, caches: [] as string[] }));
    await Bun.write(Bun.stdout, `${JSON.stringify(out)}\n`);
    return 0;
  }

  if (cmd === "set") {
    const name = strFlag(flags, "name").trim();
    const storePath = strFlag(flags, "path").trim();
    const source: PinSource = strFlag(flags, "source") === "github" ? "github" : "api";
    if (!PIN_NAME_RE.test(name)) {
      await Bun.write(Bun.stderr, `invalid pin name: ${name}\n`);
      return 1;
    }
    if (!STORE_PATH_RE.test(storePath)) {
      await Bun.write(Bun.stderr, `invalid store path: ${storePath}\n`);
      return 1;
    }
    const pins = readPins(pinsFile);
    pins[name] = { storePath, source, updated: new Date().toISOString() };
    writePins(pinsFile, pins);
    await Bun.write(Bun.stdout, `${JSON.stringify({ ok: true, name, pin: pins[name] })}\n`);
    return 0;
  }

  if (cmd === "delete") {
    const name = strFlag(flags, "name").trim();
    if (!PIN_NAME_RE.test(name)) {
      await Bun.write(Bun.stderr, `invalid pin name: ${name}\n`);
      return 1;
    }
    const pins = readPins(pinsFile);
    const existed = name in pins;
    delete pins[name];
    writePins(pinsFile, pins);
    await Bun.write(Bun.stdout, `${JSON.stringify({ ok: true, name, existed })}\n`);
    return 0;
  }

  await Bun.write(Bun.stderr, "usage: cache-pin <list|export|set|delete> [--pins-file PATH] [--json]\n");
  return 2;
}

main().then((code) => {
  process.exitCode = code;
});

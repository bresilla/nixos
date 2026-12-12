import { isAbsolute } from "node:path";

export type CliErrorKind = "invalid_input" | "unauthorized" | "not_found" | "cli_error" | "unavailable";

export class CliError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly kind: CliErrorKind,
  ) {
    super(message);
  }
}

export interface CommandOptions {
  bin: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string | Uint8Array;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

function assertAbsoluteBin(bin: string): void {
  if (!bin || !isAbsolute(bin)) {
    throw new Error(`Command binary must be an absolute path: ${bin}`);
  }
}

async function readBounded(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  onLimit: () => void,
): Promise<{ text: string; truncated: boolean }> {
  if (!stream) return { text: "", truncated: false };
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        truncated = true;
        onLimit();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(out), truncated };
}

/* Executes an absolute binary with fixed argv, timeout, and output cap. */
export async function runCommand(opts: CommandOptions): Promise<CommandResult> {
  assertAbsoluteBin(opts.bin);
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxBytes = opts.maxBytes ?? 1_048_576;

  const proc = Bun.spawn([opts.bin, ...opts.args], {
    cwd: opts.cwd,
    env: opts.env,
    stdin: opts.stdin !== undefined ? new Response(opts.stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  let timedOut = false;
  const killProc = () => {
    try {
      proc.kill();
    } catch {
      // Process already exited.
    }
  };

  const timer = setTimeout(() => {
    timedOut = true;
    killProc();
  }, timeoutMs);

  const onAbort = () => killProc();
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const [out, err, exitCode] = await Promise.all([
      readBounded(proc.stdout, maxBytes, killProc),
      readBounded(proc.stderr, maxBytes, killProc),
      proc.exited,
    ]);
    return {
      exitCode,
      stdout: out.text,
      stderr: err.text,
      timedOut,
      truncated: out.truncated || err.truncated,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

export function classifyCliError(stderr: string, fallback: string): CliError {
  const msg = stderr.trim() || fallback;
  if (/401|unauthorized|authentication required/i.test(msg)) {
    return new CliError(msg, 401, "unauthorized");
  }
  if (/404|not found|no such/i.test(msg)) {
    return new CliError(msg, 404, "not_found");
  }
  if (/connection refused|timed out|dns|failed to connect/i.test(msg)) {
    return new CliError(msg, 503, "unavailable");
  }
  return new CliError(msg, 502, "cli_error");
}

/* Runs a CLI command and parses its stdout as JSON, classifying failures. */
export async function runJson<T = unknown>(opts: CommandOptions, label: string): Promise<T> {
  const res = await runCommand(opts);
  if (res.timedOut) throw new CliError(`${label} timed out`, 504, "unavailable");
  if (res.exitCode !== 0) throw classifyCliError(res.stderr, `${label} failed`);
  if (res.truncated) {
    throw new CliError(`${label} output exceeded ${opts.maxBytes ?? 1_048_576} byte limit`, 502, "cli_error");
  }
  try {
    return JSON.parse(res.stdout || "null") as T;
  } catch {
    throw new CliError(`Invalid JSON from ${label} (${res.stdout.length} bytes)`, 502, "cli_error");
  }
}

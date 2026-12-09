import { describe, expect, test } from "bun:test";
import { CliError, runCommand, runJson, streamCommand } from "../lib/runner";

const SH = "/bin/sh";

describe("lib/runner", () => {
  test("rejects non-absolute binary paths", async () => {
    await expect(runCommand({ bin: "sh", args: ["-c", "echo hi"] })).rejects.toThrow("absolute path");
  });

  test("captures stdout and exit code", async () => {
    const res = await runCommand({ bin: SH, args: ["-c", "printf 'hello'"] });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe("hello");
    expect(res.timedOut).toBe(false);
    expect(res.truncated).toBe(false);
  });

  test("enforces timeout and kills process", async () => {
    const res = await runCommand({ bin: SH, args: ["-c", "sleep 5"], timeoutMs: 120 });
    expect(res.timedOut).toBe(true);
  });

  test("caps stdout at maxBytes", async () => {
    const res = await runCommand({ bin: SH, args: ["-c", "printf '0123456789abcdef'"], maxBytes: 8 });
    expect(res.stdout).toBe("01234567");
    expect(res.truncated).toBe(true);
  });

  test("runJson parses JSON and classifies failures", async () => {
    const data = await runJson<{ ok: boolean }>({ bin: SH, args: ["-c", 'printf \'{"ok":true}\''] }, "probe");
    expect(data).toEqual({ ok: true });

    try {
      await runJson({ bin: SH, args: ["-c", "echo '401 Unauthorized' >&2; exit 1"] }, "probe");
      throw new Error("expected CliError");
    } catch (err) {
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).statusCode).toBe(401);
      expect((err as CliError).kind).toBe("unauthorized");
    }

    try {
      await runJson({ bin: SH, args: ["-c", "printf 'not-json'"] }, "probe");
      throw new Error("expected CliError");
    } catch (err) {
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).statusCode).toBe(502);
      expect((err as CliError).kind).toBe("cli_error");
    }
  });

  test("streamCommand streams output and stops on cancel", async () => {
    const stream = streamCommand({ bin: SH, args: ["-c", "echo line1; sleep 5; echo line2"] });
    const reader = stream.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("line1");
    await reader.cancel();
  });
});

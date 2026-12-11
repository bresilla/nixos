import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

export interface LegacyRunMap {
  resolveRunId(repo: string, buildNumber: number): string | null;
  resolveNumber(repo: string, runId: string): number | null;
}

/* Read-only bridge to Hive's historical frontend.db per-repo build numbers. */
export function createLegacyRunMap(dbPath: string | null): LegacyRunMap {
  return {
    resolveRunId(repo, buildNumber) {
      if (!dbPath || !Number.isInteger(buildNumber) || buildNumber < 1 || !existsSync(dbPath)) {
        return null;
      }
      const db = new Database(dbPath, { readonly: true });
      try {
        const row = db
          .query<{ run: string }, [string, number]>("SELECT run FROM numbers WHERE repo = ? AND number = ? LIMIT 1")
          .get(repo, buildNumber);
        return row?.run ?? null;
      } finally {
        db.close();
      }
    },
    resolveNumber(repo, runId) {
      if (!dbPath || !existsSync(dbPath)) return null;
      const db = new Database(dbPath, { readonly: true });
      try {
        const row = db
          .query<{ number: number }, [string, string]>("SELECT number FROM numbers WHERE repo = ? AND run = ? LIMIT 1")
          .get(repo, runId);
        return row?.number ?? null;
      } finally {
        db.close();
      }
    },
  };
}

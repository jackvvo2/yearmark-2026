/**
 * Thin, instrumented wrapper over Netlify Database (@netlify/database).
 * Every query is timed and logged so "Under the Hood" can show the real SQL.
 */
import { getDatabase, MissingDatabaseConnectionError } from "@netlify/database";
import type { QueryLog } from "../lib/types.ts";
import { previewSql, type SqlQuery } from "./sql.ts";

export type Exec = (strings: readonly string[], values: unknown[]) => Promise<Record<string, unknown>[]>;

export class Q {
  readonly logs: QueryLog[] = [];
  private readonly exec: Exec;
  constructor(exec: Exec) {
    this.exec = exec;
  }

  async run<T = Record<string, unknown>>(label: string, query: SqlQuery): Promise<T[]> {
    const t0 = performance.now();
    const text = previewSql(query);
    try {
      const rows = await this.exec(query.strings, query.values);
      this.logs.push({ label, sql: text, ms: Math.round(performance.now() - t0), rows: rows.length });
      return rows as T[];
    } catch (e) {
      this.logs.push({ label, sql: text, ms: Math.round(performance.now() - t0), rows: 0, error: errText(e) });
      throw e;
    }
  }
}

export function errText(e: unknown): string {
  const err = e as { message?: string; cause?: { message?: string } };
  return String(err?.cause?.message ?? err?.message ?? e).replace(/\s+/g, " ").trim().slice(0, 200);
}

export function errCode(e: unknown): string | undefined {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code ?? err?.cause?.code;
}

type Db = ReturnType<typeof getDatabase>;
let cached: Db | null | undefined;

/** Null when running outside Netlify (no NETLIFY_DB_URL injected) -> local-preview store. */
export function netlifyDb(): Db | null {
  if (cached !== undefined) return cached;
  try {
    cached = getDatabase();
  } catch (e) {
    if (!(e instanceof MissingDatabaseConnectionError)) console.error("[db] init failed", errText(e));
    cached = null;
  }
  return cached;
}

/** A fresh query logger bound to Netlify Database's sql tagged template. */
export function netlifyQ(): Q | null {
  const db = netlifyDb();
  if (!db) return null;
  const tag = db.sql as unknown as (s: readonly string[], ...v: unknown[]) => PromiseLike<Record<string, unknown>[]>;
  return new Q(async (strings, values) => await tag(strings, ...values));
}

/** Postgres NUMERIC / BIGINT come back as strings; convert defensively. */
export const n = (v: unknown): number => (v === null || v === undefined ? NaN : Number(v));
export const nOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

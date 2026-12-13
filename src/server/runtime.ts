import { netlifyQ } from "./db.ts";
import { MemStore, PgStore, seededMemStore, type Store } from "./store.ts";
import { buildSeedRecords } from "./seed.ts";

let mem: Promise<MemStore> | null = null;

/** Netlify Database when NETLIFY_DB_URL is present, otherwise the seeded in-memory local-preview store. */
export async function getStore(): Promise<Store> {
  const q = netlifyQ();
  if (q) return new PgStore(q);
  mem ??= buildSeedRecords().then(seededMemStore);
  return (await mem).session();
}

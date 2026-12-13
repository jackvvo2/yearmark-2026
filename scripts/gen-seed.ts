// Regenerates netlify/database/migrations/0002_seed_community.sql from src/lib/presets.ts.
// Run: npm run gen:seed   (tests/seed.test.ts fails if the file drifts)
import { writeFileSync } from "node:fs";
import { buildSeedRecords, seedSql } from "../src/server/seed.ts";

const out = new URL("../netlify/database/migrations/0002_seed_community.sql", import.meta.url);
writeFileSync(out, seedSql(await buildSeedRecords()));
console.log("wrote", out.pathname);

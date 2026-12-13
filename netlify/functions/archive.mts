import type { Config } from "@netlify/functions";
import { handleArchive } from "../../src/server/handlers.ts";

export default async (req: Request) => handleArchive(req);

export const config: Config = { path: "/api/archive", method: "GET" };

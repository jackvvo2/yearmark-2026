import type { Config, Context } from "@netlify/functions";
import { handleNarrate } from "../../src/server/handlers.ts";

export default async (req: Request, context: Context) => handleNarrate(req, context.ip ?? "unknown");

export const config: Config = { path: "/api/narrate", method: "POST" };

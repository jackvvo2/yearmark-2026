import type { Config, Context } from "@netlify/functions";
import { handleAnalyze } from "../../src/server/handlers.ts";

export default async (req: Request, context: Context) => handleAnalyze(req, context.ip ?? "unknown");

export const config: Config = { path: "/api/analyze", method: "POST" };

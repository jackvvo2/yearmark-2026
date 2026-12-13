import type { Config, Context } from "@netlify/functions";
import { handlePublish } from "../../src/server/handlers.ts";

export default async (req: Request, context: Context) => handlePublish(req, context.ip ?? "unknown");

export const config: Config = { path: "/api/publish", method: "POST" };

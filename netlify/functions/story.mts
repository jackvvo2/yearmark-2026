import type { Config } from "@netlify/functions";
import { handleStory } from "../../src/server/handlers.ts";

export default async (req: Request) => handleStory(req);

export const config: Config = { path: "/api/story", method: "GET" };

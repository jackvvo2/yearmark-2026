// Local preview: serves dist/ and the same /api/* handlers the Netlify Functions use.
// Without NETLIFY_DB_URL the handlers use the seeded in-memory store (mode: local-preview).
// Run: npm run build && npm run preview   (PORT defaults to 8888)
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { handleAnalyze, handleArchive, handleHealth, handleNarrate, handlePublish, handleStory } from "../src/server/handlers.ts";

const DIST = new URL("../dist/", import.meta.url).pathname;
const PORT = Number(process.env.PORT ?? 8888);
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".ico": "image/x-icon" };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    const ip = req.socket.remoteAddress ?? "local";
    if (url.pathname.startsWith("/api/")) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const request = new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "POST" ? Buffer.concat(chunks) : undefined });
      const route = url.pathname.replace(/\/$/, "");
      const r =
        route === "/api/analyze" ? await handleAnalyze(request, ip) :
        route === "/api/narrate" ? await handleNarrate(request, ip) :
        route === "/api/publish" ? await handlePublish(request, ip) :
        route === "/api/story" && req.method === "GET" ? await handleStory(request) :
        route === "/api/archive" && req.method === "GET" ? await handleArchive(request) :
        route === "/api/health" && req.method === "GET" ? await handleHealth() :
        new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    let file = normalize(join(DIST, decodeURIComponent(url.pathname)));
    if (!file.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
    const isFile = await stat(file).then((s) => s.isFile()).catch(() => false);
    if (!isFile) file = join(DIST, "index.html"); // SPA fallback, same as the /s/* rewrite in netlify.toml
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(await readFile(file));
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end("server error: " + String((e as Error).message));
  }
});
server.listen(PORT, () => console.log("Yearmark 2026 local preview on http://localhost:" + PORT));

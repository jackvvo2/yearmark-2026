export const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });

export const MAX_BODY = 16_000;

export async function readJson(req: Request, maxBytes = MAX_BODY): Promise<Record<string, unknown> | null | "too-large"> {
  const text = await req.text().catch(() => "");
  if (text.length > maxBytes) return "too-large";
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

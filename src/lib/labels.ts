/** "Cedar & Page Books — Cedar & Page Books · 2026" would repeat itself: collapse when the title is just the alias plus the year. */
export function whoLine(alias: string, title: string): string {
  const bare = (s: string) => s.replace(/\s*[·—–|-]\s*2026\s*$/u, "").replace(/\s+/g, " ").trim().toLowerCase();
  return bare(title) === bare(alias) ? title : alias + " — " + title;
}

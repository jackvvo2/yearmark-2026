/** A parameterised query captured from a tagged template: values never touch the SQL text. */
export interface SqlQuery { strings: readonly string[]; values: unknown[] }

export const sql = (strings: TemplateStringsArray, ...values: unknown[]): SqlQuery => ({ strings, values });

/** The exact SQL text with $1..$n placeholders, as shown in "Under the Hood". */
export function previewSql(q: SqlQuery): string {
  return q.strings
    .reduce((a, s, i) => a + s + (i < q.values.length ? "$" + (i + 1) : ""), "")
    .split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
}

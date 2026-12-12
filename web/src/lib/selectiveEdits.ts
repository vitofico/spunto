import { diffLines } from "./text";
export type BodyPart =
  | { kind: "same"; lines: string[] }
  | { kind: "change"; before: string[]; after: string[] };
/** Keep whole source lines, including trailing empty lines. No Markdown reformatting. */
export function bodyParts(before: string, after: string): BodyPart[] {
  const parts: BodyPart[] = [];
  for (const line of diffLines(before, after)) {
    let last = parts.at(-1);
    if (line.kind === "same") {
      if (last?.kind !== "same")
        parts.push((last = { kind: "same", lines: [] }));
      last.lines.push(line.text);
    } else {
      if (last?.kind !== "change")
        parts.push((last = { kind: "change", before: [], after: [] }));
      last[line.kind === "del" ? "before" : "after"].push(line.text);
    }
  }
  return parts;
}
export function assembleBody(parts: BodyPart[], selected: ReadonlySet<number>) {
  return parts
    .flatMap((part, index) =>
      part.kind === "same"
        ? part.lines
        : selected.has(index)
          ? part.after
          : part.before,
    )
    .join("\n");
}

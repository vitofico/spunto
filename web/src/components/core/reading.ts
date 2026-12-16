import { t } from "../../lib/i18n";

// Match Android’s source word count, including accented words and contractions.
export function wordCount(body: string) {
  return (
    body.match(
      /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu,
    )?.length ?? 0
  );
}
export function duration(words: number) {
  return t("reading.min", { n: Math.ceil(words / 200) });
}
export function taskOffsets(html: string | null | undefined) {
  return html?.matchAll(/<input\b[^>]*\bdata-checkbox-offset="(\d+)"/gi) ?? [];
}
export function taskSummary(html: string | null | undefined, body: string) {
  let total = 0,
    done = 0;
  // Respect the same server-rendered task offsets as NoteBody, even in clamped previews.
  for (const [, index] of taskOffsets(html)) {
    const value = body[Number(index)];
    if (value === "x" || value === "X") done++;
    total++;
  }
  return total
    ? (total === done ? "✓ " : "") +
        t("pluginui.task_progress", { total, done })
    : null;
}

export type WritingAction = "polish" | "develop" | "write" | "translate";
type Range = { start: number; end: number };
export type EditorSnapshot = Range & {
  text: string;
  direction: "forward" | "backward" | "none";
};
export type WritingTarget = Range & { original: string; source: string };

export const WRITING_SOURCE_LIMIT = 2500;

export function writingTarget(
  { text, start, end }: EditorSnapshot,
  action: WritingAction,
): WritingTarget {
  if (start === end && action !== "write") {
    return { original: text, source: text, start: 0, end: text.length };
  }
  return { original: text, source: text.slice(start, end), start, end };
}

export function writingSourceTooLong({ source }: WritingTarget): boolean {
  let length = 0;
  for (const _ of source) {
    if (++length > WRITING_SOURCE_LIMIT) return true;
  }
  return false;
}

export function acceptsWritingTarget(
  target: WritingTarget,
  action: WritingAction,
): boolean {
  return (
    !writingSourceTooLong(target) &&
    (action === "write" || target.source.trim().length > 0)
  );
}

function splitsCodePoint(text: string, boundary: number): boolean {
  const before = text.charCodeAt(boundary - 1);
  const after = text.charCodeAt(boundary);
  return (
    before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
  );
}

export function writingReplacement(
  { original, source, start, end }: WritingTarget,
  text: string,
): Range | null {
  if (start === end) return null;
  if (original === text) return { start, end };

  const sharedLength = Math.min(original.length, text.length);
  let prefix = 0;
  while (prefix < sharedLength && original[prefix] === text[prefix]) prefix++;
  if (splitsCodePoint(original, prefix) || splitsCodePoint(text, prefix))
    prefix--;
  let suffix = 0;
  while (
    suffix < sharedLength &&
    original[original.length - suffix - 1] === text[text.length - suffix - 1]
  ) {
    suffix++;
  }
  if (
    splitsCodePoint(original, original.length - suffix) ||
    splitsCodePoint(text, text.length - suffix)
  )
    suffix--;

  // Overlapping matches can make a repeated passage look unchanged on either side.
  const ambiguous = Math.max(0, prefix + suffix - sharedLength);
  const shift = text.length - original.length;
  if (end <= prefix - ambiguous) return { start, end };
  if (start >= original.length - suffix + ambiguous)
    return { start: start + shift, end: end + shift };

  // Shared punctuation can also overlap. A unique passage at the matching edge is safe.
  const candidate =
    end <= prefix
      ? start
      : start >= original.length - suffix
        ? start + shift
        : null;
  if (
    candidate === null ||
    text.indexOf(source) !== candidate ||
    text.lastIndexOf(source) !== candidate
  )
    return null;
  return { start: candidate, end: candidate + source.length };
}

export function applyWritingSuggestion(
  snapshot: EditorSnapshot,
  proposal: string,
  range: Range | null,
): EditorSnapshot {
  const { start, end } = range ?? { start: snapshot.end, end: snapshot.end };
  const text =
    snapshot.text.slice(0, start) + proposal + snapshot.text.slice(end);
  const insertedEnd = start + proposal.length;
  if (start !== end) {
    if (snapshot.start >= end) {
      const shift = insertedEnd - end;
      return {
        ...snapshot,
        text,
        start: snapshot.start + shift,
        end: snapshot.end + shift,
      };
    }
    if (snapshot.end <= start) return { ...snapshot, text };
  }
  return { text, start: insertedEnd, end: insertedEnd, direction: "none" };
}

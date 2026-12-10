import { describe, expect, it } from "vitest";
import {
  acceptsWritingTarget,
  applyWritingSuggestion,
  writingReplacement,
  writingTarget,
  type EditorSnapshot,
} from "../src/components/core/draftWritingRanges";

function editor(
  text: string,
  start = text.length,
  end = start,
  direction: EditorSnapshot["direction"] = "none",
): EditorSnapshot {
  return { text, start, end, direction };
}

describe("writing suggestions", () => {
  it("uses the selection for revisions and the whole draft at a caret", () => {
    const text = "First part. Second part.";
    const selection = editor(text, 12, 23, "backward");
    const passage = writingTarget(selection, "polish");
    expect(passage).toMatchObject({
      start: 12,
      end: 23,
      source: "Second part",
    });
    expect(writingTarget(editor(text, 5), "translate").source).toBe(text);
  });

  it("inserts new writing at the current caret or after the current selection", () => {
    const target = writingTarget(editor("Before after", 7), "write");
    expect(acceptsWritingTarget(target, "write")).toBe(true);
    expect(target.source).toBe("");
    const current = editor("Before the ending", 7, 11, "backward");
    const range = writingReplacement(target, current.text);
    expect(range).toBeNull();
    expect(applyWritingSuggestion(current, "new ", range)).toEqual(
      editor("Before the new ending", 15),
    );
  });

  it("keeps typing after the original passage and preserves the selection direction", () => {
    const original = "A rough note.";
    const target = writingTarget(editor(original), "polish");
    const current = editor(original + " New sentence.", 14, 17, "backward");
    const range = writingReplacement(target, current.text);
    expect(range).toEqual({ start: 0, end: original.length });
    expect(applyWritingSuggestion(current, "A polished note.", range)).toEqual(
      editor("A polished note. New sentence.", 17, 20, "backward"),
    );
  });

  it("follows a unique passage after earlier edits", () => {
    const target = writingTarget(
      editor("Intro. Old line.", 7, 15),
      "translate",
    );
    const text = "New Intro. Old line.";
    const range = writingReplacement(target, text);
    expect(range).toEqual({ start: 11, end: 19 });
    expect(applyWritingSuggestion(editor(text, 2), "New line", range)).toEqual(
      editor("New Intro. New line.", 2),
    );
    expect(writingReplacement(target, "Intro. Changed line.")).toBeNull();
  });

  it("refuses ambiguous repeated text and can insert without replacing it", () => {
    const target = writingTarget(editor("aaa"), "polish");
    const current = editor("aaaa", 2);
    const range = writingReplacement(target, current.text);
    expect(range).toBeNull();
    expect(applyWritingSuggestion(current, "?", range)).toEqual(
      editor("aa?aa", 3),
    );
  });

  it("requires nonblank text for revisions and counts Unicode code points", () => {
    expect(
      acceptsWritingTarget(writingTarget(editor(" "), "develop"), "develop"),
    ).toBe(false);
    const limit = "🙂".repeat(2500);
    expect(
      acceptsWritingTarget(writingTarget(editor(limit), "polish"), "polish"),
    ).toBe(true);
    expect(
      acceptsWritingTarget(
        writingTarget(editor(limit + "x"), "polish"),
        "polish",
      ),
    ).toBe(false);
  });
});

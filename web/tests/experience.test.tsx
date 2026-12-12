import { expect, it } from "vitest";
import { messagesForSource } from "../scripts/route-english";
import { mountedPages } from "../src/components/core/TimelinePages";
import { sourceLocation } from "../src/features/About";

it("keeps the active page and the keyboard user's page within five mounted pages", () => {
  for (let n = 0; n < 40; n++)
    for (const focus of [0, 20, 39]) {
      const visible = mountedPages(40, n, focus);
      expect(visible.size).toBe(5);
      expect(visible.has(n)).toBe(true);
      expect(visible.has(focus)).toBe(true);
    }
  expect([...mountedPages(1, 0)]).toEqual([0]);
});

it("keeps literal, variable and prefixed fallback keys with their route", () => {
  expect(
    messagesForSource(
      {
        "guide.title": "A",
        "menu.next": "B",
        "menu.back": "C",
        "menu.close": "D",
        "other.key": "E",
      },
      't("guide.title"); const key = "menu.back"; t(`menu.${action}`)',
    ),
  ).toEqual({
    "guide.title": "A",
    "menu.next": "B",
    "menu.back": "C",
    "menu.close": "D",
  });
});

it("pins the source link to a full revision and respects a build's source location", () => {
  const revision = "0123abcd".repeat(5);
  expect(sourceLocation(revision)).toBe(
    "https://github.com/vitofico/spunto/tree/" + revision,
  );
  expect(sourceLocation("dev")).toBe("https://github.com/vitofico/spunto");
  expect(sourceLocation(revision, "https://example.org/fork/{revision}")).toBe(
    "https://example.org/fork/" + revision,
  );
  expect(sourceLocation(revision, "invalid url")).toBeUndefined();
});

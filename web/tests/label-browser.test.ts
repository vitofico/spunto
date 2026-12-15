import { expect, it } from "vitest";
import { browseLabels } from "../src/components/core/LabelBrowser";

it("keeps hierarchy for nested matches and separates popularity from parent context", () => {
  const labels = [
    { path: "Caffè", count: 5 },
    { path: "Caffè/Idee", count: 3 },
    { path: "Caffè/Oggi", count: 4 },
    { path: "Pane", count: 7 },
  ];
  expect(browseLabels(labels, " #ID caffe ", false)).toEqual(
    labels.slice(0, 2),
  );
  expect(browseLabels(labels, "id caffe", true)).toEqual([labels[1]]);
  expect(browseLabels(labels, "", true).map((row) => row.count)).toEqual([
    7, 5, 4, 3,
  ]);
  expect(labels[0]?.path).toBe("Caffè");
  expect(browseLabels(labels, "missing", false)).toEqual([]);
});

import { test, expect } from "@playwright/test";
import { signInOwner } from "./owner-session";

test.skip(
  !process.env.SPUNTO_E2E_URL,
  "Requires the disposable packaged server",
);
test("writing controls, save status and returned focus remain usable with enlarged text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInOwner(page);
  await page.evaluate(() =>
    document.documentElement.style.setProperty(
      "font-size",
      "200%",
      "important",
    ),
  );
  const capture = page.getByLabel("New note", { exact: true });
  await expect(capture).toHaveAccessibleName("New note");
  const text = "Synthetic accessible capture " + Date.now();
  await capture.fill(text);
  await capture.press("Control+Enter");
  await expect(capture).toHaveValue("");
  await expect(capture).toBeFocused();
  const card = page.locator("article.entry").filter({ hasText: text });
  await expect(card).toHaveCount(1);
  await card.getByRole("link", { name: new RegExp(", " + text) }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByLabel("Edit note", { exact: true });
  await expect(editor).toHaveAccessibleName("Edit note");
  await editor.fill(text + "\nAccessible autosave");
  await editor.press("Control+s");
  const status = page
    .locator('[role="status"], [aria-live="polite"]')
    .filter({ hasText: /^Saved$/ });
  await expect(status).toHaveCount(1);
  const search = page.getByRole("button", { name: "Search", exact: true });
  await search.click();
  await expect(
    page.getByRole("searchbox", { name: "Search and commands" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Close search and commands" }).click();
  await expect(search).toBeFocused();
  const box = await search.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);
  expect(box!.height).toBeGreaterThan(0);
});

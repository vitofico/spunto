import { test, expect } from "@playwright/test";

test("settings keep background labels intact and separate touch targets on phones", async ({
  page,
}) => {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path.endsWith("/changes/wait")) return;
    if (path.endsWith("/meta"))
      return json({
        setup_pending: false,
        plugins_rev: 1,
        ai_capabilities: [],
      });
    if (path.endsWith("/auth/session"))
      return json({
        owner_id: "layout-fixture",
        credential_id: "fixture-session",
      });
    if (path.endsWith("/settings"))
      return json({
        theme: "carta",
        plugin_order: [],
        hidden_views: [],
        hidden_mcp_tools: [],
      });
    if (path.endsWith("/plugins/manifest") || path.endsWith("/plugins"))
      return json({ ui: 1, plugins_rev: 1, plugins: [] });
    if (path.endsWith("/labels")) return json({ labels: [], total: 0 });
    return json({});
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/settings/appearance");
  const selected = page.getByRole("button", { name: "Woodgrain", exact: true });
  await selected.click();
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const label = selected.locator(".background-choice-label");
    expect(
      await label.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element.firstChild!);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  for (const section of ["plugins", "about"]) {
    await page.goto("/settings/" + section);
    const summaries = page.locator("main summary");
    await expect(summaries.first()).toBeVisible();
    for (const summary of await summaries.all()) {
      if (await summary.isVisible())
        // Firefox can report 43.99997 for a 44px target at fractional coordinates.
        expect(
          await summary.evaluate((node) => (node as HTMLElement).offsetHeight),
        ).toBeGreaterThanOrEqual(44);
    }
  }
  await page.goto("/settings/data");
  const checkbox = page.getByRole("checkbox", {
    name: "Exclude private notes",
  });
  await expect(checkbox).toBeVisible();
  const label = await checkbox.locator("..").boundingBox();
  const button = await page
    .getByRole("button", { name: "Export notes" })
    .boundingBox();
  expect(
    await checkbox
      .locator("..")
      .evaluate((node) => (node as HTMLElement).offsetHeight),
  ).toBeGreaterThanOrEqual(44);
  expect(button!.y).toBeGreaterThanOrEqual(label!.y + label!.height);
});

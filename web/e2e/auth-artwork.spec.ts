import { expect, test } from "@playwright/test";
import { backgroundStyleKey } from "../src/lib/background-style";

for (const mode of ["light", "dark"] as const) {
  for (const [stored, style, mask] of [
    ["artwork", "woodgrain", "spunto-woodgrain-mask.svg"],
    ["cut-letter", "engraved-edge", "spunto-engraved-edge.svg"],
    ["plain", "plain", ""],
  ] as const) {
    test(`auth uses ${style} alone in ${mode} appearance`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: mode });
      await page.addInitScript(
        ({ key, value }) => localStorage.setItem(key, value),
        { key: backgroundStyleKey, value: stored },
      );
      await page.route("**/api/v1/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        const value = path.endsWith("/meta")
          ? {
              version: "auth-artwork-fixture",
              setup_pending: false,
              plugins_rev: 0,
              ai_capabilities: [],
            }
          : path.endsWith("/auth/options")
            ? { mode: "local" }
            : { code: "unauthenticated" };
        await route.fulfill({
          status:
            path.endsWith("/meta") || path.endsWith("/auth/options")
              ? 200
              : 401,
          contentType: "application/json",
          body: JSON.stringify(value),
        });
      });
      await page.goto("/");
      // The server renders system mode, while the Vite shell starts in light.
      await page
        .locator("html")
        .evaluate((root) => root.setAttribute("data-mode", "system"));
      await expect(page.locator("html")).toHaveAttribute(
        "data-background",
        style,
      );
      const password = page.getByLabel("Password", { exact: true });
      await expect(password).toBeVisible();
      await expect(password).toBeEditable();
      await expect(
        page.getByRole("button", { name: "Sign in", exact: true }),
      ).toBeVisible();
      for (const [layout, width, height] of [
        ["mobile", 390, 844],
        ["desktop", 1440, 900],
      ] as const) {
        await page.setViewportSize({ width, height });
        const [leading, artwork] = await page
          .locator("main.auth")
          .evaluate((element) =>
            ["::before", "::after"].map((pseudo) => {
              const computed = getComputedStyle(element, pseudo);
              return {
                active:
                  !["none", "normal"].includes(computed.content) &&
                  computed.display !== "none",
                mask: computed.maskImage,
                color: computed.backgroundColor,
                position: computed.position,
                height: Number.parseFloat(computed.height),
                width: Number.parseFloat(computed.width),
              };
            }),
          );
        expect(artwork.active).toBe(style !== "plain");
        expect(leading.active).toBe(false);
        const accent =
          mode === "dark" ? "rgb(231, 152, 111)" : "rgb(159, 76, 42)";
        if (mask) {
          expect(artwork.mask).toContain(mask);
          expect(artwork.color).toBe(accent);
          expect(artwork.position).toBe("fixed");
          expect(artwork.height).toBe(height);
        }
        if (style === "engraved-edge")
          expect(artwork.width).toBeCloseTo(
            layout === "mobile" ? 436.8 : 760,
            0,
          );
        await expect(password).toBeEditable();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(width);
        await page.screenshot({
          path: info.outputPath(`auth-${mode}-${style}-${layout}.png`),
          fullPage: true,
        });
      }
    });
  }
}

import { test, expect, type BrowserContext, type Page } from "@playwright/test";

test.skip(
  process.env.SPUNTO_HOSTED_E2E !== "1",
  "Use scripts/check-hosted-browser.py",
);
const origin = "http://127.0.0.1:18081";
async function signIn(page: Page, name: string) {
  await page.goto("/login");
  await page.locator('a[href="/api/v1/auth/oidc/start"]').click();
  await page.getByRole("button", { name: "Synthetic " + name }).click();
  await expect(page.getByLabel("New note", { exact: true })).toBeVisible();
}
async function write(
  context: BrowserContext,
  path: string,
  method: string,
  data?: unknown,
  workspace?: string,
) {
  const response = await context.request.fetch(origin + "/api/v1" + path, {
    method,
    data,
    headers: {
      Origin: origin,
      ...(workspace ? { "X-Spunto-Workspace": workspace } : {}),
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.status() === 204 ? null : response.json();
}

test("real hosted sign-in, space switch, note grant edit and revocation survive reload", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const alice = await browser.newContext();
  const bob = await browser.newContext();
  try {
    const owner = await alice.newPage();
    const reader = await bob.newPage();
    await signIn(owner, "Alice");
    await signIn(reader, "Bob");
    const bobSession = await bob.request.get(origin + "/api/v1/auth/session");
    expect(bobSession.ok()).toBeTruthy();
    const bobId = (await bobSession.json()).user_id;
    const personal = await write(alice, "/notes", "POST", {
      body: "Synthetic composed grant phrase",
    });
    const space = await write(alice, "/workspaces", "POST", {
      name: "Synthetic composed space",
    });
    await owner.reload();
    await owner.getByLabel("Switch space").selectOption(space.id);
    await expect(owner.getByLabel("New note", { exact: true })).toBeVisible();
    await owner
      .getByLabel("New note", { exact: true })
      .fill("Synthetic shared-space capture");
    await owner.getByLabel("New note", { exact: true }).press("Control+Enter");
    await expect(
      owner
        .locator("article.entry")
        .filter({ hasText: "Synthetic shared-space capture" }),
    ).toHaveCount(1);
    await write(alice, `/notes/${personal.id}/shares`, "POST", {
      user_id: bobId,
      role: "viewer",
    });
    await reader.goto(`/shared/n/${personal.id}`);
    await expect(
      reader
        .getByText("Synthetic composed grant phrase", { exact: true })
        .first(),
    ).toBeVisible();
    await write(alice, `/notes/${personal.id}/shares/${bobId}`, "PATCH", {
      role: "editor",
    });
    await reader.reload();
    const shared = await bob.request.get(
      origin + `/api/v1/shared-notes/${personal.id}`,
    );
    expect(shared.ok()).toBeTruthy();
    await write(alice, `/notes/${personal.id}/shares/${bobId}`, "DELETE");
    await reader.reload();
    await expect(
      reader.getByText("Synthetic composed grant phrase", { exact: true }),
    ).toHaveCount(0);
    const denied = await bob.request.get(
      origin + `/api/v1/shared-notes/${personal.id}`,
    );
    expect(denied.status()).toBe(404);
  } finally {
    await alice.close();
    await bob.close();
  }
});

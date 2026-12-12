import { test, expect, type BrowserContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

test.skip(
  process.env.SPUNTO_HOSTED_FIXTURE !== "1",
  "Requires scripts/hosted-browser.sh",
);

test("two accounts share, edit, reload and preserve a conflicting edit", async ({
  page,
  context,
  browser,
  baseURL,
  storageState,
}) => {
  test.setTimeout(120_000);
  context.setDefaultTimeout(20000);
  if (!baseURL || new URL(baseURL).hostname !== "127.0.0.1")
    throw new Error("Expected disposable browser fixture");
  const guest = await browser.newContext({ baseURL, storageState });
  guest.setDefaultTimeout(20000);
  const register = async (session: BrowserContext) => {
    const username = "writer" + randomUUID().replaceAll("-", "").slice(0, 12);
    const result = await session.request.post(
      baseURL + "/api/v1/auth/register",
      {
        headers: { Origin: baseURL },
        data: { username, password: randomUUID() },
      },
    );
    expect(result.status()).toBe(204);
    return username;
  };
  try {
    await register(context);
    const other = await register(guest);
    const reader = await guest.newPage();
    await page.goto("/");
    const created = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/v1/notes" &&
        r.request().method() === "POST",
    );
    await page
      .getByLabel("New note", { exact: true })
      .fill("Synthetic shared entry");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const { id } = await response.json();
    await page.goto("/n/" + id);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Username or verified email").fill(other);
    await dialog.getByRole("button", { name: "Give access" }).click();
    const grant = dialog.getByLabel("Access for " + other, { exact: true });
    await expect(grant).toHaveValue("viewer");
    await reader.goto("/shared");
    await reader
      .getByRole("link", { name: "Synthetic shared entry", exact: true })
      .click();
    await expect(reader.getByText(/Can view/)).toBeVisible();
    const edit = reader.getByRole("button", { name: "Edit", exact: true });
    await expect(edit).toHaveCount(0);
    await expect(reader.getByLabel("Note text")).toHaveCount(0);

    const change = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/shares/"),
    );
    await grant.selectOption("editor");
    expect((await change).ok()).toBeTruthy();
    await reader.reload();
    await expect(reader.getByText(/Can edit/)).toBeVisible();
    const field = reader.getByRole("textbox", { name: "Note text" });
    await edit.click();
    await field.fill("Our joint revision");
    const save = reader.getByRole("button", { name: "Done", exact: true });
    await save.click();
    await expect(reader.getByRole("main").getByRole("status")).toHaveText(
      "Saved",
    );
    await Promise.all([reader.reload(), page.reload()]);
    await edit.click();
    await expect(field).toHaveValue("Our joint revision");
    await expect(page.locator(".note-read")).toContainText(
      "Our joint revision",
    );

    await page.locator(".note-read").click();
    await page
      .getByLabel("Edit note", { exact: true })
      .fill("Owner chose mountain");
    // Dirty the shared editor before submitting the owner’s change, so live updates cannot advance its base.
    await field.fill("Guest chose ocean");
    const changed = page.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        new URL(r.url()).pathname === "/api/v1/notes/" + id,
    );
    await page.getByRole("button", { name: "Done", exact: true }).click();
    expect((await changed).ok()).toBeTruthy();
    const conflict = reader.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" && r.url().includes("/shared-notes/"),
    );
    await save.click();
    const preserved = await conflict;
    expect(preserved.status()).toBe(409);
    const { conflict_id } = await preserved.json();
    expect(conflict_id).toBeTruthy();
    const copy = reader.getByRole("link", { name: "Open preserved edit" });
    await expect(copy).toHaveAttribute(
      "href",
      new RegExp("/shared/n/" + conflict_id + "\\?workspace_id="),
    );
    await copy.click();
    await expect(reader).toHaveURL(new RegExp("/shared/n/" + conflict_id));
    await edit.click();
    await expect(field).toHaveValue("Guest chose ocean");
    await page.reload();
    await expect(page.locator(".note-read")).toContainText(
      "Owner chose mountain",
    );
  } finally {
    await guest.close();
  }
});

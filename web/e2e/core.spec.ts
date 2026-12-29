import { test, expect, type Page } from "@playwright/test";
const initial = {
  id: "0192f3c4-1111-7000-8000-000000000001",
  body: "A first thought #ideas\n- [ ] Read it again",
  title: "A first thought",
  labels: ["ideas"],
  version: 1,
  change_seq: 1,
  created_at: "2026-10-14T08:30:00Z",
  updated_at: "2026-10-14T08:30:00Z",
  pinned: false,
  archived: false,
  trashed: false,
  private: false,
  open_tasks: 1,
  source: { kind: "web", ref: null, url: null },
  origin: "owner",
  machine: false,
  conflict_of: null as string | null,
  suggestions: [],
  annotations: [],
  html: '<p>A first thought <a href="/l/ideas">#ideas</a></p><ul><li><input type="checkbox" data-checkbox-index="0" data-checkbox-offset="26"> Read it again</li></ul>',
};
async function fixture(page: Page) {
  let notes = [structuredClone(initial)];
  let offline = false;
  let conflictNext = false;
  const patchVersions: string[] = [];
  const sentKeys: string[] = [];
  const searchQueries: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    const fulfill = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(data),
      });
    if (path.endsWith("/changes/wait")) return route.abort("failed");
    if (path.endsWith("/meta"))
      return fulfill({
        version: "test",
        public_url: "http://127.0.0.1:5173",
        setup_pending: false,
        unencrypted: false,
        plugins_rev: 0,
        ai_capabilities: [],
      });
    if (path.endsWith("/auth/session"))
      return fulfill({ owner_id: "owner-fixture" });
    if (path.endsWith("/plugins/manifest"))
      return fulfill({ ui: 1, plugins_rev: 0, plugins: [] });
    if (path.endsWith("/settings"))
      return fulfill({
        theme: "carta",
        hidden_views: [],
        hidden_mcp_tools: [],
        plugin_order: [],
      });
    if (path.endsWith("/labels"))
      return fulfill({
        labels: [
          { key: "ideas", path: "ideas", count: notes.length },
          { key: "project/spunto", path: "project/spunto", count: 1 },
        ],
        total: 2,
      });
    if (path.endsWith("/notes") && request.method() === "POST") {
      sentKeys.push(request.headers()["idempotency-key"]);
      if (offline) return route.abort("failed");
      const body = request.postDataJSON().body;
      const note = {
        ...initial,
        id: crypto.randomUUID(),
        body,
        private: request.postDataJSON().private === true,
        title: body.split("\n")[0],
        html: "<p>" + body.replaceAll("<", "&lt;") + "</p>",
      };
      notes.unshift(note);
      return fulfill(note, 201);
    }
    if (path.endsWith("/notes")) {
      const view = url.searchParams.get("view");
      return fulfill({
        notes: notes.filter((n) =>
          view === "trash"
            ? n.trashed
            : view === "archive"
              ? n.archived
              : !n.archived && !n.trashed,
        ),
        next_cursor: null,
      });
    }
    if (path.endsWith("/search")) {
      const query = url.searchParams.get("q") ?? "";
      searchQueries.push(query);
      return fulfill({
        hits: notes.filter((n) => n.body.includes(query)),
        next_cursor: null,
        semantic: "off",
      });
    }
    const id = path.split("/")[4];
    const note = notes.find((n) => n.id === id);
    if (path.endsWith("/revisions"))
      return fulfill([
        {
          version: 1,
          body: initial.body,
          change_kind: "create",
          changed_by: "owner",
          changed_at: initial.created_at,
        },
      ]);
    if (path.endsWith("/flags") && note) {
      Object.assign(note, request.postDataJSON());
      return fulfill(note);
    }
    if (note && request.method() === "PATCH") {
      if (offline) return route.abort("failed");
      patchVersions.push(request.headers()["if-match"]);
      if (conflictNext) {
        conflictNext = false;
        notes.push({
          ...structuredClone(initial),
          id: "0192f3c4-2222-7000-8000-000000000001",
          body: request.postDataJSON().body,
          conflict_of: note.id,
        });
        note.body = "Latest saved server text";
        note.html = "<p>Latest saved server text</p>";
        note.version = 4;
        return fulfill(
          {
            code: "version_conflict",
            conflict_id: "0192f3c4-2222-7000-8000-000000000001",
          },
          409,
        );
      }
      note.body = request.postDataJSON().body;
      note.version++;
      note.html = "<p>" + note.body.replaceAll("<", "&lt;") + "</p>";
      return fulfill(note);
    }
    if (note) return fulfill(note);
    return fulfill({ code: "not_found" }, 404);
  });
  return {
    setOffline: (value: boolean) => {
      offline = value;
    },
    conflictNext: () => {
      conflictNext = true;
    },
    patchVersions,
    notes: () => notes,
    keys: sentKeys,
    searchQueries,
  };
}
test("empty long labels wrap without overlapping their compact actions", async ({
  page,
}, info) => {
  await fixture(page);
  await page.route("**/api/v1/notes?**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ notes: [], next_cursor: null }),
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const label = "layout/" + "x".repeat(110);
  await page.goto("/l/" + label);
  await expect(
    page.getByRole("heading", { name: "Nothing under #" + label + " yet." }),
  ).toBeVisible();
  await expect(page.locator(".empty p")).toHaveText(
    "Notes you write here get #" + label + " automatically.",
  );
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 390);
  const heading = await page.locator(".label-title h1").boundingBox();
  const actions = await page.getByLabel("Label actions").boundingBox();
  expect(
    heading!.y + heading!.height <= actions!.y ||
      heading!.x + heading!.width <= actions!.x,
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("empty-long-label-mobile.png"),
    fullPage: true,
  });
});

test("all plugins off is complete; capture, label completion and keyboard palette work", async ({
  page,
}, testInfo) => {
  const state = await fixture(page);
  await page.goto("/");
  await expect(page.getByLabel("New note")).not.toBeFocused();
  await page.screenshot({
    path: testInfo.outputPath("core-home.png"),
    fullPage: true,
  });
  await expect(
    page.getByText("A first thought", { exact: false }).first(),
  ).toBeVisible();
  await expect(page.getByText("Review", { exact: true })).toHaveCount(0);
  await page.getByLabel("New note").fill("A second #pro");
  await page.getByRole("option", { name: "#project/spunto" }).click();
  await expect(page.getByLabel("New note")).toHaveValue(
    "A second #project/spunto ",
  );
  await page.getByLabel("New note").press("Control+Enter");
  await expect(page.getByLabel("New note")).toHaveValue("");
  await expect.poll(() => state.notes().length).toBe(2);
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("dialog", { name: "Search and commands" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Search and commands" })
    .fill("second");
  await page
    .getByRole("dialog", { name: "Search and commands" })
    .getByRole("option", { name: "A second #project/spunto" })
    .click();
  await expect(page).toHaveURL(/\/n\//);
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toBeVisible();
  // Nothing claims "Saved" before an edit, and Ctrl/Cmd+S saves in place.
  await expect(page.getByText("Saved", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Edit note").fill("A changed thought #ideas");
  await page.getByLabel("Edit note").press("Control+s");
  await expect
    .poll(() => state.notes()[0].body)
    .toBe("A changed thought #ideas");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Edit note")).toBeFocused();
});
test("palette waits for typing to pause, identifies hits and replaces them once", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: /A first thought/ }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search and commands" });
  const input = dialog.getByRole("combobox", { name: "Search and commands" });
  const hit = dialog.getByRole("option", {
    name: /A first thought.*Read it again/,
  });
  await input.pressSequentially("thought", { delay: 65 });
  await expect(hit).toBeVisible();
  await expect(hit.locator("time")).toHaveAttribute(
    "datetime",
    initial.created_at,
  );
  expect(state.searchQueries).toEqual(["thought"]);

  await input.fill("archive");
  await expect(
    dialog.getByRole("option", { name: "Go to Archive" }),
  ).toBeVisible();
  // The notes stay until the new search answers, so rows do not jump at every key.
  await expect(hit).toHaveCount(0);
  expect(state.searchQueries).toEqual(["thought", "archive"]);
  await input.fill(" ");
  await expect(dialog.getByRole("group", { name: "Notes" })).toHaveCount(0);
  expect(state.searchQueries).toEqual(["thought", "archive"]);
});

test("an unreachable capture waits on the timeline across reload and retries the same key", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  state.setOffline(true);
  await page.getByLabel("New note").fill("Kept on this device");
  await page.getByLabel("New note").press("Control+Enter");
  // The composer is free at once; the capture shows on the timeline until the server has it.
  await expect(page.getByLabel("New note")).toHaveValue("");
  const waiting = page.locator("article.entry.queued");
  await expect(waiting).toContainText("Kept on this device");
  await expect(waiting).toContainText("Waiting to sync");
  await expect(page.locator(".rail [role=status]")).toHaveText(
    "Offline · 1 note waiting",
  );
  // The offline banner says it once; the composer does not repeat it.
  await expect(page.locator(".composer .error")).toHaveCount(0);
  await expect.poll(() => state.keys.length).toBeGreaterThan(0);
  const firstKey = state.keys[0];
  await page.reload();
  await expect(page.getByLabel("New note")).toHaveValue("");
  await expect(waiting).toContainText("Kept on this device");
  state.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(waiting).toHaveCount(0);
  expect(new Set(state.keys)).toEqual(new Set([firstKey]));
  expect(
    state.notes().filter((note) => note.body === "Kept on this device"),
  ).toHaveLength(1);
  await expect(
    page.getByText("Kept on this device", { exact: true }),
  ).toBeVisible();
});
test("compact navigation, date search, checklist and private flags remain usable", async ({
  page,
}) => {
  await fixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 390);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("link", { name: "All notes", exact: false }).click();
  const card = page.locator("article.entry").filter({ hasText: initial.title });
  const passage = card.locator(".note-body p").first();
  await expect(passage).toHaveText("A first thought #ideas");
  // Open the visible passage at its first words, clear of the embedded label link.
  await passage.click({ position: { x: 8, y: 8 } });
  await expect(page).toHaveURL(new RegExp("/n/" + initial.id + "$"));
  await page.getByRole("checkbox").click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Make private" }).click();
  await expect(
    page.locator(".note-meta").getByText("private", { exact: true }),
  ).toBeVisible();
  await page.getByText("Revision history").click();
  await expect(
    page.getByRole("button", { name: "Restore", exact: true }),
  ).toBeVisible();
  await page.goto("/search?q=thought");
  await expect(page.getByLabel("Search notes")).toHaveValue("thought");
  await page
    .locator("summary")
    .filter({ hasText: /^Filters$/ })
    .click();
  await page.getByLabel("From date").fill("2026-10-01");
  await expect(page).toHaveURL(/[?&]from=2026-10-01/);
  await expect(
    page.getByRole("link", { name: initial.title, exact: true }),
  ).toBeVisible();
});

test("conflict recovery compares both versions and keeps later local typing across reload", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/n/" + initial.id);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Edit note").fill("Earlier submitted local text");
  state.conflictNext();
  await page.getByLabel("Edit note").press("Control+s");
  const notice = page.getByRole("region", {
    name: "Two versions of this note",
  });
  await expect(notice).toContainText(
    "This note has two versions. Compare them to choose what to keep.",
  );
  await page
    .getByLabel("Edit note")
    .fill("Later local text kept on this device");
  await page.reload();
  await expect(page.getByLabel("Edit note")).toHaveValue(
    "Later local text kept on this device",
  );
  await expect(
    page.getByRole("button", { name: "Done", exact: true }),
  ).toBeDisabled();
  await notice.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(notice.locator(".diff del")).toContainText(
    "Latest saved server text",
  );
  await expect(notice.locator(".diff ins")).toContainText(
    "Later local text kept on this device",
  );
  await notice.getByRole("button", { name: "Keep mine", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(
    state.notes().find((note) => note.conflict_of === initial.id)?.trashed,
  ).toBe(true);
  await expect(
    page.getByText("Later local text kept on this device", { exact: true }),
  ).toBeVisible();
  expect(state.patchVersions).toEqual(['"1"', '"4"']);
});

test("All notes restores its own focus after Search has been closed", async ({
  page,
}) => {
  await fixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const search = page.getByRole("button", { name: "Search", exact: true });
  await search.click();
  await expect(
    page.getByRole("combobox", { name: "Search and commands" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Close search and commands" }).click();
  await expect(search).toBeFocused();
  const picker = page.locator(".home-picker");
  await picker.click();
  await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeFocused();
});

test("mobile overlays contain focus and restore it without leaving the note", async ({
  page,
}) => {
  await fixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/n/" + initial.id);
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  await expect(edit).toBeVisible();
  const navigation = page.getByRole("button", { name: "Open navigation" });
  await navigation.click();
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  await expect(
    drawer.getByRole("button", { name: "Close navigation" }),
  ).toBeFocused();
  await expect(page.locator("#main")).toHaveJSProperty("inert", true);
  await drawer.getByRole("link", { name: "Settings", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(drawer.getByRole("link", { name: "Spunto home" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(navigation).toBeFocused();
  await expect(page).toHaveURL(new RegExp("/n/" + initial.id));

  await edit.focus();
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const close = help.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await expect(page).toHaveURL(new RegExp("/n/" + initial.id));

  const search = page.getByRole("button", { name: "Search", exact: true });
  await search.click();
  await expect(
    page.getByRole("combobox", { name: "Search and commands" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Close search and commands" }).click();
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(new RegExp("/n/" + initial.id));
  await expect(page.locator("#main")).toHaveJSProperty("inert", false);
});

test("a native modal keeps keyboard control above the command palette", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/n/" + initial.id);
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Meta+k");
  await expect(
    page.getByRole("dialog", { name: "Search and commands" }),
  ).toBeVisible();
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Synthetic native dialog");
    const done = document.createElement("button");
    done.textContent = "Done";
    dialog.append(done);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      dialog.close();
      dialog.remove();
    });
    document.querySelector(".palette")!.append(dialog);
    dialog.showModal();
    done.focus();
  });
  await page.keyboard.press("Meta+k");
  await expect(
    page.getByRole("dialog", { name: "Synthetic native dialog" }),
  ).toBeVisible();
  await expect(page.locator(".palette")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Synthetic native dialog" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "Search and commands" }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp("/n/" + initial.id));
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp("/n/" + initial.id));
});

test("a reload returns to the same place in the list", async ({ page }) => {
  const state = await fixture(page);
  for (let index = 0; index < 40; index++)
    state.notes().push({
      ...structuredClone(initial),
      id: `0192f3c4-4444-7000-8000-${String(index).padStart(12, "0")}`,
      body: `Note ${index}`,
      title: `Note ${index}`,
      html: `<p>Note ${index}</p>`,
    });
  await page.goto("/");
  await expect(page.locator("article.entry")).toHaveCount(41);
  await page.evaluate(() => window.scrollTo(0, 1500));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1500);
  // Slower than the second a list that is already cached gets.
  await page.route("**/api/v1/notes?*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1800));
    await route.fallback();
  });
  await page.reload();
  await expect(page.locator("article.entry")).toHaveCount(41);
  await expect
    .poll(() => page.evaluate(() => Math.abs(window.scrollY - 1500)))
    .toBeLessThanOrEqual(2);
});

test("Back to a scrolled timeline keeps the place and leaves the composer alone", async ({
  page,
}) => {
  const state = await fixture(page);
  // Long notes get "Show more" once measured, after the list is first drawn.
  const long = Array.from({ length: 16 }, (_, n) => `Line ${n + 1}.`);
  for (let index = 0; index < 30; index++) {
    const body = (
      index % 3 ? [`Note ${index}`] : [`Long ${index}`, ...long]
    ).join("\n\n");
    state.notes().push({
      ...structuredClone(initial),
      id: `0192f3c4-3333-7000-8000-${String(index).padStart(12, "0")}`,
      body,
      title: body.split("\n")[0],
      html: body
        .split("\n\n")
        .map((line) => `<p>${line}</p>`)
        .join(""),
    });
  }
  await page.goto("/");
  await expect(page.locator("article.entry")).toHaveCount(31);
  await expect(page.locator(".show-more").first()).toBeVisible();
  const card = page.locator("article.entry").nth(24);
  await card.scrollIntoViewIfNeeded();
  const place = () =>
    card.evaluate((entry) => [
      window.scrollY,
      Math.round(entry.getBoundingClientRect().top),
    ]);
  const before = await place();
  expect(before[0]).toBeGreaterThan(1000);
  await card.locator("a.time").click();
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(card).toBeVisible();
  await expect
    .poll(async () => {
      const after = await place();
      return after.every(
        (value, index) => Math.abs(value - before[index]) <= 2,
      );
    })
    .toBe(true);
  await expect(page.getByLabel("New note")).not.toBeFocused();
  // Focus is back on the card that was opened, and the list didn't move for it.
  await expect(card.locator("a.time")).toBeFocused();
  expect(
    (await place()).every(
      (value, index) => Math.abs(value - before[index]) <= 2,
    ),
  ).toBe(true);
});

test("label dialogs return focus to Label actions on Cancel and Escape", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/l/ideas");
  const actions = page.getByRole("button", { name: "Label actions" });
  for (const [item, close] of [
    ["Rename", "Cancel"],
    ["Merge into…", "Escape"],
  ]) {
    await actions.click();
    await page.getByRole("menuitem", { name: item }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    if (close === "Escape") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: close }).click();
    await expect(dialog).toHaveCount(0);
    await expect(actions).toBeFocused();
  }
});

test("focusing compact capture keeps a task target still through the first click", async ({
  page,
}) => {
  const saved = await fixture(page);
  await page.goto("/");
  const card = page.locator("article.entry").filter({ hasText: initial.title });
  await expect(card).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  const before = await card.boundingBox();
  await page.getByLabel("New note").focus();
  expect((await card.boundingBox())?.y).toBe(before?.y);
  const tools = await page
    .locator(".composer-tools > .row:first-child")
    .boundingBox();
  const day = await page.locator(".day").first().boundingBox();
  expect(tools!.y + tools!.height).toBeLessThanOrEqual(day!.y);
  await card.getByRole("checkbox").click();
  await expect.poll(() => saved.patchVersions.length).toBe(1);
});

test("compact capture inserts labels and checklist items without moving focus", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/");
  const editor = page.getByLabel("New note");
  await editor.fill("A thought");
  await page.getByRole("button", { name: "Add label" }).click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("A thought #");
  await editor.pressSequentially("ideas");
  await page.getByRole("button", { name: "Add checklist" }).click();
  await expect(editor).toBeFocused();
  await editor.pressSequentially("Follow up");
  await expect(editor).toHaveValue("A thought #ideas\n- [ ] Follow up");
});

const imageSnippet = "![note.png](/a/note.png)";

async function holdAttachment(page: Page) {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const endpoint = "**/api/v1/attachments";
  await page.route(endpoint, async (route) => {
    await pending;
    if (route.request().failure()) return;
    await route.fulfill({
      json: {
        id: "image",
        url: "/a/note.png",
        snippet: imageSnippet,
        mime: "image/png",
        size: 5,
      },
    });
  });
  const started = page.waitForRequest(endpoint);
  await page.locator('input[type="file"]').setInputFiles({
    name: "note.png",
    mimeType: "image/png",
    buffer: Buffer.from("image"),
  });
  await started;
  return async (expectResponse = true) => {
    if (!expectResponse) {
      release();
      return;
    }
    const finished = page.waitForResponse(endpoint);
    release();
    await (await finished).finished();
  };
}

test("an image upload preserves later typing, selection, and focus", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/");
  const editor = page.getByLabel("New note");
  await editor.fill("First.");
  const complete = await holdAttachment(page);
  await editor.pressSequentially(" More typing.");
  await editor.evaluate((field: HTMLTextAreaElement) => {
    field.setSelectionRange(7, 11, "backward");
  });
  // Save is intentionally disabled during upload; another enabled control can keep focus.
  const control = page.getByRole("checkbox", { name: /^private$/i });
  await control.focus();
  await complete();
  await expect(editor).toHaveValue("First. More typing.\n" + imageSnippet);
  await expect(control).toBeFocused();
  expect(
    await editor.evaluate((field: HTMLTextAreaElement) => [
      field.selectionStart,
      field.selectionEnd,
      field.selectionDirection,
    ]),
  ).toEqual([7, 11, "backward"]);
});

test("the browser's Undo goes back past list items, labels and tools", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/");
  const editor = page.getByLabel("New note");
  await editor.click();
  await page.keyboard.type("- a");
  await page.keyboard.press("Enter");
  await page.keyboard.type("b #ide");
  await page.getByRole("option", { name: "#ideas" }).click();
  await expect(editor).toHaveValue("- a\n- b #ideas ");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Add checklist" }).click();
  await expect(editor).toHaveValue("- a\n- b #ideas \n- [ ] ");
  await expect(editor).toBeFocused();
  await page.keyboard.type("c");
  await expect(editor).toHaveValue("- a\n- b #ideas \n- [ ] c");
  // Engines group typing differently, so count only where it ends.
  for (let undo = 0; undo < 40 && (await editor.inputValue()); undo++)
    await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toHaveValue("");
});

test("a capture waits for its selected image before Save and leaves the next draft clean", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  const editor = page.getByLabel("New note");
  await editor.fill("First draft.");
  const complete = await holdAttachment(page);
  await editor.press("Control+Enter");
  await expect(editor).toHaveValue("First draft.");
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();
  await complete();
  await expect(editor).toHaveValue("First draft.\n" + imageSnippet);
  await editor.press("Control+Enter");
  await expect(editor).toHaveValue("");
  await editor.fill("Next draft.");
  await expect(editor).toHaveValue("Next draft.");
  expect(state.notes().some((note) => note.body.includes(imageSnippet))).toBe(
    true,
  );
});
test("explicitly cancelling an upload lets the next capture stay separate", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/");
  const editor = page.getByLabel("New note");
  await editor.fill("First draft.");
  const complete = await holdAttachment(page);
  const cancelled = page.waitForEvent("requestfailed", {
    predicate: (request) =>
      new URL(request.url()).pathname.endsWith("/attachments"),
  });
  await page.getByRole("button", { name: "Cancel note.png" }).click();
  await cancelled;
  await editor.press("Control+Enter");
  await expect(editor).toHaveValue("");
  await editor.fill("Next draft.");
  await complete(false);
  await expect(editor).toHaveValue("Next draft.");
});

test("expanded machine previews, mixed lists and named tasks survive compact layout", async ({
  page,
}) => {
  const state = await fixture(page);
  const paragraph = "Long body with accented words è, ö and ü. ".repeat(24);
  Object.assign(state.notes()[0], {
    machine: true,
    html:
      "<h1>Machine title</h1><p>" +
      paragraph +
      '</p><ul><li>Plain item</li><li><input type="checkbox" data-checkbox-index="0" data-checkbox-offset="26"> Read it again<ul><li>Another item</li></ul></li></ul>',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const body = page.locator(".note-body > p");
  await expect(
    page.getByRole("checkbox", { name: "Read it again", exact: true }),
  ).toHaveCount(1);
  await expect
    .poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);
  await page.getByRole("button", { name: "Show more", exact: true }).click();
  await expect
    .poll(() => body.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
    .toBe(true);
  await expect(body).toHaveCSS("font-family", /Inter/);
  const plain = page.getByText("Plain item", { exact: true });
  await expect(plain).not.toHaveCSS("list-style-type", "none");
  await expect(page.locator("li.task-row")).toHaveCSS(
    "list-style-type",
    "none",
  );
  await page.getByRole("button", { name: "Show less" }).click();
  await expect
    .poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);
});

test("old note URLs retain query and hash when opening the canonical route", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/notes/" + initial.id + "?from=agent#item");
  await expect(page).toHaveURL("/n/" + initial.id + "?from=agent#item");
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toBeVisible();
});

test("language download failures keep the saved choice and can retry without a reload", async ({
  page,
}) => {
  await fixture(page);
  await page.addInitScript(() => localStorage.setItem("spunto:language", "fr"));
  const catalog =
    /\/(?:assets\/fr-[^/]+\.json|src\/locales\/fr\.json(?:\?import)?)$/;
  await page.route(catalog, (route) => route.abort());
  await page.goto("/");
  const retry = page.getByRole("button", { name: /^Retry/ });
  await expect(retry).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("spunto:language")),
  ).toBe("fr");
  await page.unroute(catalog);
  await retry.click();
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(retry).toHaveCount(0);
});

test("a 2,000-note timeline bounds cards, preserves focus and supports explicit pages", async ({
  page,
}) => {
  const state = await fixture(page);
  const notes = state.notes();
  for (let n = 1; n < 2000; n++)
    notes.push({
      ...initial,
      id: crypto.randomUUID(),
      title: "Entry " + n,
      html:
        "<h1>Entry " +
        n +
        "</h1><p>Text " +
        n +
        " " +
        "variable ".repeat(n % 60) +
        "</p>",
    });
  await page.goto("/");
  const cards = page.locator("article[data-note-id]");
  await expect(cards).toHaveCount(250);
  const first = cards.first().locator("a.time");
  await first.focus();
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  const last = page.locator('[data-note-id="' + notes.at(-1)!.id + '"] a.time');
  await expect(last).toHaveCount(1);
  await expect(first).toBeFocused();
  await expect(cards).toHaveCount(250);
  await last.click();
  await expect(page).toHaveURL("/n/" + notes.at(-1)!.id);
  await page.goBack();
  await expect(last).toBeInViewport();
  await page
    .getByRole("checkbox", { name: "Browse one page at a time" })
    .check();
  await expect(cards).toHaveCount(50);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(
    page.locator('[data-note-id="' + notes[50].id + '"] a.time'),
  ).toBeFocused();
  await page.keyboard.press("k");
  await expect(
    page.locator('[data-note-id="' + notes[49].id + '"] a.time'),
  ).toBeFocused();
});
test("a label capture reconnects from All notes after reload with its original key and privacy", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/l/ideas");
  state.setOffline(true);
  await page.getByLabel("New note").fill("Label capture");
  await page.getByRole("checkbox", { name: /^private$/i }).check();
  await page.getByLabel("New note").press("Control+Enter");
  await expect.poll(() => state.keys.length).toBeGreaterThan(0);
  const key = state.keys[0];
  await page.goto("/");
  state.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect
    .poll(
      () =>
        state.notes().filter((note) => note.body === "Label capture #ideas")
          .length,
    )
    .toBe(1);
  expect(
    state.notes().find((note) => note.body === "Label capture #ideas")?.private,
  ).toBe(true);
  expect(new Set(state.keys)).toEqual(new Set([key]));
});

test("accented labels stay distinct at capture and discoverable in the palette", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.route("**/api/v1/labels", (route) =>
    route.fulfill({
      json: {
        total: 3,
        labels: [
          { key: "perché", path: "perché", count: 2 },
          { key: "perche", path: "perche", count: 1 },
          { key: "ideas/books", path: "Ideas/Books", count: 1 },
        ],
      },
    }),
  );
  await page.goto("/l/perch%C3%A9");
  const field = page.getByLabel("New note");
  await field.fill("Idea #perche");
  await field.press("Control+Enter");
  await expect.poll(() => state.notes()[0].body).toBe("Idea #perche #perché");
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search and commands" });
  const query = dialog.getByRole("combobox");
  for (const name of ["ideas", " #IDEAS ", "#ideas/books"]) {
    await query.fill(name);
    await expect(
      dialog.getByRole("option", { name: /#Ideas\/Books/ }),
    ).toBeVisible();
  }
  await query.fill("#perche");
  await expect(dialog.getByRole("option", { name: /#perché/ })).toBeVisible();
  await expect(dialog.getByRole("option", { name: /^#perche/ })).toBeVisible();
});

test("collapsed navigation reopens and distinguishes nested label names", async ({
  page,
}) => {
  await fixture(page);
  await page.route("**/api/v1/labels", (route) =>
    route.fulfill({
      json: {
        total: 2,
        labels: ["work/inbox", "home/inbox"].map((path) => ({
          key: path,
          path,
          count: 2,
        })),
      },
    }),
  );
  await page.goto("/");
  const first = page.getByRole("link", { name: /#work\/inbox.*2 notes/ });
  await expect(first).toHaveAttribute("href", "/l/work/inbox");
  await expect(
    page.getByRole("link", { name: /#home\/inbox.*2 notes/ }),
  ).toHaveAttribute("href", "/l/home/inbox");
  await page.keyboard.press("[");
  await expect(first).toHaveCount(0);
  await page.keyboard.press("g");
  await page.keyboard.press("l");
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/l/work/inbox");
});

test("narrow German capture keeps label choices, tools and chip targets reachable", async ({
  page,
}) => {
  const state = await fixture(page);
  state.notes()[0].labels = ["eins", "zwei", "archiv/drei", "archiv/vier"];
  await page.addInitScript(() => localStorage.setItem("spunto:language", "de"));
  await page.route("**/api/v1/labels", (route) =>
    route.fulfill({
      json: {
        total: 6,
        labels: Array.from({ length: 6 }, (_, n) => {
          const path = "tag" + n + "x".repeat(34);
          return { key: path, path, count: 1 };
        }),
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 470 });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  const chips = page.locator(".entry-meta .label-pill");
  await expect(chips).toHaveCount(4);
  for (const chip of await chips.all())
    expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const input = page.locator("#composer");
  await input.focus();
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 320);
  await input.fill("a\n#ta\n" + "test\n".repeat(98));
  await input.evaluate((field: HTMLTextAreaElement) => {
    field.setSelectionRange(5, 5);
    window.scrollTo(0, 0);
  });
  await input.press("g");
  const selected = page.locator('.autocomplete [aria-selected="true"]');
  for (let n = 0; n < 6; n++) {
    await expect(selected).toBeInViewport();
    await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 320);
    await input.press("ArrowDown");
  }
  await expect(input).toBeFocused();
});

test("About opens bundled licensing and privacy documents without an additional service", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/settings/about");
  await page.getByText("AGPL-3.0-only", { exact: true }).click();
  await expect(page.locator(".legal-text").first()).toContainText(
    "GNU AFFERO GENERAL PUBLIC LICENSE",
  );
  await expect(page.getByRole("link", { name: "Source code" })).toHaveAttribute(
    "href",
    /^https?:/,
  );
  await expect(page.locator(".legal-text").last()).toContainText("Spunto");
});

test("label navigation keeps a path searchable even with little vertical room", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 540 });
  await fixture(page);
  await page.goto("/");
  const tree = page.locator(".label-tree");
  const field = tree.getByRole("searchbox", { name: "Find a label" });
  await field.fill("#SPUN proj");
  await expect(tree.getByRole("link")).toHaveCount(1);
  await tree.getByRole("checkbox", { name: "Most notes first" }).check();
  await expect(tree.getByText("project/spunto")).toBeVisible();
  await field.fill("missing");
  await expect(tree.getByRole("status")).toHaveText("No matching labels");
  await tree.getByRole("button", { name: "Clear label search" }).click();
  await expect(field).toBeFocused();
  await expect(tree.getByRole("link")).toHaveCount(2);
  await tree.getByText("project/spunto").click();
  await expect(page).toHaveURL(/\/l\/project\/spunto$/);
  await page.goto("/l/project%2Fspunto");
  await expect(tree.locator('a[aria-current="page"]')).toHaveAttribute(
    "href",
    "/l/project/spunto",
  );
});

test("mobile capture and note tools stay in view with full tap targets and readable labels", async ({
  page,
}, info) => {
  await fixture(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  const field = page.getByLabel("New note", { exact: true });
  await field.fill("A short list for Saturday");
  await page.evaluate(() => document.fonts.ready);
  const toolbar = page.locator(".composer-tools > .row:first-child");
  const visibleTools = async () => {
    await expect(
      page.getByRole("button", { name: "Templates", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Generate image", exact: true }),
    ).toBeVisible();
    expect(
      await toolbar.evaluate((row) => {
        const bounds = row.getBoundingClientRect();
        return Array.from(row.querySelectorAll("button"))
          .filter((button) => {
            const b = button.getBoundingClientRect();
            return (
              b.left < bounds.left - 1 ||
              b.right > bounds.right + 1 ||
              b.width < 36 ||
              b.height < 44 ||
              button.scrollWidth > button.clientWidth + 1
            );
          })
          .map((button) => button.outerHTML);
      }),
    ).toEqual([]);
  };
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await visibleTools();
  }
  await page.screenshot({ path: info.outputPath("capture.png") });
  const format = page.getByRole("button", { name: "Format text", exact: true });
  await format.click();
  const panel = page.getByRole("region", { name: "Format text" });
  const last = panel.getByRole("button", { name: "Insert time" });
  await expect(last).toBeVisible();
  expect(
    await last.evaluate((button) => {
      const group = button.parentElement!.parentElement!;
      return group.scrollHeight - group.clientHeight;
    }),
  ).toBe(0);
  await page.screenshot({ path: info.outputPath("format.png") });
  await last.focus();
  await page.keyboard.press("Escape");
  await expect(field).toBeFocused();
  await page.getByRole("button", { name: "Templates", exact: true }).click();
  await expect(page.getByRole("region", { name: "Templates" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("templates.png") });
  await page.goto("/n/" + initial.id);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await visibleTools();
    expect(await toolbar.evaluate((row) => row.clientHeight)).toBeLessThan(95);
  }
  await page.screenshot({ path: info.outputPath("edit.png") });
});

test("high contrast keeps focus and finished tasks visible without colours", async ({
  page,
}, info) => {
  await fixture(page);
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/");
  const task = page
    .locator("article.entry")
    .first()
    .locator('input[type="checkbox"]');
  const open = await task.screenshot();
  await task.evaluate((box: HTMLInputElement) => {
    box.checked = true;
  });
  expect((await task.screenshot()).equals(open)).toBe(false);
  const ring = (selector: string) =>
    page.evaluate((query) => {
      const { outlineStyle, outlineWidth } = getComputedStyle(
        document.querySelector(query)!,
      );
      return [outlineStyle, outlineWidth];
    }, selector);
  await page.getByLabel("New note", { exact: true }).focus();
  expect(await ring(".composer")).toEqual(["solid", "2px"]);
  await page.getByRole("button", { name: "Templates", exact: true }).click();
  await page
    .getByRole("region", { name: "Templates" })
    .locator(".field")
    .first()
    .focus();
  expect(await ring(".field:focus")).toEqual(["solid", "2px"]);
  await page.screenshot({ path: info.outputPath("high-contrast.png") });
});

test("a note prints in dark ink without its controls from dark mode", async ({
  page,
}, info) => {
  await fixture(page);
  await page.goto("/n/" + initial.id);
  const text = page.locator(".note-body");
  await expect(text).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.mode = "dark";
  });
  await page.emulateMedia({ media: "print" });
  const [r, g, b] = await text.evaluate((node) =>
    getComputedStyle(node).color.match(/\d+/g)!.map(Number),
  );
  expect(Math.max(r, g, b)).toBeLessThan(0x50); // Over 7:1 on white.
  await expect(page.locator(".note-tools")).toBeHidden();
  await expect(page.locator(".history")).toBeHidden();
  await page.screenshot({ path: info.outputPath("print.png") });
});

test("phones do not zoom into the small-text editor or the label filter", async ({
  page,
}) => {
  await fixture(page);
  await page.route("**/api/v1/labels", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        labels: Array.from({ length: 30 }, (_, index) => ({
          key: "label" + index,
          path: "label" + index,
          count: 1,
        })),
        total: 30,
      }),
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/n/" + initial.id);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.evaluate(() => {
    document.documentElement.dataset.reading = "sans";
    document.documentElement.dataset.size = "s";
  });
  const metrics = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => {
        const { fontSize, lineHeight, padding } = getComputedStyle(node);
        return { fontSize, lineHeight, padding };
      });
  const editor = await metrics(".note-editor textarea");
  expect(parseFloat(editor.fontSize)).toBeGreaterThanOrEqual(16);
  expect(await metrics(".note-editor .highlight")).toEqual(editor);
  expect(
    parseFloat((await metrics(".label-filter input")).fontSize),
  ).toBeGreaterThanOrEqual(16);
});

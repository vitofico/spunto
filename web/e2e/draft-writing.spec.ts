import { expect, test, type Page } from "@playwright/test";

test.use({ locale: "en-US" });

const incomingNote = {
  id: "0192f3c4-1111-7000-8000-000000000001",
  title: "A rough opening.",
  body: "A rough opening. Keep this line.",
  html: "<p>A rough opening. Keep this line.</p>",
  version: 1,
  change_seq: 1,
  created_at: "2026-10-14T08:30:00Z",
  updated_at: "2026-10-14T08:30:00Z",
  labels: [],
  pinned: false,
  archived: false,
  trashed: false,
  private: false,
  open_tasks: 0,
  origin: "owner",
  source: { kind: "web" },
  machine: false,
  conflict_of: null,
  suggestions: [],
  annotations: [],
};

const ask = {
  id: "ask",
  name: "Ask your notes",
  version: "1.3.1",
  category: "recall",
  kind: "server",
  origin: "bundled",
  switch: "on",
  state: "enabled",
  position: 0,
  permissions: ["notes.read", "ai.chat", "ai.embed"],
  ai_destinations: { chat: { host: "chat.example.org" } },
  contributes: {
    commands: [
      { id: "ask", title: "Ask your notes", where: ["palette"], online: true },
      { id: "clear-conversation", title: "New conversation", where: [] },
    ],
  },
};

const askEndpoint = "**/api/v1/plugins/ask/commands/ask";

async function fixture(page: Page, fields?: Partial<typeof incomingNote>) {
  let releaseProposal!: (text: string) => void;
  const proposal = new Promise<string>((resolve) => {
    releaseProposal = resolve;
  });
  const savedBodies: string[] = [];
  let note = { ...incomingNote, ...fields };
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { get: () => true });
  });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (value: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(value),
      });
    if (path.endsWith("/changes/wait")) return route.abort("failed");
    if (path.endsWith("/meta"))
      return json({
        version: "test",
        setup_pending: false,
        unencrypted: false,
        plugins_rev: 1,
        ai_capabilities: ["ai.chat", "ai.embed"],
      });
    if (path.endsWith("/auth/session")) return json({ owner_id: "writing" });
    if (path.endsWith("/plugins/manifest") || path.endsWith("/plugins"))
      return json({ ui: 1, plugins_rev: 1, plugins: [ask] });
    if (path.endsWith("/commands/ask"))
      return json({ type: "markdown", text: await proposal });
    if (path.endsWith("/settings"))
      return json({ theme: "carta", plugin_order: [], hidden_views: [] });
    if (path.endsWith("/labels")) return json({ labels: [], total: 0 });
    if (path.endsWith("/suggestions")) return json({ suggestions: [] });
    if (path.endsWith("/notes"))
      return json({ notes: [note], next_cursor: null });
    if (path.endsWith("/revisions")) return json([]);
    if (path.endsWith("/notes/" + note.id)) {
      if (request.method() === "PATCH") {
        const body = request.postDataJSON().body as string;
        savedBodies.push(body);
        note = { ...note, body, version: note.version + 1 };
      }
      return json(note);
    }
    return json({ code: "not_found" }, 404);
  });
  return { releaseProposal, savedBodies };
}

test("the compact composer keeps the icon row and lets you write through a request", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const { releaseProposal } = await fixture(page);
  await page.goto("/");

  const editor = page.getByRole("textbox", { name: "New note", exact: true });
  const tools = page.getByRole("button", {
    name: "Writing tools",
    exact: true,
  });
  const apply = page.getByRole("button", {
    name: "Use suggestion",
    exact: true,
  });
  const original = "A rough note.";
  await editor.fill(original);
  await tools.click();
  await expect(editor).toBeFocused();
  const actions = ["Polish", "Develop", "Help write", "Translate"].map((name) =>
    page.getByRole("button", { name, exact: true }),
  );
  const [polish] = actions;
  for (const action of actions) {
    await expect(action).toBeVisible();
    expect((await action.boundingBox())!.y).toBe(
      (await polish.boundingBox())!.y,
    );
  }

  const translate = actions[3].getByText("Translate", { exact: true });
  expect(
    await translate.evaluate(
      (caption) =>
        caption.getBoundingClientRect().height /
        parseFloat(getComputedStyle(caption).lineHeight),
    ),
  ).toBeLessThan(1.5);
  const requested = page.waitForRequest(askEndpoint);
  await polish.click();
  try {
    expect((await requested).postDataJSON()).toEqual({
      writing: { action: "polish", draft: original },
    });
    await expect(editor).toBeFocused();
    await page.keyboard.insertText(" A new sentence.");
    await expect(editor).toHaveValue(original + " A new sentence.");
  } finally {
    releaseProposal("A polished note.");
  }
  await expect(
    page.getByText("Writing suggestion ready", { exact: true }),
  ).toBeAttached();
  await expect(apply).toBeHidden();
  await expect(editor).toBeFocused();
  await tools.click();
  await expect(
    page.getByText("A polished note.", { exact: true }),
  ).toBeVisible();
  await expect(editor).toBeFocused();
  await apply.click();
  const revised = "A polished note. A new sentence.";
  await expect(editor).toHaveValue(revised);
  await expect(editor).toBeFocused();
  await expect
    .poll(() =>
      editor.evaluate((field) => (field as HTMLTextAreaElement).selectionStart),
    )
    .toBe(revised.length);
});

test("quick edit offers insertion when the selected passage has changed", async ({
  page,
}) => {
  const { releaseProposal, savedBodies } = await fixture(page);
  await page.goto("/n/" + incomingNote.id);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Edit note", exact: true });
  const tools = page.getByRole("button", {
    name: "Writing tools",
    exact: true,
  });
  const source = "A rough opening.";
  await expect(editor).toBeFocused();
  await editor.evaluate(
    (field, end) => (field as HTMLTextAreaElement).setSelectionRange(0, end),
    source.length,
  );
  await tools.click();

  const requested = page.waitForRequest(askEndpoint);
  await page.getByRole("button", { name: "Polish", exact: true }).click();
  const updated = "An updated opening. Keep this line.";
  try {
    expect((await requested).postDataJSON()).toEqual({
      writing: { action: "polish", draft: source, note_id: incomingNote.id },
    });
    await expect(editor).toBeFocused();
    await page.keyboard.insertText("An updated opening.");
    await expect(editor).toHaveValue(updated);
    await editor.evaluate((field) => {
      const textarea = field as HTMLTextAreaElement;
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
    await page.keyboard.insertText("\n");
  } finally {
    releaseProposal("A polished opening.");
  }
  await expect(
    page.getByText("Writing suggestion ready", { exact: true }),
  ).toBeAttached();
  await tools.click();
  await expect(
    page.getByRole("button", { name: "Use suggestion", exact: true }),
  ).toBeHidden();
  await page
    .getByRole("button", { name: "Insert at cursor", exact: true })
    .click();
  const revised = updated + "\nA polished opening.";
  await expect(editor).toHaveValue(revised);
  await editor.press("Control+s");
  await expect.poll(() => savedBodies.at(-1)).toBe(revised);
});

for (const [description, fields] of [
  ["private notes", { private: true }],
  ["unadopted machine-written notes", { machine: true }],
] as const) {
  test(`Quick Edit leaves writing tools unavailable for ${description}`, async ({
    page,
  }) => {
    await fixture(page, fields);
    const manifest = page.waitForResponse("**/api/v1/plugins/manifest");
    await page.goto("/n/" + incomingNote.id);
    await manifest;
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "Edit note", exact: true }),
    ).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Writing tools", exact: true }),
    ).toHaveCount(0);
  });
}

test("quick edit replaces a selected passage in a note with CRLF line endings", async ({
  page,
}) => {
  const { releaseProposal, savedBodies } = await fixture(page, {
    body: "Before.\r\nA rough opening.\r\nA rough middle.\r\nAfter.",
  });
  await page.goto("/n/" + incomingNote.id);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Edit note", exact: true });
  const tools = page.getByRole("button", {
    name: "Writing tools",
    exact: true,
  });
  const source = "A rough opening.\nA rough middle.";
  await editor.evaluate((field, passage) => {
    const textarea = field as HTMLTextAreaElement;
    const start = textarea.value.indexOf(passage);
    textarea.setSelectionRange(start, start + passage.length);
  }, source);
  await tools.click();
  const requested = page.waitForRequest(askEndpoint);
  await page.getByRole("button", { name: "Polish", exact: true }).click();
  try {
    expect((await requested).postDataJSON()).toEqual({
      writing: { action: "polish", draft: source, note_id: incomingNote.id },
    });
  } finally {
    releaseProposal("A smoother opening.\r\nA clearer middle.");
  }
  await expect(
    page.getByText("Writing suggestion ready", { exact: true }),
  ).toBeAttached();
  await tools.click();
  await page
    .getByRole("button", { name: "Use suggestion", exact: true })
    .click();
  const revised = "Before.\nA smoother opening.\nA clearer middle.\nAfter.";
  await expect(editor).toHaveValue(revised);
  await editor.press("Control+s");
  await expect.poll(() => savedBodies.at(-1)).toBe(revised);
});

test("the writing brief takes focus only when Help write is activated by keyboard", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "New note", exact: true });
  const tools = page.getByRole("button", {
    name: "Writing tools",
    exact: true,
  });
  const tray = page.getByRole("region", { name: "Writing tools", exact: true });
  const help = tray.getByRole("button", { name: "Help write", exact: true });
  const brief = tray.getByRole("textbox", {
    name: "What would you like to write?",
    exact: true,
  });
  await editor.focus();
  await tools.click();
  await help.click();
  await expect(brief).toBeVisible();
  await expect(editor).toBeFocused();

  await tray.getByRole("button", { name: "Back", exact: true }).click();
  await help.focus();
  await help.press("Enter");
  await expect(brief).toBeFocused();
});

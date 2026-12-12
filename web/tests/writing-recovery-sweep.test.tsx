import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import { queryClient, startSSO, useAuth } from "../src/lib/query";
import {
  DraftController,
  draftStorageKey,
  listDrafts,
} from "../src/lib/drafts";
import { useCaptureOutbox } from "../src/lib/editor";
import { Editor } from "../src/components/core/Editor";
import { bodyParts, assembleBody } from "../src/lib/selectiveEdits";
import {
  readSavedSearches,
  searchStorageKey,
  searchAddress,
} from "../src/lib/savedSearches";
import type { Note } from "../src/lib/types";
beforeEach(() => {
  localStorage.clear();
  queryClient.clear();
  startSSO();
  vi.spyOn(api, "meta").mockResolvedValue({ setup_pending: false } as never);
  vi.spyOn(api, "session").mockResolvedValue({ owner_id: "sweep-owner" });
  vi.spyOn(api, "manifest").mockResolvedValue({ plugins: [] } as never);
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 });
  queryClient.setQueryData(["meta"], { setup_pending: false });
  queryClient.setQueryData(["session"], { owner_id: "sweep-owner" });
});
afterEach(async () => {
  cleanup();
  await Promise.resolve();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
it("sends a restored label outbox independently of its route with its original key and privacy", async () => {
  const key = "00000000-0000-4000-8000-000000000001";
  localStorage.setItem(
    draftStorageKey("sweep-owner", "composer:old-label"),
    JSON.stringify({
      body: "",
      revision: 2,
      outbox: [{ body: "kept private", private: true, revision: 1, key }],
    }),
  );
  const create = vi
    .spyOn(api, "createNote")
    .mockRejectedValueOnce(new ApiError(0, "unreachable"))
    .mockImplementation(
      async (body) => ({ id: "saved", body, version: 1 }) as Note,
    );
  const watcher = renderHook(
    () => {
      useAuth();
      useCaptureOutbox();
    },
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create).toHaveBeenLastCalledWith("kept private", key, undefined, true);
  expect(
    localStorage.getItem(draftStorageKey("sweep-owner", "composer:old-label")),
  ).toBeNull();
  watcher.unmount();
});
it("preserves a private capture through a refused save and keeps later public writing separate", async () => {
  let reject!: (error: Error) => void;
  const create = vi
    .fn()
    .mockImplementationOnce(() => new Promise((_, no) => (reject = no)))
    .mockImplementation(
      async (body) => ({ id: "saved", body, version: 1 }) as Note,
    );
  const draft = new DraftController(localStorage, "private-test", {
    create,
    update: vi.fn(),
  });
  draft.setBody("sensitive");
  draft.setPrivate(true);
  const saving = draft.save();
  draft.setBody("public next");
  reject(new ApiError(422, "validation_failed"));
  await saving;
  expect(draft.getSnapshot()).toMatchObject({
    body: "sensitive",
    private: true,
    hasNextDraft: true,
  });
  draft.switchDraft();
  expect(draft.getSnapshot()).toMatchObject({
    body: "public next",
    private: false,
  });
});
it("blocks save while an image is uploading and only explicit cancellation releases it", async () => {
  let finish!: (value: { snippet: string }) => void;
  const upload = vi.fn(
    () => new Promise<{ snippet: string }>((yes) => (finish = yes)),
  );
  const save = vi.fn();
  function Composer() {
    const [body, setBody] = useState("first");
    return (
      <Editor
        compact
        body={body}
        setBody={setBody}
        onSave={save}
        upload={upload}
      />
    );
  }
  const view = render(<Composer />, { wrapper: Wrapper });
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: {
      files: [new File(["image"], "photo.png", { type: "image/png" })],
    },
  });
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.keyDown(screen.getByRole("textbox"), {
    key: "Enter",
    ctrlKey: true,
  });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel photo.png" }));
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  expect(
    (upload.mock.calls[0] as unknown as [File, AbortSignal])[1].aborted,
  ).toBe(true);
  await act(async () => finish({ snippet: "image" }));
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "first",
  );
});
it("ignores composition Enter before saving or completing a label", () => {
  const save = vi.fn(),
    change = vi.fn();
  render(<Editor body="idea #new" setBody={change} onSave={save} />, {
    wrapper: Wrapper,
  });
  fireEvent.keyDown(screen.getByRole("textbox"), {
    key: "Enter",
    ctrlKey: true,
    isComposing: true,
  });
  expect(save).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
});
it("selects separated edits without changing code, checklist syntax or trailing newline", () => {
  const before =
    "old one\n\n```ts\nconst untouched = 1;\n```\n- [ ] keep\n\nold two\n";
  const after = before
    .replace("old one", "new one")
    .replace("old two", "new two");
  const parts = bodyParts(before, after);
  const changes = parts.flatMap((part, index) =>
    part.kind === "change" ? [index] : [],
  );
  expect(assembleBody(parts, new Set(changes))).toBe(after);
  expect(assembleBody(parts, new Set())).toBe(before);
  expect(assembleBody(parts, new Set(changes.slice(0, 1)))).toBe(
    before.replace("old one", "new one"),
  );
});
it("keeps renamed label drafts independently discoverable and scopes saved views", () => {
  localStorage.setItem(
    draftStorageKey("owner", "composer:old"),
    JSON.stringify({ body: "old draft", revision: 1 }),
  );
  localStorage.setItem(
    draftStorageKey("owner", "composer:new"),
    JSON.stringify({ body: "new draft", revision: 1 }),
  );
  expect(
    listDrafts(localStorage, "owner")
      .map((item) => item.draft.body)
      .sort(),
  ).toEqual(["new draft", "old draft"]);
  expect(listDrafts(localStorage, "other")).toEqual([]);
  const query = searchAddress(
    "q=%23work&from=2026-01-01&to=2026-12-11&sort=recent&archived=1&unknown=bad",
  );
  localStorage.setItem(
    searchStorageKey("owner"),
    JSON.stringify([{ id: "one", name: "Review", query, pinned: true }]),
  );
  expect(readSavedSearches(localStorage, "owner")[0].query).toBe(
    "/search?q=%23work&from=2026-01-01&to=2026-12-11&archived=1&sort=recent",
  );
  expect(readSavedSearches(localStorage, "other")).toEqual([]);
});

it("reports selected hunks and their exact reviewed version before applying", async () => {
  const { SelectiveEdits } = await import("../src/features/SelectiveEdits");
  const change = vi.fn();
  const before = "old one\nkeep\nold two";
  render(
    <SelectiveEdits
      before={before}
      after={"new one\nkeep\nnew two"}
      version={7}
      onChange={change}
    />,
  );
  await waitFor(() =>
    expect(change).toHaveBeenLastCalledWith({
      body: "new one\nkeep\nnew two",
      version: 7,
    }),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Change 2" }));
  await waitFor(() =>
    expect(change).toHaveBeenLastCalledWith({
      body: "new one\nkeep\nold two",
      version: 7,
    }),
  );
});

it("keeps saved search preferences across credential rotation without sharing between spaces", () => {
  const before = JSON.stringify(["alice", "space-one", "old-cookie"]),
    rotated = JSON.stringify(["alice", "space-one", "new-cookie"]),
    other = JSON.stringify(["alice", "space-two", "new-cookie"]);
  localStorage.setItem(
    searchStorageKey(before),
    JSON.stringify([
      { id: "one", name: "Review", query: "/search?q=idea", pinned: true },
    ]),
  );
  expect(readSavedSearches(localStorage, rotated)).toHaveLength(1);
  expect(readSavedSearches(localStorage, other)).toHaveLength(0);
});

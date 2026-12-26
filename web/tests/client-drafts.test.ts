import { describe, expect, it, vi } from "vitest";
import {
  DraftController,
  copyDraftText,
  signOutCount,
  createIdempotencyKey,
  draftStorageKey,
  listDrafts,
  eraseOwnerDrafts,
  type DraftStorage,
} from "../src/lib/drafts";
import { ApiError } from "../src/lib/errors";
import type { Note } from "../src/lib/types";
const key = "00000000-0000-4000-8000-000000000001";
function memory(): DraftStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}
const note = (body: string, version = 1) =>
  ({ id: "note-id", body, version }) as Note;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
describe("durable saves", () => {
  it("starts a fresh draft on submit so typing during the create becomes the next capture", async () => {
    const pending = deferred<Note>();
    const store = memory();
    const create = vi
      .fn()
      .mockImplementationOnce(() => pending.promise)
      .mockImplementation(async (body: string) => note(body));
    const update = vi.fn();
    const shown: [string, boolean][] = [];
    const draft = new DraftController(
      store,
      "draft",
      { create, update },
      undefined,
      () => key,
      undefined,
      (capture, queued) => shown.push([capture.body, queued]),
    );
    draft.setBody("sent");
    const save = draft.save();
    expect(draft.getSnapshot().body).toBe("");
    expect(shown).toEqual([["sent", true]]);
    draft.setBody("newer");
    expect(JSON.parse(store.getItem("draft")!)).toMatchObject({
      body: "newer",
      outbox: [{ body: "sent", key }],
    });
    pending.resolve(note("sent"));
    await save;
    expect(draft.getSnapshot()).toMatchObject({
      body: "newer",
      dirty: true,
      submitted: false,
    });
    expect(JSON.parse(store.getItem("draft")!).outbox).toEqual([]);
    expect(draft.canSaveAutomatically()).toBe(false);
    await draft.save();
    expect(create.mock.calls).toEqual([
      ["sent", key],
      ["newer", key],
    ]);
    expect(update).not.toHaveBeenCalled();
    expect(draft.getSnapshot().body).toBe("");
    expect(store.getItem("draft")).toBeNull();
  });
  it("queues captures saved while offline and sends them in order once reachable", async () => {
    const store = memory();
    let online = false;
    const create = vi.fn(async (body: string) => {
      if (!online) throw new ApiError(0, "unreachable");
      return note(body);
    });
    let n = 0;
    const draft = new DraftController(
      store,
      "draft",
      { create, update: vi.fn() },
      undefined,
      () => `00000000-0000-4000-8000-00000000000${++n}`,
    );
    draft.setBody("first");
    await draft.save();
    draft.setBody("second");
    await draft.save();
    expect(draft.getSnapshot()).toMatchObject({ body: "", state: "error" });
    online = true;
    await draft.saveAutomatically();
    await vi.waitFor(() => expect(store.getItem("draft")).toBeNull());
    expect(create.mock.calls.slice(-2).map((call) => call[0])).toEqual([
      "first",
      "second",
    ]);
  });
  it("retries an uncertain create with the exact original key and payload across reload", async () => {
    const store = memory();
    const create = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "unreachable"))
      .mockResolvedValue(note("first"));
    const transport = { create, update: vi.fn() };
    const original = new DraftController(
      store,
      "draft",
      transport,
      undefined,
      () => key,
    );
    original.setBody("first");
    await original.save();
    original.setBody("newer");
    const recovered = new DraftController(
      store,
      "draft",
      transport,
      undefined,
      () => crypto.randomUUID(),
    );
    await recovered.saveAutomatically();
    expect(create.mock.calls).toEqual([
      ["first", key],
      ["first", key],
    ]);
    expect(recovered.getSnapshot().body).toBe("newer");
    expect(recovered.getSnapshot().dirty).toBe(true);
  });
  it("restores decision fields with the typed draft and retries the same submitted decision after reload", async () => {
    const store = memory();
    const create = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "unreachable"))
      .mockResolvedValue(note("chosen"));
    const restore = () =>
      new DraftController(
        store,
        "draft",
        { create, update: vi.fn() },
        undefined,
        () => key,
      );
    const draft = restore();
    const fields = { rationale: "Fits #architecture", review_on: "2030-05-01" };
    draft.setBody("chosen");
    draft.setDecision(fields);
    const reopened = restore();
    reopened.setDecision(undefined);
    const paused = restore();
    expect(paused.getSnapshot().decision).toBeUndefined();
    paused.setDecision({});
    expect(paused.getSnapshot().decision).toEqual(fields);
    reopened.setDecision({});
    expect(reopened.getSnapshot()).toMatchObject({
      body: "chosen",
      decision: fields,
    });
    await reopened.save();
    expect(reopened.getSnapshot().decision).toBeUndefined();
    reopened.setBody("next");
    const recovered = restore();
    await recovered.saveAutomatically();
    expect(create.mock.calls).toEqual([
      ["chosen", key, fields],
      ["chosen", key, fields],
    ]);
    expect(recovered.getSnapshot().body).toBe("next");
    recovered.setDecision({});
    recovered.setDecision(undefined);
    await recovered.save();
    expect(create).toHaveBeenLastCalledWith("next", key);
  });
  it("recovers a refused decision independently from the next draft typed while saving", async () => {
    const pending = deferred<Note>();
    const create = vi
      .fn()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValue(note("plain"));
    const store = memory();
    const restore = () =>
      new DraftController(
        store,
        "draft",
        { create, update: vi.fn() },
        undefined,
        () => key,
      );
    const draft = restore();
    draft.setBody("first");
    draft.setDecision({ rationale: "reason" });
    const saving = draft.save();
    draft.setBody("second");
    pending.reject(new ApiError(403, "forbidden"));
    await saving;
    const recovered = restore();
    expect(recovered.getSnapshot()).toMatchObject({
      body: "first",
      decision: { rationale: "reason" },
      hasNextDraft: true,
    });
    recovered.switchDraft();
    expect(recovered.getSnapshot().body).toBe("second");
    expect(recovered.getSnapshot().decision).toBeUndefined();
    await recovered.save();
    expect(create).toHaveBeenLastCalledWith("second", key);
    expect(recovered.getSnapshot()).toMatchObject({
      body: "first",
      decision: { rationale: "reason" },
      hasNextDraft: false,
    });
  });
  it("preserves conflict copies and newer local text without another automatic mutation", async () => {
    const conflict = "00000000-0000-4000-8000-000000000002";
    const store = memory();
    const update = vi
      .fn()
      .mockRejectedValue(new ApiError(409, "version_conflict", conflict));
    const draft = new DraftController(
      store,
      "draft",
      { create: vi.fn(), update },
      note("base"),
    );
    draft.setBody("incoming");
    await draft.save();
    draft.setBody("later");
    await draft.save();
    expect(update).toHaveBeenCalledTimes(1);
    expect(draft.getSnapshot().conflict).toBe(conflict);
    expect(JSON.parse(store.getItem("draft")!).body).toBe("later");
  });
  it("does not remove a draft on validation, auth or transport errors", async () => {
    for (const status of [0, 401, 422]) {
      const store = memory();
      const draft = new DraftController(
        store,
        "draft",
        {
          create: vi
            .fn()
            .mockRejectedValue(new ApiError(status, "validation_failed")),
          update: vi.fn(),
        },
        undefined,
        () => key,
      );
      draft.setBody("keep");
      await draft.save();
      expect(store.getItem("draft")).not.toBeNull();
      expect(draft.getSnapshot().dirty).toBe(true);
    }
  });
  it("does not recreate cleared private drafts after deactivation and a delayed ACK", async () => {
    const pending = deferred<Note>();
    const store = memory();
    const draft = new DraftController(
      store,
      "draft",
      { create: () => pending.promise, update: vi.fn() },
      undefined,
      () => key,
    );
    draft.setBody("secret");
    const save = draft.save();
    draft.deactivate();
    store.removeItem("draft");
    pending.resolve(note("secret"));
    await save;
    expect(store.getItem("draft")).toBeNull();
  });
  it("keeps merged server text and newer keystrokes for review", async () => {
    const pending = deferred<Note>();
    const draft = new DraftController(
      memory(),
      "draft",
      { create: vi.fn(), update: () => pending.promise },
      note("base"),
    );
    draft.setBody("edit");
    const save = draft.save();
    draft.setBody("edit plus new typing");
    pending.resolve(note("server merge plus edit", 2));
    await save;
    expect(draft.getSnapshot().body).toBe("edit plus new typing");
    expect(draft.getSnapshot().state).toBe("conflict");
  });
  it("separates account namespaces and clears only the signed out owner", () => {
    localStorage.clear();
    const a = draftStorageKey("a", "compose");
    const b = draftStorageKey("b", "compose");
    localStorage.setItem(a, "private a");
    localStorage.setItem(b, "private b");
    eraseOwnerDrafts(localStorage, "a");
    expect(localStorage.getItem(a)).toBeNull();
    expect(localStorage.getItem(b)).toBe("private b");
  });
  it("updates clean editors on server refresh but preserves dirty edits and base version", async () => {
    const update = vi.fn(async () => note("local", 3));
    const draft = new DraftController(
      memory(),
      "draft",
      { create: vi.fn(), update },
      note("base"),
    );
    draft.syncNote(note("remote", 2));
    expect(draft.getSnapshot().body).toBe("remote");
    draft.setBody("local");
    draft.syncNote(note("new remote", 3));
    await draft.save();
    expect(update).toHaveBeenCalledWith(
      "note-id",
      "local",
      2,
      expect.any(String),
    );
  });
  it("survives unavailable storage and exposes the durability failure", () => {
    const draft = new DraftController(
      {
        getItem: () => null,
        setItem: () => {
          throw new Error("quota");
        },
        removeItem: () => {},
      },
      "draft",
      { create: vi.fn(), update: vi.fn() },
    );
    draft.setBody("kept in memory");
    expect(draft.getSnapshot().storageFailed).toBe(true);
    expect(draft.getSnapshot().body).toBe("kept in memory");
  });
});

it("creates RFC4122 UUIDv4 keys without requiring secure-context randomUUID", () => {
  const keys = new Set(Array.from({ length: 100 }, createIdempotencyKey));
  expect(keys.size).toBe(100);
  for (const key of keys)
    expect(key).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
});

it("keeps legacy queued submission intent through newer ACKs and reloads until the exact revision is acknowledged", async () => {
  const store = memory();
  store.setItem(
    "draft",
    JSON.stringify({
      body: "newer",
      revision: 2,
      pending: { body: "submitted", revision: 1, key },
    }),
  );
  const create = vi.fn(async () => note("submitted"));
  const update = vi.fn(async (_id, body) => note(body, 2));
  const transport = { create, update };
  const restored = new DraftController(store, "draft", transport);
  expect(restored.canSaveAutomatically()).toBe(true);
  await restored.saveAutomatically();
  expect(create).toHaveBeenCalledWith("submitted", key);
  expect(restored.getSnapshot().body).toBe("newer");
  expect(restored.getSnapshot().submitted).toBe(true);
  expect(JSON.parse(store.getItem("draft")!).submitted).toBe(true);
  const newer = new DraftController(store, "draft", transport);
  await newer.saveAutomatically();
  expect(update).toHaveBeenCalledWith(
    "note-id",
    "newer",
    1,
    expect.any(String),
  );
  expect(newer.getSnapshot().submitted).toBe(false);
  expect(store.getItem("draft")).toBeNull();
  newer.setBody("next untouched capture");
  await newer.saveAutomatically();
  expect(newer.canSaveAutomatically()).toBe(false);
  expect(create).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledTimes(1);
});

it("returns a refused capture to the composer and sends it again only when saved explicitly", async () => {
  for (const status of [401, 403, 422]) {
    const store = memory();
    const create = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(status, "validation_failed"))
      .mockImplementation(async (body) => note(body));
    const shown: [string, boolean][] = [];
    const transport = { create, update: vi.fn() };
    const first = new DraftController(
      store,
      "draft",
      transport,
      undefined,
      () => key,
      undefined,
      (capture, queued) => shown.push([capture.body, queued]),
    );
    first.setBody("submitted");
    await first.save();
    expect(shown).toEqual([
      ["submitted", true],
      ["submitted", false],
    ]);
    const restored = new DraftController(store, "draft", transport);
    expect(restored.getSnapshot()).toMatchObject({
      body: "submitted",
      submitted: false,
    });
    await restored.saveAutomatically();
    restored.setBody("corrected");
    await restored.saveAutomatically();
    expect(create).toHaveBeenCalledTimes(1);
    await restored.save();
    expect(create).toHaveBeenCalledTimes(2);
    expect(restored.getSnapshot().submitted).toBe(false);
    expect(store.getItem("draft")).toBeNull();
  }
});

it("recovers submission intent from legacy captures whose create ACK left newer unsaved typing", async () => {
  const store = memory();
  store.setItem(
    "draft",
    JSON.stringify({
      body: "newer typing",
      revision: 2,
      noteId: "created",
      version: 1,
    }),
  );
  const create = vi.fn();
  const update = vi.fn(
    async (id, body, version) => ({ id, body, version: version + 1 }) as Note,
  );
  const restored = new DraftController(store, "draft", { create, update });
  await restored.saveAutomatically();
  expect(update).toHaveBeenCalledWith(
    "created",
    "newer typing",
    1,
    expect.any(String),
  );
  expect(create).not.toHaveBeenCalled();
  expect(restored.getSnapshot().submitted).toBe(false);
  expect(store.getItem("draft")).toBeNull();
});

describe("leaving a note before its save is acknowledged", () => {
  it("clears the stored draft once the server holds exactly that text, so reopening shows no unsaved changes", async () => {
    const pending = deferred<Note>();
    const store = memory();
    const update = vi.fn(() => pending.promise);
    const transport = { create: vi.fn(), update };
    const editing = new DraftController(
      store,
      "draft",
      transport,
      note("base"),
    );
    editing.setBody("quick edit");
    // Leaving within the autosave delay: persist, start the save, deactivate.
    editing.persist();
    const save = editing.saveAutomatically();
    editing.deactivate();
    pending.resolve(note("quick edit", 2));
    await save;
    expect(store.getItem("draft")).toBeNull();
    const reopened = new DraftController(
      store,
      "draft",
      transport,
      note("quick edit", 2),
    );
    expect(reopened.getSnapshot()).toMatchObject({
      dirty: false,
      state: "saved",
    });
    await reopened.saveAutomatically();
    expect(update).toHaveBeenCalledTimes(1);
  });
  it("keeps newer typing from another view but bases it on the acknowledged version", async () => {
    const pending = deferred<Note>();
    const store = memory();
    const update = vi.fn(() => pending.promise);
    const editing = new DraftController(
      store,
      "draft",
      { create: vi.fn(), update },
      note("base"),
    );
    editing.setBody("sent");
    const save = editing.save();
    editing.setBody("sent plus more");
    editing.deactivate();
    pending.resolve(note("sent", 2));
    await save;
    expect(JSON.parse(store.getItem("draft")!)).toMatchObject({
      body: "sent plus more",
      version: 2,
    });
    expect(JSON.parse(store.getItem("draft")!).pending).toBeUndefined();
  });
  it("adopts the server copy when a reopened draft already matches it", () => {
    const store = memory();
    store.setItem(
      "draft",
      JSON.stringify({
        body: "same text",
        revision: 3,
        noteId: "note-id",
        version: 1,
        pending: { body: "same text", revision: 3, key, version: 1 },
      }),
    );
    const reopened = new DraftController(
      store,
      "draft",
      { create: vi.fn(), update: vi.fn() },
      note("same text", 1),
    );
    expect(reopened.getSnapshot().dirty).toBe(true);
    reopened.syncNote(note("same text", 2));
    expect(reopened.getSnapshot()).toMatchObject({
      dirty: false,
      state: "saved",
    });
    expect(store.getItem("draft")).toBeNull();
  });
  it("forgets the local copy when the owner keeps the saved version of a conflict", async () => {
    const store = memory();
    const draft = new DraftController(
      store,
      "draft",
      {
        create: vi.fn(),
        update: vi
          .fn()
          .mockRejectedValue(
            new ApiError(409, "version_conflict", "conflict-copy"),
          ),
      },
      note("base"),
    );
    draft.setBody("mine");
    await draft.save();
    expect(draft.getSnapshot().conflict).toBe("conflict-copy");
    expect(draft.discard(note("theirs", 3))).toBe(true);
    expect(draft.getSnapshot()).toMatchObject({
      body: "theirs",
      dirty: false,
      conflict: null,
    });
    expect(store.getItem("draft")).toBeNull();
  });
});

describe("independent tab recovery", () => {
  it.each([true, false])(
    "keeps a still-open writer's unsent version when a recovered copy diverges (composer %s)",
    (composer) => {
      localStorage.clear();
      const own = draftStorageKey("owner", "tab");
      const foreign = own.replace(/:[^:]+$/, ":" + createIdempotencyKey());
      const source = {
        body: "prior text",
        revision: 1,
        ...(composer ? {} : { noteId: "note-id", version: 1 }),
      };
      localStorage.setItem(foreign, JSON.stringify(source));
      const controller = new DraftController(
        localStorage,
        own,
        { create: vi.fn(), update: vi.fn() },
        composer ? undefined : note("base"),
      );
      expect(controller.getSnapshot().body).toBe("prior text");
      controller.setBody("alternate text");
      expect(
        listDrafts(localStorage, "owner")
          .map((row) => row.draft.body)
          .sort(),
      ).toEqual(["alternate text", "prior text"]);
      localStorage.clear();
    },
  );
  it.each([true, false])(
    "retains another tab's keystrokes after acknowledgement (composer %s)",
    async (composer) => {
      localStorage.clear();
      const key = draftStorageKey("owner", "tab");
      const flight = deferred<Note>();
      const transport = {
        create: () => flight.promise,
        update: () => flight.promise,
      };
      const open = () =>
        new DraftController(
          localStorage,
          key,
          transport,
          composer ? undefined : note("base"),
        );
      const a = open(),
        b = open();
      a.setBody("first");
      const saving = a.save();
      b.setBody("independent second text");
      flight.resolve(note("first", 2));
      await saving;
      expect(open().getSnapshot().body).toBe("independent second text");
      localStorage.clear();
    },
  );
  it("keeps queued private and ordinary creates separate on reload", async () => {
    localStorage.clear();
    const key = draftStorageKey("owner", "composer");
    const first = deferred<Note>(),
      second = deferred<Note>();
    const create = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue(note("private"));
    const open = () =>
      new DraftController(localStorage, key, { create, update: vi.fn() });
    const a = open(),
      b = open();
    a.setBody("ordinary");
    const one = a.save();
    b.setPrivate(true);
    b.setBody("private");
    const two = b.save();
    first.resolve(note("ordinary"));
    await one;
    second.reject(new ApiError(0, "unreachable"));
    await two;
    const next = open();
    expect(next.waiting()).toMatchObject([{ body: "private", private: true }]);
    await next.saveAutomatically();
    expect(create.mock.calls[2]).toEqual(create.mock.calls[1]);
    expect(create.mock.calls[2][3]).toBe(true);
    expect(next.getSnapshot().privateNote).toBeFalsy();
    localStorage.clear();
  });
  it("replays the same operation on a lost PATCH response", async () => {
    const store = memory();
    const update = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "unreachable"))
      .mockResolvedValue(note("mine", 2));
    const open = () =>
      new DraftController(
        store,
        "draft",
        { create: vi.fn(), update },
        note("old"),
      );
    const draft = open();
    draft.setBody("mine");
    await draft.save();
    await open().saveAutomatically();
    expect(update.mock.calls[0][3]).toMatch(/^[a-f0-9-]{36}$/);
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0]);
  });
});

describe("draft recovery", () => {
  it("counts all affected spaces without listing another space's text", () => {
    const a = JSON.stringify(["user", "a", "session"]);
    const b = JSON.stringify(["user", "b", "session"]);
    const c = JSON.stringify(["different", "c", "session"]);
    const storage = new Map<string, string>();
    for (const owner of [a, c])
      storage.set(
        draftStorageKey(owner, "composer"),
        JSON.stringify({ body: "private", revision: 1 }),
      );
    const store = {
      key: (i: number) => [...storage.keys()][i],
      length: storage.size,
      getItem: (k: string) => storage.get(k) ?? null,
    } as Storage;
    expect(listDrafts(store, b)).toEqual([]);
    expect(signOutCount(store, b)).toBe(1);
  });
  it("replays later captures independently after a refusal", async () => {
    const first = deferred<Note>();
    const create = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementation(async (body: string) => note(body));
    const controller = new DraftController(memory(), "draft", {
      create,
      update: vi.fn(),
    });
    controller.setBody("A");
    const sending = controller.save();
    controller.setBody("B");
    void controller.save();
    first.reject(new ApiError(422, "validation_failed"));
    await sending;
    await controller.saveAutomatically();
    expect(create.mock.calls.map((call) => call[0])).toEqual(["A", "B"]);
    expect(controller.waiting()).toEqual([]);
    expect(controller.getSnapshot().body).toBe("A");
  });
  it("ignores an older response after a newer version is saved", () => {
    const controller = new DraftController(
      memory(),
      "draft",
      { create: vi.fn(), update: vi.fn() },
      note("new", 2),
    );
    controller.syncNote(note("old", 1));
    expect(controller.getSnapshot().body).toBe("new");
  });
  it("copies one pending body plus all decision fields", () => {
    expect(
      copyDraftText({
        body: "edit",
        revision: 1,
        pending: { body: "edit", revision: 1, key },
      }),
    ).toBe("edit");
    expect(
      copyDraftText({
        body: "",
        revision: 1,
        decision: { rationale: "why", review_on: "2027-01-02" },
      }),
    ).toBe("why\n2027-01-02");
  });
});

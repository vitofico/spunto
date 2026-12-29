import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { InfiniteData } from "@tanstack/react-query";
import { api } from "./api";
import {
  DraftController,
  draftSlots,
  draftStorageKey,
  listDrafts,
  type DraftStorage,
  type PendingSave,
} from "./drafts";
import {
  currentOwner,
  currentSession,
  useWorkspaceRole,
  invalidateContentSoon,
  queryClient,
  subscribeOwner,
  useOwner,
} from "./query";
import { labelKey, labelTokens, toggleCheckbox } from "./text";
import type { Note, NoteFilters, NotePage } from "./types";
const unavailableStorage: DraftStorage = {
  getItem: () => null,
  setItem: () => {
    throw new Error("storage unavailable");
  },
  removeItem: () => {
    throw new Error("storage unavailable");
  },
};
/** Shows a capture at the top of every loaded timeline it belongs to until the server answers. */
function showCapture(capture: PendingSave, queued: boolean) {
  const id = "queued:" + capture.key;
  const tokens = labelTokens(capture.body);
  const now = new Date().toISOString();
  const note = {
    id,
    body: capture.body,
    title: capture.body
      .trim()
      .split("\n")[0]!
      .replace(/^#+\s*/, ""),
    html: null,
    created_at: now,
    updated_at: now,
    version: 0,
    labels: tokens.map((token) => token.path),
    pinned: false,
    archived: false,
    trashed: false,
    private: capture.private === true,
    machine: false,
    origin: "owner",
    source: { kind: "web" },
    conflict_of: null,
    open_tasks: 0,
    change_seq: 0,
    updated_via_agent: false,
    suggestions: [],
    annotations: [],
  } as unknown as Note;
  for (const [key, data] of queryClient.getQueriesData<InfiniteData<NotePage>>({
    queryKey: ["notes"],
  })) {
    const filters = (key[1] ?? {}) as NoteFilters;
    // Decision panels also invalidate under "notes" but have no timeline pages.
    const first = data?.pages?.[0];
    const label = filters.label && labelKey(filters.label);
    if (
      !first ||
      (filters.view ?? "timeline") !== "timeline" ||
      (label &&
        !tokens.some(
          (token) => token.key === label || token.key.startsWith(label + "/"),
        ))
    )
      continue;
    // Already as wanted: no write, so re-showing after every refetch cannot loop.
    if (first.notes.some((item) => item.id === id) === queued) continue;
    const rest = first.notes.filter((item) => item.id !== id);
    queryClient.setQueryData<InfiniteData<NotePage>>(key, {
      ...data,
      pages: [
        { ...first, notes: queued ? [note, ...rest] : rest },
        ...data.pages.slice(1),
      ],
    });
  }
}
function storage(): DraftStorage {
  try {
    return localStorage;
  } catch {
    return unavailableStorage;
  }
}
const captures = new Map<string, DraftController>();
const outboxEpochs = new Map<string, number>();
function captureController(owner: string, storedKey: string) {
  let controller = captures.get(storedKey);
  if (!controller) {
    controller = new DraftController(
      storage(),
      storedKey,
      { create: api.createNote, update: api.updateNote },
      undefined,
      undefined,
      () => {
        if (currentOwner() === owner) invalidateContentSoon();
      },
      showCapture,
      (oldKey, nextKey, current) => {
        if (captures.get(oldKey) === current) captures.delete(oldKey);
        captures.set(nextKey, current);
      },
    );
    captures.set(storedKey, controller);
  }
  return controller;
}
export function discardLocalDraft(key: string) {
  captures.get(key)?.deactivate();
  captures.delete(key);
  localStorage.removeItem(key);
  window.dispatchEvent(new Event("spunto:drafts"));
}
/** Explicitly submitted captures have one sender even when their composer is closed. */
export function useCaptureOutbox() {
  const owner = useOwner();
  const role = useWorkspaceRole();
  useEffect(() => {
    if (!owner || role === "viewer") return;
    const epoch = (outboxEpochs.get(owner) ?? 0) + 1;
    outboxEpochs.set(owner, epoch);
    const replay = () => {
      if (
        currentOwner() !== owner ||
        currentSession()?.workspace_role === "viewer"
      )
        return;
      try {
        for (const item of listDrafts(localStorage, owner)) {
          if (
            item.origin !== "composer" &&
            !item.origin.startsWith("composer:")
          )
            continue;
          const controller = captureController(owner, item.key);
          controller.activate();
          for (const capture of controller.waiting())
            showCapture(capture, true);
          void controller.saveAutomatically();
        }
      } catch {
        /* The editor reports unavailable device storage. */
      }
    };
    const stop = subscribeOwner(() => {
      if (
        currentOwner() !== owner ||
        currentSession()?.workspace_role === "viewer"
      )
        for (const controller of captures.values()) controller.deactivate();
    });
    const timer = setInterval(replay, 15_000);
    window.addEventListener("online", replay);
    replay();
    return () => {
      clearInterval(timer);
      stop();
      window.removeEventListener("online", replay);
      for (const [key, controller] of captures) {
        if (key.startsWith(draftStorageKey(owner, ""))) controller.deactivate();
      }
      queueMicrotask(() => {
        if (outboxEpochs.get(owner) !== epoch) return;
        for (const key of captures.keys())
          if (key.startsWith(draftStorageKey(owner, ""))) captures.delete(key);
      });
    };
  }, [owner, role]);
}
export function useDraftEditor({
  note,
  draftKey,
  onSaved,
  update = api.updateNote,
  enabled = true,
}: {
  note?: Note;
  draftKey: string;
  onSaved?: (note: Note) => void;
  update?: (
    id: string,
    body: string,
    version: number,
    key?: string,
  ) => Promise<Note>;
  enabled?: boolean;
}) {
  // Automatic saves require either an existing note or a durable explicit submission.
  const scope = useOwner();
  const role = useWorkspaceRole();
  const owner =
    enabled && (update !== api.updateNote || role !== "viewer") ? scope : null;
  const callback = useRef(onSaved);
  callback.current = onSaved;
  const root = draftStorageKey(owner ?? "locked", draftKey);
  const [picked, pick] = useState<{ root: string; slot: string }>();
  const slots = useMemo(() => {
    try {
      return owner ? draftSlots(localStorage, root) : [];
    } catch {
      return [];
    }
  }, [root, owner, picked]);
  // Drafts links carry only a writer suffix. Never accept a key from outside this owner and editor.
  const selected =
    picked?.root === root
      ? picked.slot
      : slots.find((key) => key.split(":").at(-1) === history.state?.draftSlot);
  const slot =
    selected && slots.includes(selected)
      ? selected
      : slots.includes(root)
        ? root
        : (slots[0] ?? root);
  const reviewFirst = !!note && slots.length > 1;
  const controller = useMemo(
    () =>
      !note &&
      owner &&
      (draftKey === "composer" || draftKey.startsWith("composer:"))
        ? captureController(owner, slot)
        : new DraftController(
            storage(),
            slot,
            { create: api.createNote, update },
            note,
            undefined,
            (saved) => {
              invalidateContentSoon();
              callback.current?.(saved);
            },
            showCapture,
          ),
    [owner, slot, note?.id, update],
  );
  useEffect(() => {
    if (note) controller.syncNote(note);
  }, [controller, note?.version, note?.body]);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => {
    if (!owner) {
      controller.deactivate();
      return;
    }
    controller.activate();
    const unsubscribe = subscribeOwner(() => {
      if (
        currentOwner() !== owner ||
        (update === api.updateNote &&
          currentSession()?.workspace_role === "viewer")
      )
        controller.deactivate();
    });
    const interval = setInterval(() => {
      if (!reviewFirst) void controller.saveAutomatically();
    }, 60000);
    const leave = () => {
      controller.persist();
      if (!reviewFirst) void controller.saveAutomatically();
    };
    // ⌘S saves an open note in place; the composer only saves from its own field.
    const keyboard = (event: KeyboardEvent) => {
      if (
        note &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        void controller.save();
      }
    };
    const online = () => {
      if (!reviewFirst) void controller.saveAutomatically();
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") leave();
    };
    // Captures waiting to sync stay on the timeline across reloads and refetches until each is saved.
    const reshow = () => {
      for (const capture of controller.waiting()) showCapture(capture, true);
    };
    const refetched = note
      ? undefined
      : queryClient.getQueryCache().subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === "success" &&
            event.query.queryKey[0] === "notes"
          )
            reshow();
        });
    if (!note) reshow();
    window.addEventListener("pagehide", leave);
    window.addEventListener("keydown", keyboard);
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      leave();
      if (
        note ||
        !(draftKey === "composer" || draftKey.startsWith("composer:"))
      )
        controller.deactivate();
      unsubscribe();
      refetched?.();
      clearInterval(interval);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [controller, owner, reviewFirst]);
  useEffect(() => {
    if (
      !owner ||
      reviewFirst ||
      !controller.canSaveAutomatically() ||
      snapshot.state === "saving"
    )
      return;
    const timeout = setTimeout(
      () => {
        void controller.saveAutomatically();
      },
      snapshot.error ? 15000 : 5000,
    );
    return () => clearTimeout(timeout);
  }, [
    controller,
    owner,
    reviewFirst,
    snapshot.body,
    snapshot.state,
    snapshot.dirty,
    snapshot.conflict,
    snapshot.error,
    snapshot.submitted,
    snapshot.retryBlocked,
  ]);
  return {
    ...snapshot,
    setBody: controller.setBody,
    setPrivate: controller.setPrivate,
    alternate:
      slots.length > 1
        ? () => {
            if (controller.getSnapshot().state === "saving") return;
            controller.deactivate();
            pick({
              root,
              slot: slots[(slots.indexOf(slot) + 1) % slots.length],
            });
          }
        : undefined,
    setDecision: controller.setDecision,
    switchDraft: controller.switchDraft,
    save: controller.save,
    resumeReviewed: controller.resumeReviewed,
    discard: controller.discard,
    uploadAttachment: api.uploadAttachment,
    toggleCheckbox: (index: number) =>
      controller.setBody(toggleCheckbox(controller.getSnapshot().body, index)),
  };
}

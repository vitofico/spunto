import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import { currentOwner, queryClient, useAuth } from "../src/lib/query";
import { useDraftEditor } from "../src/lib/editor";
import { draftStorageKey, eraseOwnerDrafts } from "../src/lib/drafts";
import type { Note } from "../src/lib/types";

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

it("erases cross-tab drafts after stopping editors and ignores delayed save ACKs while retaining other owners", async () => {
  localStorage.clear();
  queryClient.clear();
  vi.spyOn(api, "meta").mockResolvedValue({ setup_pending: false } as Awaited<
    ReturnType<typeof api.meta>
  >);
  vi.spyOn(api, "session").mockResolvedValue({ owner_id: "cross-tab-owner" });
  let acknowledge!: (note: Note) => void;
  const create = vi.spyOn(api, "createNote").mockImplementation(
    () =>
      new Promise<Note>((resolve) => {
        acknowledge = resolve;
      }),
  );
  queryClient.setQueryData(["meta"], { setup_pending: false });
  queryClient.setQueryData(["session"], { owner_id: "cross-tab-owner" });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }
  const { result } = renderHook(
    () => {
      const auth = useAuth();
      const editor = useDraftEditor({ draftKey: "in-flight" });
      return { auth, editor };
    },
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(result.current.auth.status).toBe("authenticated"));
  act(() => result.current.editor.setBody("submitted private draft"));
  let save!: Promise<Note | undefined>;
  act(() => {
    save = result.current.editor.save();
  });
  act(() => result.current.editor.setBody("newer private typing"));
  const key = draftStorageKey("cross-tab-owner", "in-flight");
  const other = draftStorageKey("other-owner", "capture");
  localStorage.setItem(other, "another owner's retained draft");
  expect(localStorage.getItem(key)).toContain("newer private typing");
  // The signing-out tab erased drafts before this frozen tab received the event.
  eraseOwnerDrafts(localStorage, "cross-tab-owner");
  localStorage.setItem("spunto:signed-out", "1");
  await act(async () => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: "spunto:signed-out", newValue: "1" }),
    );
  });
  expect(localStorage.getItem(key)).toBeNull();
  await act(async () => {
    acknowledge({
      id: "accepted",
      body: "submitted private draft",
      version: 1,
    } as Note);
    await save;
  });
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem(other)).toBe("another owner's retained draft");
  expect(result.current.auth.status).toBe("anonymous");
  expect(create).toHaveBeenCalledTimes(1);
});

it.each(["event", "return"] as const)(
  "resumes after another tab signed in again, learning it from the %s",
  async (source) => {
    vi.spyOn(api, "meta").mockResolvedValue({ setup_pending: false } as Awaited<
      ReturnType<typeof api.meta>
    >);
    const session = vi
      .spyOn(api, "session")
      .mockResolvedValue({ owner_id: "returning-owner" });
    const { result } = renderHook(useAuth, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    const marker = async (newValue: string | null) => {
      if (newValue) localStorage.setItem("spunto:signed-out", newValue);
      else localStorage.removeItem("spunto:signed-out");
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent("storage", { key: "spunto:signed-out", newValue }),
        );
      });
    };
    await marker(null);
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    await marker("1");
    expect(result.current.status).toBe("anonymous");
    // Leaving for single sign-on removes the marker before there is a session.
    session.mockRejectedValue(new ApiError(401, "unauthenticated"));
    await marker(null);
    expect(result.current.status).toBe("anonymous");
    expect(result.current.error).toBeNull();
    session.mockResolvedValue({ owner_id: "returning-owner" });
    if (source === "event") await marker(null);
    else
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    await waitFor(() => expect(result.current.status).toBe("authenticated"));
    expect(currentOwner()).toBe("returning-owner");
    expect(localStorage.getItem("spunto:signed-out")).toBeNull();
  },
);

it("lets a sign-in finish when its tab is looked at again meanwhile", async () => {
  let signedIn = false;
  let finish!: () => void;
  const login = new Promise<Response>((resolve) => {
    finish = () => {
      signedIn = true;
      resolve(new Response(null, { status: 204 }));
    };
  });
  vi.spyOn(api, "meta").mockResolvedValue({ setup_pending: false } as Awaited<
    ReturnType<typeof api.meta>
  >);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (String(input).endsWith("/login")) return login;
    return signedIn
      ? Response.json({ owner_id: "returning-owner" })
      : Response.json({ code: "unauthenticated" }, { status: 401 });
  });
  const { result } = renderHook(useAuth, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  await act(async () => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: "spunto:signed-out", newValue: "1" }),
    );
  });
  await act(async () => {
    const attempt = result.current.login("synthetic passphrase");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    document.dispatchEvent(new Event("visibilitychange"));
    // Time for a session check to be refused.
    await new Promise((settle) => setTimeout(settle, 20));
    finish();
    await attempt;
  });
  await waitFor(() => expect(result.current.status).toBe("authenticated"));
});

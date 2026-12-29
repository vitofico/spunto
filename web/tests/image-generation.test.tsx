import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Editor } from "../src/components/core/Editor";
import { ImageSettings, imageMarkdown } from "../src/features/ImageGeneration";
import { api } from "../src/lib/api";
import { ApiError } from "../src/lib/errors";
import { invalidateRequests } from "../src/lib/identity";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
const actor = vi.hoisted(() => ({ role: "owner", id: "person" }));
vi.mock("../src/lib/query", async (original) => ({
  ...(await original<typeof import("../src/lib/query")>()),
  useOwner: () => actor.id,
  useWorkspaceRole: () => actor.role,
}));
const local = {
  profile: "home",
  model: "paper",
  revision: "one",
  destination: "studio.local",
  leaves_network: false,
};
const remote = {
  profile: "cloud",
  model: "ocean",
  revision: "two",
  destination: "art.example",
  leaves_network: true,
};
const catalog = {
  models: [local, remote],
  default: { profile: "cloud", model: "ocean" },
  can_manage: true,
};
const endpoint = "/api/v1/ai/images";
const initial = "Keep my secret note";
const upload = vi.fn(async (_file: File, _signal?: AbortSignal) => ({
  snippet: "![generated.png](/a/id)",
}));
const release = vi.fn();
const create = vi.fn(() => "blob:local-image");
const save = vi.fn();
let client: QueryClient;
function wrap(children: ReactNode) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
function Composer({
  privateCapture = false,
  disabled = false,
}: {
  privateCapture?: boolean;
  disabled?: boolean;
}) {
  const [body, setBody] = useState(initial);
  return (
    <Editor
      body={body}
      setBody={setBody}
      onSave={save}
      upload={upload}
      privateCapture={privateCapture}
      saveDisabled={disabled}
      writingScope={{ key: "capture" }}
    />
  );
}
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });
const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "New note" });
const input = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Image description",
  });
const request = vi.fn(async (path: string, options: RequestInit = {}) => {
  if (path !== endpoint) throw new Error("Unexpected URL");
  if (options.method === "POST")
    return new Response(new Uint8Array([88]), {
      headers: { "Content-Type": "image/png" },
    });
  if (options.method === "PUT")
    return Response.json({ profile: "home", model: "paper" });
  return Response.json(catalog);
});
beforeEach(() => {
  actor.id = "person";
  actor.role = "owner";
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  vi.spyOn(api, "manifest").mockResolvedValue({ plugins: [] } as never);
  vi.spyOn(api, "labels").mockResolvedValue({ labels: [], total: 0 } as never);
  vi.stubGlobal("fetch", request);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = release;
    },
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function open() {
  fireEvent.click(button("Generate image"));
  return screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Image model",
  });
}
async function generate() {
  fireEvent.change(input(), { target: { value: "  a blue sailboat  " } });
  fireEvent.click(button("Create image"));
}
async function preview() {
  await open();
  await generate();
  fireEvent.load(
    await screen.findByRole("img", { name: "Generated image preview" }),
  );
}
it("sends a trimmed description with a per-request model only and attaches on explicit insert", async () => {
  actor.role = "editor";
  render(wrap(<Composer />));
  field().focus();
  field().setSelectionRange(1, 4, "backward");
  expect(request).not.toHaveBeenCalled();
  const select = await open();
  expect(select.value).toBe("1");
  expect(screen.getByText(/outside your network/)).toBeTruthy();
  expect(screen.getByText(/art.example/)).toBeTruthy();
  expect(button("Create image").disabled).toBe(true);
  fireEvent.change(select, { target: { value: "0" } });
  expect(screen.queryByText(/outside your network/)).toBeNull();
  expect(screen.getByText(/studio.local/)).toBeTruthy();
  await generate();
  const img = await screen.findByRole("img", {
    name: "Generated image preview",
  });
  expect(request.mock.calls.map((args) => args[1]?.method)).toEqual([
    "GET",
    "POST",
  ]);
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
    model: "paper",
    profile: "home",
    revision: "one",
    prompt: "a blue sailboat",
  });
  expect(request.mock.calls[1][1]?.cache).toBe("no-store");
  expect(field().value).toBe(initial);
  expect(upload).not.toHaveBeenCalled();
  expect(button("Insert image").disabled).toBe(true);
  fireEvent.load(img);
  fireEvent.change(screen.getByLabelText("Alt text"), {
    target: { value: "Sail [blue]" },
  });
  fireEvent.change(screen.getByLabelText("Caption"), {
    target: { value: "Morning" },
  });
  fireEvent.click(button("Insert image"));
  await waitFor(() =>
    expect(field().value).toBe(
      "Keep\n![Sail \\[blue\\]](/a/id)\n\nMorning\n my secret note",
    ),
  );
  expect([
    field().selectionStart,
    field().selectionEnd,
    field().selectionDirection,
  ]).toEqual([1, 4, "backward"]);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0][0]).toMatchObject({
    name: "generated.png",
    type: "image/png",
  });
  expect(release).toHaveBeenCalledWith("blob:local-image");
  expect(save).not.toHaveBeenCalled();
});
it("does not offer generation in private, conflicting or viewer contexts", () => {
  const view = render(wrap(<Composer privateCapture />));
  for (const item of [
    <Composer privateCapture />,
    <Composer disabled />,
    <Composer />,
  ]) {
    if (!item.props.privateCapture && !item.props.disabled)
      actor.role = "viewer";
    view.rerender(wrap(item));
    expect(screen.queryByRole("button", { name: "Generate image" })).toBeNull();
  }
  expect(request).not.toHaveBeenCalled();
});
it("discards previews and ignores a late upload after cancellation", async () => {
  const delayed = deferred<{ snippet: string }>();
  upload.mockReturnValueOnce(delayed.promise);
  render(wrap(<Composer />));
  await preview();
  fireEvent.click(button("Insert image"));
  const signal = upload.mock.calls[0][1]!;
  fireEvent.click(button("Discard image"));
  expect(signal.aborted).toBe(true);
  await act(async () => delayed.resolve({ snippet: "![file](/a/late)" }));
  expect(field().value).toBe(initial);
  expect(release).toHaveBeenCalledTimes(1);
});
it("cancels the in-flight provider request without publishing a preview", async () => {
  const delayed = deferred<Response>();
  render(wrap(<Composer />));
  await open();
  request.mockReturnValueOnce(delayed.promise);
  await generate();
  const signal = request.mock.calls[1][1]?.signal;
  fireEvent.click(button("Cancel"));
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    delayed.resolve(
      new Response("image", { headers: { "Content-Type": "image/png" } }),
    ),
  );
  expect(create).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  expect(field().value).toBe(initial);
});
it("keeps the preview when insertion fails and allows a deliberate retry", async () => {
  upload.mockRejectedValueOnce(new Error("unavailable"));
  render(wrap(<Composer />));
  await preview();
  fireEvent.click(button("Insert image"));
  await screen.findByRole("alert");
  expect(field().value).toBe(initial);
  expect(screen.getByRole("img")).toBeTruthy();
  fireEvent.click(button("Insert image"));
  await waitFor(() => expect(field().value).toContain("![](/a/id)"));
  expect(request).toHaveBeenCalledTimes(2);
});
it.each([
  [429, "ai_quota_exhausted", /allowance/],
  [502, "ai_image_invalid", /unreadable/],
  [422, "ai_image_rejected", /did not accept this description/],
  [503, "ai_image_unavailable", /image model is configured/],
  [503, "ai_image_timeout", /took too long/],
  [429, "rate_limited", /Wait a little/],
  [500, "request_failed", /could not complete/],
] as const)(
  "never automatically retries a %s response",
  async (status, code, text) => {
    render(wrap(<Composer />));
    await open();
    request.mockResolvedValueOnce(Response.json({ code }, { status }));
    await generate();
    expect((await screen.findByRole("alert")).textContent).toMatch(text);
    expect(input().value.trim()).toBe("a blue sailboat");
    expect(request).toHaveBeenCalledTimes(2);
    expect(upload).not.toHaveBeenCalled();
    expect(field().value).toBe(initial);
  },
);
it("reloads changed destinations on 409 without submitting again", async () => {
  render(wrap(<Composer />));
  await open();
  request
    .mockResolvedValueOnce(
      Response.json({ code: "ai_image_changed" }, { status: 409 }),
    )
    .mockResolvedValueOnce(Response.json({ ...catalog, models: [local] }));
  await generate();
  await screen.findByText(/studio.local/);
  expect(screen.getByRole("alert").textContent).toContain("updated model");
  expect(input().value.trim()).toBe("a blue sailboat");
  expect(request.mock.calls.map((call) => call[1]?.method)).toEqual([
    "GET",
    "POST",
    "GET",
  ]);
});
it("does not send an empty or oversized prompt, and rejects oversized and unreadable bytes", async () => {
  client.setQueryData(["meta"], { max_upload_bytes: 1 });
  render(wrap(<Composer />));
  await open();
  for (const text of ["   ", "🖼".repeat(4001)]) {
    fireEvent.change(input(), { target: { value: text } });
    expect(button("Create image").disabled).toBe(true);
  }
  for (const mime of ["image/png", "image/gif"]) {
    request.mockResolvedValueOnce(
      new Response("12", { headers: { "Content-Type": mime } }),
    );
    await generate();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "unreadable",
    );
  }
  expect(request).toHaveBeenCalledTimes(3);
  expect(create).not.toHaveBeenCalled();
});
it("does not carry an in-flight image across a workspace switch", async () => {
  const delayed = deferred<Response>();
  render(wrap(<Composer />));
  await open();
  request.mockReturnValueOnce(delayed.promise);
  await generate();
  invalidateRequests();
  await act(async () =>
    delayed.resolve(
      new Response("data", { headers: { "Content-Type": "image/png" } }),
    ),
  );
  expect(create).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});
it("reports an unavailable old server and only retries on request", async () => {
  request.mockResolvedValueOnce(
    Response.json({ code: "not_found" }, { status: 404 }),
  );
  render(wrap(<Composer />));
  fireEvent.click(button("Generate image"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "unavailable",
  );
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(button("Reload image models"));
  await screen.findByRole("combobox", { name: "Image model" });
});
it("uses the owner-only model setting without sending a generation request", async () => {
  render(wrap(<ImageSettings />));
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(button("Choose image model"));
  const model = await screen.findByRole("combobox", { name: "Image model" });
  fireEvent.change(model, { target: { value: "0" } });
  fireEvent.click(button("Save default"));
  await screen.findByText(/Default image model saved/);
  expect(request.mock.calls.map((args) => args[1]?.method)).toEqual([
    "GET",
    "PUT",
  ]);
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
    profile: "home",
    model: "paper",
    revision: "one",
  });
});
it("requires management permission returned by the image endpoint", async () => {
  request.mockResolvedValueOnce(
    Response.json({ ...catalog, can_manage: false }),
  );
  render(wrap(<ImageSettings />));
  fireEvent.click(button("Choose image model"));
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Save default" })).toBeNull();
});
it("keeps the returned attachment URL and neutralizes user Markdown", () => {
  expect(
    imageMarkdown(
      "![file](/a/asset)",
      "a](/a/nope)",
      "[bad](https://other.example)",
    ),
  ).toBe("![a\\](/a/nope)](/a/asset)\n\n\\[bad\\](https://other.example)");
});

it("discards a decoded preview without making an attachment", async () => {
  render(wrap(<Composer />));
  await preview();
  fireEvent.click(button("Discard image"));
  expect(upload).not.toHaveBeenCalled();
  expect(field().value).toBe(initial);
  expect(release).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps image discovery offline until the user calls for it again", async () => {
  const state = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  render(wrap(<Composer />));
  fireEvent.click(button("Generate image"));
  expect((await screen.findByRole("alert")).textContent).toContain("Connect");
  expect(request).not.toHaveBeenCalled();
  state.mockReturnValue(true);
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(button("Reload image models"));
  await screen.findByRole("combobox", { name: "Image model" });
  expect(request).toHaveBeenCalledTimes(1);
});

it("rejects a completed attachment after the request identity changes", async () => {
  const delayed = deferred<{ snippet: string }>();
  upload.mockReturnValueOnce(delayed.promise);
  render(wrap(<Composer />));
  await preview();
  fireEvent.click(button("Insert image"));
  invalidateRequests();
  await act(async () => delayed.resolve({ snippet: "![image](/a/old)" }));
  expect(field().value).toBe(initial);
  expect(save).not.toHaveBeenCalled();
});

it("unmounts active generation when the composer becomes private", async () => {
  const delayed = deferred<Response>();
  const view = render(wrap(<Composer />));
  await open();
  request.mockReturnValueOnce(delayed.promise);
  await generate();
  view.rerender(wrap(<Composer privateCapture />));
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () =>
    delayed.resolve(
      new Response("data", { headers: { "Content-Type": "image/png" } }),
    ),
  );
  expect(create).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  view.rerender(wrap(<Composer />));
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("keeps image descriptions and captions while revising a preview without re-submission", async () => {
  render(wrap(<Composer />));
  await preview();
  expect(screen.getByText("Image description · cloud · ocean")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Caption"), {
    target: { value: "A calm morning" },
  });
  expect(screen.getByText("A calm morning")).toBeTruthy();
  fireEvent.click(button("Discard image and edit description"));
  expect(input().value.trim()).toBe("a blue sailboat");
  expect(release).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(2);
  expect(upload).not.toHaveBeenCalled();
  await generate();
  await screen.findByRole("img", { name: "Generated image preview" });
  expect(screen.getByDisplayValue("A calm morning")).toBeTruthy();
});
it("offers an example only when blank and reports exact Unicode overage", async () => {
  render(wrap(<Composer />));
  await open();
  fireEvent.click(button("Use example"));
  expect(input().value).toContain("lighthouse");
  expect(screen.queryByRole("button", { name: "Use example" })).toBeNull();
  fireEvent.change(input(), { target: { value: "🌗".repeat(4001) } });
  expect(button("Create image").disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain(
    "Characters over limit: 1",
  );
  expect(request).toHaveBeenCalledTimes(1);
});

it("blames the connection, not the settings, when the server can't be reached", async () => {
  render(wrap(<Composer />));
  await open();
  request.mockRejectedValueOnce(new TypeError("network"));
  await generate();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Check your connection",
  );
});
it("asks before Escape drops an image that was made or is being made", async () => {
  const escape = () =>
    fireEvent(
      screen.getByRole("dialog", { name: "Generate image" }),
      new Event("cancel", { cancelable: true }),
    );
  const question = () =>
    screen.findByRole("dialog", { name: "Discard this image?" });
  render(wrap(<Composer />));
  await open();
  escape();
  expect(screen.queryByRole("dialog")).toBeNull();
  await preview();
  escape();
  fireEvent.click(
    within(await question()).getByRole("button", { name: "Cancel" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Discard this image?" }),
    ).toBeNull(),
  );
  expect(screen.getByRole("img")).toBeTruthy();
  expect(release).not.toHaveBeenCalled();
  escape();
  fireEvent.click(
    within(await question()).getByRole("button", { name: "Discard image" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(release).toHaveBeenCalledTimes(1);
  await open();
  request.mockReturnValueOnce(deferred<Response>().promise);
  await generate();
  escape();
  await question();
  expect(request.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(false);
});

it.each([
  [
    new ApiError(413, "quota_exceeded", undefined, "Your storage is full."),
    "Your storage is full.",
  ],
  [new Error("boom"), "Could not attach the image. Try again."],
])("says why the image could not be attached: %s", async (error, message) => {
  upload.mockRejectedValueOnce(error);
  render(wrap(<Composer />));
  await preview();
  fireEvent.click(button("Insert image"));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
});

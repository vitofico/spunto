import { appendLabel, labelTokens } from "../src/lib/text";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { api } from "../src/lib/api";
import { queryClient } from "../src/lib/query";
import {
  Editor,
  activeLabel,
  continueList,
  highlightedParts,
  sourceOffset,
} from "../src/components/core/Editor";
import {
  groupedNotes,
  toggleRenderedCheckbox,
} from "../src/components/core/NoteCard";
import type { Note } from "../src/lib";
const highlighted = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/text", async (original) => {
  const text = await original<typeof import("../src/lib/text")>();
  return {
    ...text,
    labelTokens: (body: string) => {
      highlighted(body);
      return text.labelTokens(body);
    },
  };
});
describe("label autocomplete caret handling", () => {
  it("completes the active nested label and leaves later text untouched", () => {
    expect(activeLabel("Thought #project/spu later", 20)).toBe("project/spu");
    expect(activeLabel("Thought #project/spu later", 26)).toBeNull();
  });
  it("does not mistake words or headings for active labels", () => {
    expect(activeLabel("thought#idea", 12)).toBeNull();
    expect(activeLabel("# Heading", 9)).toBeNull();
    expect(activeLabel("A #", 3)).toBe("");
  });
  it("preserves owner text while providing highlights", () => {
    const body = "## Heading\nA #project/spunto and `code`";
    const parts = highlightedParts(body);
    expect(parts.map((p) => p.text).join("")).toBe(body);
    expect(parts.find((p) => p.text === "#project/spunto")?.kind).toBe("label");
  });
});
describe("timeline groups", () => {
  it("keeps pinned notes together before their ordinary day group", () => {
    const notes = [
      { id: "1", pinned: true, created_at: "2026-10-10T12:00:00Z" },
      { id: "2", pinned: false, created_at: "2026-10-10T13:00:00Z" },
      { id: "3", pinned: true, created_at: "2026-10-11T13:00:00Z" },
    ] as Note[];
    const groups = groupedNotes(notes);
    expect(groups[0].title).toBe("Pinned");
    expect(groups[0].notes.map((n) => n.id)).toEqual(["1", "3"]);
    expect(groups).toHaveLength(2);
  });
});

describe("rendered checkbox source offsets", () => {
  it("updates only the source token selected by the server", () => {
    const body = "😀 a `- [ ] code`\n- [ ] real";
    const offset = body.lastIndexOf("[ ") + 1;
    expect(toggleRenderedCheckbox(body, offset)).toBe(
      "😀 a `- [ ] code`\n- [x] real",
    );
    expect(toggleRenderedCheckbox(body, offset - 1)).toBe(body);
  });
});

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
beforeEach(() => {
  queryClient.clear();
  vi.spyOn(api, "manifest").mockResolvedValue({ plugins: [] } as never);
  vi.spyOn(api, "labels").mockResolvedValue({
    labels: [{ path: "work", count: 3 }],
  } as never);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
});

function Controlled({ initial, caret }: { initial: string; caret?: number }) {
  const [body, setBody] = useState(initial);
  return (
    <>
      <Editor
        note
        body={body}
        setBody={setBody}
        onSave={() => {}}
        caret={caret}
        autoFocus
      />
      <output data-testid="body">{body}</output>
    </>
  );
}
const field = () =>
  screen.getByRole("textbox", { name: "Edit note" }) as HTMLTextAreaElement;
const text = () => screen.getByTestId("body").textContent;

describe("editing at the caret (WW-02, WW-21, CA-34, WV-41)", () => {
  it("highlights the text again when it changes, not when the caret moves", () => {
    const body = "Long note #idea with `code`";
    render(<Controlled initial={body} />, { wrapper: Wrapper });
    highlighted.mockClear();
    for (const at of [3, 12, 0]) {
      field().setSelectionRange(at, at);
      fireEvent.select(field());
    }
    expect(highlighted).not.toHaveBeenCalledWith(body);
    fireEvent.change(field(), { target: { value: body + "!" } });
    expect(highlighted).toHaveBeenCalledWith(body + "!");
    expect(document.querySelector(".highlight")!.textContent).toBe(
      body + "!\n",
    );
  });
  it("opens with the caret where the reader clicked, or at the end", () => {
    render(<Controlled initial={"Title\nmore"} caret={3} />, {
      wrapper: Wrapper,
    });
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe(3);
    cleanup();
    render(<Controlled initial={"Title\nmore"} />, { wrapper: Wrapper });
    expect(field().selectionStart).toBe(10);
  });
  it("inserts a checklist on its own line at the caret, never before the title", async () => {
    render(<Controlled initial={"Title\nmore"} caret={5} />, {
      wrapper: Wrapper,
    });
    fireEvent.click(screen.getByRole("button", { name: "Add checklist" }));
    await waitFor(() => expect(text()).toBe("Title\n- [ ] \nmore"));
  });
  it("adds a label with a space before it and offers known and new labels", async () => {
    render(<Controlled initial="word" />, { wrapper: Wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Add label" }));
    await waitFor(() => expect(text()).toBe("word #"));
    // The caret lands after the inserted "#" on the next frame.
    await act(() => new Promise((done) => requestAnimationFrame(done)));
    expect(
      within(await screen.findByRole("listbox", { name: "Labels" })).getByRole(
        "option",
        { name: "#work" },
      ),
    ).toBeTruthy();
    fireEvent.change(field(), { target: { value: "word #wor" } });
    const options = within(
      await screen.findByRole("listbox", { name: "Labels" }),
    ).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "#work",
      "New label #wor",
    ]);
  });
  it("waits for typing before suggesting labels, so a note ending in a label opens quietly", async () => {
    render(<Controlled initial="Plan #wo" />, { wrapper: Wrapper });
    await waitFor(() => expect(api.labels).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("listbox")).toBeNull();
  });
  it("continues and ends lists on Enter", () => {
    expect(continueList("- [x] done", 10)).toEqual({
      body: "- [x] done\n- [ ] ",
      caret: 17,
    });
    expect(continueList("1. one", 6)).toEqual({
      body: "1. one\n2. ",
      caret: 10,
    });
    expect(continueList("a\n- ", 4)).toEqual({ body: "a\n", caret: 2 });
    expect(continueList("plain", 5)).toBeNull();
    expect(continueList("- item", 0)).toBeNull();
    expect(continueList("12. item", 1)).toBeNull();
  });
});

it.each(["", "😀 ", "[go](https://example.org) "])(
  "skips link destinations after %s",
  (prefix) => {
    const link = "[go](https://example.org)";
    const body = prefix + link + "example";
    const el = document.createElement("div");
    el.innerHTML = body.replaceAll(
      link,
      '<a href="https://example.org">go</a>',
    );
    const original = Object.getOwnPropertyDescriptor(
      document,
      "caretPositionFromPoint",
    );
    Object.defineProperty(document, "caretPositionFromPoint", {
      configurable: true,
      value: () => ({ offsetNode: el.lastChild, offset: 4 }),
    });
    try {
      const caret = sourceOffset(el, 0, 0, body);
      expect(body.slice(0, caret) + "X" + body.slice(caret)).toBe(
        prefix + link + "examXple",
      );
    } finally {
      if (original)
        Object.defineProperty(document, "caretPositionFromPoint", original);
      else Reflect.deleteProperty(document, "caretPositionFromPoint");
    }
  },
);

it("leaves label suggestions and save keys to the input method and respects reverse Tab", async () => {
  const save = vi.fn();
  function Compose() {
    const [body, setBody] = useState("");
    return <Editor body={body} setBody={setBody} onSave={save} />;
  }
  render(<Compose />, { wrapper: Wrapper });
  const field = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "#wo" } });
  await screen.findByText("#work");
  for (const key of ["ArrowDown", "Enter", "Tab", "Escape"])
    expect(fireEvent.keyDown(field, { key, isComposing: true })).toBe(true);
  expect(
    fireEvent.keyDown(field, {
      key: "Enter",
      ctrlKey: true,
      isComposing: true,
    }),
  ).toBe(true);
  expect(save).not.toHaveBeenCalled();
  expect(field.value).toBe("#wo");
  expect(fireEvent.keyDown(field, { key: "Tab", shiftKey: true })).toBe(true);
  expect(field.value).toBe("#wo");
  fireEvent.change(field, { target: { value: "#wor" } });
  expect(fireEvent.keyDown(field, { key: "Tab" })).toBe(false);
  expect(field.value.trim()).toBe("#work");
});

it("completes bracketed labels, avoids URL fragments and protects code", () => {
  expect(activeLabel("(#wo", 4)).toBe("wo");
  expect(activeLabel("[#wo", 4)).toBe("wo");
  expect(
    highlightedParts("https://example.org/#frag").some(
      (p) => p.kind === "label",
    ),
  ).toBe(false);
  const sample = "~~~\n- flag";
  expect(continueList(sample, sample.length)).toBeNull();
  expect(appendLabel("Label capture", "ideas")).toBe("Label capture #ideas");
  expect(appendLabel(sample + "\n~~~", "work")).toBe(sample + "\n~~~\n#work");
  expect(labelTokens("#x² #µ #μ #²").map((t) => t.key)).toEqual([
    "x²",
    "μ",
    "μ",
  ]);
});
it("offers folded labels and does not offer a number as a new label", async () => {
  vi.mocked(api.labels).mockResolvedValue({
    labels: [{ path: "perché", count: 2 }],
  } as never);
  render(<Controlled initial="" />, { wrapper: Wrapper });
  fireEvent.change(field(), { target: { value: "#perche" } });
  expect(await screen.findByRole("option", { name: "#perché" })).toBeTruthy();
  fireEvent.change(field(), { target: { value: "#948" } });
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("checks for an existing label beyond the six visible suggestions", () => {
  const paths = [
    "Work/A",
    "Work/B",
    "Work/C",
    "Work/D",
    "Work/E",
    "Work/F",
    "Work",
  ];
  queryClient.setQueryData(["labels"], {
    labels: paths.map((path) => ({ path, count: 1 })),
  });
  render(<Controlled initial="" />, { wrapper: Wrapper });
  fireEvent.change(field(), { target: { value: "#work" } });
  expect(screen.getAllByRole("option").map((el) => el.textContent)).toEqual(
    paths.slice(0, 6).map((path) => "#" + path),
  );
  fireEvent.change(field(), { target: { value: "#wor" } });
  expect(screen.getAllByRole("option")).toHaveLength(7);
  fireEvent.change(field(), { target: { value: "#Work/" } });
  expect(screen.getAllByRole("option")).toHaveLength(6);
});

it("keeps the editor usable when slash commands fail to load and retries with the current query", async () => {
  vi.doMock("../src/features/Slots", () => {
    throw new Error("offline");
  });
  try {
    render(<Controlled initial="" />, { wrapper: Wrapper });
    // Focusing the editor preloads the menu; let that fail before the slash asks again.
    await vi.dynamicImportSettled();
    const input = field();
    fireEvent.change(input, { target: { value: "draft\n/" } });
    const retry = await screen.findByRole("button", { name: "Try again" });
    fireEvent.change(input, { target: { value: "draft\n/query" } });
    vi.doMock("../src/features/Slots", () => ({
      SlashCommands: ({ query }: { query: string }) => (
        <p>Commands for {query}</p>
      ),
    }));
    fireEvent.click(retry);
    await screen.findByText("Commands for query");
    expect(field()).toBe(input);
    expect(input.value).toBe("draft\n/query");
  } finally {
    vi.doUnmock("../src/features/Slots");
  }
});

describe("images and suggestions around the editor", () => {
  const png = (name: string) =>
    new File(["image"], name, { type: "image/png" });
  const upload = vi.fn(async (file: File) => {
    await new Promise((sent) => setTimeout(sent));
    if (file.name === "broken.png") throw new Error("Too large");
    return { snippet: `![](/a/${file.name})` };
  });
  function Uploading({ initial = "" }: { initial?: string }) {
    const [body, setBody] = useState(initial);
    const [epoch, setEpoch] = useState(0);
    return (
      <>
        <Editor
          note
          body={body}
          setBody={setBody}
          onSave={() => {}}
          upload={upload}
          draftEpoch={epoch}
        />
        <button onClick={() => setEpoch(epoch + 1)}>Next draft</button>
      </>
    );
  }
  beforeEach(() => {
    upload.mockClear();
  });

  it("attaches a pasted or dropped image and leaves text pastes alone", async () => {
    render(<Uploading />, { wrapper: Wrapper });
    // fireEvent returns false when the default action was prevented.
    expect(
      fireEvent.paste(field(), {
        clipboardData: { files: [], types: ["text/plain"] },
      }),
    ).toBe(true);
    // Office apps put a picture of the copied text beside the text itself.
    expect(
      fireEvent.paste(field(), {
        clipboardData: {
          files: [png("cells.png")],
          types: ["text/plain", "text/html", "Files"],
        },
      }),
    ).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    expect(
      fireEvent.paste(field(), {
        clipboardData: { files: [png("shot.png")], types: ["Files"] },
      }),
    ).toBe(false);
    await waitFor(() => expect(field().value).toBe("![](/a/shot.png)"));
    expect(
      fireEvent.dragOver(field(), { dataTransfer: { types: ["Files"] } }),
    ).toBe(false);
    expect(
      fireEvent.drop(field(), {
        dataTransfer: {
          files: [new File(["x"], "a.pdf", { type: "application/pdf" })],
        },
      }),
    ).toBe(true);
    fireEvent.drop(field(), { dataTransfer: { files: [png("drop.png")] } });
    await waitFor(() => expect(field().value).toContain("![](/a/drop.png)"));
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it("attaches several images in order around one that fails, until the next draft", async () => {
    const view = render(<Uploading initial="Trip" />, { wrapper: Wrapper });
    field().setSelectionRange(2, 2);
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: ["1.png", "broken.png", "2.png", "3.png"].map(png) },
    });
    await waitFor(() =>
      expect(field().value).toBe(
        "Tr\n![](/a/1.png)\n![](/a/2.png)\n![](/a/3.png)\nip",
      ),
    );
    expect(field().selectionStart).toBe(2);
    expect(upload).toHaveBeenCalledTimes(4);
    expect(screen.getByRole("alert").textContent).toBe("broken.png: Too large");
    fireEvent.click(screen.getByRole("button", { name: "Next draft" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("closes the label suggestions when the writer leaves the text", async () => {
    render(<Controlled initial="" />, { wrapper: Wrapper });
    const type = () =>
      fireEvent.change(field(), {
        target: { value: "#wo", selectionStart: 3 },
      });
    type();
    expect(await screen.findByRole("listbox")).toBeTruthy();
    fireEvent.blur(field());
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(field(), { target: { value: "#w", selectionStart: 2 } });
    fireEvent.click(await screen.findByRole("option", { name: "#work" }));
    expect(text()).toBe("#work ");
  });
});

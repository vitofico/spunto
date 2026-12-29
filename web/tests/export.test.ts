import { expect, it, vi } from "vitest";
import { act, render, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { saveExport, useExport } from "../src/features/useExport";
import { ToastProvider } from "../src/components/core/Toast";
import { api } from "../src/lib/api";
import { requestGeneration, invalidateRequests } from "../src/lib/identity";

function target() {
  const chunks: number[] = [];
  const close = vi.fn();
  const abort = vi.fn();
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      chunks.push(chunk.length);
    },
    close,
    abort,
  });
  return {
    file: {
      createWritable: async () => writable,
    } as unknown as FileSystemFileHandle,
    close,
    abort,
    chunks,
  };
}
function source() {
  let remaining = 16;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (remaining-- > 0) controller.enqueue(new Uint8Array(1024 * 1024));
        else controller.close();
      },
    }),
    { headers: { "X-Spunto-Export-Partial": "true" } },
  );
}
it("saves all chunks with progress and reports missing attachments", async () => {
  const sink = target();
  const progress = vi.fn();
  expect(
    await saveExport(
      source(),
      requestGeneration(),
      new AbortController().signal,
      progress,
      sink.file,
    ),
  ).toBe(true);
  expect(sink.close).toHaveBeenCalledOnce();
  expect(sink.chunks).toHaveLength(16);
  expect(progress).toHaveBeenLastCalledWith(16 * 1024 * 1024);
});
it.each(["cancel", "switch"])(
  "discards the file on %s during download",
  async (reason) => {
    const sink = target();
    const controller = new AbortController();
    await expect(
      saveExport(
        source(),
        requestGeneration(),
        controller.signal,
        () => {
          if (reason === "cancel") controller.abort();
          else invalidateRequests();
        },
        sink.file,
      ),
    ).rejects.toThrow();
    expect(sink.abort).toHaveBeenCalledOnce();
    expect(sink.close).not.toHaveBeenCalled();
  },
);

it("shows a readable size without a render per chunk, and says when it is done", async () => {
  URL.createObjectURL = () => "blob:fixture";
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  let chunks = 100;
  let last!: () => void;
  vi.spyOn(api, "exportNotes").mockResolvedValue(
    new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (chunks-- > 0) return controller.enqueue(new Uint8Array(2e6));
          await new Promise<void>((resolve) => (last = resolve));
          controller.close();
        },
      }),
    ),
  );
  let renders = 0;
  const { result } = renderHook(
    () => {
      renders++;
      return useExport();
    },
    { wrapper: ToastProvider },
  );
  let done!: Promise<void>;
  await act(async () => {
    done = result.current.start();
    await vi.waitFor(() => expect(last).toBeTruthy());
  });
  expect(renders).toBeLessThan(10);
  const { container } = render(
    createElement("div", null, result.current.progress),
  );
  expect(container.textContent).toMatch(/\d MB downloaded/);
  expect(container.querySelector("[role=status]")?.textContent).toBe(
    "Preparing export…",
  );
  await act(async () => {
    last();
    await done;
  });
  expect(result.current.busy).toBe(false);
  expect(document.body.textContent).toContain("Export finished");
});

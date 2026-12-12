import { expect, it, vi } from "vitest";
import { saveExport } from "../src/features/useExport";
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

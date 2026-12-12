import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { Suggestion } from "../lib/types";

export function labelChangeImpact(payload: Record<string, unknown> = {}) {
  return Array.isArray(payload.note_ids)
    ? { new: payload.new, note_ids: payload.note_ids }
    : { old: payload.old, new: payload.new };
}

export function useLabelChangeImpact(preview: Suggestion | null | undefined) {
  return useQuery({
    queryKey: [
      "label-impact",
      preview?.payload.old,
      preview?.payload.new,
      preview?.payload.note_ids,
    ],
    queryFn: () =>
      api.request<{ notes: number }>("/api/v1/labels/impact", {
        method: "POST",
        body: labelChangeImpact(preview?.payload),
      }),
    enabled: preview?.action === "label_change",
    retry: false,
  });
}

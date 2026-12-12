import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useOwner, useWorkspaceRole } from "../lib/query";
import { getLanguage, t } from "../lib/i18n";
export type UsageEstimate = {
  estimated: true;
  eligible_notes: number;
  estimated_calls: number | null;
  remaining: number | null;
  unlimited: boolean;
  resets_at: string | null;
};
export function AIUsageEstimate({
  action,
  sampleSize,
}: {
  action: "ask" | "embed" | "labels";
  sampleSize?: number;
}) {
  const owner = useOwner(),
    role = useWorkspaceRole();
  const query = useQuery({
    queryKey: ["ai-estimate", owner, action],
    queryFn: () =>
      api.request<UsageEstimate>(`/api/v1/ai/estimate?action=${action}`),
    enabled: !!owner && role === "owner",
    staleTime: 15_000,
    retry: false,
  });
  const value = query.data;
  if (!value) return null;
  return (
    <p className="muted" role="status">
      {t("aiusage.estimate", { count: value.eligible_notes })}{" "}
      {value.estimated_calls !== null &&
        t("aiusage.calls", {
          count:
            action === "labels" && sampleSize
              ? Math.min(value.eligible_notes, sampleSize)
              : value.estimated_calls,
        })}{" "}
      {value.unlimited
        ? t("aiusage.unlimited")
        : value.remaining !== null
          ? t("aiusage.remaining", { count: value.remaining })
          : ""}{" "}
      {value.resets_at &&
        t("aiusage.resets", {
          date: new Date(value.resets_at).toLocaleDateString(getLanguage(), {
            timeZone: "UTC",
          }),
        })}
    </p>
  );
}

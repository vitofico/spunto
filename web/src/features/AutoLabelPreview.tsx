import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { AIUsageEstimate } from "./AIUsageEstimate";
import { VocabularyOutput } from "./Vocabulary";
export function AutoLabelPreview({ enabled }: { enabled: boolean }) {
  const [count, setCount] = useState(3);
  const client = useQueryClient();
  const run = useMutation({
    mutationFn: () =>
      api.command("label-suggestions", "preview-labels", { limit: count }),
    onSettled: () =>
      void client.invalidateQueries({ queryKey: ["ai-estimate"] }),
  });
  return (
    <section>
      <h2>{t("labels.try_preview")}</h2>
      <p>{t("labels.preview_help")}</p>
      <AIUsageEstimate action="labels" sampleSize={count} />
      {!enabled && <p>{t("labels.preview_unavailable")}</p>}
      <label>
        {t("labels.sample_size")}
        <select
          className="field"
          value={count}
          onChange={(event) => setCount(Number(event.target.value))}
        >
          {[1, 2, 3, 4, 5].map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      <button
        className="button"
        disabled={!enabled || run.isPending}
        onClick={() => run.mutate()}
      >
        {t(run.isPending ? "writing.generating" : "labels.try_preview")}
      </button>
      {run.error && (
        <p role="alert" className="error">
          {run.error.message}
        </p>
      )}
      {run.data !== undefined && <VocabularyOutput value={run.data} />}
    </section>
  );
}

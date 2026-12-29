import { useOwner, useWorkspaceRole, useBrowserOnline } from "../lib/query";
import { localPreferenceKey } from "../lib/localShortcuts";
import { decisionsPath } from "./decisionJournalData";
import type { AcceptedEdit } from "./SelectiveEdits";
import { t, useLanguage } from "../lib/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { api, REVIEW_LIMIT } from "../lib/api";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import type { Suggestion } from "../lib/types";
import { Dialog } from "./Dialog";
import { countOf } from "./format";
import { NoteReference } from "./Vocabulary";
import { ErrorLine } from "./SettingsParts";
import styles from "./Feature.module.css";
import {
  SuggestionPreview,
  suggestionTitle,
  type ReviewedSuggestion,
} from "./SuggestionPreview";
import { requiresSuggestionPreview, suggestionReason } from "./suggestionTitle";
import { useSuggestionFeedback } from "./suggestionFeedback";
import { activePlugins, supportsNotePicker, usePlugins } from "./Slots";
export function ReviewPage() {
  useLanguage();
  useDocumentTitle(t("review.review"));
  const [, navigate] = useLocation();
  const query = useQuery({
    queryKey: ["suggestions", "review"],
    queryFn: () => api.suggestions("review"),
  });
  const manifest = usePlugins();
  const plugins = activePlugins(manifest.data?.plugins).filter(
    (p) => p.id !== "links" || supportsNotePicker(p),
  );
  const owner = useOwner();
  const role = useWorkspaceRole();
  const online = useBrowserOnline();
  const client = useQueryClient();
  const { acknowledge } = useSuggestionFeedback();
  const [preview, setPreview] = useState<Suggestion | null>(null);
  const [reviewed, setReviewed] = useState<ReviewedSuggestion | null>(null);
  const names = useId();
  const opener = useRef<HTMLElement>(null);
  const [one, setOne] = useState(false);
  const [skip, setSkip] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const decide = useMutation({
    mutationFn: ({
      s,
      action,
      edit,
    }: {
      s: Suggestion;
      action: "accept" | "dismiss";
      edit?: AcceptedEdit;
    }) =>
      edit && action === "accept" && edit.body !== String(s.payload.body ?? "")
        ? api.decideSuggestion(s.id, action, edit.body, edit.version)
        : api.decideSuggestion(s.id, action),
    onSuccess: (result, { s, action }) => {
      if (action === "accept") acknowledge(result, s);
      // Gone at once, so nothing can decide it again before the list is refetched.
      client.setQueryData<{ suggestions: Suggestion[] }>(
        ["suggestions", "review"],
        (data) =>
          data && {
            ...data,
            suggestions: data.suggestions.filter((item) => item.id !== s.id),
          },
      );
      const open = (
        result as {
          result?: {
            open?: { note_id?: string; plugin_id?: string; view?: string };
          };
        }
      )?.result?.open;
      if (open?.note_id) navigate(`/n/${encodeURIComponent(open.note_id)}`);
      else if (open?.plugin_id && open.view)
        navigate(
          `/v/${encodeURIComponent(open.plugin_id)}/${encodeURIComponent(open.view)}`,
        );
      setPreview(null);
      void client.invalidateQueries({ queryKey: ["suggestions"] });
      void client.invalidateQueries({ queryKey: ["notes"] });
      void client.invalidateQueries({ queryKey: ["note"] });
      void client.invalidateQueries({ queryKey: ["labels"] });
    },
  });
  const suggestions =
    query.data?.suggestions.filter(
      (s) =>
        s.status === "pending" &&
        plugins.some((p) => p.id === s.plugin) &&
        !skip.includes(s.id),
    ) ?? [];
  const full = (query.data?.suggestions.length ?? 0) >= REVIEW_LIMIT;
  const waiting = t("review.waiting_count", {
    count: countOf(suggestions.length || skip.length, full),
  });
  const apply = (s: Suggestion, trigger?: HTMLElement) => {
    opener.current = trigger ?? null;
    if (requiresSuggestionPreview(s)) {
      decide.reset();
      setPreview(s);
    } else decide.mutate({ s, action: "accept" });
  };
  const closePreview = () => {
    setPreview(null);
    // A decision still on its way reports its failure on the page instead.
    if (!decide.isPending) decide.reset();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.repeat ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        !one ||
        preview ||
        document.querySelector("dialog[open]") ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        !suggestions[0]
      )
        return;
      const decidable = online && !decide.isPending;
      if (e.key === "a" && decidable) {
        e.preventDefault();
        apply(suggestions[0]);
      }
      if (e.key === "x" && decidable) {
        e.preventDefault();
        decide.mutate({ s: suggestions[0], action: "dismiss" });
      }
      if (e.key === "s") {
        e.preventDefault();
        setSkip([...skip, suggestions[0].id]);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  const groups = [t("review.notes"), t("app.labels"), t("review.duplicates")];
  const group = (s: Suggestion) =>
    s.action === "label_change"
      ? t("app.labels")
      : s.action === "merge_notes"
        ? t("review.duplicates")
        : t("review.notes");
  return (
    <div className={styles.review}>
      <div className={styles.reviewHeader}>
        <h1 className="page-title">{t("review.review")}</h1>
        {suggestions.length > 0 && (
          <span className={styles.facts}>{waiting}</span>
        )}
      </div>
      {role === "owner" &&
        owner &&
        plugins.some((p) => p.id === "decision-journal") && (
          <DueReview owner={owner} key={owner} />
        )}
      <ErrorLine error={query.error} onRetry={query.refetch} />
      {query.isPending ? (
        <p>{t("review.loading_suggestions")}</p>
      ) : !query.data ? null : !suggestions.length ? (
        <div className="empty">
          <h2>{full ? waiting : t("review.all_caught_up")}</h2>
          {skip.length > 0 && (
            <button onClick={() => setSkip([])}>
              {t("review.return_to_skipped_suggestions")}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className={styles.row}>
            <button
              aria-pressed={one}
              onClick={() => {
                setOne(!one);
                setSkip([]);
              }}
            >
              {one ? t("review.grouped_queue") : t("review.one_by_one")}
            </button>
            {one && (
              <small className={styles.facts}>
                {t("review.a_apply_s_skip_x_dismiss")}
              </small>
            )}
          </div>
          {(one ? [t("review.current")] : groups).map((name) => {
            const items = one
              ? suggestions.slice(0, 1)
              : suggestions.filter((s) => group(s) === name);
            if (!items.length) return null;
            const shown = expanded.includes(name) ? items : items.slice(0, 3);
            return (
              <section key={name} aria-label={name}>
                <h2 className="overline">{name}</h2>
                {shown.map((s) => {
                  const id = `${names}-${s.id}`;
                  // Every card has the same buttons: their names add what the card is about.
                  const named = (button: string) => ({
                    id: `${id}-${button}`,
                    "aria-labelledby": `${id}-${button} ${id}-title ${id}-note`,
                  });
                  return (
                    <article className={styles.proposal} key={s.id}>
                      <div className={styles.between}>
                        <strong id={`${id}-title`}>{suggestionTitle(s)}</strong>
                        <span className={styles.facts}>
                          {plugins.find((p) => p.id === s.plugin)?.name}
                        </span>
                      </div>
                      {s.note_id && (
                        <div id={`${id}-note`}>
                          <NoteReference id={s.note_id} />
                        </div>
                      )}
                      <p>
                        {suggestionReason(
                          s,
                          plugins.find((p) => p.id === s.plugin),
                        )}
                      </p>
                      <div className={styles.row}>
                        <button
                          {...named("apply")}
                          className="primary"
                          disabled={decide.isPending || !online}
                          onClick={(e) => apply(s, e.currentTarget)}
                        >
                          {!online
                            ? t("review.needs_a_connection")
                            : requiresSuggestionPreview(s)
                              ? t("review.compare")
                              : t("review.apply")}
                        </button>
                        {one && (
                          <button
                            {...named("skip")}
                            onClick={() => setSkip([...skip, s.id])}
                          >
                            {t("review.skip")}
                          </button>
                        )}
                        <button
                          {...named("dismiss")}
                          disabled={decide.isPending || !online}
                          onClick={() =>
                            decide.mutate({ s, action: "dismiss" })
                          }
                        >
                          {s.action === "merge_notes"
                            ? t("review.keep_both")
                            : t("review.dismiss")}
                        </button>
                      </div>
                    </article>
                  );
                })}
                {items.length > 3 && !expanded.includes(name) && (
                  <button onClick={() => setExpanded([...expanded, name])}>
                    {items.length - 3} {t("review.more")}
                  </button>
                )}
              </section>
            );
          })}
        </>
      )}
      {!preview && <ErrorLine error={decide.error} />}
      {preview && (
        <Dialog
          title={suggestionTitle(preview)}
          opener={opener.current}
          onClose={closePreview}
          footer={
            <>
              <button onClick={closePreview}>{t("profilepanel.cancel")}</button>
              <button
                className="primary"
                disabled={decide.isPending || !online || !reviewed}
                onClick={() =>
                  decide.mutate({
                    s: preview,
                    action: "accept",
                    edit: reviewed?.edit,
                  })
                }
              >
                {preview.action === "merge_notes"
                  ? t("review.merge_notes")
                  : t("review.apply")}
              </button>
            </>
          }
        >
          <SuggestionPreview
            key={preview.id}
            suggestion={preview}
            onReview={setReviewed}
          />
          <ErrorLine error={decide.error} />
        </Dialog>
      )}
    </div>
  );
}

function DueReview({ owner }: { owner: string }) {
  const key = localPreferenceKey(owner, "review-due");
  const online = useBrowserOnline();
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const args = { manager: true, due: true };
  const due = useQuery({
    queryKey: ["notes", "decision-journal", args],
    queryFn: () => api.command("decision-journal", "journal", args),
    enabled: online && enabled,
    retry: false,
  });
  const count = (due.data as { due_count?: number } | undefined)?.due_count;
  return (
    <div className="row">
      <label>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => {
            const next = e.target.checked;
            setEnabled(next);
            try {
              localStorage.setItem(key, next ? "1" : "0");
            } catch {
              /* session only */
            }
          }}
        />
        {t("review.dueOption")}
      </label>
      {enabled && online && typeof count === "number" && (
        <Link className="button" href={decisionsPath + "?due=1"}>
          {t("review.dueCount", { count })}
        </Link>
      )}
    </div>
  );
}

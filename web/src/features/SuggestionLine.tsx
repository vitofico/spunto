import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { AcceptedEdit } from "./SelectiveEdits";
import { t, useLanguage } from "../lib/i18n";
import { invalidateContentFor } from "../lib/query";
import type { Note, Suggestion } from "../lib/types";
import { useToast } from "../components/core/Toast";
import { Dialog } from "./Dialog";
import { SuggestionPreview } from "./LazyPluginViews";
import { useRemovalFocus } from "./focus";
import { usePlugins, visibleSuggestions } from "./TimelineSlots";
import type { ReviewedSuggestion } from "./SuggestionPreview";
import { useSuggestionFeedback } from "./suggestionFeedback";
import {
  appliedSuggestionTitle,
  requiresSuggestionPreview,
  suggestionTitle,
  suggestionReason,
} from "./suggestionTitle";
import { plural } from "./format";
import styles from "./Feature.module.css";

export default function SuggestionLine({
  note,
  onReview,
  editing = false,
}: {
  note: Note;
  onReview?: () => void;
  editing?: boolean;
}) {
  useLanguage();
  const manifest = usePlugins();
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [order, setOrder] = useState<string[]>([]);
  const { data: hidden } = useQuery<string[]>({
    queryKey: ["command-proposals", note.id],
    queryFn: () => [],
    enabled: false,
  });
  const { acknowledge, undo } = useSuggestionFeedback();
  const { removing, fallback } = useRemovalFocus();
  const [preview, setPreview] = useState<Suggestion | null>(null);
  const [reviewed, setReviewed] = useState<ReviewedSuggestion | null>(null);
  const rows = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement>(null);
  const describe = useId();
  const toast = useToast();
  // A touch long-press shows the provenance a mouse gets from the tooltip.
  const press = useRef<{ timer?: number; shown?: boolean }>({});
  const release = () => {
    window.clearTimeout(press.current.timer);
    press.current.timer = undefined;
  };
  const reveal = (provenance: string) => {
    release();
    press.current.shown = true;
    toast.show({ message: provenance });
  };
  const decision = useMutation({
    /** One operation for the whole list: one pending state, one refresh, and no failure is lost. */
    mutationFn: async ({
      list,
      action,
      edit,
    }: {
      list: Suggestion[];
      action: "accept" | "dismiss";
      edit?: AcceptedEdit;
    }) => {
      const failures: Error[] = [];
      for (const s of list)
        try {
          const result = await (edit &&
          edit.body !== String(s.payload.body ?? "")
            ? api.decideSuggestion(s.id, action, edit.body, edit.version)
            : api.decideSuggestion(s.id, action));
          if (action === "dismiss") continue;
          if (result?.suggestion?.receipt?.undoable && s.action !== "add_label")
            setOrder(items.map((item) => item.id));
          acknowledge(result, s);
        } catch (error) {
          failures.push(error as Error);
        }
      if (failures.length < list.length) void invalidateContentFor(client);
      if (failures.length)
        throw list.length === 1
          ? failures[0]
          : new Error(
              `${t("slots.not_updated", { count: failures.length })} ${failures[0]!.message}`,
            );
    },
    onSuccess: () => setPreview(null),
  });
  useEffect(() => {
    setExpanded(false);
    setOrder([]);
    setPreview(null);
  }, [note.id]);
  useEffect(() => {
    // The control that revealed the rest is gone: go on from the first revealed one.
    if (expanded) rows.current?.children[3]?.querySelector("button")?.focus();
  }, [expanded]);
  const suggestions = visibleSuggestions(
    note,
    manifest.data?.plugins ?? [],
  ).filter((s) => !hidden?.includes(s.id));
  const pending = new Set(suggestions.map((s) => s.id));
  const items = (note.suggestions ?? []).filter(
    (s) =>
      pending.has(s.id) || (s.receipt?.undoable && s.action !== "add_label"),
  );
  if (items.some((s) => s.receipt?.undoable) && order.length) {
    const positions = new Map(order.map((id, index) => [id, index]));
    items.sort(
      (a, b) =>
        (positions.get(a.id) ?? order.length) -
        (positions.get(b.id) ?? order.length),
    );
  }
  if (editing || !items.length) return null;
  const dismiss = (trigger: HTMLElement, dismissed: Suggestion[]) => {
    // After the last suggestion this line is gone too, so the note itself takes the focus.
    const place = trigger.closest<HTMLElement>("article, main");
    if (place && !place.hasAttribute("tabindex")) place.tabIndex = -1;
    fallback(place);
    removing(trigger);
    decision.mutate({ list: dismissed, action: "dismiss" });
  };
  const compare = (s: Suggestion) => {
    decision.reset();
    setPreview(s);
  };
  const closePreview = () => {
    setPreview(null);
    // A decision still on its way reports its failure under the note instead.
    if (!decision.isPending) decision.reset();
  };
  const apply = (s: Suggestion, trigger: HTMLElement) => {
    opener.current = trigger;
    if (requiresSuggestionPreview(s)) compare(s);
    else decision.mutate({ list: [s], action: "accept" });
  };
  return (
    <div
      className={styles.suggestions}
      role="group"
      aria-label={t("slots.suggestions")}
      onKeyDown={(e) => {
        if (
          e.metaKey ||
          e.ctrlKey ||
          e.altKey ||
          e.repeat ||
          decision.isPending ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement
        )
          return;
        if (
          e.key === "x" &&
          e.target instanceof HTMLElement &&
          !e.target.closest("dialog")
        ) {
          e.preventDefault();
          dismiss(e.target, suggestions);
        }
        if (
          e.key === "a" &&
          e.target instanceof HTMLElement &&
          !e.target.closest("dialog")
        ) {
          e.preventDefault();
          const review = suggestions.find(requiresSuggestionPreview);
          if (review) {
            opener.current = null;
            onReview ? onReview() : compare(review);
          } else decision.mutate({ list: suggestions, action: "accept" });
        }
      }}
    >
      <div
        data-rows
        ref={rows}
        className={
          expanded ? styles.expandedSuggestions : styles.suggestionItems
        }
      >
        {(expanded ? items : items.slice(0, 3)).map((s) => {
          if (s.receipt?.undoable)
            return (
              <span className={styles.suggestionGroup} key={s.id}>
                <span
                  className={styles.receipt}
                  title={appliedSuggestionTitle(s)}
                >
                  {appliedSuggestionTitle(s)}
                </span>
                <button
                  className={styles.receiptUndo}
                  disabled={undo.isPending}
                  aria-label={`${t("settingsplugins.undo")} · ${appliedSuggestionTitle(s)}`}
                  onClick={() => undo.mutate(s)}
                >
                  {t("settingsplugins.undo")}
                </button>
                <button
                  className={styles.dismiss}
                  data-remove
                  disabled={decision.isPending}
                  aria-label={t("slots.dismiss_value1", {
                    value1: appliedSuggestionTitle(s),
                  })}
                  onClick={(e) => dismiss(e.currentTarget, [s])}
                >
                  ×
                </button>
              </span>
            );
          const source = manifest.data?.plugins.find((p) => p.id === s.plugin);
          const reason = suggestionReason(s, source);
          const provenance = t("slots.suggested_by_value1_value2", {
            value1: source?.name ?? s.plugin,
            value2: reason ? `: ${reason}` : "",
          });
          return (
            <span className={styles.suggestionGroup} key={s.id}>
              <button
                className={styles.pill}
                disabled={decision.isPending}
                title={provenance}
                aria-describedby={`${describe}-${s.id}`}
                onPointerDown={(e) => {
                  press.current =
                    e.pointerType === "mouse"
                      ? {}
                      : {
                          timer: window.setTimeout(
                            () => reveal(provenance),
                            500,
                          ),
                        };
                }}
                onPointerUp={release}
                onPointerCancel={release}
                onPointerLeave={release}
                onContextMenu={(e) => {
                  if (press.current.timer === undefined) return;
                  e.preventDefault();
                  reveal(provenance);
                }}
                onClick={(e) => {
                  const held = press.current.shown;
                  press.current = {};
                  if (!held) apply(s, e.currentTarget);
                }}
              >
                {suggestionTitle(s)}
                {s.payload.is_new === true && <small>{t("slots.new")}</small>}
              </button>
              <span id={`${describe}-${s.id}`} hidden>
                {provenance}
              </span>
              <button
                className={styles.dismiss}
                data-remove
                aria-label={t("slots.dismiss_value1", {
                  value1:
                    s.action === "add_label"
                      ? `#${String(s.payload.path)}`
                      : suggestionTitle(s),
                })}
                disabled={decision.isPending}
                onClick={(e) => dismiss(e.currentTarget, [s])}
              >
                ×
              </button>
            </span>
          );
        })}
      </div>
      {!expanded && items.length > 3 && (
        <button
          className={styles.overflow}
          aria-label={`+${plural(items.length - 3, "suggestion")} · ${t("notecard.show_more")}`}
          onClick={() => setExpanded(true)}
        >
          +{items.length - 3}
        </button>
      )}
      {suggestions.length > 1 && (
        <button
          className={styles.dismiss}
          aria-label={t("slots.dismiss_value1", {
            value1: plural(suggestions.length, "suggestion"),
          })}
          disabled={decision.isPending}
          onClick={(e) => dismiss(e.currentTarget, suggestions)}
        >
          {t("review.dismiss")}
        </button>
      )}
      {!preview && decision.isError && (
        <p className="error" role="alert">
          {decision.error.message}
        </p>
      )}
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
                disabled={decision.isPending || !reviewed}
                onClick={() =>
                  decision.mutate({
                    list: [preview],
                    action: "accept",
                    edit: reviewed?.edit,
                  })
                }
              >
                {t("review.apply")}
              </button>
            </>
          }
        >
          <SuggestionPreview
            key={preview.id}
            suggestion={preview}
            onReview={setReviewed}
          />
          {decision.isError && (
            <p className="error" role="alert">
              {decision.error.message}
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}

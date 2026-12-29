import { useState } from "react";
import styles from "./Notifications.module.css";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useNotificationPages } from "../features/Notifications";
import {
  api,
  currentSession,
  switchWorkspace,
  useHosted,
  useOwner,
  type CollaborationNotification,
} from "../lib";
import { getLanguage, t, useLanguage } from "../lib/i18n";
import { isUnavailable } from "../lib/errors";
import { Loading, LoadError } from "../components/core/PageState";
import { useDocumentTitle } from "../lib/useDocumentTitle";

export default function NotificationsPage() {
  useLanguage();
  useDocumentTitle(t("notifications.title"));
  const hosted = useHosted();
  const owner = useOwner();
  const feed = useNotificationPages();
  const shown = !!feed.data && !isUnavailable(feed.error);
  const events = feed.data?.pages.flatMap((page) => page.notifications) ?? [];
  const [unread, setUnread] = useState(false);
  const [first, setFirst] = useState(false);
  const [kind, setKind] = useState("");
  const filtered = unread || first || !!kind;
  const visible = events.filter(
    (item) => (!unread || !item.read) && (!kind || item.kind === kind),
  );
  if (first) visible.sort((a, b) => Number(a.read) - Number(b.read));
  const client = useQueryClient();
  const [, navigate] = useLocation();
  const open = useMutation({
    mutationFn: async ({
      event,
      markOnly,
    }: {
      event: CollaborationNotification;
      markOnly?: boolean;
    }) => {
      const note = event.note_id && encodeURIComponent(event.note_id);
      if (markOnly && event.read) return;
      if (!event.read) {
        await api.readNotification(event.id);
        void client.invalidateQueries({ queryKey: ["notifications", owner] });
        const update = client.invalidateQueries({
          queryKey: ["notification-pages", owner],
        });
        if (markOnly) {
          await update;
          return;
        }
      }
      if (event.kind === "note_shared" && note) {
        navigate(
          `/shared/n/${note}?${new URLSearchParams({ workspace_id: event.workspace_id })}`,
        );
      } else {
        await switchWorkspace(event.workspace_id);
        if (currentSession()?.workspace_id === event.workspace_id)
          navigate(note ? `/n/${note}` : "/");
      }
    },
  });
  return (
    <>
      <h1 className="page-title">{t("notifications.title")}</h1>
      {hosted && feed.error && (
        <LoadError
          error={feed.error}
          busy={feed.isFetching}
          retry={feed.isFetchNextPageError ? feed.fetchNextPage : feed.refetch}
        />
      )}
      {!hosted ? (
        <p>{t("notifications.hosted")}</p>
      ) : feed.isPending ? (
        <Loading query={feed}>{t("notifications.loading")}</Loading>
      ) : shown ? (
        <>
          <div className={styles.tools}>
            {!!events.length && (
              <span className="muted" role="status">
                {t("journey.scope")} ·{" "}
                {events.filter((item) => !item.read).length}
              </span>
            )}
            <button
              className="button"
              disabled={feed.isFetching || open.isPending}
              onClick={() => void feed.refetch()}
            >
              {feed.isRefetching
                ? t("notifications.loading")
                : t("journey.refresh")}
            </button>
          </div>
          {!!events.length && (
            <>
              <details className={styles.filter}>
                <summary>{t("journey.filter")}</summary>
                <div className={styles.options}>
                  <select
                    className="field"
                    aria-label={t("journey.filter")}
                    value={kind}
                    onChange={(e) => setKind(e.target.value)}
                  >
                    <option value="">{t("journey.all")}</option>
                    <option value="note_shared">{t("journey.shared")}</option>
                    <option value="note_created">{t("journey.created")}</option>
                    <option value="space_joined">{t("journey.joined")}</option>
                  </select>
                  <label>
                    <input
                      type="checkbox"
                      checked={unread}
                      onChange={(e) => setUnread(e.target.checked)}
                    />
                    {t("journey.unread")}
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={first}
                      disabled={unread}
                      onChange={(e) => setFirst(e.target.checked)}
                    />
                    {t("journey.first")}
                  </label>
                </div>
              </details>
              {filtered && (
                <button
                  className="button"
                  onClick={() => {
                    setKind("");
                    setFirst(false);
                    setUnread(false);
                  }}
                >
                  {t("search.clear_filters")}
                </button>
              )}
            </>
          )}
          {!visible.length ? (
            <p className="muted" role="status">
              {events.length ? t("journey.none") : t("notifications.empty")}
            </p>
          ) : (
            <ul className="stack">
              {visible.map((event) => {
                const title = t(`notifications.${event.kind}`, {
                  space: event.workspace_name,
                });
                const date = new Date(event.created_at);
                const time = date.toLocaleString(getLanguage(), {
                  dateStyle: "medium",
                  timeStyle: "medium",
                });
                const pending =
                  open.isPending && open.variables.event.id === event.id;
                return (
                  <li
                    key={event.id}
                    className={styles.event}
                    data-unread={!event.read || undefined}
                    aria-busy={pending}
                  >
                    <button
                      className="button"
                      disabled={open.isPending}
                      onClick={() => open.mutate({ event })}
                      aria-describedby={`event-${event.id}`}
                    >
                      {title}
                    </button>
                    <div id={`event-${event.id}`} className={styles.meta}>
                      {!event.read && <strong>{t("notifications.new")}</strong>}
                      {event.kind === "note_shared" &&
                        !!event.workspace_name.trim() && (
                          <span>{event.workspace_name}</span>
                        )}
                      <time className="muted" dateTime={date.toISOString()}>
                        {time}
                      </time>
                      {pending ? (
                        <span role="status">{t("notifications.loading")}</span>
                      ) : (
                        !event.read && (
                          <button
                            className="button"
                            disabled={open.isPending}
                            aria-label={[
                              t("journey.mark"),
                              title,
                              event.kind === "note_shared"
                                ? event.workspace_name.trim()
                                : "",
                              time,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                            onClick={() =>
                              open.mutate({ event, markOnly: true })
                            }
                          >
                            {t("journey.mark")}
                          </button>
                        )
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : null}
      {hosted && shown && feed.hasNextPage && (
        <button
          className="button"
          disabled={feed.isFetching || open.isPending}
          onClick={() => void feed.fetchNextPage()}
        >
          {t("search.load_more_results")}
        </button>
      )}
      {open.error && (
        <p className="error" role="alert">
          {open.error.message}
        </p>
      )}
    </>
  );
}

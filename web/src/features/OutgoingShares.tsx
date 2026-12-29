import { useState } from "react";
import { Link } from "wouter";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "../lib/api";
import { useOwner } from "../lib/query";
import { outgoingShares, type OutgoingGrant } from "../lib/collaborationApi";
import { t } from "../lib/i18n";
import { fold } from "../lib/text";
import { useConfirm } from "../components/core/ConfirmDialog";
import { useRemovalFocus } from "./focus";
import { formatWhen } from "./format";
import { ErrorLine } from "./SettingsParts";
export function OutgoingShares() {
  const owner = useOwner(),
    client = useQueryClient();
  const [filter, setFilter] = useState("");
  const [confirm, dialog] = useConfirm();
  const { removing, fallback } = useRemovalFocus();
  const query = useInfiniteQuery({
    queryKey: ["outgoing-shares", owner],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => outgoingShares(pageParam),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
  const revoke = useMutation({
    mutationFn: (grant: OutgoingGrant) =>
      api.unshareNote(grant.note_id, grant.user_id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["outgoing-shares", owner] });
      void client.invalidateQueries({ queryKey: ["note-shares"] });
    },
  });
  const grants = query.data?.pages.flatMap((page) => page.grants) ?? [];
  const shown = grants.filter((grant) =>
    fold(
      `${grant.username ?? ""} ${grant.email ?? ""} ${grant.title}`,
    ).includes(fold(filter)),
  );
  return (
    <section>
      <h2 ref={fallback} tabIndex={-1}>
        {t("sharing.outgoing")}
      </h2>
      <p>{t("sharing.membership_remains")}</p>
      {grants.length > 0 && (
        <input
          className="field"
          type="search"
          aria-label={t("sharing.filter")}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      )}
      <ul data-rows>
        {shown.map((grant) => {
          const recipient = grant.username || grant.email || grant.user_id;
          const title = grant.title || t("vocabulary.untitled_note");
          return (
            <li key={grant.note_id + ":" + grant.user_id}>
              <Link href={"/n/" + grant.note_id}>{title}</Link> · {recipient} ·{" "}
              {t(
                grant.role === "editor"
                  ? "collaboration.can_edit"
                  : "collaboration.can_view",
              )}
              {grant.expires_at && (
                <>
                  {" "}
                  ·{" "}
                  {t("sharing.expires", {
                    date: formatWhen(grant.expires_at),
                  })}
                </>
              )}{" "}
              <button
                className="button"
                data-remove
                aria-label={`${t("collaboration.remove_access")} · ${title} · ${recipient}`}
                disabled={revoke.isPending}
                onClick={async (event) => {
                  const opener = event.currentTarget;
                  if (
                    await confirm({
                      opener,
                      title: t("collaboration.remove_access"),
                      body: (
                        <>
                          <p>
                            {t("collaboration.remove_from_note", {
                              recipient,
                              note: title,
                            })}
                          </p>
                          <p>{t("sharing.membership_remains")}</p>
                        </>
                      ),
                      confirmLabel: t("collaboration.remove_access"),
                      danger: true,
                    })
                  ) {
                    removing(opener);
                    revoke.mutate(grant);
                  }
                }}
              >
                {t("collaboration.remove_access")}
              </button>
            </li>
          );
        })}
      </ul>
      {query.isSuccess && !query.hasNextPage && !grants.length && (
        <p className="muted">{t("sharing.none")}</p>
      )}
      {grants.length > 0 && !shown.length && (
        <p role="status">{t("sharing.no_match")}</p>
      )}
      {query.isPending && <p role="status">{t("app.opening")}</p>}
      <ErrorLine
        error={query.error}
        onRetry={
          query.isFetchNextPageError ? query.fetchNextPage : query.refetch
        }
      />
      <ErrorLine error={revoke.error} />
      {query.hasNextPage && (
        <button
          className="button"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t("search.load_more_results")}
        </button>
      )}
      {dialog}
    </section>
  );
}

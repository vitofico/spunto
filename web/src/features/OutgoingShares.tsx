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
  return (
    <section>
      <h2 ref={fallback} tabIndex={-1}>
        {t("sharing.outgoing")}
      </h2>
      <p>{t("sharing.membership_remains")}</p>
      <input
        className="field"
        type="search"
        aria-label={t("sharing.filter")}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <ul data-rows>
        {grants
          .filter((grant) =>
            `${grant.username ?? ""} ${grant.email ?? ""} ${grant.title}`
              .toLocaleLowerCase()
              .includes(filter.toLocaleLowerCase()),
          )
          .map((grant) => (
            <li key={grant.note_id + ":" + grant.user_id}>
              <Link href={"/n/" + grant.note_id}>
                {grant.title || t("vocabulary.untitled_note")}
              </Link>{" "}
              · {grant.username || grant.email || grant.user_id} ·{" "}
              {t(
                grant.role === "editor"
                  ? "collaboration.can_edit"
                  : "collaboration.can_view",
              )}
              {grant.expires_at && <> · {formatWhen(grant.expires_at)}</>}{" "}
              <button
                className="button"
                data-remove
                disabled={revoke.isPending}
                onClick={async (event) => {
                  const opener = event.currentTarget;
                  if (
                    await confirm({
                      opener,
                      title: t("collaboration.remove_access"),
                      body: t("sharing.membership_remains"),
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
          ))}
      </ul>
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

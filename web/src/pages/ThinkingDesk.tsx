import { useEffect, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Loading } from "../components/core/PageState";
import { NotFound } from "../components/core/NotFound";
import { Icon } from "../components/core/Icon";
import { useToast } from "../components/core/Toast";
import CommandResult from "../features/CommandResult";
import {
  dedicatedDesk,
  deskChoices,
  deskListing,
  deskWorkspace,
} from "../features/thinkingDeskData";
import { DecisionCommand } from "../features/DecisionJournal";
import { outputText, record, validComponent } from "../features/vocabularyData";
import type { CommandOrigin } from "../features/Slots";
import { api } from "../lib/api";
import { t, useLanguage } from "../lib/i18n";
import { isBundledPlugin } from "../lib/localizePlugins";
import {
  useManifest,
  useOwner,
  useWorkspaceRole,
  useBrowserOnline,
} from "../lib/query";
import { fold } from "../lib/text";
import type { Args, Schema } from "../lib/types";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import styles from "./ThinkingDesk.module.css";

const root = "/thinking-desk";
const deskTitle = () => t("plugin.thinking-desk.name");
const commandOrigin = { plugin: "thinking-desk", command: "desk" };
const loadDesk = (args: Args) => api.command("thinking-desk", "desk", args);

export default function ThinkingDesk({ desk }: { desk?: string }) {
  useLanguage();
  const manifest = useManifest();
  const owner = useOwner();
  const role = useWorkspaceRole();
  const plugin = manifest.data?.plugins.find(
    (item) =>
      item.id === "thinking-desk" &&
      isBundledPlugin(item) &&
      (item.state === "enabled" || item.state === undefined),
  );
  if (role !== "owner" || !owner) return <NotFound />;
  if (manifest.isPending)
    return <Loading query={manifest}>{t("app.opening")}</Loading>;
  if (manifest.isError)
    return (
      <DeskFrame title={deskTitle()}>
        <DeskError error={manifest.error} retry={manifest.refetch} />
      </DeskFrame>
    );
  if (!plugin || (desk && desk !== "new" && !/^[\da-f-]{36}$/i.test(desk)))
    return <NotFound />;
  return desk ? (
    <OpenDesk
      key={owner + "/" + desk}
      desk={desk}
      modern={dedicatedDesk(plugin)}
    />
  ) : (
    <DeskLanding key={owner} />
  );
}

function DeskLanding() {
  const online = useBrowserOnline();
  const search = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState("");
  const [alphabetical, setAlphabetical] = useState(false);
  const language = useLanguage();
  const owner = useOwner();
  const listing = useInfiniteQuery({
    queryKey: ["thinking-desk", owner, language],
    queryFn: ({ pageParam }) =>
      loadDesk(pageParam ? { cursor: pageParam } : {}),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (value) => deskListing(value).after,
    gcTime: 0,
    staleTime: (query) =>
      query.state.data?.pages.some((value) => deskListing(value).desks.length)
        ? 0
        : Infinity,
  });
  const first = listing.data?.pages[0];
  const desks = new Map(
    listing.data?.pages
      .flatMap((value) => deskListing(value).desks)
      .map((desk) => [desk.id, desk.title]),
  );
  const words = fold(filter.trim()).split(/\s+/);
  const visible = [...desks].filter(([, title]) => {
    const normalized = fold(title);
    return words.every((word) => normalized.includes(word));
  });
  if (alphabetical)
    visible.sort(([, a], [, b]) =>
      a.localeCompare(b, language, { sensitivity: "base" }),
    );
  return (
    <DeskFrame title={deskTitle()}>
      {!online && <p role="status">{t("ask.offline")}</p>}
      {online && listing.isPending && (
        <Loading query={listing}>{t("app.opening")}</Loading>
      )}
      {desks.size > 0 ? (
        <>
          <div className={styles.actions}>
            <h2>{t("thinkingdesk.resume")}</h2>
            {online && (
              <Link className="button primary" href={root + "/new"}>
                {t("thinkingdesk.new")}
              </Link>
            )}
          </div>
          <div className={styles.controls}>
            <input
              ref={search}
              type="search"
              className="field"
              placeholder={t("thinking.desk_search")}
              aria-label={t("thinking.desk_search")}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            {filter && (
              <button
                onClick={() => {
                  setFilter("");
                  search.current?.focus();
                }}
              >
                {t("thinking.clear")}
              </button>
            )}
            <label>
              <input
                type="checkbox"
                checked={alphabetical}
                onChange={(event) => setAlphabetical(event.target.checked)}
              />
              {t("thinking.desk_alpha")}
            </label>
            <button
              disabled={!online || listing.isFetching}
              onClick={() => void listing.refetch()}
            >
              {t("thinking.refresh")}
            </button>
          </div>
          <p role="status" className="muted">
            {visible.length === 0
              ? t("thinking.desk_empty")
              : visible.length +
                " / " +
                desks.size +
                (listing.hasNextPage ? "+" : "")}
          </p>
          <ul className={styles.desks}>
            {visible.map(([id, title]) => (
              <li key={id}>
                {online ? (
                  <Link href={root + "/" + encodeURIComponent(id)}>
                    {title}
                  </Link>
                ) : (
                  <span>{title}</span>
                )}
              </li>
            ))}
          </ul>
          {listing.hasNextPage && (
            <button
              disabled={!online || listing.isFetching}
              onClick={() => void listing.fetchNextPage()}
            >
              {listing.isFetchingNextPage
                ? t("app.opening")
                : t("thinkingdesk.more")}
            </button>
          )}
        </>
      ) : (
        first !== undefined && <DeskContent value={first} />
      )}
      {listing.error && (
        <DeskError
          error={listing.error}
          retry={
            desks.size && listing.hasNextPage
              ? listing.fetchNextPage
              : listing.refetch
          }
        />
      )}
    </DeskFrame>
  );
}

function OpenDesk({ desk, modern }: { desk: string; modern: boolean }) {
  const owner = useOwner();
  const isNew = desk === "new";
  const deskData = useQuery({
    queryKey: ["thinking-desk", owner, desk],
    queryFn: () =>
      loadDesk(isNew ? (modern ? { action: "new" } : {}) : { desk_id: desk }),
    gcTime: 0,
    staleTime: Infinity,
  });
  if (deskData.isPending)
    return (
      <DeskFrame title={deskTitle()} back>
        <Loading query={deskData}>{t("app.opening")}</Loading>
      </DeskFrame>
    );
  if (deskData.isError)
    return (
      <DeskFrame title={deskTitle()} back>
        <DeskError error={deskData.error} retry={deskData.refetch} />
      </DeskFrame>
    );
  return <DeskContent value={deskData.data} desk={desk} />;
}

export function SnapshotDecision({ seed }: { seed: unknown }) {
  const manifest = useManifest();
  const role = useWorkspaceRole();
  const online = useBrowserOnline();
  const journal = manifest.data?.plugins.find(
    (item) =>
      item.id === "decision-journal" &&
      isBundledPlugin(item) &&
      (item.state === undefined || item.state === "enabled"),
  );
  if (
    role !== "owner" ||
    !journal?.contributes?.commands?.some(
      (item) => item.id === "record-decision",
    ) ||
    !record(seed) ||
    typeof seed.note_id !== "string" ||
    typeof seed.rationale !== "string"
  )
    return null;
  const args = { note_id: seed.note_id };
  const rationale = [...seed.rationale].slice(0, 700).join("");
  return (
    <DecisionCommand
      id="record-decision"
      args={args}
      disabled={!online}
      label={t("plugin.decision-journal.commands.record-decision.title")}
      load={async () => {
        const result = await api.command(
          "decision-journal",
          "record-decision",
          args,
        );
        if (!validComponent(result) || result.type !== "form") return result;
        const schema = result.schema as Schema;
        const fields = schema.properties;
        if (!fields?.rationale || fields.note_id?.default !== args.note_id)
          return result;
        return {
          ...result,
          schema: {
            ...schema,
            properties: {
              ...fields,
              rationale: { ...fields.rationale, default: rationale },
            },
          },
        };
      }}
    />
  );
}

function DeskContent({ value, desk }: { value: unknown; desk?: string }) {
  const [, navigate] = useLocation();
  const toast = useToast();
  const [seed, setSeed] = useState<unknown>();
  const initial = deskWorkspace(value);
  const [choiceVersion, setChoiceVersion] = useState(0);
  const [title, setTitle] = useState(initial?.title);
  const initialChoice = initial ? value : deskChoices(value);
  const pageValue = useRef(initialChoice).current;
  const origin = useRef({
    ...commandOrigin,
    args: initial ? { desk_id: initial.id } : undefined,
  }).current;
  const pageActions = {
    route(args: Args, from: CommandOrigin | undefined) {
      if (typeof args.desk_id === "string") {
        if (args.desk_id === initial?.id) return false;
        navigate(root + "/" + encodeURIComponent(args.desk_id));
      } else if (from?.command === "edit" && recordStart(from.args)) {
        setChoiceVersion((version) => version + 1);
      } else {
        navigate(args.action === "new" ? root + "/new" : root);
      }
      return true;
    },
    changed(next: unknown, command: string, args?: Args) {
      setSeed(
        command === "edit" && args?.action === "snapshot" && record(next)
          ? next.decision_seed
          : undefined,
      );
      const current = deskWorkspace(next);
      if (current) {
        setTitle(current.title);
        if (!initial)
          navigate(root + "/" + encodeURIComponent(current.id), {
            replace: desk === "new",
          });
      } else if (command === "edit" && args?.action === "delete") {
        toast.show({ message: outputText(next) });
        navigate(root, { replace: true });
      }
    },
  };
  const content = (
    <CommandResult
      key={choiceVersion}
      value={pageValue}
      origin={origin}
      deskPage={pageActions}
    />
  );
  if (!desk) return content;
  return (
    <DeskFrame title={title ?? t("thinkingdesk.new")} back>
      {content}
      {seed != null && <SnapshotDecision seed={seed} />}
    </DeskFrame>
  );
}

function recordStart(args: Args | undefined) {
  return args?.action === "start" && typeof args.title !== "string";
}

function DeskFrame({
  title,
  back = false,
  children,
}: {
  title: string;
  back?: boolean;
  children: ReactNode;
}) {
  useDocumentTitle(title);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <div className={styles.frame}>
      {back && (
        <Link className={styles.back} href={root}>
          <Icon name="back" /> {deskTitle()}
        </Link>
      )}
      <h1 className="page-title" tabIndex={-1} ref={heading}>
        {title}
      </h1>
      {children}
    </div>
  );
}

function DeskError({ error, retry }: { error: Error; retry: () => unknown }) {
  return (
    <>
      <p className="error" role="alert">
        {error.message}
      </p>
      <button onClick={() => void retry()}>{t("app.try_again")}</button>
    </>
  );
}

import { usePinnedSearches } from "../lib/useSavedSearches";
import { useDueDecisionPin } from "../lib/dueDecisionPin";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { useToast } from "../components/core/Toast";
import { api } from "../lib/api";
import { t, useLanguage } from "../lib/i18n";
import { useWorkspaceRole } from "../lib/query";
import { searchAddress } from "../lib/savedSearches";
import type { Manifest } from "../lib/types";
import { activePlugins, usePlugins } from "./TimelineSlots";
import styles from "./Feature.module.css";

export default function PluginRailViews({ close }: { close?: () => void }) {
  useLanguage();
  const manifest = usePlugins();
  const [duePinned] = useDueDecisionPin();
  const searches = usePinnedSearches();
  const due =
    duePinned &&
    activePlugins(manifest.data?.plugins).some(
      (plugin) => plugin.id === "decision-journal",
    );
  const hidden = manifest.data?.hidden_views ?? [];
  const owner = useWorkspaceRole() === "owner";
  const toast = useToast();
  const [location] = useLocation();
  const address = useSearch();
  const client = useQueryClient();
  const [more, setMore] = useState(false);
  const pin = useMutation({
    mutationFn: (id: string) =>
      api.saveSettings({ hidden_views: hidden.filter((v) => v !== id) }),
    onSuccess: (data) => {
      client.setQueryData(["settings"], data);
      client.setQueryData<Manifest>(
        ["manifest"],
        (prior) => prior && { ...prior, hidden_views: data.hidden_views },
      );
      void client.invalidateQueries({ queryKey: ["manifest"] });
    },
    onError: (error) => toast.show({ message: error.message }),
  });
  const views = activePlugins(manifest.data?.plugins)
    .filter((plugin) => plugin.id !== "decision-journal")
    .flatMap((p) =>
      (p.contributes?.views ?? [])
        .slice(0, 1)
        .map((v) => ({ ...v, plugin: p.id, key: `${p.id}/${v.id}` })),
    );
  const review = activePlugins(manifest.data?.plugins).some((plugin) =>
    ["duplicates", "label-gardener"].includes(plugin.id),
  );
  if (!views.length && !review && !due && !searches.length) return null;
  const href = (v: (typeof views)[number]) =>
    `/v/${encodeURIComponent(v.plugin)}/${encodeURIComponent(v.id)}`;
  return (
    <nav className={styles.railGroup} aria-label={t("slots.views")}>
      <h3>{t("slots.views")}</h3>
      {searches.map((search) => (
        <Link
          key={search.id}
          href={search.query}
          onClick={close}
          aria-current={
            location === "/search" && searchAddress(address) === search.query
              ? "page"
              : undefined
          }
        >
          {search.name}
        </Link>
      ))}
      {due && (
        <Link
          href="/decisions?due=1"
          onClick={close}
          aria-current={
            location === "/decisions" &&
            new URLSearchParams(address).get("due") === "1"
              ? "page"
              : undefined
          }
        >
          {t("decisions.only_due")}
        </Link>
      )}
      {review && (
        <Link
          href="/review"
          onClick={close}
          aria-current={location === "/review" ? "page" : undefined}
        >
          {t("review.review")}
        </Link>
      )}
      {views
        .filter((v) => !hidden.includes(v.key))
        .map((v) => (
          <Link
            key={v.key}
            href={href(v)}
            onClick={close}
            aria-current={location === href(v) ? "page" : undefined}
          >
            {v.title}
          </Link>
        ))}
      {views.some((v) => hidden.includes(v.key)) && (
        <>
          <button onClick={() => setMore(!more)} aria-expanded={more}>
            {t(more ? "plugins.show_fewer_views" : "plugins.show_more_views")}
          </button>
          {more &&
            views
              .filter((v) => hidden.includes(v.key))
              .map((v) => (
                <div key={v.key} className={styles.row}>
                  <Link
                    href={href(v)}
                    onClick={close}
                    aria-current={location === href(v) ? "page" : undefined}
                  >
                    {v.title}
                  </Link>
                  {owner && (
                    <button
                      aria-label={`${t("slots.pin")} · ${v.title}`}
                      onClick={() => pin.mutate(v.key)}
                      disabled={pin.isPending}
                    >
                      {t("slots.pin")}
                    </button>
                  )}
                </div>
              ))}
        </>
      )}
    </nav>
  );
}

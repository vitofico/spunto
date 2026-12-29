import { browserSpaceScope } from "./browserSpaceScope";
export type SavedSearch = {
  id: string;
  name: string;
  query: string;
  pinned: boolean;
};
/** The rail has room for this many; the rest stay in the list on the Search page. */
export const maxPinnedSearches = 5;
export const searchStorageKey = (owner: string) =>
  `spunto:searches:v1:${encodeURIComponent(browserSpaceScope(owner))}`;
export function searchAddress(search: string) {
  const input = new URLSearchParams(search);
  const output = new URLSearchParams();
  for (const key of ["q", "from", "to", "archived", "sort"]) {
    const value = input.get(key);
    if (value) output.set(key, value);
  }
  return "/search?" + output;
}
export function readSavedSearches(
  storage: Storage,
  owner: string,
): SavedSearch[] {
  try {
    const items: unknown = JSON.parse(
      storage.getItem(searchStorageKey(owner)) ?? "[]",
    );
    return Array.isArray(items)
      ? items
          .filter(
            (item): item is SavedSearch =>
              item &&
              typeof item.id === "string" &&
              typeof item.name === "string" &&
              item.name.length <= 80 &&
              typeof item.query === "string" &&
              item.query.startsWith("/search?") &&
              item.query.length <= 8000 &&
              Array.from(
                new URLSearchParams(item.query.slice(8)).get("q") ?? "",
              ).length <= 500 &&
              searchAddress(item.query.slice(8)) === item.query &&
              typeof item.pinned === "boolean",
          )
          .slice(0, 30)
      : [];
  } catch {
    return [];
  }
}

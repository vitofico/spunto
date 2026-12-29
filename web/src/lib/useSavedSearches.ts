import { useEffect, useState } from "react";
import { useOwner } from "./query";
import {
  maxPinnedSearches,
  readSavedSearches,
  type SavedSearch,
} from "./savedSearches";
export function usePinnedSearches() {
  const owner = useOwner();
  const [state, setState] = useState<{
    owner: string | null;
    items: SavedSearch[];
  }>({ owner: null, items: [] });
  useEffect(() => {
    const read = () => {
      try {
        setState({
          owner,
          items: owner
            ? readSavedSearches(localStorage, owner)
                .filter((item) => item.pinned)
                .slice(0, maxPinnedSearches)
            : [],
        });
      } catch {
        setState({ owner, items: [] });
      }
    };
    read();
    window.addEventListener("storage", read);
    window.addEventListener("spunto:searches", read);
    return () => {
      window.removeEventListener("storage", read);
      window.removeEventListener("spunto:searches", read);
    };
  }, [owner]);
  return state.owner === owner ? state.items : [];
}

import { browserSpaceScope } from "./browserSpaceScope";
import { useSyncExternalStore } from "react";
import { useOwner } from "./query";
const key = (owner: string) =>
  `spunto:due-decisions:${encodeURIComponent(browserSpaceScope(owner))}`;
function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener("spunto:due-pin", listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener("spunto:due-pin", listener);
  };
}
export function useDueDecisionPin() {
  const owner = useOwner();
  const pinned = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return !!owner && localStorage.getItem(key(owner)) === "1";
      } catch {
        return false;
      }
    },
    () => false,
  );
  return [
    pinned,
    (value: boolean) => {
      if (!owner) return;
      try {
        localStorage.setItem(key(owner), value ? "1" : "0");
        window.dispatchEvent(new Event("spunto:due-pin"));
      } catch {
        /* The preference cannot be retained when device storage is unavailable. */
      }
    },
  ] as const;
}

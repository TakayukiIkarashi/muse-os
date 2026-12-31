import { useSyncExternalStore } from "react";

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = matchMedia(query);
      list.addEventListener("change", listener);
      return () => list.removeEventListener("change", listener);
    },
    () => matchMedia(query).matches,
  );
}

export const MOBILE_QUERY = "(max-width: 719px)";
export const useMobile = () => useMedia(MOBILE_QUERY);
export const isMobile = () => matchMedia(MOBILE_QUERY).matches;

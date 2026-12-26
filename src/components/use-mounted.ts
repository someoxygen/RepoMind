import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** False during SSR and hydration, true afterwards (no hydration mismatch). */
export function useMounted(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

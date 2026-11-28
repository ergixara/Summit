import { useSyncExternalStore } from "react";
import { getState, load, subscribe } from "./index";

/**
 * Everything pages need, loaded once and shared across routes. Pages depend only
 * on this hook and the DataProvider contract; authentication stays on the server.
 */
export function useSummitData() {
  const state = useSyncExternalStore(subscribe, getState, getState);
  return { ...state, retry: () => void load() };
}
export const useDataSource = () => useSummitData().source;

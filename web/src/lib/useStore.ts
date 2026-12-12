import { useSyncExternalStore } from 'react';
import { store } from './store';

/** Re-render when the store changes. Components read straight from `store`. */
export function useStore(): typeof store {
  useSyncExternalStore(store.subscribe, store.getVersion);
  return store;
}

/** The current hash route (#ranking, #films, #discover, #stats). */
export const VIEWS = ['ranking', 'films', 'stats', 'discover', 'leaderboard', 'taste'] as const;
export type View = (typeof VIEWS)[number];
const subscribeHash = (fn: () => void) => {
  window.addEventListener('hashchange', fn);
  return () => window.removeEventListener('hashchange', fn);
};
export function useRoute(): View {
  const h = useSyncExternalStore(subscribeHash, () => location.hash.slice(1));
  return (VIEWS as readonly string[]).includes(h) ? (h as View) : 'ranking';
}

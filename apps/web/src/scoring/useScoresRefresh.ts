import { useEffect } from "react";
import { useDraftChannel } from "../realtime/useDraftChannel";

/** While a round is live and the realtime socket is down, refetch this often. */
export const POLL_MS = 60_000;

/**
 * Keeps a scores page fresh: refetch on `scores_updated` (and on every (re)connect, since events
 * may have been missed); poll only while a round is `live` and the socket is down.
 */
export function useScoresRefresh(seasonId: string, reload: () => void, live: boolean): void {
  const connection = useDraftChannel(seasonId, {
    onEvent: () => {},
    onConnected: reload,
    onScoresUpdated: reload,
  });
  useEffect(() => {
    if (!live || connection === "connected") return;
    const id = setInterval(reload, POLL_MS);
    return () => clearInterval(id);
  }, [live, connection, reload]);
}

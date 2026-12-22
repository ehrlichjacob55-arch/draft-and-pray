/**
 * Commissioner roster exceptions (docs/design/10 §4.6). The repository checks the rules and commits
 * each change with its AUDIT item; scores are recomputed afterwards.
 */
import {
  rosterExceptionRequest,
  rosterTransactionsResponse,
  undoRosterExceptionRequest,
  type RosterTransactionsResponse,
} from "@dnp/contract";
import {
  applyRosterException,
  loadSeason,
  rosterUndoBlocker,
  undoRosterException,
  type Dynamo,
  type SeasonSnapshot,
} from "@dnp/db";
import type { Hono } from "hono";
import type { AppEnv } from "../http/auth";
import { loadSeasonMeta, requireCommissioner } from "../http/authz";
import { parseBody } from "../http/errors";
import type { Publisher } from "../realtime/types";
import { logError } from "../redact";
import { scoresPublisher } from "./publish";
import { recomputeSeason } from "./recompute";

export interface RosterRouteDeps {
  db: Dynamo;
  now: () => Date;
  publisher: Publisher;
}

/** The history, newest first, with names resolved and no user ids. */
export function buildRosterTransactions(snap: SeasonSnapshot): RosterTransactionsResponse {
  const teams = new Map(snap.teams.map((t) => [t.teamId, t.name]));
  const players = new Map(snap.players.map((p) => [p.playerId, p.name]));
  const named = (playerId: string) => ({ playerId, name: players.get(playerId) ?? playerId });
  return rosterTransactionsResponse.parse({
    draftComplete: snap.draft?.status === "complete",
    transactions: [...snap.txns]
      .sort((a, b) => b.at.localeCompare(a.at) || b.txnId.localeCompare(a.txnId))
      .map((t) => {
        const blocker = rosterUndoBlocker(t, snap.txns, snap.rounds);
        return {
          txnId: t.txnId,
          teamId: t.teamId,
          teamName: teams.get(t.teamId) ?? "",
          slot: t.slot,
          playerOut: named(t.playerOutId),
          playerIn: named(t.playerInId),
          effectiveRound: t.effectiveRound,
          reason: t.reason,
          at: t.at,
          undoneAt: t.undoneAt ?? null,
          canUndo: blocker === null,
          undoBlockedReason: blocker?.message ?? null,
        };
      }),
  });
}

export function registerRosterRoutes(app: Hono<AppEnv>, deps: RosterRouteDeps) {
  const { db, now, publisher } = deps;

  const commissioner = async (seasonId: string, user: AppEnv["Variables"]["user"]) => {
    const season = await loadSeasonMeta(db, seasonId);
    await requireCommissioner(db, season.leagueId, user);
    return season;
  };
  const view = async (seasonId: string) =>
    buildRosterTransactions(await loadSeason(db, seasonId, { consistentRead: true }));
  /**
   * Recompute (best-effort; the next ingest run catches up), then tell clients once even when no
   * points moved, because the rosters did.
   */
  const rostersChanged = async (seasonId: string) => {
    try {
      await recomputeSeason(db, seasonId, async () => {}, now());
    } catch (err) {
      logError("Recompute after a roster exception failed", err, { seasonId });
    }
    await scoresPublisher(publisher, seasonId, now)();
  };

  app.get("/seasons/:seasonId/roster-transactions", async (c) => {
    const season = await commissioner(c.req.param("seasonId"), c.get("user"));
    return c.json(await view(season.seasonId));
  });

  app.post("/seasons/:seasonId/roster-transactions", async (c) => {
    const user = c.get("user");
    const season = await commissioner(c.req.param("seasonId"), user);
    const body = await parseBody(c, rosterExceptionRequest);
    await applyRosterException(db, {
      ...body,
      seasonId: season.seasonId,
      actorUserId: user.sub,
      now: now().toISOString(),
    });
    await rostersChanged(season.seasonId);
    return c.json(await view(season.seasonId));
  });

  app.post("/seasons/:seasonId/roster-transactions/:txnId/undo", async (c) => {
    const user = c.get("user");
    const season = await commissioner(c.req.param("seasonId"), user);
    const { reason } = await parseBody(c, undoRosterExceptionRequest);
    await undoRosterException(db, {
      seasonId: season.seasonId,
      txnId: c.req.param("txnId"),
      reason,
      actorUserId: user.sub,
      now: now().toISOString(),
    });
    await rostersChanged(season.seasonId);
    return c.json(await view(season.seasonId));
  });
}

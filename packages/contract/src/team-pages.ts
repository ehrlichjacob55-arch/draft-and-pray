/**
 * Team page, player page and commissioner audit log (docs/design/06 §6, §7, 10 §3 A9).
 * Visible to league members (audit: commissioner only). Team names and NFL player names only:
 * never owner names, emails or user ids.
 */
import { z } from "zod";
import { position, slotName } from "./draft";
import { playoffCode, roundStatus, breakdownEntry } from "./overrides";

/** A rostered player's NFL-team state: `bye` = resting, `out` = eliminated. */
export const playerStatus = z.enum(["alive", "bye", "out"]);
export type PlayerStatus = z.infer<typeof playerStatus>;

export const teamPageRound = z.object({
  round: z.number().int(),
  code: playoffCode,
  status: roundStatus,
});

/** One round of one roster slot. */
export const teamSlotRound = z.object({
  round: z.number().int(),
  /** Points the slot's player scored in the round; null while there is no score ("—"). */
  points: z.number().nullable(),
  /** True until the round is finalized (shown with `*`). */
  provisional: z.boolean(),
  /** The player's team had a bye this round (Wild Card only). */
  bye: z.boolean(),
  /** The player holding the slot in this round (differs from the slot's current player after a roster exception). */
  playerId: z.string().nullable(),
});
export type TeamSlotRound = z.infer<typeof teamSlotRound>;

export const teamSlot = z.object({
  slot: slotName,
  /** Null while the slot is still empty (the draft is not finished). */
  player: z
    .object({
      playerId: z.string(),
      name: z.string(),
      position,
      nflTeam: z.string(),
      status: playerStatus,
    })
    .nullable(),
  /** Everyone who holds or held the slot, by `fromRound` (more than one after a roster exception). */
  holders: z.array(
    z.object({
      playerId: z.string(),
      name: z.string(),
      nflTeam: z.string(),
      position,
      fromRound: z.number().int(),
    }),
  ),
  rounds: z.array(teamSlotRound),
});
export type TeamSlot = z.infer<typeof teamSlot>;

/** GET /seasons/:seasonId/teams/:teamId */
export const teamPageResponse = z.object({
  teamId: z.string(),
  teamName: z.string(),
  rank: z.number().int(),
  tied: z.boolean(),
  total: z.number(),
  playersAlive: z.number().int(),
  playersTotal: z.number().int(),
  rounds: z.array(teamPageRound),
  slots: z.array(teamSlot),
});
export type TeamPageResponse = z.infer<typeof teamPageResponse>;

export const playerGame = z.object({
  gameId: z.string(),
  round: z.number().int(),
  code: playoffCode,
  roundStatus,
  /** The opponent's NFL abbreviation. */
  opponent: z.string(),
  home: z.boolean(),
  /** The player's team score and the opponent's. */
  score: z.object({ team: z.number(), opponent: z.number() }),
  /** Provider game status: scheduled, in_progress or final. */
  status: z.string(),
  /** Effective stat counts (provider stats with the commissioner's overrides applied). */
  stats: z.record(z.string(), z.number()),
  /** Overridden keys only: the provider's value and the value now scored. */
  overridden: z.record(z.string(), z.object({ from: z.number(), to: z.number() })),
  breakdown: z.array(breakdownEntry),
  /** The stored points for this game; null until computed. */
  points: z.number().nullable(),
});
export type PlayerGame = z.infer<typeof playerGame>;

/** GET /seasons/:seasonId/players/:playerId */
export const playerPageResponse = z.object({
  playerId: z.string(),
  name: z.string(),
  position,
  nflTeam: z.string(),
  status: playerStatus,
  /** The team that owns the player (by the draft or by a roster exception). */
  draftedBy: z.object({ teamId: z.string(), teamName: z.string() }).nullable(),
  /** Set when a roster exception added the player: the first round that counts. */
  addedFromRound: z.number().int().nullable(),
  /** Set when a roster exception replaced the player: the first round that no longer counts. */
  replacedFromRound: z.number().int().nullable(),
  total: z.number(),
  games: z.array(playerGame),
});
export type PlayerPageResponse = z.infer<typeof playerPageResponse>;

export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 100;

export const auditEvent = z.object({
  id: z.string(),
  at: z.string(),
  action: z.string(),
  /** "Commissioner", a team name, or "System": never a name, email or user id. */
  actor: z.string(),
  /** Ids and values of the action; team, player and game names are added server-side. */
  details: z.record(z.string(), z.unknown()),
});
export type AuditEvent = z.infer<typeof auditEvent>;

/** GET /seasons/:seasonId/audit?limit=&cursor= (commissioner), newest first. */
export const auditResponse = z.object({
  events: z.array(auditEvent),
  /** Opaque; pass it back as `cursor` for the next (older) page. Null on the last page. */
  nextCursor: z.string().nullable(),
});
export type AuditResponse = z.infer<typeof auditResponse>;

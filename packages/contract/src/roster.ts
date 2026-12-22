/**
 * Roster exceptions (docs/design/10 §4.6): the commissioner replaces the player in a team's slot
 * from a round on. Commissioner only; responses carry team and NFL player names, no user ids.
 */
import { z } from "zod";
import { slotName } from "./draft";
import { REASON_MAX } from "./overrides";

const reason = z
  .string()
  .trim()
  .min(1, "A reason is required")
  .max(REASON_MAX, `The reason must be at most ${REASON_MAX} characters`);

/** POST /seasons/:seasonId/roster-transactions */
export const rosterExceptionRequest = z.object({
  teamId: z.string().min(1),
  slot: slotName,
  playerInId: z.string().min(1),
  /** Who the client believes holds the slot in `effectiveRound` (stale-tab guard). */
  expectedPlayerOutId: z.string().min(1),
  /** 1 = Wild Card ... 4 = Super Bowl. */
  effectiveRound: z.number().int().min(1).max(4),
  reason,
});
export type RosterExceptionRequest = z.infer<typeof rosterExceptionRequest>;

/** POST /seasons/:seasonId/roster-transactions/:txnId/undo */
export const undoRosterExceptionRequest = z.object({ reason });
export type UndoRosterExceptionRequest = z.infer<typeof undoRosterExceptionRequest>;

const named = z.object({ playerId: z.string(), name: z.string() });

export const rosterTransaction = z.object({
  txnId: z.string(),
  teamId: z.string(),
  teamName: z.string(),
  slot: slotName,
  playerOut: named,
  playerIn: named,
  effectiveRound: z.number().int(),
  reason: z.string(),
  /** When it was applied. */
  at: z.string(),
  undoneAt: z.string().nullable(),
  canUndo: z.boolean(),
  /** Why it cannot be undone now; null when it can. */
  undoBlockedReason: z.string().nullable(),
});
export type RosterTransaction = z.infer<typeof rosterTransaction>;

/** GET /seasons/:seasonId/roster-transactions (and the response of both writes), newest first. */
export const rosterTransactionsResponse = z.object({
  /** Exceptions are only possible once the draft is complete. */
  draftComplete: z.boolean(),
  transactions: z.array(rosterTransaction),
});
export type RosterTransactionsResponse = z.infer<typeof rosterTransactionsResponse>;

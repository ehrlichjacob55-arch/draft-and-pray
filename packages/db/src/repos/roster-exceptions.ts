/**
 * Roster exceptions (docs/design/10 §4.6): the commissioner replaces the player in a team's slot
 * from a round on, or undoes that. Each is one transaction holding its AUDIT item; the rules are
 * checked on a consistent season read and re-asserted by conditions, so a race cannot break them.
 */
import { isEligibleForSlot, rosterSlotsForRound, type PlayoffRound, type Slot } from "@dnp/domain";
import type { Dynamo } from "../client";
import {
  DomainError,
  TransactionConflictError,
  transactWrite,
  type TransactItems,
} from "../errors";
import { newId } from "../ids";
import type { RosterEntryItem, RosterTxnItem, RoundItem } from "../items";
import { draftKey, playerKey, rosterEntryKey, txnKey } from "../keys";
import { auditPut } from "./draft-lifecycle";
import { roundOpenCheck } from "./overrides";
import { loadSeason, type SeasonSnapshot } from "./season";

const ROUND_NAMES: Record<PlayoffRound, string> = {
  WC: "Wild Card",
  DIV: "Divisional",
  CONF: "Conference",
  SB: "Super Bowl",
};

/** The rounds a change from `effectiveRound` on would touch: that one and every later one. */
const roundsFrom = (effectiveRound: number): number[] =>
  [1, 2, 3, 4].filter((r) => r >= effectiveRound);

const finalizedFrom = (rounds: readonly RoundItem[], effectiveRound: number) =>
  rounds
    .filter((r) => r.round >= effectiveRound && r.status === "finalized")
    .sort((a, b) => a.round - b.round)[0];

const finalizedError = (code: PlayoffRound) =>
  new DomainError(
    "round_finalized",
    `The ${ROUND_NAMES[code]} round is finalized. Unfreeze the round first.`,
  );

const conflict = (message = "The rosters changed; refresh and try again.") =>
  new DomainError("conflict", message);

export interface ApplyRosterExceptionInput {
  seasonId: string;
  teamId: string;
  slot: Slot;
  playerInId: string;
  expectedPlayerOutId: string;
  effectiveRound: number;
  reason: string;
  actorUserId: string;
  now: string;
}

/** What the checks derived from the season, to be asserted again by the transaction. */
export interface RosterExceptionPlan {
  playerOutId: string;
  draftVersion: number;
  rosterVersion: number;
}

/** The rules of doc 10 §4.6 against one season read. Throws DomainError. */
export function planRosterException(
  snap: SeasonSnapshot,
  input: ApplyRosterExceptionInput,
): RosterExceptionPlan {
  const { teamId, slot, playerInId, effectiveRound } = input;
  if (snap.draft?.status !== "complete")
    throw new DomainError("draft_wrong_status", "The draft is not complete yet.");
  if (!snap.teams.some((t) => t.teamId === teamId))
    throw new DomainError("not_found", "Team not found");
  if (!Number.isInteger(effectiveRound) || effectiveRound < 1 || effectiveRound > 4)
    throw new DomainError("validation_error", "The round must be 1 to 4");
  const slotEntries = snap.rosterEntries.filter((e) => e.teamId === teamId && e.slot === slot);
  const holder = rosterSlotsForRound(slotEntries, effectiveRound).get(slot);
  if (!holder) throw conflict("That roster spot is empty.");
  if (holder.playerId !== input.expectedPlayerOutId)
    throw conflict("That roster spot now has a different player; refresh and try again.");
  const finalized = finalizedFrom(snap.rounds, effectiveRound);
  if (finalized) throw finalizedError(finalized.code);
  if (slotEntries.some((e) => e.acquiredVia === "exception" && e.fromRound >= effectiveRound))
    throw conflict("This spot already has a change from that round or later. Undo that one first.");

  const player = snap.players.find((p) => p.playerId === playerInId);
  if (!player) throw new DomainError("not_found", "Player not found");
  if (!player.inPool)
    throw new DomainError("not_eligible", "That player is not in this season's player pool.");
  if (player.draftedByTeamId !== undefined)
    throw new DomainError("player_taken", "That player already belongs to a team.");
  if (!isEligibleForSlot(player.position, slot))
    throw new DomainError("not_eligible", `A ${player.position} cannot fill the ${slot} spot.`);
  return {
    playerOutId: holder.playerId,
    draftVersion: snap.draft.version,
    rosterVersion: snap.draft.rosterVersion ?? 0,
  };
}

/** `DRAFT` update shared by apply and undo: serializes roster changes and counts the applied ones. */
function draftUpdate(
  TableName: string,
  seasonId: string,
  delta: 1 | -1,
  seen: { rosterVersion: number; draftVersion?: number },
) {
  const conditions = ["#status = :complete"];
  const values: Record<string, unknown> = { ":complete": "complete", ":d": delta, ":one": 1 };
  if (seen.rosterVersion === 0) conditions.push("attribute_not_exists(rosterVersion)");
  else {
    conditions.push("rosterVersion = :rv");
    values[":rv"] = seen.rosterVersion;
  }
  if (seen.draftVersion !== undefined) {
    conditions.push("(attribute_not_exists(version) OR version = :v)");
    values[":v"] = seen.draftVersion;
  }
  return {
    Update: {
      TableName,
      Key: draftKey(seasonId),
      // `version` is deliberately not bumped: the draft itself does not change.
      UpdateExpression: "ADD exceptionCount :d, rosterVersion :one",
      ConditionExpression: conditions.join(" AND "),
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: values,
    },
  };
}

const roundChecks = (TableName: string, seasonId: string, effectiveRound: number) => ({
  items: roundsFrom(effectiveRound).map((r) => roundOpenCheck(TableName, seasonId, r)),
  labels: roundsFrom(effectiveRound).map((r) => `round:${r}`),
});

/** Runs the transaction, mapping a cancellation to the DomainError the caller should see. */
async function commit(db: Dynamo, items: TransactItems, labels: string[]): Promise<void> {
  try {
    await transactWrite(db.doc, items, labels);
  } catch (err) {
    if (!(err instanceof TransactionConflictError)) throw err;
    const failed = err.reasons.filter((r) => r.code === "ConditionalCheckFailed");
    const round = failed.find((r) => r.label.startsWith("round:"));
    if (round)
      throw new DomainError("round_finalized", "A round was finalized. Unfreeze it first.");
    if (failed.some((r) => r.label === "player_in"))
      throw new DomainError("player_taken", "That player is no longer available.");
    const draft = failed.find((r) => r.label === "draft_state");
    if (draft && draft.item?.status !== "complete")
      throw new DomainError("draft_wrong_status", "The draft is not complete.");
    throw conflict();
  }
}

/** The transaction of §4.6 for an already planned exception. */
export async function commitRosterException(
  db: Dynamo,
  input: ApplyRosterExceptionInput,
  plan: RosterExceptionPlan,
): Promise<RosterTxnItem> {
  const { seasonId, teamId, slot, playerInId, effectiveRound, now } = input;
  const TableName = db.tableName;
  const txnId = newId();
  const txn: RosterTxnItem = {
    ...txnKey(seasonId, txnId),
    type: "RosterTxn",
    txnId,
    teamId,
    slot,
    playerOutId: plan.playerOutId,
    playerInId,
    reason: input.reason,
    effectiveRound,
    byUserId: input.actorUserId,
    at: now,
  };
  const entry: RosterEntryItem = {
    ...rosterEntryKey(seasonId, teamId, slot, effectiveRound),
    type: "RosterEntry",
    teamId,
    slot,
    playerId: playerInId,
    fromRound: effectiveRound,
    acquiredVia: "exception",
    txnId,
  };
  const checks = roundChecks(TableName, seasonId, effectiveRound);
  const items: TransactItems = [
    draftUpdate(TableName, seasonId, 1, plan),
    {
      // Round 1 shares its key with the draft's entry, which is replaced in place.
      Put:
        effectiveRound === 1
          ? {
              TableName,
              Item: entry,
              ConditionExpression: "playerId = :out AND acquiredVia = :draft",
              ExpressionAttributeValues: { ":out": plan.playerOutId, ":draft": "draft" },
            }
          : { TableName, Item: entry, ConditionExpression: "attribute_not_exists(pk)" },
    },
    { Put: { TableName, Item: txn, ConditionExpression: "attribute_not_exists(pk)" } },
    {
      Update: {
        TableName,
        Key: playerKey(seasonId, playerInId),
        UpdateExpression: "SET draftedByTeamId = :team",
        ConditionExpression: "inPool = :true AND attribute_not_exists(draftedByTeamId)",
        ExpressionAttributeValues: { ":team": teamId, ":true": true },
      },
    },
    ...checks.items,
    auditPut(
      TableName,
      seasonId,
      input.actorUserId,
      "roster.exception",
      {
        txnId,
        teamId,
        slot,
        playerOutId: plan.playerOutId,
        playerInId,
        effectiveRound,
        reason: input.reason,
      },
      now,
    ),
  ];
  await commit(db, items, ["draft_state", "roster", "txn", "player_in", ...checks.labels, "audit"]);
  return txn;
}

export async function applyRosterException(
  db: Dynamo,
  input: ApplyRosterExceptionInput,
): Promise<RosterTxnItem> {
  const snap = await loadSeason(db, input.seasonId, { consistentRead: true });
  return commitRosterException(db, input, planRosterException(snap, input));
}

/**
 * Why a transaction cannot be undone now, or null when it can: it must not be undone already, be
 * the latest applied change of its slot, and touch no finalized round.
 */
export function rosterUndoBlocker(
  txn: RosterTxnItem,
  txns: readonly RosterTxnItem[],
  rounds: readonly RoundItem[],
): { code: "conflict" | "round_finalized"; message: string } | null {
  if (txn.undoneAt) return { code: "conflict", message: "This change was already undone." };
  const later = txns.some(
    (t) =>
      !t.undoneAt &&
      t.teamId === txn.teamId &&
      t.slot === txn.slot &&
      t.effectiveRound > txn.effectiveRound,
  );
  if (later) return { code: "conflict", message: "Undo the later change to this spot first." };
  const finalized = finalizedFrom(rounds, txn.effectiveRound);
  if (finalized)
    return { code: "round_finalized", message: finalizedError(finalized.code).message };
  return null;
}

export interface UndoRosterExceptionInput {
  seasonId: string;
  txnId: string;
  reason: string;
  actorUserId: string;
  now: string;
}

export interface UndoRosterExceptionPlan {
  txn: RosterTxnItem;
  rosterVersion: number;
}

export function planRosterUndo(
  snap: SeasonSnapshot,
  input: UndoRosterExceptionInput,
): UndoRosterExceptionPlan {
  const txn = snap.txns.find((t) => t.txnId === input.txnId);
  if (!txn) throw new DomainError("not_found", "Roster change not found");
  const blocker = rosterUndoBlocker(txn, snap.txns, snap.rounds);
  if (blocker) throw new DomainError(blocker.code, blocker.message);
  if (snap.draft?.status !== "complete")
    throw new DomainError("draft_wrong_status", "The draft is not complete.");
  return { txn, rosterVersion: snap.draft.rosterVersion ?? 0 };
}

/** Reverses an exception in one transaction; the TXN row stays as history. */
export async function commitRosterUndo(
  db: Dynamo,
  input: UndoRosterExceptionInput,
  plan: UndoRosterExceptionPlan,
): Promise<void> {
  const { seasonId, now } = input;
  const { txn } = plan;
  const TableName = db.tableName;
  const key = rosterEntryKey(seasonId, txn.teamId, txn.slot, txn.effectiveRound);
  const mine = {
    ConditionExpression: "txnId = :t",
    ExpressionAttributeValues: { ":t": txn.txnId },
  };
  const restored: RosterEntryItem = {
    ...key,
    type: "RosterEntry",
    teamId: txn.teamId,
    slot: txn.slot,
    playerId: txn.playerOutId,
    fromRound: 1,
    acquiredVia: "draft",
  };
  const checks = roundChecks(TableName, seasonId, txn.effectiveRound);
  const items: TransactItems = [
    draftUpdate(TableName, seasonId, -1, plan),
    txn.effectiveRound === 1
      ? { Put: { TableName, Item: restored, ...mine } }
      : { Delete: { TableName, Key: key, ...mine } },
    {
      Update: {
        TableName,
        Key: playerKey(seasonId, txn.playerInId),
        UpdateExpression: "REMOVE draftedByTeamId",
        ConditionExpression: "draftedByTeamId = :team",
        ExpressionAttributeValues: { ":team": txn.teamId },
      },
    },
    {
      Update: {
        TableName,
        Key: txnKey(seasonId, txn.txnId),
        UpdateExpression: "SET undoneAt = :now, undoneBy = :by",
        ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(undoneAt)",
        ExpressionAttributeValues: { ":now": now, ":by": input.actorUserId },
      },
    },
    ...checks.items,
    auditPut(
      TableName,
      seasonId,
      input.actorUserId,
      "roster.exception_undo",
      {
        txnId: txn.txnId,
        teamId: txn.teamId,
        slot: txn.slot,
        playerOutId: txn.playerOutId,
        playerInId: txn.playerInId,
        effectiveRound: txn.effectiveRound,
        reason: input.reason,
      },
      now,
    ),
  ];
  await commit(db, items, [
    "draft_state",
    "roster",
    "player_in_owner",
    "txn",
    ...checks.labels,
    "audit",
  ]);
}

export async function undoRosterException(
  db: Dynamo,
  input: UndoRosterExceptionInput,
): Promise<void> {
  const snap = await loadSeason(db, input.seasonId, { consistentRead: true });
  await commitRosterUndo(db, input, planRosterUndo(snap, input));
}

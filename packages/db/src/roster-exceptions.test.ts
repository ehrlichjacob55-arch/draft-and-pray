/** Roster exceptions (docs/design/10 §4.6) against DynamoDB Local: rules, races and undo. */
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import type { Position, Slot } from "@dnp/domain";
import { beforeAll, describe, expect, it } from "vitest";
import type { Dynamo } from "./client";
import { DomainError, TransactionConflictError } from "./errors";
import { pickKey, rosterEntryKey, roundKey, teamScoreKey } from "./keys";
import { putDraftState, putPlayer, putTeam, undoLastPick } from "./repos/draft";
import { finalizeRound } from "./repos/overrides";
import {
  applyRosterException,
  commitRosterException,
  commitRosterUndo,
  planRosterException,
  planRosterUndo,
  rosterUndoBlocker,
  undoRosterException,
  type ApplyRosterExceptionInput,
} from "./repos/roster-exceptions";
import { loadSeason } from "./repos/season";
import { createTestDynamo } from "./testing";

const NOW = "2026-01-10T00:00:00.000Z";
let db: Dynamo;
let n = 0;

beforeAll(async () => {
  db = await createTestDynamo("roster-exceptions");
});

const put = (Item: Record<string, unknown>) =>
  db.doc.send(new PutCommand({ TableName: db.tableName, Item }));

const setRound = (seasonId: string, round: number, status: string) =>
  put({
    ...roundKey(seasonId, round),
    type: "Round",
    round,
    code: ["WC", "DIV", "CONF", "SB"][round - 1],
    status,
  });

/** A completed draft: two teams, each with a QB and a TE, plus free players. */
async function seed(opts: { status?: "complete" | "in_progress" } = {}) {
  const seasonId = `RX-${++n}`;
  await putDraftState(db, {
    seasonId,
    status: opts.status ?? "complete",
    pickSeconds: null,
    currentPick: 91,
    currentPickDeadline: null,
    startedAt: NOW,
    updatedAt: NOW,
    version: 7,
  });
  for (const [i, teamId] of ["A", "B"].entries())
    await putTeam(db, {
      seasonId,
      teamId,
      name: `Team ${teamId}`,
      managerUserId: null,
      draftPosition: i + 1,
    });
  const player = (playerId: string, position: Position, team?: string, inPool = true) =>
    putPlayer(db, {
      seasonId,
      playerId,
      name: playerId,
      position,
      nflTeam: "KC",
      providerPlayerId: null,
      injuryStatus: null,
      inPool,
      ...(team ? { draftedByTeamId: team, draftedAtPick: 1 } : {}),
    });
  const drafted: [string, Slot, string, Position][] = [
    ["A", "QB", "qbA", "QB"],
    ["A", "TE", "teA", "TE"],
    ["B", "QB", "qbB", "QB"],
    ["B", "TE", "teB", "TE"],
  ];
  for (const [team, slot, id, position] of drafted) {
    await player(id, position, team);
    await put({
      ...rosterEntryKey(seasonId, team, slot, 1),
      type: "RosterEntry",
      teamId: team,
      slot,
      playerId: id,
      fromRound: 1,
      acquiredVia: "draft",
    });
  }
  await player("freeQB", "QB");
  await player("freeQB2", "QB");
  await player("freeTE", "TE");
  await player("outQB", "QB", undefined, false);
  return seasonId;
}

const input = (
  seasonId: string,
  over: Partial<ApplyRosterExceptionInput> = {},
): ApplyRosterExceptionInput => ({
  seasonId,
  teamId: "A",
  slot: "QB",
  playerInId: "freeQB",
  expectedPlayerOutId: "qbA",
  effectiveRound: 2,
  reason: "Injury",
  actorUserId: "commish",
  now: NOW,
  ...over,
});

const snap = (seasonId: string) => loadSeason(db, seasonId, { consistentRead: true });
const playerOf = async (seasonId: string, id: string) =>
  (await snap(seasonId)).players.find((p) => p.playerId === id)!;
const qbEntries = async (seasonId: string) =>
  (await snap(seasonId)).rosterEntries
    .filter((e) => e.teamId === "A" && e.slot === "QB")
    .sort((a, b) => a.fromRound - b.fromRound);

const code = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(err instanceof DomainError)) throw err ?? new Error("expected a failure");
  return err.code;
};

describe("applyRosterException", () => {
  it("adds an entry from the round, marks the new player and keeps the old one owned", async () => {
    const s = await seed();
    const txn = await applyRosterException(db, input(s));
    expect(txn).toMatchObject({ playerOutId: "qbA", effectiveRound: 2, at: NOW });
    expect(await qbEntries(s)).toMatchObject([
      { playerId: "qbA", fromRound: 1, acquiredVia: "draft" },
      { playerId: "freeQB", fromRound: 2, acquiredVia: "exception", txnId: txn.txnId },
    ]);
    expect(await playerOf(s, "qbA")).toMatchObject({ draftedByTeamId: "A" });
    expect(await playerOf(s, "freeQB")).toMatchObject({ draftedByTeamId: "A" });
    expect((await playerOf(s, "freeQB")).draftedAtPick).toBeUndefined();
    const after = await snap(s);
    expect(after.draft).toMatchObject({ exceptionCount: 1, rosterVersion: 1, version: 7 });
    expect(after.audit).toMatchObject([
      { action: "roster.exception", details: { reason: "Injury", playerInId: "freeQB" } },
    ]);
  });

  it("replaces the draft entry in place from round 1", async () => {
    const s = await seed();
    await applyRosterException(db, input(s, { effectiveRound: 1 }));
    expect(await qbEntries(s)).toMatchObject([
      { playerId: "freeQB", fromRound: 1, acquiredVia: "exception" },
    ]);
  });

  it("enforces every rule", async () => {
    const s = await seed();
    const apply = (over: Partial<ApplyRosterExceptionInput>) =>
      code(applyRosterException(db, input(s, over)));
    expect(await apply({ teamId: "Z" })).toBe("not_found");
    expect(await apply({ effectiveRound: 5 })).toBe("validation_error");
    expect(await apply({ slot: "K" })).toBe("conflict");
    expect(await apply({ expectedPlayerOutId: "qbB" })).toBe("conflict");
    expect(await apply({ playerInId: "nobody" })).toBe("not_found");
    expect(await apply({ playerInId: "outQB" })).toBe("not_eligible");
    expect(await apply({ playerInId: "qbB" })).toBe("player_taken");
    expect(await apply({ playerInId: "freeTE" })).toBe("not_eligible");
    expect((await snap(s)).txns).toEqual([]);
    expect(await code(applyRosterException(db, input(await seed({ status: "in_progress" }))))).toBe(
      "draft_wrong_status",
    );
  });

  it("refuses a finalized round at or after the effective one, not an earlier one", async () => {
    const s = await seed();
    await setRound(s, 3, "finalized");
    expect(await code(applyRosterException(db, input(s)))).toBe("round_finalized");
    const t = await seed();
    await setRound(t, 1, "finalized");
    await setRound(t, 2, "live");
    await applyRosterException(db, input(t));
  });

  it("requires undoing a change from the same round or later first", async () => {
    const s = await seed();
    await applyRosterException(db, input(s, { effectiveRound: 3 }));
    for (const effectiveRound of [2, 3])
      expect(
        await code(
          applyRosterException(
            db,
            input(s, {
              effectiveRound,
              playerInId: "freeQB2",
              expectedPlayerOutId: effectiveRound === 3 ? "freeQB" : "qbA",
            }),
          ),
        ),
      ).toBe("conflict");
    await applyRosterException(
      db,
      input(s, { effectiveRound: 4, playerInId: "freeQB2", expectedPlayerOutId: "freeQB" }),
    );
    expect((await qbEntries(s)).map((e) => e.playerId)).toEqual(["qbA", "freeQB", "freeQB2"]);
  });

  it("lets exactly one of two concurrent changes for one player win", async () => {
    const s = await seed();
    const results = await Promise.allSettled([
      applyRosterException(db, input(s)),
      applyRosterException(db, input(s, { teamId: "B", expectedPlayerOutId: "qbB" })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await snap(s)).txns).toHaveLength(1);
  });

  it("lets exactly one of two concurrent changes for one slot win", async () => {
    const s = await seed();
    const results = await Promise.allSettled([
      applyRosterException(db, input(s, { effectiveRound: 3 })),
      applyRosterException(db, input(s, { effectiveRound: 2, playerInId: "freeQB2" })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await snap(s)).txns).toHaveLength(1);
  });

  it("is cancelled by conditions when the season moved after it was checked", async () => {
    const s = await seed();
    const early = input(s, { effectiveRound: 3 });
    const late = input(s, { effectiveRound: 2, playerInId: "freeQB2" });
    const before = await snap(s);
    const plans = [planRosterException(before, early), planRosterException(before, late)] as const;
    await commitRosterException(db, early, plans[0]);
    expect(await code(commitRosterException(db, late, plans[1]))).toBe("conflict");

    const t = await seed();
    const plan = planRosterException(await snap(t), input(t));
    await setRound(t, 4, "finalized"); // a finalize lands meanwhile
    expect(await code(commitRosterException(db, input(t), plan))).toBe("round_finalized");
    expect((await snap(t)).txns).toEqual([]);
    expect((await playerOf(t, "freeQB")).draftedByTeamId).toBeUndefined();
  });

  it("cancels a finalize that did not see the change", async () => {
    const s = await seed();
    await setRound(s, 2, "final");
    await put({
      ...teamScoreKey(s, 2, "A"),
      type: "TeamScore",
      round: 2,
      teamId: "A",
      points: 0,
      provisional: true,
      computedAt: NOW,
    });
    const finalize = (rosterVersion: number) =>
      finalizeRound(db, {
        seasonId: s,
        round: 2,
        actorUserId: "commish",
        now: NOW,
        teamScores: [{ teamId: "A", points: 0 }],
        rosterVersion,
      });
    await applyRosterException(db, input(s));
    expect(await code(finalize(0))).toBe("conflict");
    await finalize(1);
  });
});

describe("undoRosterException", () => {
  const undo = (seasonId: string, txnId: string) =>
    undoRosterException(db, {
      seasonId,
      txnId,
      reason: "Mistake",
      actorUserId: "commish",
      now: NOW,
    });

  it("removes a later-round entry, frees the player and keeps the history", async () => {
    const s = await seed();
    const txn = await applyRosterException(db, input(s));
    await undo(s, txn.txnId);
    const after = await snap(s);
    expect(await qbEntries(s)).toMatchObject([{ playerId: "qbA", fromRound: 1 }]);
    expect((await playerOf(s, "freeQB")).draftedByTeamId).toBeUndefined();
    expect(after.txns).toMatchObject([{ txnId: txn.txnId, undoneAt: NOW, undoneBy: "commish" }]);
    expect(after.draft).toMatchObject({ exceptionCount: 0, rosterVersion: 2 });
    expect(after.audit.map((a) => a.action)).toContain("roster.exception_undo");
    expect(await code(undo(s, txn.txnId))).toBe("conflict");
    expect(await code(undo(s, "nope"))).toBe("not_found");
    // The same change can be made again.
    await applyRosterException(db, input(s));
  });

  it("restores the draft entry for round 1", async () => {
    const s = await seed();
    const txn = await applyRosterException(db, input(s, { effectiveRound: 1 }));
    await undo(s, txn.txnId);
    const [entry, ...rest] = await qbEntries(s);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ playerId: "qbA", acquiredVia: "draft" });
    expect(entry?.txnId).toBeUndefined();
    expect((await playerOf(s, "freeQB")).draftedByTeamId).toBeUndefined();
  });

  it("only the latest change of a slot, and none reaching a finalized round", async () => {
    const s = await seed();
    const first = await applyRosterException(db, input(s));
    const second = await applyRosterException(
      db,
      input(s, { effectiveRound: 3, playerInId: "freeQB2", expectedPlayerOutId: "freeQB" }),
    );
    expect(await code(undo(s, first.txnId))).toBe("conflict");
    await setRound(s, 4, "finalized");
    expect(await code(undo(s, second.txnId))).toBe("round_finalized");
    const view = await snap(s);
    expect(rosterUndoBlocker(view.txns[0]!, view.txns, view.rounds)).not.toBeNull();
    await setRound(s, 4, "final");
    await undo(s, second.txnId);
    await undo(s, first.txnId);
    expect((await qbEntries(s)).map((e) => e.playerId)).toEqual(["qbA"]);
  });

  it("is cancelled when a finalize or another undo lands after the check", async () => {
    const s = await seed();
    const txn = await applyRosterException(db, input(s));
    const args = { seasonId: s, txnId: txn.txnId, reason: "x", actorUserId: "c", now: NOW };
    const plan = planRosterUndo(await snap(s), args);
    await setRound(s, 2, "finalized");
    expect(await code(commitRosterUndo(db, args, plan))).toBe("round_finalized");
    await setRound(s, 2, "final");
    await commitRosterUndo(db, args, plan);
    expect(await code(commitRosterUndo(db, args, plan))).toBe("conflict");
    expect((await snap(s)).draft?.exceptionCount).toBe(0);
  });
});

describe("undo pick while exceptions exist", () => {
  it("is refused by the DRAFT write itself", async () => {
    const s = await seed();
    await put({
      ...pickKey(s, 90),
      type: "Pick",
      overallPick: 90,
      round: 10,
      teamId: "B",
      playerId: "teB",
      slot: "TE",
      madeBy: "manager",
      madeByUserId: null,
      madeAt: NOW,
    });
    const txn = await applyRosterException(db, input(s));
    const undoPick = () =>
      undoLastPick(db, {
        seasonId: s,
        currentPick: 91,
        actorUserId: "c",
        newDeadline: null,
        now: NOW,
      });
    const err = await undoPick().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TransactionConflictError);
    // (season_meta also fails here only because this seed has no META item.)
    expect((err as TransactionConflictError).has("draft_state")).toBe(true);
    await undoRosterException(db, {
      seasonId: s,
      txnId: txn.txnId,
      reason: "x",
      actorUserId: "c",
      now: NOW,
    });
    // The season META is not seeded here, so only the DRAFT condition is under test.
    const after = await undoPick().then(
      () => undefined,
      (e: unknown) => e as TransactionConflictError,
    );
    expect(after?.has("draft_state") ?? false).toBe(false);
  });
});

/**
 * Task 12 acceptance (docs/design/07 §4): scores credit the right player per round. Two rounds of
 * hand-made stats are scored by the real engine; the commissioner swaps through the HTTP API.
 */
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import {
  apiError,
  playerPageResponse,
  rosterTransactionsResponse,
  standingsResponse,
  teamPageResponse,
} from "@dnp/contract";
import { gameKey, nflTeamKey, putPlayer, roundKey, statsKey, type Dynamo } from "@dnp/db";
import { createTestDynamo } from "@dnp/db/testing";
import type { Position, Slot } from "@dnp/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { createApp } from "./http/app";
import { recomputeSeason } from "./scoring/recompute";
import { completeDraft, createTestSeason, putRosterEntry, type TestSeason } from "./testing/league";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const NOW = "2026-01-20T12:00:00.000Z";
let db: Dynamo;

beforeAll(async () => {
  db = await createTestDynamo("roster-acceptance");
});

const put = (Item: Record<string, unknown>) =>
  db.doc.send(new PutCommand({ TableName: db.tableName, Item }));

/** Rounds 1 and 2 final; the old QB and the new one both throw different yardage in each. */
async function world() {
  const s: TestSeason = await createTestSeason(db);
  const sid = s.seasonId;
  const published: string[] = [];
  const app = createApp({
    config: loadConfig({}),
    db,
    now: () => new Date(NOW),
    publisher: {
      async publish(_c, e) {
        published.push(e.type);
      },
    },
  });
  for (const [abbr, seed] of [
    ["KC", 2],
    ["BUF", 3],
  ] as const)
    await put({
      ...nflTeamKey(sid, abbr),
      type: "NflTeam",
      abbr,
      conference: "AFC",
      seed,
      status: "alive",
    });
  const team = s.teamIds[0]!;
  const player = (playerId: string, position: Position, nflTeam: string, owner?: string) =>
    putPlayer(db, {
      seasonId: sid,
      playerId,
      name: `Player ${playerId}`,
      position,
      nflTeam,
      providerPlayerId: null,
      injuryStatus: null,
      inPool: true,
      ...(owner ? { draftedByTeamId: owner, draftedAtPick: 1 } : {}),
    });
  await player("old", "QB", "KC", team);
  await player("new", "QB", "BUF");
  await putRosterEntry(db, sid, { teamId: team, slot: "QB" as Slot, playerId: "old" });
  const yards: Record<string, [number, number]> = { old: [100, 200], new: [300, 400] };
  for (const round of [1, 2]) {
    await put({
      ...roundKey(sid, round),
      type: "Round",
      round,
      code: round === 1 ? "WC" : "DIV",
      status: "final",
    });
    await put({
      ...gameKey(sid, `g${round}`),
      type: "Game",
      gameId: `g${round}`,
      round,
      providerGameId: `g${round}`,
      home: "KC",
      away: "BUF",
      kickoff: NOW,
      status: "final",
      homeScore: 20,
      awayScore: 17,
    });
    for (const id of ["old", "new"])
      await put({
        ...statsKey(sid, `g${round}`, id),
        type: "StatLine",
        gameId: `g${round}`,
        playerId: id,
        raw: {},
        canonical: { pass_yds: yards[id]![round - 1] },
        fetchedAt: NOW,
        providerHash: `${id}${round}`,
      });
  }
  await completeDraft(db, sid);
  await recomputeSeason(db, sid, async () => {}, new Date(NOW));

  const call = async (method: string, path: string, body?: unknown, as = s.commissionerEmail) => {
    const res = await app.request(`/api/seasons/${sid}${path}`, {
      method,
      headers: { "x-dev-user-email": as, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: (text ? JSON.parse(text) : null) as Json };
  };
  const standing = async () =>
    standingsResponse
      .parse((await call("GET", "/standings")).json)
      .rows.find((r) => r.teamId === team)!;
  const teamPage = async () => teamPageResponse.parse((await call("GET", `/teams/${team}`)).json);
  const playerPage = async (id: string) =>
    playerPageResponse.parse((await call("GET", `/players/${id}`)).json);
  const swap = (effectiveRound: number, over: Record<string, unknown> = {}) =>
    call("POST", "/roster-transactions", {
      teamId: team,
      slot: "QB",
      playerInId: "new",
      expectedPlayerOutId: "old",
      effectiveRound,
      reason: "Season-ending knee injury",
      ...over,
    });
  /** [WC, DIV, total] from the standings, checked against the team page's QB cells. */
  const scores = async () => {
    const row = await standing();
    const qb = (await teamPage()).slots.find((x) => x.slot === "QB")!;
    const cells = qb.rounds.slice(0, 2).map((r) => r.points);
    expect([row.rounds[0]!.points, row.rounds[1]!.points]).toEqual(cells);
    expect(row.total).toBeCloseTo(cells[0]! + cells[1]!, 5);
    return [...cells, row.total] as [number, number, number];
  };
  return { s, team, call, swap, scores, teamPage, playerPage, published };
}

/** Points of one player in one round, from the player page. */
const roundPoints = async (
  page: () => Promise<{ games: { round: number; points: number | null }[] }>,
  round: number,
) => (await page()).games.find((g) => g.round === round)!.points!;

describe("a roster exception credits the right player per round", () => {
  it("from round 2: WC stays with the old player, DIV comes from the new one; undo restores", async () => {
    const w = await world();
    const before = await w.scores();
    const oldPoints = (round: number) => roundPoints(() => w.playerPage("old"), round);
    const newPoints = (round: number) => roundPoints(() => w.playerPage("new"), round);
    expect(before.slice(0, 2)).toEqual([await oldPoints(1), await oldPoints(2)]);
    expect(await newPoints(2)).not.toBe(await oldPoints(2));

    w.published.length = 0;
    const res = await w.swap(2);
    expect(res.status, res.text).toBe(200);
    const history = rosterTransactionsResponse.parse(res.json);
    expect(history.transactions).toMatchObject([
      { playerOut: { name: "Player old" }, playerIn: { name: "Player new" }, canUndo: true },
    ]);
    expect(w.published).toEqual(["scores_updated"]);
    expect((await w.scores()).slice(0, 2)).toEqual([await oldPoints(1), await newPoints(2)]);

    const qb = (await w.teamPage()).slots.find((x) => x.slot === "QB")!;
    expect(qb.holders.map((h) => [h.playerId, h.fromRound])).toEqual([
      ["old", 1],
      ["new", 2],
    ]);
    expect(qb.rounds.slice(0, 2).map((r) => r.playerId)).toEqual(["old", "new"]);
    expect(await w.playerPage("old")).toMatchObject({
      addedFromRound: null,
      replacedFromRound: 2,
    });
    expect(await w.playerPage("new")).toMatchObject({
      draftedBy: { teamId: w.team },
      addedFromRound: 2,
      replacedFromRound: null,
    });

    const undone = await w.call(
      "POST",
      `/roster-transactions/${history.transactions[0]!.txnId}/undo`,
      { reason: "Entered by mistake" },
    );
    expect(undone.status).toBe(200);
    expect(undone.json.transactions[0]).toMatchObject({ canUndo: false });
    expect(await w.scores()).toEqual(before);
    expect(await w.playerPage("new")).toMatchObject({ draftedBy: null, addedFromRound: null });
  });

  it("from round 1: the new player takes both rounds; undo restores", async () => {
    const w = await world();
    const before = await w.scores();
    expect((await w.swap(1)).status).toBe(200);
    const newPage = () => w.playerPage("new");
    expect((await w.scores()).slice(0, 2)).toEqual([
      await roundPoints(newPage, 1),
      await roundPoints(newPage, 2),
    ]);
    expect(await w.playerPage("old")).toMatchObject({ replacedFromRound: 1 });
    const { transactions } = (await w.call("GET", "/roster-transactions")).json;
    await w.call("POST", `/roster-transactions/${transactions[0].txnId}/undo`, { reason: "x" });
    expect(await w.scores()).toEqual(before);
  });

  it("is commissioner only, validated, and shows members no reason or person", async () => {
    const w = await world();
    const member = w.s.commissionerEmail.replace(/^boss(\d+)-.*@/, "m$1-1@");
    await w.call("GET", "/standings", undefined, member);
    for (const res of [
      await w.call("GET", "/roster-transactions", undefined, "stranger@x.test"),
      await w.call("POST", "/roster-transactions", {}, "stranger@x.test"),
      await w.call("POST", "/roster-transactions/x/undo", { reason: "x" }, "stranger@x.test"),
    ])
      expect(res.status).toBe(403);
    for (const reason of ["   ", "x".repeat(201)])
      expect((await w.swap(2, { reason })).status).toBe(400);
    expect((await w.swap(5)).status).toBe(400);
    const stale = await w.swap(2, { expectedPlayerOutId: "new" });
    expect(stale.status).toBe(409);
    expect(apiError.parse(stale.json).error.code).toBe("conflict");

    await w.swap(2);
    for (const path of [`/teams/${w.team}`, "/players/old", "/players/new", "/standings"]) {
      const res = await w.call("GET", path);
      expect(res.text).not.toMatch(/knee|Sekrit|@local\.test|byUserId/i);
    }
    const history = await w.call("GET", "/roster-transactions");
    expect(history.text).not.toMatch(/Sekrit|@local\.test|byUserId/i);
    const audit = await w.call("GET", "/audit");
    expect(audit.json.events[0]).toMatchObject({
      action: "roster.exception",
      actor: "Commissioner",
      details: { playerOutName: "Player old", playerInName: "Player new" },
    });
    const undoPick = await w.call("POST", "/draft/undo", {});
    expect(undoPick.status).toBe(409);
    expect(apiError.parse(undoPick.json).error.code).toBe("roster_exceptions");
  });
});

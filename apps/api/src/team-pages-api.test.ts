/**
 * Task 11: team page, player page and the commissioner audit log, over the recorded Wild Card
 * weekend ingested into DynamoDB Local.
 */
import { PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  apiError,
  auditResponse,
  playerPageResponse,
  teamPageResponse,
  type TeamPageResponse,
} from "@dnp/contract";
import {
  importPool,
  nflTeamKey,
  playerKey,
  queryPrefix,
  roundKey,
  seasonPk,
  type Dynamo,
  type PoolPlayerInput,
} from "@dnp/db";
import { createTestDynamo } from "@dnp/db/testing";
import { SLOTS, type Slot } from "@dnp/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { createApp } from "./http/app";
import {
  allScoreboards,
  parseEspnStandings,
  standingsJson,
  summary,
} from "./providers/espn-fixtures";
import type { LiveSource } from "./providers";
import { runIngest } from "./scoring/ingest";
import { recomputeSeason } from "./scoring/recompute";
import { createTestSeason, putRosterEntry } from "./testing/league";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const WC_EVENTS = ["401772976", "401772977", "401772978", "401772979", "401772980", "401772981"];
const GOLDEN = "401772979"; // LAR @ CAR, final 34-31
const NOW = "2026-01-12T12:00:00.000Z";

let db: Dynamo;
beforeAll(async () => {
  db = await createTestDynamo("api-team-pages");
});

const source: LiveSource = {
  async fetchRoundGames() {
    return allScoreboards().map(({ round, games }) => ({ round, games: round === 1 ? games : [] }));
  },
  async fetchSummary(id) {
    return summary(id);
  },
};

async function setup() {
  const t = await createTestSeason(db, { managers: 3 });
  const app = createApp({
    config: loadConfig({}),
    db,
    now: () => new Date(NOW),
    liveSource: source,
  });
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      headers: { "x-dev-user-email": as, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : null) as Json };
  };
  const sid = t.seasonId;
  const member = `mgr-${sid.toLowerCase()}@local.test`;
  await call(t.commissionerEmail, "POST", `/seasons/${sid}/managers`, {
    firstName: "Sekrit",
    lastName: "Person",
    email: member,
  });
  await call(member, "GET", "/me");
  const myTeamId = (await call(member, "GET", `/seasons/${sid}`)).json.myTeamId as string;
  const myTeamName = (await call(member, "GET", `/seasons/${sid}`)).json.teams.find(
    (x: Json) => x.teamId === myTeamId,
  ).name as string;

  const byId = new Map<string, PoolPlayerInput>();
  for (const ev of WC_EVENTS) {
    const sum = summary(ev);
    for (const a of sum.athletes)
      byId.set(a.id, {
        providerPlayerId: `espn:${a.id}`,
        espnId: a.id,
        name: a.name,
        position: a.stats.kicking ? "K" : a.stats.passing ? "QB" : a.stats.receiving ? "WR" : "RB",
        nflTeam: a.teamId === sum.home.id ? sum.home.abbr : sum.away.abbr,
        injuryStatus: null,
      });
  }
  await importPool(db, {
    seasonId: sid,
    seasonYear: 2025,
    source: "test",
    teams: parseEspnStandings(standingsJson()),
    players: [...byId.values()],
    actorUserId: null,
    now: NOW,
  });
  await runIngest({
    db,
    seasonId: sid,
    now: new Date(NOW),
    source,
    publish: async () => {},
  });
  const pid = async (name: string) =>
    String(
      (await queryPrefix(db, seasonPk(sid), "PLAYER#")).find((p) => p.name === name)?.playerId,
    );
  const roster = async (teamId: string, picks: [Slot, string][]) => {
    for (const [slot, name] of picks)
      await putRosterEntry(db, sid, { teamId, slot, playerId: await pid(name) });
  };
  await roster(myTeamId, [
    ["QB", "Matthew Stafford"],
    ["RB1", "Chuba Hubbard"],
    ["K", "Harrison Mevis"],
    ["FLEX1", "Bryce Young"],
  ]);
  const recompute = () => recomputeSeason(db, sid, async () => {}, new Date(NOW));
  await recompute();
  const as = (who: string) => ({
    get: (p: string) => call(who, "GET", `/seasons/${sid}${p}`),
    post: (p: string, b?: unknown) => call(who, "POST", `/seasons/${sid}${p}`, b),
    put: (p: string, b?: unknown) => call(who, "PUT", `/seasons/${sid}${p}`, b),
  });
  return {
    ...t,
    member,
    myTeamId,
    myTeamName,
    pid,
    recompute,
    call,
    boss: as(t.commissionerEmail),
    mgr: as(member),
    stranger: as("stranger@local.test"),
  };
}

const PII = /Sekrit|@local\.test|byUserId|managerUserId|actorUserId/;

describe("GET /teams/:teamId", () => {
  it("is members-only; unknown seasons and teams are 404", async () => {
    const s = await setup();
    expect((await s.stranger.get(`/teams/${s.myTeamId}`)).status).toBe(403);
    expect((await s.mgr.get(`/teams/${s.myTeamId}`)).status).toBe(200);
    expect((await s.boss.get(`/teams/${s.myTeamId}`)).status).toBe(200);
    expect((await s.mgr.get("/teams/nope")).status).toBe(404);
    expect((await s.call(s.member, "GET", "/seasons/nope/teams/x")).status).toBe(404);
  });

  it("returns the ten slots in order with rank, alive count, per-round points and provisional flags", async () => {
    const s = await setup();
    const res = await s.mgr.get(`/teams/${s.myTeamId}`);
    expect(res.status).toBe(200);
    const body = teamPageResponse.parse(res.json);
    expect(body.teamName).toBe(s.myTeamName);
    expect(body.slots.map((x) => x.slot)).toEqual([...SLOTS]);
    expect(body.rounds.map((r) => [r.code, r.status])).toEqual([
      ["WC", "final"],
      ["DIV", "upcoming"],
      ["CONF", "upcoming"],
      ["SB", "upcoming"],
    ]);

    const qb = body.slots.find((x) => x.slot === "QB")!;
    expect(qb.player).toMatchObject({ name: "Matthew Stafford", position: "QB", nflTeam: "LAR" });
    const lines = (await s.boss.get(`/games/${GOLDEN}/lines`)).json.lines as Json[];
    const stafford = lines.find((l) => l.name === "Matthew Stafford");
    expect(qb.rounds[0]).toMatchObject({ points: stafford.points, provisional: true, bye: false });
    expect(qb.rounds[1]).toMatchObject({ points: null, provisional: false });
    // Every filled slot's points add up to the team total; the standings agree.
    const filled = body.slots.filter((x) => x.player);
    expect(filled).toHaveLength(4);
    expect(body.total).toBeCloseTo(
      filled.reduce((sum, x) => sum + (x.rounds[0]!.points ?? 0), 0),
      5,
    );
    const standing = (await s.mgr.get("/standings")).json.rows.find(
      (r: Json) => r.teamId === s.myTeamId,
    );
    expect(body).toMatchObject({
      rank: standing.rank,
      tied: standing.tied,
      total: standing.total,
      playersAlive: standing.playersAlive,
      playersTotal: standing.playersTotal,
    });
    expect(body.playersTotal).toBe(4);

    // empty slots stay in place and carry no player
    const empty = body.slots.find((x) => x.slot === "WR1")!;
    expect(empty.player).toBeNull();
    expect(empty.rounds.every((r) => r.points === null && r.playerId === null)).toBe(true);

    // CAR lost the golden game: out. LAR advanced: alive.
    const young = body.slots.find((x) => x.slot === "FLEX1")!;
    expect(young.player).toMatchObject({ nflTeam: "CAR", status: "out" });
    expect(body.slots.find((x) => x.slot === "K")!.player?.status).toBe("alive");
    expect(body.playersAlive).toBe(2); // Stafford and the kicker (both LAR)
    expect(qb.player?.status).toBe("alive");
    expect(JSON.stringify(res.json)).not.toMatch(PII);
    expect(JSON.stringify(res.json)).not.toContain(s.commissionerId);
  });

  it("marks the Wild Card bye and clears the provisional flag once the round is finalized", async () => {
    const s = await setup();
    // Seattle had the Wild Card bye: it has no game that round and no D/ST row from ingest.
    await db.doc.send(
      new PutCommand({
        TableName: db.tableName,
        Item: {
          ...playerKey(s.seasonId, "DST-SEA"),
          type: "Player",
          playerId: "DST-SEA",
          name: "SEA D/ST",
          position: "DST",
          nflTeam: "SEA",
          providerPlayerId: null,
          injuryStatus: null,
          inPool: true,
        },
      }),
    );
    await putRosterEntry(db, s.seasonId, { teamId: s.myTeamId, slot: "DST", playerId: "DST-SEA" });
    await s.recompute();
    await db.doc.send(
      new UpdateCommand({
        TableName: db.tableName,
        Key: nflTeamKey(s.seasonId, "SEA"),
        UpdateExpression: "SET #s = :bye, seed = :one",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":bye": "bye", ":one": 1 },
      }),
    );
    let body = teamPageResponse.parse((await s.mgr.get(`/teams/${s.myTeamId}`)).json);
    const dst = body.slots.find((x) => x.slot === "DST")!;
    expect(dst.player).toMatchObject({ nflTeam: "SEA", status: "bye" });
    expect(dst.rounds[0]).toMatchObject({ points: null, bye: true, provisional: false });
    expect(body.playersAlive).toBeGreaterThanOrEqual(2); // bye counts as alive

    expect((await s.boss.post("/rounds/1/finalize")).status).toBe(200);
    body = teamPageResponse.parse((await s.mgr.get(`/teams/${s.myTeamId}`)).json);
    const qb = body.slots.find((x) => x.slot === "QB")!;
    expect(qb.rounds[0]).toMatchObject({ provisional: false });
    expect(qb.rounds[0]!.points).toBeGreaterThan(0);
  });

  it("uses the roster of each round (a later entry replaces the slot from its round on)", async () => {
    const s = await setup();
    await putRosterEntry(db, s.seasonId, {
      teamId: s.myTeamId,
      slot: "QB",
      playerId: await s.pid("Bryce Young"),
      fromRound: 2,
    });
    await s.recompute();
    await db.doc.send(
      new PutCommand({
        TableName: db.tableName,
        Item: {
          ...roundKey(s.seasonId, 1),
          type: "Round",
          round: 1,
          code: "WC",
          status: "finalized",
        },
      }),
    );
    const body: TeamPageResponse = teamPageResponse.parse(
      (await s.mgr.get(`/teams/${s.myTeamId}`)).json,
    );
    const qb = body.slots.find((x) => x.slot === "QB")!;
    // The round-1 cell still belongs to Stafford; the slot shows the current round's player.
    expect(qb.rounds[0]!.playerId).toBe(await s.pid("Matthew Stafford"));
    expect(qb.rounds[1]!.playerId).toBe(await s.pid("Bryce Young"));
    expect(qb.player?.playerId).toBe(await s.pid("Bryce Young"));
  });
});

describe("GET /players/:playerId", () => {
  it("is members-only; unknown players are 404", async () => {
    const s = await setup();
    const id = await s.pid("Matthew Stafford");
    expect((await s.stranger.get(`/players/${id}`)).status).toBe(403);
    expect((await s.mgr.get(`/players/${id}`)).status).toBe(200);
    expect((await s.mgr.get("/players/nobody")).status).toBe(404);
  });

  it("lists each game with score, stats, breakdown and points, and who drafted the player", async () => {
    const s = await setup();
    const id = await s.pid("Matthew Stafford");
    let res = await s.mgr.get(`/players/${id}`);
    let body = playerPageResponse.parse(res.json);
    expect(body).toMatchObject({
      name: "Matthew Stafford",
      position: "QB",
      nflTeam: "LAR",
      status: "alive",
      draftedBy: null,
    });
    expect(body.games).toHaveLength(1);
    const game = body.games[0]!;
    expect(game).toMatchObject({
      gameId: GOLDEN,
      round: 1,
      code: "WC",
      roundStatus: "final",
      opponent: "CAR",
      home: false,
      score: { team: 34, opponent: 31 },
      status: "final",
      overridden: {},
    });
    expect(game.stats.pass_yds).toBe(304);
    expect(game.points).toBeGreaterThan(0);
    expect(game.breakdown.reduce((sum, b) => sum + b.points, 0)).toBeCloseTo(game.points!, 5);
    expect(body.total).toBe(game.points);

    await db.doc.send(
      new UpdateCommand({
        TableName: db.tableName,
        Key: { pk: seasonPk(s.seasonId), sk: `PLAYER#${id}` },
        UpdateExpression: "SET draftedByTeamId = :t",
        ExpressionAttributeValues: { ":t": s.myTeamId },
      }),
    );
    res = await s.mgr.get(`/players/${id}`);
    body = playerPageResponse.parse(res.json);
    expect(body.draftedBy).toEqual({ teamId: s.myTeamId, teamName: s.myTeamName });
    expect(JSON.stringify(res.json)).not.toMatch(PII);
  });

  it("shows the effective stats with { from, to } for each overridden key", async () => {
    const s = await setup();
    const id = await s.pid("Matthew Stafford");
    const before = playerPageResponse.parse((await s.mgr.get(`/players/${id}`)).json);
    const put = await s.boss.put("/overrides", {
      gameId: GOLDEN,
      playerId: id,
      statKey: "pass_yds",
      value: 334,
      reason: "Scorer's correction",
    });
    expect(put.status).toBe(200);
    const res = await s.mgr.get(`/players/${id}`);
    const game = playerPageResponse.parse(res.json).games[0]!;
    expect(game.stats.pass_yds).toBe(334);
    expect(game.overridden).toEqual({ pass_yds: { from: 304, to: 334 } });
    expect(game.points).toBeCloseTo(before.games[0]!.points! + 1, 5); // 30 yards = 1 point
    // the commissioner's reason is not a member-facing field
    expect(JSON.stringify(res.json)).not.toContain("Scorer");
  });

  it("returns a DST's games and a player without stats as zero-stat games", async () => {
    const s = await setup();
    const dst = playerPageResponse.parse((await s.mgr.get("/players/DST-CAR")).json);
    expect(dst.position).toBe("DST");
    expect(dst.games.map((g) => g.opponent)).toEqual(["LAR"]);
    expect(dst.games[0]!.home).toBe(true);
    expect(dst.games[0]!.score).toEqual({ team: 31, opponent: 34 });
    expect(dst.status).toBe("out");
  });
});

describe("GET /audit", () => {
  it("is commissioner-only", async () => {
    const s = await setup();
    expect((await s.mgr.get("/audit")).status).toBe(403);
    expect((await s.stranger.get("/audit")).status).toBe(403);
    expect((await s.boss.get("/audit")).status).toBe(200);
    expect((await s.call(s.commissionerEmail, "GET", "/seasons/nope/audit")).status).toBe(404);
  });

  it("lists events newest first with plain actor labels, team and player names, and no PII", async () => {
    const s = await setup();
    const id = await s.pid("Matthew Stafford");
    await s.boss.put("/overrides", {
      gameId: GOLDEN,
      playerId: id,
      statKey: "pass_yds",
      value: 334,
      reason: "Scorer's correction",
    });
    await s.boss.post("/rounds/1/finalize");
    const res = await s.boss.get("/audit");
    expect(res.status).toBe(200);
    const body = auditResponse.parse(res.json);
    const ids = body.events.map((e) => e.id);
    expect(ids).toEqual([...ids].sort().reverse());
    expect(body.nextCursor).toBeNull();

    const byAction = (a: string) => body.events.filter((e) => e.action === a);
    const set = byAction("override.set")[0]!;
    expect(set.actor).toBe("Commissioner");
    expect(set.details).toMatchObject({
      gameId: GOLDEN,
      gameLabel: "LAR @ CAR",
      playerId: id,
      playerName: "Matthew Stafford",
      statKey: "pass_yds",
      from: 304,
      to: 334,
      reason: "Scorer's correction",
    });
    // finalize details carry the round only (no per-team score map)
    expect(byAction("round.finalize")[0]!.details).toEqual({ round: 1 });
    // bootstrapped by the system; a manager's claim is attributed to their team name
    expect(byAction("league.bootstrap")[0]!.actor).toBe("System");
    const claim = byAction("manager_claimed")[0]!;
    expect(claim.actor).toBe(s.myTeamName);
    expect(claim.details).toMatchObject({ teamId: s.myTeamId, teamName: s.myTeamName });
    // no user ids, emails or names anywhere
    const text = JSON.stringify(res.json);
    expect(text).not.toMatch(PII);
    expect(text).not.toContain(s.commissionerId);
    expect(text).not.toMatch(/local-[0-9a-f]{16}/);
    expect(text).not.toMatch(/userId|UserId/);
  });

  it("paginates with an opaque cursor: default 50, max 100, no overlap and nothing missed", async () => {
    const s = await setup();
    const all = (await queryPrefix(db, seasonPk(s.seasonId), "AUDIT#")).map((a) =>
      String(a.auditId),
    );
    expect(all.length).toBeGreaterThanOrEqual(5);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: { status: number; json: Json } = await s.boss.get(
        `/audit?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      expect(res.status).toBe(200);
      const page = auditResponse.parse(res.json);
      expect(page.events.length).toBeLessThanOrEqual(2);
      seen.push(...page.events.map((e) => e.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor && pages < 50);
    expect(cursor).toBeNull();
    expect(pages).toBe(Math.ceil(all.length / 2));
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual([...all].sort().reverse());

    // limit above the max is clamped; the default returns everything here (< 50 events)
    expect(auditResponse.parse((await s.boss.get("/audit?limit=1000")).json).events).toHaveLength(
      all.length,
    );
    expect(auditResponse.parse((await s.boss.get("/audit")).json).events).toHaveLength(all.length);
  });

  it("rejects a bad limit or cursor, including another season's cursor", async () => {
    const s = await setup();
    const other = await setup();
    for (const q of ["limit=0", "limit=abc", "limit=1.5", "cursor=%25%25", "cursor=e30"]) {
      const res = await s.boss.get(`/audit?${q}`);
      expect(res.status, q).toBe(400);
      expect(apiError.parse(res.json).error.code).toBe("validation_error");
    }
    const page = auditResponse.parse((await other.boss.get("/audit?limit=1")).json);
    const foreign = await s.boss.get(`/audit?cursor=${encodeURIComponent(page.nextCursor!)}`);
    expect(foreign.status).toBe(400);
  });
});

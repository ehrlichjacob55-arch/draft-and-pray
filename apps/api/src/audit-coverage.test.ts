/**
 * Acceptance: every commissioner action is audited (CLAUDE.md rules, docs/design/10 §4).
 *
 * The test walks each commissioner-only mutating route once and asserts it wrote an AUDIT item.
 * A final test compares that walk with the routes the app really registers, so a new mutating
 * route that is neither walked here nor listed as a member route fails the build.
 */
import {
  importPool,
  listTeams,
  queryPrefix,
  seasonPk,
  syntheticPool,
  type Dynamo,
  type PoolPlayerInput,
} from "@dnp/db";
import { createTestDynamo } from "@dnp/db/testing";
import { BUILTIN_RULESETS } from "@dnp/domain";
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
import { completeDraft, createTestSeason, putRosterEntry } from "./testing/league";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const NOW = new Date("2026-01-12T12:00:00.000Z");
const WC_EVENTS = ["401772976", "401772977", "401772978", "401772979", "401772980", "401772981"];
const GOLDEN = "401772979";

/**
 * Mutating routes that are NOT commissioner-only: any league member (or any signed-in user) may
 * call them. Their audit is covered where they are tested (draft-api: `draft.pick`,
 * `draft.auto_draft`); queues and tickets are private settings, not league decisions.
 */
const MEMBER_ROUTES = [
  "POST /seasons/:seasonId/draft/picks",
  "PUT /seasons/:seasonId/draft/queue",
  "PUT /seasons/:seasonId/draft/auto-draft",
  "POST /realtime/ticket",
];

let db: Dynamo;
const walked = new Set<string>();
let routes: string[] = [];

beforeAll(async () => {
  db = await createTestDynamo("api-audit-coverage");
});

const source: LiveSource = {
  async fetchRoundGames() {
    return allScoreboards().map(({ round, games }) => ({ round, games: round === 1 ? games : [] }));
  },
  async fetchSummary(id) {
    return summary(id);
  },
};

function makeApp() {
  const pool = syntheticPool();
  const app = createApp({
    config: loadConfig({}),
    db,
    now: () => NOW,
    liveSource: source,
    poolSource: { source: "synthetic", load: async () => pool },
  });
  routes = app.routes
    .filter((r) => r.method !== "GET" && r.method !== "ALL")
    .map((r) => `${r.method} ${r.path.replace(/^\/api/, "")}`);
  return { app, pool };
}

function client(app: ReturnType<typeof createApp>, seasonId: string, as: string) {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      headers: { "x-dev-user-email": as, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : null) as Json };
  };
  const auditCount = async () =>
    (await queryPrefix(db, seasonPk(seasonId), "AUDIT#", { consistentRead: true })).length;
  /** Runs one commissioner call, expects success, and expects at least one new audit event. */
  const step = async (pattern: string, method: string, path: string, body?: unknown) => {
    const before = await auditCount();
    const res = await call(method, `/seasons/${seasonId}${path}`, body);
    expect(res.status, `${pattern}: ${JSON.stringify(res.json)}`).toBeLessThan(300);
    expect(await auditCount(), `${pattern} wrote no audit event`).toBeGreaterThan(before);
    walked.add(pattern);
    return res;
  };
  return { call, step };
}

describe("every commissioner mutation writes an audit event", () => {
  it("managers, team names, player pool, scoring rules and the draft", async () => {
    const { app, pool } = makeApp();
    const t = await createTestSeason(db, { managers: 0, ruleset: false });
    const sid = t.seasonId;
    const boss = client(app, sid, t.commissionerEmail);

    // Eight managers join (the commissioner is one of them).
    const emails = [
      t.commissionerEmail,
      ...Array.from({ length: 7 }, (_, i) => `m${i}-${sid}@x.test`),
    ];
    for (const [i, email] of emails.entries()) {
      const res = await boss.step("POST /seasons/:seasonId/managers", "POST", "/managers", {
        firstName: "Sekrit",
        lastName: `Person${i}`,
        email,
      });
      expect(res.status).toBe(201);
    }
    for (const email of emails) await client(app, sid, email).call("GET", "/me");

    // A ninth, not yet joined: resend, edit, remove, then add again and let them join.
    const pending = `late-${sid}@x.test`;
    const added = await boss.step("POST /seasons/:seasonId/managers", "POST", "/managers", {
      firstName: "Sekrit",
      lastName: "Late",
      email: pending,
    });
    const pendingTeam = added.json.teamId as string;
    await boss.step(
      "POST /seasons/:seasonId/managers/:teamId/resend",
      "POST",
      `/managers/${pendingTeam}/resend`,
      {},
    );
    await boss.step(
      "PATCH /seasons/:seasonId/managers/:teamId",
      "PATCH",
      `/managers/${pendingTeam}`,
      { firstName: "Sekrit", lastName: "Later", email: pending },
    );
    await boss.step(
      "DELETE /seasons/:seasonId/managers/:teamId",
      "DELETE",
      `/managers/${pendingTeam}`,
    );
    await boss.step("POST /seasons/:seasonId/managers", "POST", "/managers", {
      firstName: "Sekrit",
      lastName: "Last",
      email: pending,
    });
    await client(app, sid, pending).call("GET", "/me");
    const teams = await listTeams(db, sid);
    expect(teams).toHaveLength(9);

    // The commissioner renames someone else's team.
    const other = teams.find((x) => x.managerUserId !== t.commissionerId)!;
    const before = (await queryPrefix(db, seasonPk(sid), "AUDIT#")).length;
    const renamed = await boss.call("PATCH", `/teams/${sid}/${other.teamId}`, {
      name: "Renamed By Boss",
    });
    expect(renamed.status).toBe(200);
    expect((await queryPrefix(db, seasonPk(sid), "AUDIT#")).length).toBeGreaterThan(before);
    walked.add("PATCH /teams/:seasonId/:teamId");

    // Player pool.
    await boss.step("POST /seasons/:seasonId/pool/import", "POST", "/pool/import", {
      seasonYear: 2025,
    });
    const manual = await boss.step("POST /seasons/:seasonId/players", "POST", "/players", {
      name: "Manual Player",
      position: "WR",
      nflTeam: pool.teams[0]!.abbr,
    });
    await boss.step(
      "PATCH /seasons/:seasonId/players/:playerId",
      "PATCH",
      `/players/${manual.json.playerId}`,
      { inPool: false },
    );

    // Scoring rules.
    const body = {
      rules: BUILTIN_RULESETS.league.rules,
      rounding: BUILTIN_RULESETS.league.rounding,
    };
    await boss.step("POST /seasons/:seasonId/scoring/seed", "POST", "/scoring/seed", {
      ruleset: "league",
    });
    await boss.step("POST /seasons/:seasonId/scoring/versions", "POST", "/scoring/versions", {
      ...body,
      activate: false,
    });
    await boss.step(
      "PUT /seasons/:seasonId/scoring/versions/:version",
      "PUT",
      "/scoring/versions/2",
      { ...body, note: "edited" },
    );
    await boss.step(
      "POST /seasons/:seasonId/scoring/versions/:version/lock",
      "POST",
      "/scoring/versions/2/lock",
      {},
    );
    await boss.step(
      "POST /seasons/:seasonId/scoring/versions/:version/activate",
      "POST",
      "/scoring/versions/2/activate",
      {},
    );

    // The draft.
    const order = (await listTeams(db, sid)).map((x) => x.teamId);
    await boss.step("PUT /seasons/:seasonId/draft/order", "PUT", "/draft/order", { order });
    await boss.step("POST /seasons/:seasonId/draft/start", "POST", "/draft/start", {});
    await boss.step("POST /seasons/:seasonId/draft/clock", "POST", "/draft/clock", {});
    await boss.step("DELETE /seasons/:seasonId/draft/clock", "DELETE", "/draft/clock");
    await boss.step("POST /seasons/:seasonId/draft/autopick", "POST", "/draft/autopick", {
      expectedPick: 1,
    });
    await boss.step("POST /seasons/:seasonId/draft/pause", "POST", "/draft/pause", {});
    await boss.step("POST /seasons/:seasonId/draft/resume", "POST", "/draft/resume", {});
    await boss.step("POST /seasons/:seasonId/draft/undo", "POST", "/draft/undo", {});
    await boss.step("POST /seasons/:seasonId/draft/reset", "POST", "/draft/reset", {
      confirm: "REDRAFT",
    });
  });

  it("live stats, overrides and rounds", async () => {
    const { app } = makeApp();
    const t = await createTestSeason(db, { managers: 2 });
    const sid = t.seasonId;
    const boss = client(app, sid, t.commissionerEmail);

    const byId = new Map<string, PoolPlayerInput>();
    for (const ev of WC_EVENTS) {
      const sum = summary(ev);
      for (const a of sum.athletes)
        byId.set(a.id, {
          providerPlayerId: `espn:${a.id}`,
          espnId: a.id,
          name: a.name,
          position: a.stats.kicking
            ? "K"
            : a.stats.passing
              ? "QB"
              : a.stats.receiving
                ? "WR"
                : "RB",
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
      now: NOW.toISOString(),
    });
    const stafford = String(
      (await queryPrefix(db, seasonPk(sid), "PLAYER#")).find((p) => p.name === "Matthew Stafford")
        ?.playerId,
    );

    await boss.step("PUT /seasons/:seasonId/ingest", "PUT", "/ingest", { enabled: true });
    await boss.step("POST /seasons/:seasonId/ingest/run", "POST", "/ingest/run", {});
    await boss.step("PUT /seasons/:seasonId/overrides", "PUT", "/overrides", {
      gameId: GOLDEN,
      playerId: stafford,
      statKey: "pass_yds",
      value: 300,
      reason: "Scorer's correction",
    });
    await boss.step(
      "DELETE /seasons/:seasonId/overrides/:gameId/:playerId/:statKey",
      "DELETE",
      `/overrides/${GOLDEN}/${stafford}/pass_yds`,
    );
    await boss.step(
      "POST /seasons/:seasonId/rounds/:round/finalize",
      "POST",
      "/rounds/1/finalize",
      {},
    );
    await boss.step(
      "POST /seasons/:seasonId/rounds/:round/unfreeze",
      "POST",
      "/rounds/1/unfreeze",
      { reason: "Late stat correction" },
    );

    // Roster exceptions.
    const players = await queryPrefix(db, seasonPk(sid), "PLAYER#");
    const young = String(players.find((p) => p.name === "Bryce Young")?.playerId);
    await completeDraft(db, sid);
    await putRosterEntry(db, sid, { teamId: t.teamIds[0]!, slot: "QB", playerId: stafford });
    const applied = await boss.step(
      "POST /seasons/:seasonId/roster-transactions",
      "POST",
      "/roster-transactions",
      {
        teamId: t.teamIds[0],
        slot: "QB",
        playerInId: young,
        expectedPlayerOutId: stafford,
        effectiveRound: 2,
        reason: "Injury",
      },
    );
    await boss.step(
      "POST /seasons/:seasonId/roster-transactions/:txnId/undo",
      "POST",
      `/roster-transactions/${applied.json.transactions[0].txnId}/undo`,
      { reason: "Wrong player" },
    );
  });

  it("covers every mutating route the app registers (a new route must be walked above or be a member route)", () => {
    expect(routes.length).toBeGreaterThan(20);
    const unwalked = routes.filter((r) => !walked.has(r) && !MEMBER_ROUTES.includes(r));
    expect(unwalked, "commissioner routes with no audit check").toEqual([]);
    // Neither list may name a route that no longer exists.
    for (const r of [...walked, ...MEMBER_ROUTES]) expect(routes, r).toContain(r);
  });
});

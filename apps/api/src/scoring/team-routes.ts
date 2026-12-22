/**
 * Team page, player page (any league member) and the commissioner audit log
 * (docs/design/06 §6/§7, 10 §3 A9). Nothing here returns owner names, emails or user ids.
 */
import {
  AUDIT_DEFAULT_LIMIT,
  AUDIT_MAX_LIMIT,
  type AuditEvent,
  type AuditResponse,
  type PlayerPageResponse,
  type TeamPageResponse,
} from "@dnp/contract";
import {
  getMember,
  listAuditPage,
  listTeams,
  loadSeason,
  parseItem,
  queryPrefix,
  seasonPk,
  skPrefix,
  type AuditItem,
  type Dynamo,
} from "@dnp/db";
import type { Hono } from "hono";
import type { AppEnv } from "../http/auth";
import { loadSeasonMeta, requireCommissioner, requireMember } from "../http/authz";
import { ApiError, notFound } from "../http/errors";
import { buildPlayerPage, buildTeamPage } from "./team-view";

export interface TeamRouteDeps {
  db: Dynamo;
}

// ---- Audit log presentation ----

const EMAIL_RE = /[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g;
/** Keys that carry a person: user ids and emails never leave the server. */
const PERSON_KEY = /user_?id|email|^sub$/i;
/** Details too bulky for the log (the per-team score map of a finalize). */
const BULKY_KEYS = new Set(["teamScores"]);

/** Deep copy without person keys; any email-looking string is replaced. */
export function scrubDetails(value: unknown): unknown {
  if (typeof value === "string") return value.replace(EMAIL_RE, "[hidden]");
  if (Array.isArray(value)) return value.map(scrubDetails);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !PERSON_KEY.test(k) && !BULKY_KEYS.has(k))
        .map(([k, v]) => [k, scrubDetails(v)]),
    );
  return value;
}

export const encodeCursor = (key: { pk: string; sk: string }): string =>
  Buffer.from(JSON.stringify({ pk: key.pk, sk: key.sk })).toString("base64url");

export function decodeCursor(raw: string): { pk: string; sk: string } {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    const { pk, sk } = parsed as { pk?: unknown; sk?: unknown };
    if (typeof pk === "string" && typeof sk === "string") return { pk, sk };
  } catch {
    /* fall through */
  }
  throw new ApiError(400, "validation_error", "That cursor is not valid");
}

export function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw === "") return AUDIT_DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1)
    throw new ApiError(400, "validation_error", "limit must be a whole number of 1 or more");
  return Math.min(n, AUDIT_MAX_LIMIT);
}

export function registerTeamRoutes(app: Hono<AppEnv>, deps: TeamRouteDeps) {
  const { db } = deps;

  const memberSeason = async (seasonId: string, user: AppEnv["Variables"]["user"]) => {
    const season = await loadSeasonMeta(db, seasonId);
    await requireMember(db, season.leagueId, user);
    return season;
  };

  app.get("/seasons/:seasonId/teams/:teamId", async (c) => {
    const season = await memberSeason(c.req.param("seasonId"), c.get("user"));
    const body = buildTeamPage(await loadSeason(db, season.seasonId), c.req.param("teamId"));
    if (!body) throw notFound("Team not found");
    return c.json(body satisfies TeamPageResponse);
  });

  app.get("/seasons/:seasonId/players/:playerId", async (c) => {
    const season = await memberSeason(c.req.param("seasonId"), c.get("user"));
    const body = buildPlayerPage(await loadSeason(db, season.seasonId), c.req.param("playerId"));
    if (!body) throw notFound("Player not found");
    return c.json(body satisfies PlayerPageResponse);
  });

  // A9: newest first, paginated. Names are resolved here so the log never needs user ids.
  app.get("/seasons/:seasonId/audit", async (c) => {
    const season = await loadSeasonMeta(db, c.req.param("seasonId"));
    await requireCommissioner(db, season.leagueId, c.get("user"));
    const limit = parseLimit(c.req.query("limit"));
    const cursor = c.req.query("cursor");
    const after = cursor ? decodeCursor(cursor) : undefined;
    let page;
    try {
      page = await listAuditPage(db, season.seasonId, { limit, ...(after ? { after } : {}) });
    } catch (err) {
      if ((err as Error).message === "invalid_cursor")
        throw new ApiError(400, "validation_error", "That cursor is not valid");
      throw err;
    }

    const pk = seasonPk(season.seasonId);
    const [teams, rawPlayers, rawGames] = await Promise.all([
      listTeams(db, season.seasonId),
      queryPrefix(db, pk, skPrefix.players),
      queryPrefix(db, pk, "GAME#"),
    ]);
    const teamName = new Map(teams.map((t) => [t.teamId, t.name]));
    const playerName = new Map<string, string>();
    for (const r of rawPlayers) {
      const p = parseItem(r);
      if (p.type === "Player") playerName.set(p.playerId, p.name);
    }
    const gameLabel = new Map<string, string>();
    for (const r of rawGames) {
      const g = parseItem(r);
      if (g.type === "Game") gameLabel.set(g.gameId, `${g.away} @ ${g.home}`);
    }

    const actors = new Map<string, string>();
    const actorLabel = async (e: AuditItem): Promise<string> => {
      const id = e.actorUserId;
      if (id === null) return "System";
      const known = actors.get(id);
      if (known) return known;
      const role = (await getMember(db, season.leagueId, id))?.role;
      const label =
        role === "commissioner"
          ? "Commissioner"
          : (teams.find((t) => t.managerUserId === id)?.name ?? "A manager");
      actors.set(id, label);
      return label;
    };

    const events: AuditEvent[] = [];
    for (const e of page.events) {
      const details = scrubDetails(e.details) as Record<string, unknown>;
      const named = (key: string, names: Map<string, string>, as: string) => {
        const id = details[key];
        const name = typeof id === "string" ? names.get(id) : undefined;
        if (name !== undefined) details[as] = name;
      };
      named("teamId", teamName, "teamName");
      named("playerId", playerName, "playerName");
      named("playerOutId", playerName, "playerOutName");
      named("playerInId", playerName, "playerInName");
      named("gameId", gameLabel, "gameLabel");
      events.push({
        id: e.auditId,
        at: e.at,
        action: e.action,
        actor: await actorLabel(e),
        details,
      });
    }
    return c.json({
      events,
      nextCursor: page.nextKey ? encodeCursor(page.nextKey) : null,
    } satisfies AuditResponse);
  });
}

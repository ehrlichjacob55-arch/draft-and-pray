/**
 * The ONLY place key strings are built (docs/design/10 §2). Numbers inside sort keys are
 * zero-padded so lexicographic order equals numeric order.
 */
import type { Slot } from "@dnp/domain";

const pad = (n: number, width: number) => String(n).padStart(width, "0");

export interface Key {
  pk: string;
  sk: string;
}
export interface KeyWithGsi1 extends Key {
  gsi1pk: string;
  gsi1sk: string;
}

export const seasonPk = (seasonId: string) => `SEASON#${seasonId}`;
export const leaguePk = (leagueId: string) => `LEAGUE#${leagueId}`;

// ---- Global partitions ----
export const userKey = (userId: string): Key => ({ pk: `USER#${userId}`, sk: "PROFILE" });
export const userGsi1 = (email: string) => ({ gsi1pk: `EMAIL#${email}`, gsi1sk: "USER" });
export const userKeys = (userId: string, email: string): KeyWithGsi1 => ({
  ...userKey(userId),
  ...userGsi1(email),
});
/** A5/A6 query keys. */
export const gsiUserPk = (userId: string) => `USER#${userId}`;
export const gsiEmailPk = (email: string) => `EMAIL#${email}`;

export const leagueKey = (leagueId: string): Key => ({ pk: leaguePk(leagueId), sk: "META" });
export const leagueMemberKey = (leagueId: string, userId: string): KeyWithGsi1 => ({
  pk: leaguePk(leagueId),
  sk: `MEMBER#${userId}`,
  gsi1pk: `USER#${userId}`,
  gsi1sk: `LEAGUE#${leagueId}`,
});
export const seasonPointerKey = (leagueId: string, year: number): Key => ({
  pk: leaguePk(leagueId),
  sk: `SEASON#${year}`,
});
// ---- Season partition ----
export const seasonMetaKey = (seasonId: string): Key => ({ pk: seasonPk(seasonId), sk: "META" });
export const rulesetKey = (seasonId: string, version: number): Key => ({
  pk: seasonPk(seasonId),
  sk: `RULESET#v${pad(version, 3)}`,
});
export const teamKey = (seasonId: string, teamId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `TEAM#${teamId}`,
});
/** One team per user per season (docs/design/11 §2). */
export const teamOwnerKey = (seasonId: string, userId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `TEAMOWNER#${userId}`,
});
/**
 * Commissioner-only manager record (docs/design/13 §4): names + email. Unclaimed ones are also
 * indexed by normalized email so `/me` can auto-claim them (A13).
 */
export const managerPrivateKey = (seasonId: string, teamId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `PRIVATE#MANAGER#${teamId}`,
});
export const pendingManagerGsi1 = (email: string, seasonId: string) => ({
  gsi1pk: gsiPendingPk(email),
  gsi1sk: `SEASON#${seasonId}`,
});
/** A13 query key. `email` must be normalized. */
export const gsiPendingPk = (email: string) => `PENDING#${email}`;
export const draftKey = (seasonId: string): Key => ({ pk: seasonPk(seasonId), sk: "DRAFT" });
export const pickKey = (seasonId: string, overallPick: number): Key => ({
  pk: seasonPk(seasonId),
  sk: `PICK#${pad(overallPick, 3)}`,
});
export const queueKey = (seasonId: string, teamId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `QUEUE#${teamId}`,
});
export const rosterEntryKey = (
  seasonId: string,
  teamId: string,
  slot: Slot,
  fromRound: number,
): Key => ({ pk: seasonPk(seasonId), sk: `ROSTER#${teamId}#${slot}#${fromRound}` });
export const nflTeamKey = (seasonId: string, abbr: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `NFLTEAM#${abbr}`,
});
export const playerKey = (seasonId: string, playerId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `PLAYER#${playerId}`,
});
export const poolImportKey = (seasonId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: "POOLIMPORT",
});
/** docs/design/14 §6. `hash` = sha256 hex of the ticket. */
export const wsTicketKey = (hash: string): Key => ({ pk: `WSTICKET#${hash}`, sk: "TICKET" });
export const roundKey = (seasonId: string, round: number): Key => ({
  pk: seasonPk(seasonId),
  sk: `ROUND#${round}`,
});
export const gameKey = (seasonId: string, gameId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `GAME#${gameId}`,
});
export const statsKey = (seasonId: string, gameId: string, playerId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `STATS#${gameId}#${playerId}`,
});
export const overrideKey = (
  seasonId: string,
  gameId: string,
  playerId: string,
  statKey: string,
): Key => ({ pk: seasonPk(seasonId), sk: `OVERRIDE#${gameId}#${playerId}#${statKey}` });
export const pointsKey = (seasonId: string, gameId: string, playerId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `POINTS#${gameId}#${playerId}`,
});
export const teamScoreKey = (seasonId: string, round: number, teamId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `TEAMSCORE#${round}#${teamId}`,
});
/** Global ingest registry partition (docs/design/10 A15): one tiny item per season. */
export const INGEST_PK = "INGEST";
export const ingestKey = (seasonId: string): Key => ({ pk: INGEST_PK, sk: `SEASON#${seasonId}` });
export const txnKey = (seasonId: string, txnId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `TXN#${txnId}`,
});
export const auditKey = (seasonId: string, auditId: string): Key => ({
  pk: seasonPk(seasonId),
  sk: `AUDIT#${auditId}`,
});

// ---- Sort-key prefixes for Query begins_with (A2/A4/A9/A10/A11) ----
export const skPrefix = {
  picks: "PICK#",
  /** Roster transactions (redraft cleanup). */
  txns: "TXN#",
  players: "PLAYER#",
  teams: "TEAM#",
  teamOwners: "TEAMOWNER#",
  /** Every `PRIVATE#…` item: never returned to members (docs/design/13 §4). */
  private: "PRIVATE#",
  privateManagers: "PRIVATE#MANAGER#",
  seasonPointers: "SEASON#",
  members: "MEMBER#",
  audit: "AUDIT#",
  teamScores: "TEAMSCORE#",
  /** One round's team scores (finalize). */
  teamScoresOfRound: (round: number) => `TEAMSCORE#${round}#`,
  overrides: "OVERRIDE#",
  points: "POINTS#",
  /** One game's stat lines (A16). */
  statsOfGame: (gameId: string) => `STATS#${gameId}#`,
  /** Every team's roster entries (redraft cleanup, doc 10 §4.8). */
  rosters: "ROSTER#",
  rosterOfTeam: (teamId: string) => `ROSTER#${teamId}#`,
} as const;

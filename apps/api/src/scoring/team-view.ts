/**
 * Team page and player page views (docs/design/06 §6): pure builders over one season snapshot.
 * Points are never computed here: they are the stored POINTS rows (raw stats + overrides under the
 * ruleset, written by the recompute), summed per round.
 */
import {
  playerPageResponse,
  teamPageResponse,
  type PlayerGame,
  type PlayerPageResponse,
  type PlayerStatus,
  type TeamPageResponse,
  type TeamSlotRound,
} from "@dnp/contract";
import type { SeasonSnapshot } from "@dnp/db";
import {
  PLAYOFF_ROUNDS,
  SLOTS,
  applyOverrides,
  currentRound,
  rosterSlotsForRound,
  sumPoints,
} from "@dnp/domain";
import { overridesOf, providerLine } from "./game-lines";
import { buildStandings, roundingOf, roundsOf } from "./round-routes";

/** alive / bye / out: the same NFL-team states the standings "Alive" count uses. */
function playerStatusOf(snap: SeasonSnapshot, nflTeam: string): PlayerStatus {
  const status = snap.nflTeams.find((t) => t.abbr === nflTeam)?.status;
  if (!status || status === "eliminated") return "out";
  return status === "bye" ? "bye" : "alive";
}

const codeOf = (round: number) => PLAYOFF_ROUNDS[round - 1] ?? "WC";

/** A player's points in a round: stored rows summed; 0 once their team's game is final without a row; else null. */
function roundPoints(
  snap: SeasonSnapshot,
  rounding: number,
  player: { playerId: string; nflTeam: string },
  round: number,
): number | null {
  const rows = snap.points.filter((p) => p.playerId === player.playerId && p.round === round);
  if (rows.length > 0)
    return sumPoints(
      rows.map((r) => r.points),
      rounding,
    );
  const played = snap.games.some(
    (g) =>
      g.round === round &&
      g.status === "final" &&
      (g.home === player.nflTeam || g.away === player.nflTeam),
  );
  return played ? 0 : null;
}

export function buildTeamPage(snap: SeasonSnapshot, teamId: string): TeamPageResponse | undefined {
  const team = snap.teams.find((t) => t.teamId === teamId);
  if (!team) return undefined;
  const rounds = roundsOf(snap);
  const standing = buildStandings(snap).rows.find((r) => r.teamId === teamId);
  const rounding = roundingOf(snap);
  const players = new Map(snap.players.map((p) => [p.playerId, p]));
  const entries = snap.rosterEntries.filter((e) => e.teamId === teamId);
  const shown = rosterSlotsForRound(entries, currentRound(rounds));
  const perRound = new Map(rounds.map((r) => [r.round, rosterSlotsForRound(entries, r.round)]));

  const slots = SLOTS.map((slot) => {
    const player = players.get(shown.get(slot)?.playerId ?? "");
    const cells = rounds.map(({ round, status }): TeamSlotRound => {
      const occupant = players.get(perRound.get(round)?.get(slot)?.playerId ?? "");
      if (!occupant || status === "upcoming")
        return {
          round,
          points: null,
          provisional: false,
          bye: false,
          playerId: occupant?.playerId ?? null,
        };
      const nfl = snap.nflTeams.find((t) => t.abbr === occupant.nflTeam);
      const hasGame = snap.games.some(
        (g) => g.round === round && (g.home === occupant.nflTeam || g.away === occupant.nflTeam),
      );
      const bye = round === 1 && nfl?.seed === 1 && !hasGame;
      const points = bye ? null : roundPoints(snap, rounding, occupant, round);
      return {
        round,
        points,
        provisional: points !== null && status !== "finalized",
        bye,
        playerId: occupant.playerId,
      };
    });
    return {
      slot,
      player: player
        ? {
            playerId: player.playerId,
            name: player.name,
            position: player.position,
            nflTeam: player.nflTeam,
            status: playerStatusOf(snap, player.nflTeam),
          }
        : null,
      holders: entries
        .filter((e) => e.slot === slot)
        .sort((a, b) => a.fromRound - b.fromRound)
        .flatMap((e) => {
          const p = players.get(e.playerId);
          return p
            ? [
                {
                  playerId: p.playerId,
                  name: p.name,
                  nflTeam: p.nflTeam,
                  position: p.position,
                  fromRound: e.fromRound,
                },
              ]
            : [];
        }),
      rounds: cells,
    };
  });

  return teamPageResponse.parse({
    teamId,
    teamName: team.name,
    rank: standing?.rank ?? 1,
    tied: standing?.tied ?? false,
    total: standing?.total ?? 0,
    playersAlive: standing?.playersAlive ?? 0,
    playersTotal: standing?.playersTotal ?? 0,
    rounds: rounds.map(({ round, code, status }) => ({ round, code, status })),
    slots,
  });
}

export function buildPlayerPage(
  snap: SeasonSnapshot,
  playerId: string,
): PlayerPageResponse | undefined {
  const player = snap.players.find((p) => p.playerId === playerId);
  if (!player) return undefined;
  const rounding = roundingOf(snap);
  const roundStatus = new Map(roundsOf(snap).map((r) => [r.round, r.status]));
  const drafter = player.draftedByTeamId
    ? snap.teams.find((t) => t.teamId === player.draftedByTeamId)
    : undefined;

  const games: PlayerGame[] = snap.games
    .filter((g) => g.home === player.nflTeam || g.away === player.nflTeam)
    .sort((a, b) => a.round - b.round || a.kickoff.localeCompare(b.kickoff))
    .map((g) => {
      const home = g.home === player.nflTeam;
      let provider: ReturnType<typeof providerLine>;
      try {
        provider = providerLine(snap, g.gameId, playerId);
      } catch {
        provider = undefined; // an unreadable line shows as no stats (the commissioner sees the issue)
      }
      const base = provider ?? { counts: {} };
      const overrides = overridesOf(snap, g.gameId, playerId);
      let effective = base;
      try {
        effective = applyOverrides(base, overrides).statLine;
      } catch {
        // an impossible override leaves the provider's line (the commissioner sees the issue)
      }
      const row = snap.points.find((p) => p.gameId === g.gameId && p.playerId === playerId);
      const providerCounts = base.counts as Record<string, number>;
      return {
        gameId: g.gameId,
        round: g.round,
        code: codeOf(g.round),
        roundStatus: roundStatus.get(g.round) ?? "upcoming",
        opponent: home ? g.away : g.home,
        home,
        score: home
          ? { team: g.homeScore, opponent: g.awayScore }
          : { team: g.awayScore, opponent: g.homeScore },
        status: g.status,
        stats: { ...(effective.counts as Record<string, number>) },
        overridden: Object.fromEntries(
          Object.entries(overrides).map(([key, to]) => [
            key,
            { from: providerCounts[key] ?? 0, to: Number(to) },
          ]),
        ),
        breakdown: (row?.breakdown ?? []).map((b) => ({
          ruleIndex: b.ruleIndex,
          stat: b.stat,
          ...(b.label ? { label: b.label } : {}),
          value: b.value,
          points: b.points,
        })),
        points: row?.points ?? null,
      };
    });

  return playerPageResponse.parse({
    playerId,
    name: player.name,
    position: player.position,
    nflTeam: player.nflTeam,
    status: playerStatusOf(snap, player.nflTeam),
    draftedBy: drafter ? { teamId: drafter.teamId, teamName: drafter.name } : null,
    addedFromRound:
      snap.txns.find((t) => !t.undoneAt && t.playerInId === playerId)?.effectiveRound ?? null,
    replacedFromRound:
      snap.txns.find((t) => !t.undoneAt && t.playerOutId === playerId)?.effectiveRound ?? null,
    total: sumPoints(
      games.map((g) => g.points ?? 0),
      rounding,
    ),
    games,
  });
}

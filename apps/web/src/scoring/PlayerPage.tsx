import type { PlayerGame, PlayerPageResponse } from "@dnp/contract";
import { PLAYOFF_ROUNDS } from "@dnp/domain";
import { Link, useParams } from "react-router";
import { useApi } from "../api";
import { Card, ErrorWithRetry, Loading } from "../components/ui";
import { friendlyError } from "../lib/messages";
import { useLeague } from "../league/LeagueProvider";
import { useQuery } from "../useQuery";
import { statLabel } from "./catalog";
import { Badge } from "./fields";
import { ROUND_NAMES } from "./LiveStatsSection";
import { fmt } from "./StandingsPage";
import { StatusChip } from "./TeamPage";
import { useScoresRefresh } from "./useScoresRefresh";

const GAME_STATUS: Record<string, string> = {
  scheduled: "Not started",
  in_progress: "In progress",
  final: "Final",
};

/** `/players/:playerId`: one player's playoff games, stats and points. */
export function PlayerPage() {
  const { playerId = "" } = useParams();
  const league = useLeague();
  if (league.status === "loading") return <Loading />;
  if (league.status === "error")
    return <ErrorWithRetry message={friendlyError(league.error)} onRetry={league.reload} />;
  if (!league.season)
    return (
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Player</h2>
        <p className="text-muted">There is no season yet.</p>
      </section>
    );
  return <Player seasonId={league.season.seasonId} playerId={playerId} />;
}

function Player({ seasonId, playerId }: { seasonId: string; playerId: string }) {
  const api = useApi();
  const query = useQuery(`player:${seasonId}:${playerId}`, () =>
    api.playerPage(seasonId, playerId),
  );
  const { reload } = query;
  const live = query.status === "ready" && query.data.games.some((g) => g.roundStatus === "live");
  useScoresRefresh(seasonId, reload, live);

  return (
    <section className="space-y-3">
      <Link to="/standings" className="text-sm text-accent underline">
        ← Standings
      </Link>
      {query.status === "loading" && <Loading />}
      {query.status === "error" && (
        <ErrorWithRetry message={friendlyError(query.error)} onRetry={query.reload} />
      )}
      {query.status === "ready" && <PlayerGames data={query.data} />}
    </section>
  );
}

function PlayerGames({ data }: { data: PlayerPageResponse }) {
  return (
    <>
      <div className="space-y-1">
        <h2 className="text-xl font-semibold">{data.name}</h2>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
          <span>
            {data.position} · {data.nflTeam}
          </span>
          <StatusChip status={data.status} />
          <span>
            <Ownership data={data} />
          </span>
        </p>
        <p className="text-sm">
          Total <span className="font-mono font-semibold">{fmt(data.total)}</span> pts
        </p>
      </div>
      {data.games.length === 0 ? (
        <p className="text-muted">No playoff games yet.</p>
      ) : (
        data.games.map((g) => <GameCard key={g.gameId} game={g} team={data.nflTeam} />)
      )}
    </>
  );
}

/** Who has the player: by the draft, or by a roster exception (and until when). */
function Ownership({ data }: { data: PlayerPageResponse }) {
  const { draftedBy, addedFromRound, replacedFromRound } = data;
  if (!draftedBy) return <>Not drafted</>;
  const roundName = (r: number) => ROUND_NAMES[PLAYOFF_ROUNDS[r - 1] ?? "WC"];
  return (
    <>
      {addedFromRound === null ? "Drafted by " : "Added by "}
      <Link to={`/teams/${draftedBy.teamId}`} className="text-accent underline">
        {draftedBy.teamName}
      </Link>
      {addedFromRound !== null && ` from ${roundName(addedFromRound)}`}
      {replacedFromRound !== null && ` · replaced from ${roundName(replacedFromRound)}`}
    </>
  );
}

function GameCard({ game, team }: { game: PlayerGame; team: string }) {
  const started = game.status !== "scheduled";
  // Stats with a value, plus any overridden stat (even when it now reads 0).
  const keys = Object.keys({ ...game.stats, ...game.overridden }).filter(
    (k) => (game.stats[k] ?? 0) !== 0 || game.overridden[k],
  );
  return (
    <Card data-testid={`game-${game.gameId}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          {ROUND_NAMES[game.code]} · {game.home ? "vs" : "at"} {game.opponent}
        </h3>
        <span className="font-mono text-lg font-semibold" aria-label="Points">
          {game.points === null ? "—" : fmt(game.points)}
        </span>
      </div>
      <p className="text-sm text-muted">
        {started ? `${team} ${game.score.team}–${game.score.opponent} ${game.opponent} · ` : ""}
        {GAME_STATUS[game.status] ?? game.status}
      </p>
      {keys.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No stats yet.</p>
      ) : (
        <ul aria-label="Stat line" className="mt-2 space-y-0.5 text-sm">
          {keys.map((k) => {
            const edit = game.overridden[k];
            return (
              <li key={k}>
                {statLabel(k)}{" "}
                {edit ? (
                  <>
                    <Badge tone="accent">Edited</Badge>{" "}
                    <span className="text-muted">
                      {edit.from} → <span className="font-semibold text-text">{edit.to}</span>
                    </span>
                  </>
                ) : (
                  <span className="font-semibold">{game.stats[k]}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {game.breakdown.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-accent">Points breakdown</summary>
          <ul className="mt-1 space-y-0.5">
            {game.breakdown.map((b, i) => (
              <li key={`${b.ruleIndex}-${i}`} className="flex justify-between gap-2">
                <span>{b.label ?? statLabel(b.stat)}</span>
                <span className="font-mono">{fmt(b.points)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

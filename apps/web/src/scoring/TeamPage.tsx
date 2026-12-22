import type { PlayerStatus, TeamPageResponse, TeamSlot, TeamSlotRound } from "@dnp/contract";
import { currentRound } from "@dnp/domain";
import { Link, Navigate, useParams } from "react-router";
import { useApi } from "../api";
import { ErrorWithRetry, Loading } from "../components/ui";
import { friendlyError } from "../lib/messages";
import { useLeague } from "../league/LeagueProvider";
import { useQuery } from "../useQuery";
import { Badge } from "./fields";
import { fmt } from "./StandingsPage";
import { useScoresRefresh } from "./useScoresRefresh";

export const STATUS_LABEL: Record<PlayerStatus, string> = {
  alive: "Alive",
  bye: "Bye",
  out: "Out",
};
const STATUS_TONE = { alive: "ok", bye: "accent", out: "error" } as const;

export function StatusChip({ status }: { status: PlayerStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

/** "24.1", "24.1*" (provisional), "BYE" or "—". */
export function roundCell(r: TeamSlotRound): string {
  if (r.bye) return "BYE";
  return r.points === null ? "—" : `${fmt(r.points)}${r.provisional ? "*" : ""}`;
}

/**
 * After a roster exception: who else held (or will hold) the slot, and for which rounds, e.g.
 * "WC: Eric Saubert" or "From DIV: Some Player" when the change is still to come.
 */
export function otherHolders(slot: TeamSlot, rounds: TeamPageResponse["rounds"]) {
  const now = currentRound(rounds);
  const code = (r: number) => rounds.find((x) => x.round === r)?.code ?? String(r);
  return slot.holders.flatMap((h, i) => {
    if (h.playerId === slot.player?.playerId) return [];
    if (h.fromRound > now) return [{ ...h, label: `From ${code(h.fromRound)}` }];
    const last = (slot.holders[i + 1]?.fromRound ?? h.fromRound + 1) - 1;
    const label = last > h.fromRound ? `${code(h.fromRound)}–${code(last)}` : code(h.fromRound);
    return [{ ...h, label }];
  });
}

/** The page of the season's most recent season, or a "no season" note. */
function useSeasonId(title: string) {
  const league = useLeague();
  if (league.status === "loading") return { node: <Loading /> };
  if (league.status === "error")
    return {
      node: <ErrorWithRetry message={friendlyError(league.error)} onRetry={league.reload} />,
    };
  if (!league.season)
    return {
      node: (
        <section className="space-y-2">
          <h2 className="text-xl font-semibold">{title}</h2>
          <p className="text-muted">There is no season yet.</p>
        </section>
      ),
    };
  return { seasonId: league.season.seasonId };
}

/** `/my-team`: the signed-in member's own team page. */
export function MyTeamPage() {
  const api = useApi();
  const found = useSeasonId("My team");
  const query = useQuery(found.seasonId ? `season:${found.seasonId}` : null, () =>
    api.season(found.seasonId!),
  );
  if (!found.seasonId) return found.node;
  if (query.status === "loading") return <Loading />;
  if (query.status === "error")
    return <ErrorWithRetry message={friendlyError(query.error)} onRetry={query.reload} />;
  const mine = query.data.myTeamId;
  if (!mine)
    return (
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">My team</h2>
        <p className="text-muted">
          You do not have a team in this season yet. Ask your commissioner to add you.
        </p>
      </section>
    );
  return <Navigate to={`/teams/${mine}`} replace />;
}

/** `/teams/:teamId` (docs/design/06 §6): one team's roster with points per round. */
export function TeamPage() {
  const { teamId = "" } = useParams();
  const found = useSeasonId("Team");
  if (!found.seasonId) return found.node;
  return <Team seasonId={found.seasonId} teamId={teamId} />;
}

function Team({ seasonId, teamId }: { seasonId: string; teamId: string }) {
  const api = useApi();
  const query = useQuery(`team:${seasonId}:${teamId}`, () => api.teamPage(seasonId, teamId));
  const { reload } = query;
  const live = query.status === "ready" && query.data.rounds.some((r) => r.status === "live");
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
      {query.status === "ready" && <TeamRoster data={query.data} />}
    </section>
  );
}

function TeamRoster({ data }: { data: TeamPageResponse }) {
  const provisional = data.slots.some((s) => s.rounds.some((r) => r.provisional));
  return (
    <>
      <h2 className="text-xl font-semibold">
        {data.teamName} · #{data.tied ? `T-${data.rank}` : data.rank} · {fmt(data.total)} pts ·{" "}
        {data.playersAlive}/{data.playersTotal} alive
      </h2>
      <div className="overflow-x-auto rounded border border-border bg-surface">
        <table className="w-full text-sm" aria-label="Roster">
          <thead className="text-left text-xs text-muted">
            <tr className="border-b border-border">
              <th scope="col" className="px-2 py-2">
                Slot
              </th>
              <th scope="col" className="px-2 py-2">
                Player
              </th>
              <th scope="col" className="hidden px-2 py-2 sm:table-cell">
                Team
              </th>
              <th scope="col" className="px-2 py-2">
                Status
              </th>
              {data.rounds.map((r) => (
                <th
                  key={r.round}
                  scope="col"
                  className="hidden px-2 py-2 text-right sm:table-cell"
                  data-col="round"
                >
                  {r.code}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {data.slots.map((slot) => (
              <SlotRow key={slot.slot} slot={slot} data={data} />
            ))}
          </tbody>
        </table>
      </div>
      {provisional && (
        <p className="text-xs text-muted">* provisional until the round is finalized</p>
      )}
    </>
  );
}

function SlotRow({ slot, data }: { slot: TeamSlot; data: TeamPageResponse }) {
  const p = slot.player;
  return (
    <tr data-testid={`slot-${slot.slot}`}>
      <th scope="row" className="whitespace-nowrap px-2 py-2 text-left font-medium">
        {slot.slot}
      </th>
      {p ? (
        <>
          <td className="px-2 py-2">
            <Link to={`/players/${p.playerId}`} className="font-medium text-accent hover:underline">
              {p.name}
            </Link>
            <span className="block text-xs text-muted sm:hidden">{p.nflTeam}</span>
            {/* Narrow screens: the per-round points move under the player's name. */}
            <span className="mt-0.5 block text-xs text-muted sm:hidden" data-testid="rounds-inline">
              {slot.rounds
                .map((r, i) => `${data.rounds[i]?.code ?? r.round} ${roundCell(r)}`)
                .join(" · ")}
            </span>
            {otherHolders(slot, data.rounds).map((h) => (
              <span key={h.playerId} className="mt-0.5 block text-xs text-muted">
                {h.label}:{" "}
                <Link to={`/players/${h.playerId}`} className="text-accent underline">
                  {h.name}
                </Link>
              </span>
            ))}
          </td>
          <td className="hidden px-2 py-2 sm:table-cell">{p.nflTeam}</td>
          <td className="px-2 py-2">
            <StatusChip status={p.status} />
          </td>
        </>
      ) : (
        <td colSpan={3} className="px-2 py-2 text-muted">
          Empty
        </td>
      )}
      {slot.rounds.map((r) => (
        <td
          key={r.round}
          className="hidden px-2 py-2 text-right font-mono sm:table-cell"
          data-col="round"
        >
          {p ? roundCell(r) : "—"}
        </td>
      ))}
    </tr>
  );
}

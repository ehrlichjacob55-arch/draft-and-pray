import {
  REASON_MAX,
  type ListPlayersResponse,
  type PoolPlayer,
  type RosterTransaction,
  type RosterTransactionsResponse,
  type SlotName,
  type TeamPageResponse,
  type TeamSlot,
} from "@dnp/contract";
import { PLAYOFF_ROUNDS, isEligibleForSlot } from "@dnp/domain";
import { useCallback, useId, useState } from "react";
import { Link } from "react-router";
import { ApiError, useApi } from "../api";
import {
  btnPrimary,
  btnSecondary,
  Card,
  ErrorNote,
  ErrorWithRetry,
  inputCls,
  Loading,
} from "../components/ui";
import { friendlyError } from "../lib/messages";
import { useLeague } from "../league/LeagueProvider";
import { useQuery } from "../useQuery";
import { Badge, ConfirmDialog } from "./fields";
import { ROUND_NAMES } from "./LiveStatsSection";

const MAX_RESULTS = 20;

const roundName = (round: number): string => ROUND_NAMES[PLAYOFF_ROUNDS[round - 1] ?? "WC"];

/** "Eric Saubert" -> "Saubert"; a defense keeps its whole name. */
const shortName = (name: string, position: string): string =>
  position === "DST" ? name : name.split(" ").slice(1).join(" ") || name;

/** The server's own sentence says which rule was broken; other errors use the shared wording. */
const rosterError = (err: unknown): string =>
  err instanceof ApiError &&
  ["conflict", "draft_wrong_status", "round_finalized", "player_taken", "not_eligible"].includes(
    err.code,
  )
    ? err.message
    : friendlyError(err);

const holderIn = (slot: TeamSlot | undefined, round: number) =>
  slot?.holders.filter((h) => h.fromRound <= round).at(-1);

/** "Wild Card", "Wild Card and Divisional", "Wild Card, Divisional and Conference". */
function roundList(from: number, to: number): string {
  const names = Array.from({ length: to - from + 1 }, (_, i) => roundName(from + i));
  const last = names.pop();
  return names.length ? `${names.join(", ")} and ${last}` : (last ?? "");
}

/** `/commissioner/roster` (docs/design/06 §7, 10 §4.6): replace a player from a round on. */
export function RosterPage() {
  const league = useLeague();
  if (league.status === "loading") return <Loading />;
  if (league.status === "error")
    return <ErrorWithRetry message={friendlyError(league.error)} onRetry={league.reload} />;
  if (!league.isCommissioner || !league.season)
    return (
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Roster exceptions</h2>
        <p role="alert" className="text-muted">
          Only the commissioner can see this page.
        </p>
      </section>
    );
  return <Roster seasonId={league.season.seasonId} />;
}

function Roster({ seasonId }: { seasonId: string }) {
  const api = useApi();
  const history = useQuery(`roster:${seasonId}`, () => api.rosterTransactions(seasonId));
  const [latest, setLatest] = useState<RosterTransactionsResponse | null>(null);
  /** Bumped after every write so the form refetches rosters and players. */
  const [version, setVersion] = useState(0);
  const data = latest ?? (history.status === "ready" ? history.data : undefined);
  const changed = (next: RosterTransactionsResponse) => {
    setLatest(next);
    setVersion((v) => v + 1);
  };

  return (
    <section className="space-y-4">
      <div>
        <Link to="/commissioner" className="text-sm text-accent underline">
          ← Commissioner
        </Link>
        <h2 className="mt-1 text-xl font-semibold">Roster exceptions</h2>
        <p className="text-sm text-muted">
          Replace a player from a chosen round on. Earlier rounds stay with the old player. Every
          change is recorded in the audit log.
        </p>
      </div>
      {!data && history.status === "loading" && <Loading />}
      {!data && history.status === "error" && (
        <ErrorWithRetry message={friendlyError(history.error)} onRetry={history.reload} />
      )}
      {data && !data.draftComplete && (
        <p role="status" className="text-muted">
          Roster exceptions open once the draft is complete.
        </p>
      )}
      {data?.draftComplete && (
        <NewException
          key={version}
          seasonId={seasonId}
          transactions={data.transactions}
          onApplied={changed}
        />
      )}
      {data && <History seasonId={seasonId} data={data} onChanged={changed} />}
    </section>
  );
}

function NewException({
  seasonId,
  transactions,
  onApplied,
}: {
  seasonId: string;
  transactions: RosterTransaction[];
  onApplied: (next: RosterTransactionsResponse) => void;
}) {
  const api = useApi();
  const teamId = useId();
  const season = useQuery(`season:${seasonId}`, () => api.season(seasonId));
  const [team, setTeam] = useState("");

  return (
    <Card>
      <h3 className="font-semibold">Replace a player</h3>
      {season.status === "loading" && <Loading />}
      {season.status === "error" && (
        <ErrorWithRetry message={friendlyError(season.error)} onRetry={season.reload} />
      )}
      {season.status === "ready" && (
        <div className="mt-2 space-y-3">
          <Field id={teamId} label="Team">
            <select
              id={teamId}
              className={inputCls}
              value={team}
              onChange={(e) => setTeam(e.target.value)}
            >
              <option value="">Choose a team</option>
              {season.data.teams.map((t) => (
                <option key={t.teamId} value={t.teamId}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          {team && (
            <TeamException
              key={team}
              seasonId={seasonId}
              teamId={team}
              transactions={transactions}
              onApplied={onApplied}
            />
          )}
        </div>
      )}
    </Card>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}

function TeamException(props: {
  seasonId: string;
  teamId: string;
  transactions: RosterTransaction[];
  onApplied: (next: RosterTransactionsResponse) => void;
}) {
  const api = useApi();
  const { seasonId, teamId } = props;
  const page = useQuery(`team:${seasonId}:${teamId}`, () => api.teamPage(seasonId, teamId));
  const pool = useQuery(`players:${seasonId}`, () => api.listPlayers(seasonId));
  if (page.status === "error")
    return <ErrorWithRetry message={friendlyError(page.error)} onRetry={page.reload} />;
  if (pool.status === "error")
    return <ErrorWithRetry message={friendlyError(pool.error)} onRetry={pool.reload} />;
  if (page.status === "loading" || pool.status === "loading") return <Loading />;
  return <ExceptionForm {...props} page={page.data} pool={pool.data} />;
}

function ExceptionForm({
  seasonId,
  teamId,
  transactions,
  onApplied,
  page,
  pool,
}: {
  seasonId: string;
  teamId: string;
  transactions: RosterTransaction[];
  onApplied: (next: RosterTransactionsResponse) => void;
  page: TeamPageResponse;
  pool: ListPlayersResponse;
}) {
  const api = useApi();
  const slotId = useId();
  const roundId = useId();
  const searchId = useId();
  const reasonId = useId();
  const [slotName, setSlot] = useState<SlotName | "">("");
  const [round, setRound] = useState(0);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<PoolPlayer | null>(null);
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useCallback(() => {
    setConfirming(false);
    setError(null);
  }, []);

  const slot = page.slots.find((s) => s.slot === slotName);
  const out = round ? holderIn(slot, round) : undefined;
  /** A change is blocked by a finalized round at or after it. */
  const blockedBy = (r: number) =>
    page.rounds.find((x) => x.round >= r && x.status === "finalized");
  const later = transactions.find(
    (t) => !t.undoneAt && t.teamId === teamId && t.slot === slotName && t.effectiveRound >= round,
  );
  const eliminated = new Set(
    pool.teams.filter((t) => t.status === "eliminated").map((t) => t.abbr),
  );
  const candidates =
    slot && round
      ? pool.players.filter(
          (p) =>
            p.inPool &&
            p.draftedByTeamId === null &&
            isEligibleForSlot(p.position, slot.slot) &&
            p.name.toLowerCase().includes(search.trim().toLowerCase()),
        )
      : [];
  const started = page.rounds.find(
    (x) => x.round >= round && (x.status === "live" || x.status === "final"),
  );
  const ready = !!(slot && round && out && picked && reason.trim() && !later);

  async function apply() {
    if (!slot || !out || !picked) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.applyRosterException(seasonId, {
        teamId,
        slot: slot.slot,
        playerInId: picked.playerId,
        expectedPlayerOutId: out.playerId,
        effectiveRound: round,
        reason: reason.trim(),
      });
      onApplied(next);
    } catch (err) {
      setError(rosterError(err));
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <Field id={slotId} label="Roster spot">
        <select
          id={slotId}
          className={inputCls}
          value={slotName}
          onChange={(e) => {
            setSlot(e.target.value as SlotName | "");
            setPicked(null);
          }}
        >
          <option value="">Choose a spot</option>
          {page.slots.map((s) => {
            const holder = round ? holderIn(s, round) : s.player;
            return (
              <option key={s.slot} value={s.slot}>
                {s.slot}: {holder?.name ?? "Empty"}
              </option>
            );
          })}
        </select>
      </Field>
      <Field id={roundId} label="Effective from">
        <select
          id={roundId}
          className={inputCls}
          value={round || ""}
          onChange={(e) => setRound(Number(e.target.value))}
        >
          <option value="">Choose a round</option>
          {page.rounds.map((r) => (
            <option key={r.round} value={r.round} disabled={!!blockedBy(r.round)}>
              {roundName(r.round)}
              {blockedBy(r.round) ? " (finalized)" : ""}
            </option>
          ))}
        </select>
      </Field>
      {page.rounds.some((r) => r.status === "finalized") && (
        <p className="text-xs text-muted">
          A change cannot reach back into a finalized round. Unfreeze it on the Commissioner page
          first.
        </p>
      )}
      {slot && round > 0 && later && (
        <p role="status" className="text-sm text-error">
          This spot already has a change from {roundName(later.effectiveRound)}. Undo that one
          first.
        </p>
      )}
      {slot && round > 0 && !later && (
        <div>
          <Field id={searchId} label="Replacement player">
            <input
              id={searchId}
              className={inputCls}
              value={search}
              placeholder="Search by name"
              autoComplete="off"
              onChange={(e) => setSearch(e.target.value)}
            />
          </Field>
          {candidates.length === 0 ? (
            <p className="mt-1 text-sm text-muted">No eligible available players match.</p>
          ) : (
            <ul aria-label="Eligible players" className="mt-2 max-h-72 space-y-1 overflow-y-auto">
              {candidates.slice(0, MAX_RESULTS).map((p) => (
                <li key={p.playerId}>
                  <button
                    type="button"
                    aria-pressed={picked?.playerId === p.playerId}
                    className={`${picked?.playerId === p.playerId ? btnPrimary : btnSecondary} w-full justify-between gap-2 text-left`}
                    onClick={() => setPicked(p)}
                  >
                    <span className="min-w-0">
                      {p.name}{" "}
                      <span className="text-xs">
                        {p.position} · {p.nflTeam}
                      </span>
                    </span>
                    {eliminated.has(p.nflTeam) && (
                      <span className="shrink-0 rounded bg-surface">
                        <Badge tone="error">Eliminated</Badge>
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {candidates.length > MAX_RESULTS && (
            <p className="mt-1 text-xs text-muted">
              Showing {MAX_RESULTS} of {candidates.length}. Type a name to narrow the list.
            </p>
          )}
        </div>
      )}
      <Field id={reasonId} label="Reason (required, shown in the audit log)">
        <input
          id={reasonId}
          className={inputCls}
          value={reason}
          maxLength={REASON_MAX}
          autoComplete="off"
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <button
        type="button"
        className={btnPrimary}
        disabled={!ready}
        onClick={() => setConfirming(true)}
      >
        Review change
      </button>
      {confirming && slot && out && picked && (
        <ConfirmDialog
          title="Replace this player?"
          confirmLabel="Replace"
          busy={busy}
          error={error}
          onConfirm={() => void apply()}
          onCancel={cancel}
        >
          <p>
            {page.teamName}, {slot.slot}: {out.name} is replaced by {picked.name} from the{" "}
            {roundName(round)} round.{" "}
            {round > out.fromRound
              ? `${shortName(out.name, out.position)} keeps his ${roundList(out.fromRound, round - 1)} points.`
              : `${shortName(out.name, out.position)} scores nothing for this team.`}
          </p>
          {started && (
            <p role="alert" className="text-error">
              The {roundName(started.round)} round has already started: points already scored will
              move.
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

function History({
  seasonId,
  data,
  onChanged,
}: {
  seasonId: string;
  data: RosterTransactionsResponse;
  onChanged: (next: RosterTransactionsResponse) => void;
}) {
  const api = useApi();
  const reasonId = useId();
  const [pending, setPending] = useState<RosterTransaction | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useCallback(() => {
    setPending(null);
    setReason("");
    setError(null);
  }, []);

  async function undo() {
    if (!pending) return;
    if (!reason.trim()) return setError("Enter a reason for the undo.");
    setBusy(true);
    setError(null);
    try {
      const next = await api.undoRosterException(seasonId, pending.txnId, reason.trim());
      cancel();
      onChanged(next);
    } catch (err) {
      setError(rosterError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h3 className="font-semibold">History</h3>
      {data.transactions.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No roster exceptions yet.</p>
      ) : (
        <ul aria-label="Roster exception history" className="mt-2 divide-y divide-border">
          {data.transactions.map((t) => (
            <li
              key={t.txnId}
              className="space-y-1 break-words py-2 text-sm"
              data-testid={`txn-${t.txnId}`}
            >
              <p>
                {t.teamName}, {t.slot}: {t.playerOut.name} replaced by {t.playerIn.name} from{" "}
                {roundName(t.effectiveRound)}
              </p>
              <p className="text-xs text-muted">
                <time dateTime={t.at}>{new Date(t.at).toLocaleDateString("en-US")}</time> ·{" "}
                {t.reason}
              </p>
              {t.undoneAt ? (
                <Badge tone="muted">Undone</Badge>
              ) : t.canUndo ? (
                <button
                  type="button"
                  className={btnSecondary}
                  aria-label={`Undo ${t.playerIn.name} for ${t.playerOut.name}`}
                  onClick={() => setPending(t)}
                >
                  Undo
                </button>
              ) : (
                <p className="text-xs text-muted">{t.undoBlockedReason}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {pending && (
        <ConfirmDialog
          title="Undo this change?"
          confirmLabel="Undo change"
          busy={busy}
          error={error}
          onConfirm={() => void undo()}
          onCancel={cancel}
        >
          <p>
            {pending.playerOut.name} takes {pending.teamName}&apos;s {pending.slot} spot back from
            the {roundName(pending.effectiveRound)} round, and {pending.playerIn.name} becomes
            available again.
          </p>
          <label htmlFor={reasonId} className="block font-medium">
            Reason (required)
          </label>
          <input
            id={reasonId}
            className={inputCls}
            value={reason}
            maxLength={REASON_MAX}
            autoComplete="off"
            onChange={(e) => setReason(e.target.value)}
          />
        </ConfirmDialog>
      )}
      {error && !pending && <ErrorNote>{error}</ErrorNote>}
    </Card>
  );
}

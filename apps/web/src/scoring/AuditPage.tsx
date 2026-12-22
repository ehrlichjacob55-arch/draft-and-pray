import type { AuditEvent } from "@dnp/contract";
import { useState } from "react";
import { Link } from "react-router";
import { useApi } from "../api";
import {
  btnPrimary,
  btnSecondary,
  Card,
  ErrorNote,
  ErrorWithRetry,
  Loading,
} from "../components/ui";
import { friendlyError } from "../lib/messages";
import { useLeague } from "../league/LeagueProvider";
import { useQuery } from "../useQuery";
import { AUDIT_CATEGORIES, auditCategory, describeAudit, type AuditCategory } from "./auditText";

const when = (iso: string): string =>
  new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** `/commissioner/audit` (docs/design/06 §7): every commissioner action, newest first. */
export function AuditPage() {
  const league = useLeague();
  if (league.status === "loading") return <Loading />;
  if (league.status === "error")
    return <ErrorWithRetry message={friendlyError(league.error)} onRetry={league.reload} />;
  if (!league.isCommissioner || !league.season)
    return (
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Audit log</h2>
        <p role="alert" className="text-muted">
          Only the commissioner can see this page.
        </p>
      </section>
    );
  return <Audit seasonId={league.season.seasonId} />;
}

function Audit({ seasonId }: { seasonId: string }) {
  const api = useApi();
  const first = useQuery(`audit:${seasonId}`, () => api.audit(seasonId));
  const [more, setMore] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<AuditCategory | "All">("All");

  const next =
    cursor === undefined ? (first.status === "ready" ? first.data.nextCursor : null) : cursor;
  const events = [...(first.status === "ready" ? first.data.events : []), ...more];
  const shown =
    filter === "All" ? events : events.filter((e) => auditCategory(e.action) === filter);

  async function loadMore() {
    if (!next) return;
    setBusy(true);
    setError(null);
    try {
      const page = await api.audit(seasonId, { cursor: next });
      setMore((m) => [...m, ...page.events]);
      setCursor(page.nextCursor);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4">
      <div>
        <Link to="/commissioner" className="text-sm text-accent underline">
          ← Commissioner
        </Link>
        <h2 className="mt-1 text-xl font-semibold">Audit log</h2>
        <p className="text-sm text-muted">Every commissioner action, newest first.</p>
      </div>
      {first.status === "loading" && <Loading />}
      {first.status === "error" && (
        <ErrorWithRetry message={friendlyError(first.error)} onRetry={first.reload} />
      )}
      {first.status === "ready" && (
        <Card>
          <div role="group" aria-label="Filter" className="flex flex-wrap gap-2">
            {(["All", ...AUDIT_CATEGORIES] as const).map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={filter === c}
                className={filter === c ? btnPrimary : btnSecondary}
                onClick={() => setFilter(c)}
              >
                {c}
              </button>
            ))}
          </div>
          {shown.length === 0 ? (
            <p className="mt-3 text-sm text-muted">
              {events.length === 0
                ? "Nothing has been recorded yet."
                : "No events in this category."}
            </p>
          ) : (
            <ul aria-label="Audit events" className="mt-3 divide-y divide-border">
              {shown.map((e) => (
                <li key={e.id} className="break-words py-2 text-sm" data-testid="audit-event">
                  <p>{describeAudit(e)}</p>
                  <p className="text-xs text-muted">
                    <time dateTime={e.at}>{when(e.at)}</time> · {e.actor}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {error && (
            <div className="mt-3">
              <ErrorNote>{error}</ErrorNote>
            </div>
          )}
          {next && (
            <div className="mt-3">
              <button
                type="button"
                className={btnSecondary}
                disabled={busy}
                onClick={() => void loadMore()}
              >
                {busy ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </Card>
      )}
    </section>
  );
}

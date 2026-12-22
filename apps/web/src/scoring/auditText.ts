import type { AuditEvent } from "@dnp/contract";
import { PLAYOFF_ROUNDS } from "@dnp/domain";
import { statLabel } from "./catalog";

export type AuditCategory = "Draft" | "Scoring" | "Stats" | "League";
export const AUDIT_CATEGORIES: AuditCategory[] = ["Draft", "Scoring", "Stats", "League"];

const ROUND_NAME = ["Wild Card", "Divisional", "Conference", "Super Bowl"];

/**
 * Which filter chip an action belongs to (pool changes are part of the draft setup; roster
 * exceptions are team changes, so they are under League).
 */
export function auditCategory(action: string): AuditCategory {
  if (action.startsWith("draft.") || action.startsWith("pool.")) return "Draft";
  if (action.startsWith("ruleset.") || action.startsWith("round.")) return "Scoring";
  if (action.startsWith("ingest.") || action.startsWith("override.")) return "Stats";
  return "League";
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

const roundName = (v: unknown): string => {
  const n = num(v);
  return n !== undefined && ROUND_NAME[n - 1] ? (ROUND_NAME[n - 1] as string) : "a round";
};

/** The last name of a full player name ("Harrison Mevis" -> "Mevis"); a DST keeps its whole name. */
const lastName = (name: string): string => name.split(" ").slice(-1)[0] ?? name;

/** A plain-language sentence for an audit event; an unknown action falls back to its name. */
export function describeAudit(event: Pick<AuditEvent, "action" | "details">): string {
  const d = event.details;
  const team = str(d.teamName) ?? "a team";
  const player = str(d.playerName);
  const version = num(d.version);
  const reason = str(d.reason);
  const stat = str(d.statKey) ? statLabel(d.statKey) : "a stat";
  const forPlayer = player ? lastName(player) : "a player";

  switch (event.action) {
    case "league.bootstrap":
      return "Created the league";
    case "manager_added":
      return `Added a manager: ${team}`;
    case "manager_resent":
      return `Resent the invitation for ${team}`;
    case "manager_updated":
      return `Updated the manager of ${team}`;
    case "manager_removed":
      return "Removed a manager before they joined";
    case "manager_claimed":
      return `${team} joined the league`;
    case "team_renamed":
      return `Renamed a team to ${team}`;
    case "pool.import":
      return "Imported the player pool";
    case "pool.add_player":
      return `Added ${player ?? "a player"} to the pool`;
    case "pool.set_in_pool":
      return `${d.inPool === false ? "Removed" : "Added"} ${player ?? "a player"} ${d.inPool === false ? "from" : "to"} the pool`;
    case "ruleset.create":
      return `Created scoring rules v${version ?? "?"}`;
    case "ruleset.update":
      return `Edited scoring rules v${version ?? "?"}`;
    case "ruleset.lock":
      return `Locked scoring rules v${version ?? "?"}`;
    case "ruleset.activate":
      return `Made scoring rules v${version ?? "?"} active`;
    case "draft.set_order":
      return "Set the draft order";
    case "draft.start":
      return "Started the draft";
    case "draft.pause":
      return "Paused the draft";
    case "draft.resume":
      return "Resumed the draft";
    case "draft.clock_start":
      return `Started the pick clock for pick ${num(d.overallPick) ?? "?"}`;
    case "draft.clock_clear":
      return "Cleared the pick clock";
    case "draft.pick":
      return `${d.madeBy === "autopick" ? "Auto-pick" : "Pick"} ${num(d.overallPick) ?? "?"}: ${team} took ${player ?? "a player"}`;
    case "draft.undo_pick":
      return `Undid pick ${num(d.overallPick) ?? "?"}`;
    case "draft.reset":
      return `Reset the draft (${num(d.picksCleared) ?? 0} picks cleared)`;
    case "draft.auto_draft":
      return `Turned auto-draft ${d.enabled === false ? "off" : "on"} for ${team}`;
    case "ingest.enable":
      return "Turned live stats on";
    case "ingest.disable":
      return "Turned live stats off";
    case "ingest.run":
      return "Refreshed stats from ESPN";
    case "override.set":
      return `Changed ${forPlayer}: ${stat} ${num(d.from) ?? "?"} → ${num(d.to) ?? "?"}${reason ? ` · ${reason}` : ""}`;
    case "override.clear":
      return `Cleared the change to ${forPlayer}: ${stat} (was ${num(d.from) ?? "?"})`;
    case "round.finalize":
      return `Finalized ${roundName(d.round)}`;
    case "roster.exception":
      return `${team}, ${str(d.slot) ?? "?"}: ${str(d.playerOutName) ?? "a player"} replaced by ${str(d.playerInName) ?? "a player"} from ${roundName(d.effectiveRound)}${reason ? ` · ${reason}` : ""}`;
    case "roster.exception_undo":
      return `Undid a roster exception for ${team}, ${str(d.slot) ?? "?"}: ${str(d.playerOutName) ?? "a player"} back in place of ${str(d.playerInName) ?? "a player"} from ${roundName(d.effectiveRound)}${reason ? ` · ${reason}` : ""}`;
    case "round.unfreeze":
      return `Unfroze ${roundName(d.round)}${reason ? ` · ${reason}` : ""}`;
    default:
      return event.action;
  }
}

// Keep the round names in step with the domain's round codes.
if (ROUND_NAME.length !== PLAYOFF_ROUNDS.length) throw new Error("round names out of date");

import { ApiError } from "../api";

/** Friendly text for API errors (docs/design/11 §4 error codes). */
export function friendlyError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "team_name_taken":
        return "Another team already uses that name. Pick a different one.";
      case "team_abbr_taken":
        return "Another team already uses that abbreviation. Pick a different one.";
      case "season_full":
        return "This season already has all 9 teams.";
      case "season_not_setup":
        return "Adding managers is closed: this season is no longer in setup.";
      case "email_already_added":
        return "That email is already on a team in this season.";
      case "manager_joined":
        return "That manager has already joined, so this can no longer be changed.";
      case "invite_failed":
        return "We could not send the invitation email. Nothing was changed; please try again.";
      case "stale_pick":
        return "The draft moved on while you were choosing. We refreshed the board; please check and try again.";
      case "not_your_turn":
        return "It is not your turn to pick.";
      case "player_taken":
        return "That player was just drafted by another team.";
      case "not_eligible":
        return "That player does not fit an open spot on your roster.";
      case "slot_filled":
        return "That roster spot is already filled.";
      case "draft_not_active":
        return "The draft is not running right now.";
      case "draft_wrong_status":
        return "That action is not available in the draft's current state.";
      case "nothing_to_undo":
        return "There is no pick to undo.";
      case "pool_locked":
        return "The player pool can no longer be changed.";
      case "pool_import_failed":
        return "The player data source could not be reached. Nothing was changed; try again in a minute.";
      case "draft_not_ready":
        return "The draft is not ready to start yet.";
      case "ruleset_locked":
        return "Those rules are locked. Save your changes as a new version instead.";
      case "ruleset_exists":
        return "This season already has scoring rules. Refresh to see them.";
      case "ingest_busy":
        return "A stats update is already running. Give it a moment and try again.";
      case "round_finalized":
        return "That round is finalized. Unfreeze the round first.";
      case "round_not_final":
        return "A round can be finalized once all its games are final.";
      case "round_not_finalized":
        return "That round is not finalized.";
      case "roster_exceptions":
        return "Undo the roster exceptions first; then picks can be undone.";
      case "conflict":
        return "That changed while you were working. Refresh and try again.";
      case "not_found":
        return "We could not find that. It may have been removed.";
      case "unauthorized":
        return "Your session has expired. Please sign in again.";
      case "forbidden":
        return "You do not have access to that.";
      case "network_error":
        return "Could not reach the server. Check your connection and try again.";
      case "validation_error":
      case "bad_request":
        return err.message;
      default:
        return err.message || "Something went wrong. Please try again.";
    }
  }
  return err instanceof Error ? err.message : "Something went wrong. Please try again.";
}

/** Only same-origin relative paths are allowed as a post-sign-in target. */
export function safeNext(next: string | null): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\")
    ? next
    : "/";
}

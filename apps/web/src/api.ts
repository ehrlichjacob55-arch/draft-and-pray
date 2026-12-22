/** Typed fetch wrapper over the API (docs/design/11 §4). Types and schemas come from @dnp/contract. */
import {
  addManagerResponse,
  addPlayerResponse,
  apiError,
  auditResponse,
  autoDraftResponse,
  draftActionResponse,
  gameLinesResponse,
  standingsResponse,
  rosterTransactionsResponse,
  draftSnapshot,
  importPoolResponse,
  ingestResponse,
  listPlayersResponse,
  makePickResponse,
  playerPageResponse,
  teamPageResponse,
  queueResponse,
  realtimeTicketResponse,
  REDRAFT_CONFIRMATION,
  resetDraftResponse,
  scoringResponse,
  updatePlayerResponse,
  listManagersResponse,
  meResponse,
  removeManagerResponse,
  renameTeamResponse,
  resendManagerResponse,
  seasonResponse,
  updateManagerResponse,
  type AddManagerRequest,
  type AddManagerResponse,
  type AddPlayerRequest,
  type AuditResponse,
  type AutoDraftResponse,
  type DraftActionResponse,
  type DraftSnapshot,
  type GameLinesResponse,
  type SetOverrideRequest,
  type RosterExceptionRequest,
  type RosterTransactionsResponse,
  type StandingsResponse,
  type ImportPoolResponse,
  type IngestResponse,
  type ListPlayersResponse,
  type ResetDraftResponse,
  type CreateScoringVersionRequest,
  type RuleError,
  type ScoringResponse,
  type SeedScoringRequest,
  type UpdateScoringRequest,
  type MakePickRequest,
  type MakePickResponse,
  type PlayerPageResponse,
  type PoolPlayer,
  type TeamPageResponse,
  type QueueResponse,
  type RealtimeTicketResponse,
  type ErrorCode,
  type ListManagersResponse,
  type MeResponse,
  type RemoveManagerResponse,
  type RenameTeamResponse,
  type ResendManagerResponse,
  type SeasonResponse,
  type UpdateManagerRequest,
  type UpdateManagerResponse,
} from "@dnp/contract";
import { createContext, useContext } from "react";

interface Schema<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | "network_error";
  /** `draft_not_ready`: every unmet start precondition. */
  readonly reasons: string[];
  /** Scoring validation: every problem, keyed by rule index. */
  readonly ruleErrors: RuleError[];
  constructor(
    status: number,
    code: ErrorCode | "network_error",
    message: string,
    reasons: string[] = [],
    ruleErrors: RuleError[] = [],
  ) {
    super(message);
    this.reasons = reasons;
    this.ruleErrors = ruleErrors;
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export interface Api {
  me(): Promise<MeResponse>;
  season(seasonId: string): Promise<SeasonResponse>;
  listManagers(seasonId: string): Promise<ListManagersResponse>;
  addManager(seasonId: string, body: AddManagerRequest): Promise<AddManagerResponse>;
  resendManager(seasonId: string, teamId: string): Promise<ResendManagerResponse>;
  updateManager(
    seasonId: string,
    teamId: string,
    body: UpdateManagerRequest,
  ): Promise<UpdateManagerResponse>;
  removeManager(seasonId: string, teamId: string): Promise<RemoveManagerResponse>;
  renameTeam(
    seasonId: string,
    teamId: string,
    name: string,
    abbr?: string,
  ): Promise<RenameTeamResponse>;
  // ---- Draft (docs/design/14) ----
  draft(seasonId: string): Promise<DraftSnapshot>;
  makePick(seasonId: string, body: MakePickRequest): Promise<MakePickResponse>;
  saveQueue(seasonId: string, playerIds: string[]): Promise<QueueResponse>;
  setAutoDraft(seasonId: string, enabled: boolean): Promise<AutoDraftResponse>;
  realtimeTicket(): Promise<RealtimeTicketResponse>;
  // ---- Commissioner draft controls ----
  setDraftOrder(seasonId: string, order: string[]): Promise<DraftActionResponse>;
  startDraft(seasonId: string): Promise<DraftActionResponse>;
  pauseDraft(seasonId: string): Promise<DraftActionResponse>;
  resumeDraft(seasonId: string): Promise<DraftActionResponse>;
  startClock(seasonId: string, expectedPick?: number): Promise<DraftActionResponse>;
  clearClock(seasonId: string): Promise<DraftActionResponse>;
  autopick(seasonId: string, expectedPick: number): Promise<DraftActionResponse>;
  undoPick(seasonId: string): Promise<DraftActionResponse>;
  /** Redraft: clears every pick and returns the draft to `scheduled` (commissioner). */
  resetDraft(seasonId: string): Promise<ResetDraftResponse>;
  // ---- Player pool ----
  listPlayers(seasonId: string): Promise<ListPlayersResponse>;
  importPool(seasonId: string, seasonYear: number): Promise<ImportPoolResponse>;
  setPlayerInPool(seasonId: string, playerId: string, inPool: boolean): Promise<PoolPlayer>;
  addPlayer(seasonId: string, body: AddPlayerRequest): Promise<PoolPlayer>;
  // ---- Scoring config (docs/design/04 §2). Every call returns the season's current state. ----
  scoring(seasonId: string): Promise<ScoringResponse>;
  seedScoring(seasonId: string, ruleset: SeedScoringRequest["ruleset"]): Promise<ScoringResponse>;
  updateScoringVersion(
    seasonId: string,
    version: number,
    body: UpdateScoringRequest,
  ): Promise<ScoringResponse>;
  createScoringVersion(
    seasonId: string,
    body: CreateScoringVersionRequest,
  ): Promise<ScoringResponse>;
  lockScoringVersion(seasonId: string, version: number): Promise<ScoringResponse>;
  activateScoringVersion(seasonId: string, version: number): Promise<ScoringResponse>;
  // ---- Live stats (docs/design/12; commissioner) ----
  ingest(seasonId: string): Promise<IngestResponse>;
  setIngest(seasonId: string, enabled: boolean): Promise<IngestResponse>;
  /** Runs one stats update now; resolves with the new state (a failed update is in `lastError`). */
  runIngest(seasonId: string): Promise<IngestResponse>;
  // ---- Stat overrides and round finalization (docs/design/04 §6-7; commissioner) ----
  gameLines(seasonId: string, gameId: string): Promise<GameLinesResponse>;
  setOverride(seasonId: string, body: SetOverrideRequest): Promise<GameLinesResponse>;
  clearOverride(
    seasonId: string,
    gameId: string,
    playerId: string,
    statKey: string,
  ): Promise<GameLinesResponse>;
  finalizeRound(seasonId: string, round: number): Promise<IngestResponse>;
  unfreezeRound(seasonId: string, round: number, reason: string): Promise<IngestResponse>;
  // ---- Roster exceptions (docs/design/10 §4.6; commissioner). Writes return the new history. ----
  rosterTransactions(seasonId: string): Promise<RosterTransactionsResponse>;
  applyRosterException(
    seasonId: string,
    body: RosterExceptionRequest,
  ): Promise<RosterTransactionsResponse>;
  undoRosterException(
    seasonId: string,
    txnId: string,
    reason: string,
  ): Promise<RosterTransactionsResponse>;
  // ---- Standings, team and player pages (any member) ----
  standings(seasonId: string): Promise<StandingsResponse>;
  teamPage(seasonId: string, teamId: string): Promise<TeamPageResponse>;
  playerPage(seasonId: string, playerId: string): Promise<PlayerPageResponse>;
  // ---- Audit log (commissioner), newest first ----
  audit(
    seasonId: string,
    opts?: { limit?: number; cursor?: string | null },
  ): Promise<AuditResponse>;
}

export interface ApiOptions {
  baseUrl: string;
  /** Returns the auth headers for the current session (empty when signed out). */
  getAuthHeaders: () => Promise<Record<string, string>>;
}

export function createApi({ baseUrl, getAuthHeaders }: ApiOptions): Api {
  async function request<T>(
    method: string,
    path: string,
    schema: Schema<T>,
    body?: unknown,
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(await getAuthHeaders()),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, "network_error", "Could not reach the server");
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const parsed = apiError.safeParse(json);
      if (parsed.success)
        throw new ApiError(
          res.status,
          parsed.data.error.code,
          parsed.data.error.message,
          parsed.data.error.reasons,
          parsed.data.error.ruleErrors,
        );
      throw new ApiError(res.status, "internal_error", `Request failed (${res.status})`);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success)
      throw new ApiError(res.status, "internal_error", "Unexpected response from the server");
    return parsed.data;
  }

  const enc = encodeURIComponent;
  return {
    me: () => request("GET", "/me", meResponse),
    season: (id) => request("GET", `/seasons/${enc(id)}`, seasonResponse),
    listManagers: (id) => request("GET", `/seasons/${enc(id)}/managers`, listManagersResponse),
    addManager: (id, body) =>
      request("POST", `/seasons/${enc(id)}/managers`, addManagerResponse, body),
    resendManager: (id, teamId) =>
      request(
        "POST",
        `/seasons/${enc(id)}/managers/${enc(teamId)}/resend`,
        resendManagerResponse,
        {},
      ),
    updateManager: (id, teamId, body) =>
      request("PATCH", `/seasons/${enc(id)}/managers/${enc(teamId)}`, updateManagerResponse, body),
    removeManager: (id, teamId) =>
      request("DELETE", `/seasons/${enc(id)}/managers/${enc(teamId)}`, removeManagerResponse),
    renameTeam: (seasonId, teamId, name, abbr) =>
      request("PATCH", `/teams/${enc(seasonId)}/${enc(teamId)}`, renameTeamResponse, {
        name,
        ...(abbr ? { abbr } : {}),
      }),
    draft: (id) => request("GET", `/seasons/${enc(id)}/draft`, draftSnapshot),
    makePick: (id, body) =>
      request("POST", `/seasons/${enc(id)}/draft/picks`, makePickResponse, body),
    saveQueue: (id, playerIds) =>
      request("PUT", `/seasons/${enc(id)}/draft/queue`, queueResponse, { playerIds }),
    setAutoDraft: (id, enabled) =>
      request("PUT", `/seasons/${enc(id)}/draft/auto-draft`, autoDraftResponse, { enabled }),
    realtimeTicket: () => request("POST", "/realtime/ticket", realtimeTicketResponse, {}),
    setDraftOrder: (id, order) =>
      request("PUT", `/seasons/${enc(id)}/draft/order`, draftActionResponse, { order }),
    startDraft: (id) => request("POST", `/seasons/${enc(id)}/draft/start`, draftActionResponse, {}),
    pauseDraft: (id) => request("POST", `/seasons/${enc(id)}/draft/pause`, draftActionResponse, {}),
    resumeDraft: (id) =>
      request("POST", `/seasons/${enc(id)}/draft/resume`, draftActionResponse, {}),
    startClock: (id, expectedPick) =>
      request(
        "POST",
        `/seasons/${enc(id)}/draft/clock`,
        draftActionResponse,
        expectedPick === undefined ? {} : { expectedPick },
      ),
    clearClock: (id) => request("DELETE", `/seasons/${enc(id)}/draft/clock`, draftActionResponse),
    autopick: (id, expectedPick) =>
      request("POST", `/seasons/${enc(id)}/draft/autopick`, draftActionResponse, { expectedPick }),
    undoPick: (id) => request("POST", `/seasons/${enc(id)}/draft/undo`, draftActionResponse, {}),
    resetDraft: (id) =>
      request("POST", `/seasons/${enc(id)}/draft/reset`, resetDraftResponse, {
        confirm: REDRAFT_CONFIRMATION,
      }),
    listPlayers: (id) => request("GET", `/seasons/${enc(id)}/players`, listPlayersResponse),
    importPool: (id, seasonYear) =>
      request("POST", `/seasons/${enc(id)}/pool/import`, importPoolResponse, { seasonYear }),
    setPlayerInPool: (id, playerId, inPool) =>
      request("PATCH", `/seasons/${enc(id)}/players/${enc(playerId)}`, updatePlayerResponse, {
        inPool,
      }),
    addPlayer: (id, body) =>
      request("POST", `/seasons/${enc(id)}/players`, addPlayerResponse, body),
    scoring: (id) => request("GET", `/seasons/${enc(id)}/scoring`, scoringResponse),
    seedScoring: (id, ruleset) =>
      request("POST", `/seasons/${enc(id)}/scoring/seed`, scoringResponse, { ruleset }),
    updateScoringVersion: (id, version, body) =>
      request("PUT", `/seasons/${enc(id)}/scoring/versions/${version}`, scoringResponse, body),
    createScoringVersion: (id, body) =>
      request("POST", `/seasons/${enc(id)}/scoring/versions`, scoringResponse, body),
    lockScoringVersion: (id, version) =>
      request("POST", `/seasons/${enc(id)}/scoring/versions/${version}/lock`, scoringResponse, {}),
    activateScoringVersion: (id, version) =>
      request(
        "POST",
        `/seasons/${enc(id)}/scoring/versions/${version}/activate`,
        scoringResponse,
        {},
      ),
    ingest: (id) => request("GET", `/seasons/${enc(id)}/ingest`, ingestResponse),
    setIngest: (id, enabled) =>
      request("PUT", `/seasons/${enc(id)}/ingest`, ingestResponse, { enabled }),
    runIngest: (id) => request("POST", `/seasons/${enc(id)}/ingest/run`, ingestResponse, {}),
    gameLines: (id, gameId) =>
      request("GET", `/seasons/${enc(id)}/games/${enc(gameId)}/lines`, gameLinesResponse),
    setOverride: (id, body) =>
      request("PUT", `/seasons/${enc(id)}/overrides`, gameLinesResponse, body),
    clearOverride: (id, gameId, playerId, statKey) =>
      request(
        "DELETE",
        `/seasons/${enc(id)}/overrides/${enc(gameId)}/${enc(playerId)}/${enc(statKey)}`,
        gameLinesResponse,
      ),
    finalizeRound: (id, round) =>
      request("POST", `/seasons/${enc(id)}/rounds/${round}/finalize`, ingestResponse, {}),
    unfreezeRound: (id, round, reason) =>
      request("POST", `/seasons/${enc(id)}/rounds/${round}/unfreeze`, ingestResponse, { reason }),
    rosterTransactions: (id) =>
      request("GET", `/seasons/${enc(id)}/roster-transactions`, rosterTransactionsResponse),
    applyRosterException: (id, body) =>
      request("POST", `/seasons/${enc(id)}/roster-transactions`, rosterTransactionsResponse, body),
    undoRosterException: (id, txnId, reason) =>
      request(
        "POST",
        `/seasons/${enc(id)}/roster-transactions/${enc(txnId)}/undo`,
        rosterTransactionsResponse,
        { reason },
      ),
    standings: (id) => request("GET", `/seasons/${enc(id)}/standings`, standingsResponse),
    teamPage: (id, teamId) =>
      request("GET", `/seasons/${enc(id)}/teams/${enc(teamId)}`, teamPageResponse),
    playerPage: (id, playerId) =>
      request("GET", `/seasons/${enc(id)}/players/${enc(playerId)}`, playerPageResponse),
    audit: (id, opts = {}) => {
      const q = new URLSearchParams();
      if (opts.limit) q.set("limit", String(opts.limit));
      if (opts.cursor) q.set("cursor", opts.cursor);
      const qs = q.toString();
      return request("GET", `/seasons/${enc(id)}/audit${qs ? `?${qs}` : ""}`, auditResponse);
    },
  };
}

export const ApiContext = createContext<Api | null>(null);

export function useApi(): Api {
  const api = useContext(ApiContext);
  if (!api) throw new Error("useApi must be used within an ApiContext provider");
  return api;
}

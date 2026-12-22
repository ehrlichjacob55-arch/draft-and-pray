# 10 — DynamoDB Data Model (supersedes the storage parts of 02)

Decided 2026-11-09: the database is **DynamoDB**, so everything stays in AWS. The *entities and invariants* in [02-domain-model](02-domain-model.md) still define what the app stores and guarantees; this doc defines **how** they're stored. Where 02 says "unique constraint" or "row lock", read the matching conditional write or transaction below.

## 1. Approach

- **One application table**, `dnp-<env>-app`, using the single-table pattern: `pk` (S), `sk` (S), plus one GSI `gsi1` (`gsi1pk`, `gsi1sk`). On-demand billing, PITR on in prod. The WebSocket connection table from 09 §4 stays separate.
- **Season-partitioned.** Nearly all game data lives under `pk = SEASON#<seasonId>`. A season is small (≈ 400 players, ≈ 13 games, ≈ 600 stat lines, 90 picks, well under 2 MB), so the server can **load the whole season with one paginated Query** and compute in memory. Standings, scoring recomputes and "players alive" are pure functions in `@dnp/domain` over that in-memory snapshot. They are not database queries.
- **Invariants via conditions.** Uniqueness = `attribute_not_exists(pk)` on a deterministic key. Draft serialization = a condition on the draft item's `currentPick`. Multi-item changes use `TransactWriteItems` (≤ 100 items), so they're all-or-nothing.
- **Strongly consistent reads** for anything that feeds a write decision (draft state, roster before a pick).
- **Access:** `@aws-sdk/lib-dynamodb` (DocumentClient) behind a thin repository layer in `@dnp/db`. All key strings are built in one module (`keys.ts`), and every item type has a zod schema. No ORM.
- **IDs:** ULIDs (sortable) for leagues, seasons, teams, players, audit events. DST players use `DST-<NFL abbr>`. Numbers inside sort keys are zero-padded (`PICK#007`).

## 2. Item catalog

`E` = entity type, stored as the attribute `type` on every item.

### Global partitions
| Entity | pk | sk | gsi1pk / gsi1sk | Key attributes |
|---|---|---|---|---|
| User | `USER#<userId>` | `PROFILE` | `EMAIL#<email>` / `USER` | userId (= Cognito `sub`), email, displayName |
| League | `LEAGUE#<leagueId>` | `META` | — | name, createdAt |
| League member | `LEAGUE#<leagueId>` | `MEMBER#<userId>` | `USER#<userId>` / `LEAGUE#<leagueId>` | role `commissioner`\|`manager` |
| Season pointer | `LEAGUE#<leagueId>` | `SEASON#<year>` | — | seasonId, status |
| Invite | `INVITE#<token>` | `META` | — | leagueId, seasonId, expiresAt (TTL), usedBy? |
| Ingest state | `INGEST` | `SEASON#<seasonId>` | — | seasonId, leagueId, year, enabled, nextPollAt (ISO or null), lastRunAt?, lastSuccessAt?, lastError? (short, no PII), leaseUntil?, lastSummary? `{games, statLines, changedStatLines, pointsWritten, teamScoresWritten}`, warnings (≤ 100, deduplicated) |

### Season partition: `pk = SEASON#<seasonId>`
| Entity | sk | Key attributes |
|---|---|---|
| Season meta | `META` | leagueId, year, status `setup\|drafting\|in_progress\|complete`, activeRulesetVersion |
| Scoring ruleset | `RULESET#v<NNN>` | version, rules (ruleset JSON, validated by `@dnp/domain`), locked, createdAt, createdBy, note?, lockedAt?/lockedBy?, updatedAt? |
| Fantasy team | `TEAM#<teamId>` | name, managerUserId, draftPosition |
| Draft state | `DRAFT` | status `scheduled\|lobby\|in_progress\|paused\|complete\|resetting`, pickSeconds, currentPick, currentPickDeadline, startedAt, updatedAt, exceptionCount? (applied roster exceptions), rosterVersion? (bumped by every exception and undo; never reset) |
| Draft pick | `PICK#<NNN>` | overallPick, round, teamId, playerId, slot, madeBy `manager\|autopick\|commissioner`, madeByUserId, madeAt |
| Draft queue | `QUEUE#<teamId>` | playerIds (ordered list), updatedAt |
| Roster slot entry | `ROSTER#<teamId>#<slot>#<fromRound>` | teamId, slot, playerId, fromRound (1=WC…4=SB), acquiredVia `draft\|exception`, txnId? |
| NFL team | `NFLTEAM#<abbr>` | conference, seed, status `alive\|bye\|eliminated\|champion`, eliminatedInRound? |
| Player | `PLAYER#<playerId>` | name, position, nflTeam, providerPlayerId, espnId? (ESPN athlete id from Sleeper's `espn_id`; matches box scores), injuryStatus, inPool, draftedByTeamId?, draftedAtPick?, rank? |
| Playoff round | `ROUND#<n>` | code `WC\|DIV\|CONF\|SB`, status `upcoming\|live\|final\|finalized`, finalizedAt?, finalizedBy?, providerChangedAt? (set while `finalized` when ingest wrote raw stats for one of the round's games; removed by finalize and unfreeze) |
| NFL game | `GAME#<gameId>` | round, providerGameId (= gameId = ESPN event id), home, away, kickoff, status `scheduled\|in_progress\|final`, homeScore, awayScore, winner?, statsFetchedAt? (when a **final** game's summary was last fetched) |
| Raw stat line | `STATS#<gameId>#<playerId>` | raw (the compact provider values read for the player, not the whole summary), canonical (map of counts), events? (`{fg_made?: number[], fg_missed?: number[]}` distances in yards, play order), fetchedAt, providerHash (sha256 of the canonical JSON of counts + events) |
| Stat override | `OVERRIDE#<gameId>#<playerId>#<statKey>` | value, reason, byUserId, at |
| Player-game points | `POINTS#<gameId>#<playerId>` | round, points, breakdown (`[{ruleIndex, stat, label?, value, points}]`), overridden? (stat keys), rulesetVersion, computedAt |
| Team round score | `TEAMSCORE#<n>#<teamId>` | points, provisional, computedAt |
| Roster transaction | `TXN#<ulid>` | teamId, slot, playerOutId, playerInId, reason, effectiveRound, byUserId, at, undoneAt?, undoneBy? (the row is kept after an undo) |
| Audit event | `AUDIT#<ulid>` | actorUserId, action, details, at |

**Roster history replaces 02's single `ROSTER_SLOT` row.** The draft writes `ROSTER#<team>#<slot>#1`. A roster exception effective in the Divisional round writes `…#2`. The player who counts for slot S in round r is the entry with the greatest `fromRound ≤ r`. This resolves the 02/04 conflict between "one player per slot" and "a slot can change by round".

## 3. Access patterns

| # | Pattern | Operation |
|---|---|---|
| A1 | Load an entire season (draft room snapshot, standings, recompute) | `Query pk = SEASON#<id>` (paginate) |
| A2 | Load one slice of a season (e.g. only picks, only players) | `Query pk = SEASON#<id>, begins_with(sk, "PICK#")` |
| A3 | Draft state for a pick decision | `GetItem DRAFT` (consistent) |
| A4 | A team's roster | `Query begins_with(sk, "ROSTER#<teamId>#")` (consistent) |
| A5 | My leagues | `Query gsi1 gsi1pk = USER#<userId>` |
| A6 | User by email (invites, admin) | `Query gsi1 gsi1pk = EMAIL#<email>` |
| A7 | League members, seasons | `Query pk = LEAGUE#<id>` |
| A8 | Redeem invite | `GetItem INVITE#<token>` then a transaction (§4.5) |
| A9 | Audit log, newest first | `Query begins_with(sk, "AUDIT#")`, `ScanIndexForward=false`, `Limit = n + 1` (default 50, max 100); the next page starts at `ExclusiveStartKey` = the last returned item's key, sent to the client as an opaque cursor that must belong to the season's `AUDIT#` items (consistent) |
| A10 | Standings | `Query begins_with(sk, "TEAMSCORE#")` + teams + NFL teams (or A1) |
| A11 | Player page, team page | One A1 season load, filtered in memory (POINTS by player and round, `STATS#` / `OVERRIDE#` for the games, ROSTER entries per team); no further access pattern |
| A12 | Invites for a season (doc 11) | `Query gsi1 gsi1pk = SEASONINV#<seasonId>` |
| A14 | Redraft cleanup (§4.8): picks, roster entries, roster transactions and drafted-player markers | `Query pk = SEASON#<id>, begins_with(sk, "PICK#" \| "ROSTER#" \| "TXN#" \| "PLAYER#")` (consistent, paginate), one prefix at a time |
| A15 | Due ingest seasons (job-ingest) | `Query pk = INGEST` (a tiny partition, one item per season; `enabled` and `nextPollAt` are filtered in memory) |
| A17 | A season's overrides; one round's team scores (finalize, Rounds card counts) | `Query pk = SEASON#<id>, begins_with(sk, "OVERRIDE#")` and `begins_with(sk, "TEAMSCORE#<n>#")` (consistent) |
| A18 | Roster exception history, checks and undo (§4.6) | One A1 season load (consistent), filtered in memory; no further access pattern |
| A16 | One game's stat lines (upsert, delete players no longer in the output) | `Query pk = SEASON#<id>, begins_with(sk, "STATS#<gameId>#")` (consistent) |

No Scans anywhere.

## 4. Write recipes (transactions)

### 4.1 Make a pick (manager, autopick or commissioner)
Pre-read (consistent): `DRAFT`, the team's `ROSTER#<team>#…` entries and the `PLAYER`. Compute in `@dnp/domain`: the on-clock team for `expectedPick`, slot eligibility and the chosen slot. Then `TransactWriteItems`:
1. **Update `DRAFT`**: `SET currentPick = :next, currentPickDeadline = :dl, updatedAt = :now`, with condition `status = :in_progress AND currentPick = :expected`. This serializes picks (02 I-5); a stale tab or double-click fails here.
2. **Put `PICK#<NNN>`**, with condition `attribute_not_exists(pk)` (I-2).
3. **Update `PLAYER#<id>`**: `SET draftedByTeamId, draftedAtPick`, with condition `inPool = :true AND attribute_not_exists(draftedByTeamId)` (I-1).
4. **Put `ROSTER#<team>#<slot>#1`**, with condition `attribute_not_exists(pk)` (I-3).
5. **Put `AUDIT#<ulid>`**.

If the pick number reaches 90, item 1 also sets `status = complete`, `currentPick = 91` and `currentPickDeadline = null`, and a sixth item sets the season `META` status to `in_progress`. (`currentPick` is always "next pick", so the undo rule `currentPick = n+1` holds even after the last pick.) Autopicks write `AUDIT.actorUserId = null`. On `TransactionCanceledException`, map `CancellationReasons` to a 409 (stale pick / player taken / slot filled) and return a fresh snapshot.

### 4.2 Undo last pick (commissioner)
Refused (409 `roster_exceptions`) while roster exceptions are applied: they were made against these picks. Read `DRAFT` (currentPick = n+1) and `PICK#n`. Then one transaction: update `DRAFT` (condition `currentPick = :n1 AND (attribute_not_exists(exceptionCount) OR exceptionCount = 0)`, set it to n, set a fresh deadline, restore status `in_progress` if it was `complete`); a paused draft stays paused), delete `PICK#n` (condition exists), `REMOVE draftedByTeamId, draftedAtPick` on the player, delete `ROSTER#…#1`, and put an `AUDIT` item. When undoing from `complete`, a sixth item sets season `META` back to `drafting`. A missing `PICK#n` is reported as a conflict (label `pick`) so the API can return 409.

### 4.3 Draft lifecycle (start / pause / resume)
Single `UpdateItem` on `DRAFT`, with a condition on the current status (e.g. pause requires `in_progress`), plus an `AUDIT` item in the same transaction.

### 4.4 Ingest and recompute (job-ingest, override, ruleset change, exception)
0. **Registry and lease** (`INGEST#SEASON#<id>`): the scheduler fires `job-ingest` every 2 minutes; it queries the registry (A15) and runs each enabled season whose `nextPollAt` is due (within 30 s). A run takes the lease with a conditional update (`attribute_not_exists(leaseUntil) OR leaseUntil < :now`, 5-minute TTL, so a crashed run's lease expires); a held lease means "skip" (the API's "Refresh now" answers 409 `ingest_busy`). The run ends by releasing the lease and writing `lastRunAt`, `lastSuccessAt` + `lastSummary` or `lastError`, `warnings` and the next `nextPollAt` (doc 04 §3 cadence; `null` once every round is finalized).
1. Ensure `ROUND#1..4` exist (put, `attribute_not_exists`, status `upcoming`). Upsert `GAME#` items, writing only when a field changed. Upsert `STATS#` items per fetched game (A16): skip a line whose `providerHash` is unchanged and delete the lines of players no longer in that game's parsed output, so the job stays idempotent.
2. Update `NFLTEAM#` statuses (elimination, champion, bye) and `ROUND#` statuses (`upcoming|live|final`; a `finalized` round is never touched, also guarded by a condition) where they changed.
3. Load the season (A1), then call the pure function `computeSeason(snapshot)` → `POINTS#` and `TEAMSCORE#` items **for non-finalized rounds only**. Stat lines and overrides feed it (an override for a player-game without provider stats scores too); a round with no `ROUND#` item counts as `upcoming`, so standings always get their zero rows.
4. `BatchWriteItem` (chunks of 25, `UnprocessedItems` retried with backoff) for the **changed** points and score items (compared by points, breakdown, overridden keys and ruleset version, or points and provisional), and delete `POINTS#`/`TEAMSCORE#` items of non-finalized rounds that recompute no longer produces. Nothing in a `finalized` round is ever written or deleted. Broadcast `scores_updated` on the season's realtime channel when anything changed.

The same recompute (steps 3-4) also runs after a change to the active ruleset's points, after the 90th pick completes the draft, after a redraft finalizes, and after an undo from a completed draft (best-effort: a failure is logged and never fails the commissioner action).

**Finalized rounds are frozen by construction.** Recompute never writes `POINTS#`/`TEAMSCORE#` for a round whose status is `finalized`. Unfreezing (commissioner, audited) sets the round back to `final`, and the next recompute updates it. A new ruleset version therefore applies to non-finalized rounds unless the commissioner unfreezes. This resolves the 04 conflict between "recompute anytime" and "finalized is frozen".

### 4.5 Redeem invite
Transaction: update `INVITE#` (condition `attribute_not_exists(usedBy) AND expiresAt > :now`), put the `MEMBER#` item (condition not exists), put the `TEAM#` item.

### 4.6 Roster exception (commissioner)
The commissioner replaces the holder of a team's slot from `effectiveRound` (1-4) on, with a reason (1-200). Rules, checked on a consistent season read and re-asserted by conditions: the draft is `complete`; the outgoing player is the slot's holder in that round (the client sends who it expects, a mismatch is 409); the incoming player is in the pool, owned by nobody (I-1) and eligible for the slot (I-4; an eliminated NFL team is allowed); no round >= `effectiveRound` is `finalized`; the slot has no exception with `fromRound >= effectiveRound`.

One transaction:
1. **Update `DRAFT`**: `ADD exceptionCount 1, rosterVersion 1`, condition `status = complete`, `rosterVersion` unchanged since the read (and `version` unchanged; `version` is not bumped). This serializes roster changes, so two concurrent ones cannot both win.
2. **Roster entry** `ROSTER#<team>#<slot>#<effectiveRound>` with `acquiredVia: exception`, `txnId`: rounds 2-4 put a new item (`attribute_not_exists(pk)`). Round 1 shares its key with the draft's entry, which is **replaced in place** (condition `playerId = :out AND acquiredVia = draft`).
3. **Put `TXN#`**.
4. **Update the incoming `PLAYER#`**: `SET draftedByTeamId` (no `draftedAtPick`), condition `inPool AND attribute_not_exists(draftedByTeamId)`. The outgoing player keeps `draftedByTeamId`: he scored for that team and stays unavailable.
5. A `ConditionCheck` on every `ROUND#n`, n >= `effectiveRound` (not `finalized`).
6. **Put `AUDIT#`** `roster.exception`.

Then recompute (4.4 steps 3-4) and publish `scores_updated` once, even if no points moved.

**Undo** (with a reason): only a transaction that is not undone, is the latest applied one of its slot (greatest `effectiveRound`) and reaches no finalized round. One transaction: `DRAFT` `ADD exceptionCount -1, rosterVersion 1` (same conditions); delete the roster entry, or for round 1 put the draft entry back with the outgoing player (condition `txnId`); `REMOVE draftedByTeamId` from the incoming player (condition = this team); `SET undoneAt, undoneBy` on the `TXN#` (condition not undone); the round checks; `AUDIT#` `roster.exception_undo`. Then recompute and publish.

### 4.7 Stat override
**Set:** one transaction: put `OVERRIDE#<game>#<player>#<statKey>` (replacing any earlier value), a `ConditionCheck` on `ROUND#<n>` (`attribute_not_exists(pk) OR status <> finalized`, so a finalize that lands meanwhile cancels it → 409 `round_finalized`) and `AUDIT#` `override.set` `{gameId, playerId, statKey, from, to, reason}`. Then run recompute (4.4 step 3–4). **Clear:** the same with a `Delete` (condition `attribute_exists(pk)`, else 404) and `override.clear`. Ingest never writes OVERRIDE items, so they survive every re-ingest.

### 4.7a Finalize and unfreeze a round
**Finalize** (`final` → `finalized`): run recompute (4.4 steps 3–4), read the round's `TEAMSCORE#<n>#` items (A17), then one transaction: `Update ROUND#<n>` `SET status = finalized, finalizedAt, finalizedBy REMOVE providerChangedAt` with condition `status = final`; per TEAMSCORE item `SET provisional = false` with condition `points = :audited` (a score that moved meanwhile cancels the finalize → 409 `conflict`); a `ConditionCheck` that `DRAFT.rosterVersion` is what it was before the recompute (a roster exception landing in between also cancels it); `AUDIT#` `round.finalize` `{round, teamScores: {teamId: points}}`. The `provisional` flip is the one write ever made to a finalized round's scores and changes nothing else. **Unfreeze** (`finalized` → `final`): one transaction, `Update ROUND#<n>` `SET status = final REMOVE finalizedAt, finalizedBy, providerChangedAt` with condition `status = finalized` (else 409 `round_not_finalized`) plus `AUDIT#` `round.unfreeze` `{round, reason}`; then recompute, which rewrites the round's POINTS and marks its TEAMSCORE provisional again. **Provider changed after finalization:** when ingest upserts or deletes a STATS item of a game whose round is `finalized`, it also runs `Update ROUND#<n> SET providerChangedAt = :now` with condition `status = finalized` (POINTS/TEAMSCORE stay frozen).

### 4.8 Redraft (commissioner): reset a started draft to `scheduled`
Allowed from `in_progress`, `paused` or `complete` (any draft that has started) while the season `META` is `drafting` or `in_progress`; otherwise 409 `draft_wrong_status`. 90 picks + up to 90 roster entries + up to 90 player markers exceed the 100-item transaction limit, so the reset is three idempotent phases, driven by `DRAFT.status = resetting` as the lock (a "draft generation/epoch" key scheme was rejected: it would change every pick/roster/player key and every reader for a rare admin action, whereas a status lock reuses the conditions every writer already has):
1. **Lock** (one transaction): update `DRAFT` `SET status = resetting, resetPickCount = <currentPick - 1>, updatedAt` `REMOVE clockStartedAt, clockSeconds, clockExpiresAt` `ADD version 1`, condition `status IN (in_progress, paused, complete) AND version = :expectedVersion`; plus a `ConditionCheck` on `META.status IN (drafting, in_progress)`. A stale `version` (a pick landed first) is a 409 `conflict`; the commissioner retries. While `resetting`, every other draft write fails by its own condition: pick (`status = in_progress`), clock start/clear (`in_progress`), pause/resume, start and order (`scheduled|lobby`), auto-draft (`NOT IN (complete, resetting)`), pool edits and import (`scheduled|lobby|paused`), and undo (`status IN (in_progress, paused, complete)`).
2. **Cleanup** (A14, chunks of 50 per `TransactWriteItems`, no Scan): for `PLAYER#` items with `draftedByTeamId`/`draftedAtPick`, `REMOVE` both; delete every `ROSTER#…` item, whatever its `acquiredVia` (a surviving exception would override the new draft's pick); delete every `PICK#` and `TXN#` (audit events stay). Every chunk is idempotent, and each phase re-queries what is left, so a crash anywhere just leaves less to do.
3. **Finalize** (one transaction): update `DRAFT` `SET status = scheduled, currentPick = 1, currentPickDeadline = null, startedAt = null, updatedAt` `REMOVE clock*, resetPickCount, exceptionCount` `ADD version 1`, condition `status = resetting`; set season `META` and the league season pointer to `setup` (what `startDraft` expects: it sets `setup` to `drafting`); put `AUDIT#` `draft.reset` with `{ picksCleared }`. If the condition fails because another resume already finished (`status = scheduled`), it is treated as success.

A second call while `resetting` skips phase 1 and resumes at phase 2 (the audit count comes from `resetPickCount`), so a crashed reset is finished by pressing the same button again. Kept untouched: draft `order`, `autoDraft`, teams (`draftPosition`, `abbr`), memberships, `QUEUE#`, the player pool (`inPool`, stats, rank). Broadcast `draft_changed { kind: "reset" }` after finalize.

## 5. Mapping the invariants from 02

| 02 invariant | DynamoDB enforcement |
|---|---|
| I-1 player drafted once | Condition `attribute_not_exists(draftedByTeamId)` on the `PLAYER` item (4.1 item 3) |
| I-2 pick number used once | `attribute_not_exists` on `PICK#<NNN>` |
| I-3 one player per slot | `attribute_not_exists` on `ROSTER#<team>#<slot>#<fromRound>` (round 1 exception: conditional replace, §4.6); roster changes serialize on `DRAFT.rosterVersion` |
| I-4 eligible slot only | `@dnp/domain` slot eligibility, checked before the transaction; item 4 guards the race |
| I-5 only the on-clock team picks | Server-side check plus the `currentPick` condition |
| I-6 ruleset locked / finalized frozen | Condition on `RULESET.locked` for edits; recompute skips finalized rounds (`computeSeason` omits them and `writeComputedScores` refuses to write or delete them). Known limit: a round finalized between the recompute's read and its batch write is not caught |
| I-7 9 teams / 10 slots / 90 picks | Season-setup validation; the pick transaction completes the draft at 90; a redraft (§4.8) clears all three item kinds under the `resetting` lock before the draft can start again |

## 6. Local dev & tests

- **DynamoDB Local** (AWS's official emulator, Java) supports transactions and condition expressions. `pnpm ddb:local` downloads it into `.dynamodb-local/` (gitignored) and runs it on `:8000`, persisted to `.dynamodb-local/data`.
- Test suites start their own in-memory DynamoDB Local on a random port (vitest global setup) and create the table from the **same table definition** (`packages/db/src/table.ts`) that Terraform mirrors.
- Env: `APP_TABLE` (table name), `DYNAMODB_ENDPOINT` (set only locally, e.g. `http://localhost:8000`), `AWS_REGION`.
- There are no migrations. The schema lives in code (zod) and every item carries `type`; future shape changes are handled in code or by one-off backfill scripts.

## 7. Cost
On-demand at this scale is pennies: ≈ 0.6 KB items, a few hundred thousand requests per season. Storage is far under the 25 GB permanent free allowance.

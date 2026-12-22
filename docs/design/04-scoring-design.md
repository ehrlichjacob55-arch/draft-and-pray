# 04 — Scoring Design

## 1. Principles

1. **Rules are data, not code.** The league's custom scoring lives in a versioned JSON ruleset. Changing a value never needs a deploy.
2. **Derived, never edited.** Points are always computed from `raw provider stats ⊕ commissioner overrides` using the ruleset. Nothing is hand-typed into a points column.
3. **Recompute anytime.** Any change (new stats, override, rules fix) triggers a recompute of the affected player-games and teams. Same inputs → same outputs.
4. **Provisional vs. final.** Live game scores are shown as provisional; the commissioner finalizes each round to freeze it.

## 2. Scoring ruleset (configurable)

The actual values come from the league (see Q1). The engine supports these rule types so the custom rules can be expressed without code:

| Rule type | Example | Shape |
|-----------|---------|-------|
| **Per unit** | 1 pt per 10 rushing yards | `{stat, points, per}` |
| **Per event** | 6 pts per rushing TD, −2 per interception | `{stat, points}` |
| **Threshold bonus** | +3 for 100+ rushing yards in a game | `{stat, gte, points}` |
| **Tiered (bands)** | DST points allowed: 0 → +10, 1–6 → +7 … | `{stat, tiers:[{min,max,points}]}` |
| **Distance bands** | FG 0–39 → 3, 40–49 → 4, 50+ → 5 | tiered on each event's distance |
| **Position scope** | TE-premium reception points | any rule may add `positions:[…]` |

Rulesets live as data in `packages/domain/rulesets/`: `placeholder.v1.json` (the doc's original skeleton, **not** the league's rules) and `league.v1.json` (the league's rules as received 2026-11-10). `pnpm admin seed-ruleset` seeds either as v1 of a season (default `league`). The engine is `packages/domain/src/scoring/` (pure, 100% covered).

### Ruleset JSON

```json
{ "version": 1, "rounding": 2, "rules": [
  { "stat": "rush_yds", "points": 1, "per": 10, "fractional": true },
  { "stat": "rush_td", "points": 6 },
  { "stat": "rush_yds", "gte": 100, "points": 3 },
  { "stat": "fg_made", "tiers": [ {"min":0,"max":39,"points":3}, {"min":40,"max":49,"points":4}, {"min":50,"points":5} ] },
  { "stat": "xp_made", "points": 1, "positions": ["K"] } ] }
```

- A rule's `type` (`per_unit | per_event | bonus | tiers | distance_tiers`) is optional and inferred from its fields; if given it must match. `label` is shown in breakdowns. `positions` scopes any rule (out-of-scope rules contribute nothing).
- **Per unit:** whole units only by default (99 yds at 1 per 10 = 9; a negative stat truncates toward zero, -15 yds = -1). `"fractional": true` opts into `points * value / per` (99 yds = 9.9; -3 yds = -0.3).
- **Bonus:** `gte` pays once when the stat is at or above the threshold.
- **Tiers:** bands `{min, max?, points}` on the stat total. Validation: no overlap, no gap, first band starts at 0, last band open-ended (omit `max`).
- **Distance tiers:** a tiers rule on `fg_made` / `fg_missed` scores each kick by its own distance (the stat line carries the distance list).
- **Arithmetic:** integer micro-points (no float drift), rounded once per game, half away from zero, to `rounding` decimals (0..4, default 2). Breakdown entries are rounded the same way, so they may differ from the total by a rounding step; zero-point rules are omitted.
- **Validation:** unknown stat keys (the message lists valid ones), unknown fields, mixed rule shapes, `fractional` without `per`, and more than 4 decimals are rejected; errors name the rule index and stat.

### Canonical stat keys and stat lines

`pass_yds pass_td pass_int pass_2pt rush_yds rush_td rush_2pt rec rec_yds rec_td rec_2pt fum_lost ret_td fum_rec_td fg_made fg_missed fg_blocked xp_made xp_missed xp_blocked def_pts_allowed def_yds_allowed def_sack def_int def_fum_rec def_td def_safety def_block`

- 2-pt conversions are **split by type** (no generic `two_pt`): the passer gets `pass_2pt` and the receiver `rec_2pt` for the same conversion.
- `ret_td` = kick/punt return TDs (any position, incl. a DST line); `fum_rec_td` = fumble-recovery TDs by non-defense players; `def_td` = defensive TDs (DST).
- Kicker misses: `fg_missed` / `xp_missed`; blocked kicks against the kicker: `fg_blocked` / `xp_blocked`. `def_block` is the defending team's own stat.
- A **stat line** is `{ counts: {key: int}, events?: { fg_made?: number[], fg_missed?: number[] } }`. A distance list's length must equal the count (a missing count is filled from it); a distance rule on a count without distances is an error.
- **Overrides** replace single counts. Lowering `fg_made`/`fg_missed` below its distance list keeps the first N distances; raising it above the list is rejected.
- **Season compute** (`computeSeason`): POINTS per player-game and TEAMSCORE per round+team, non-finalized rounds only. A roster is `{slot, playerId, fromRound}` entries; in round R a slot holds its entry with the greatest `fromRound <= R` (roster exceptions, Task 12). Unscorable player-games come back as `issues`, not exceptions. `computeStandings` adds rank (ties share a rank and are flagged, Q4), players alive, and max games remaining.

### The league's rules (`league.v1.json`)

Received 2026-11-10: QB passing 1 pt per 30 yds; rushing and receiving 1 pt per 10 yds (all **fractional**, rounded once per game to 2 decimals); full-point PPR; every TD 6 (pass, rush, rec, kick/punt return, fumble-recovery, DST defensive/return); 2-pt conversions +2 (passer and receiver each); interception thrown -1, fumble lost -1; no yardage or threshold bonuses. Kicker: XP +1; FG 0-39 yds 3, 40-49 yds 4, 50+ yds 5; -1 per missed or blocked FG or XP. DST points allowed: 0 -> 15, 1-6 -> 10, 7-13 -> 8, 14-20 -> 5, 21-27 -> 2, 28-34 -> 0, 35+ -> -5; 1 pt each per sack, interception, fumble recovery, blocked kick; safety 2; defensive/return TD 6.

**Confirmed by the commissioner 2026-11-23** (08 Q13, Q15, Q16): points allowed = the opponent's score **minus** the points of the opponent's defensive touchdowns (interception-return and fumble-return TDs scored while this team's offense had the ball), including their conversion (PAT good = 7, PAT failed = 6, 2-pt good = 8; a pick-six does not count against the DST); kickoff/punt/blocked-kick/missed-FG return TDs and safeties against the team still count toward points allowed; a blocked punt counts as a blocked kick (`def_block`); a kick/punt return TD scores for both the returner and the team's DST.

**Still assumed:** passing yards by non-QBs score 0.

**Lifecycle:** draft the ruleset → commissioner reviews with a "preview against last year's playoffs" tool → **lock** before the draft. A locked ruleset can only change through a new version, which triggers a full recompute and an audit entry.

**Editing in the app (Commissioner → Scoring; members read it on Rules & scoring):**
- API: `GET /seasons/:id/scoring` (any member: active ruleset + version list, no user ids/emails); commissioner-only `POST …/scoring/seed {ruleset: league|placeholder}` (409 `ruleset_exists` if any version exists), `PUT …/scoring/versions/:v` (unlocked only; 409 `ruleset_locked` otherwise), `POST …/scoring/versions {rules, rounding, note?, activate}` (next version), `POST …/versions/:v/lock`, `POST …/versions/:v/activate`. Each write is audited (`ruleset.create|update|lock|activate`) in the same transaction.
- Validation is the domain parser on both client and server. A bad ruleset is a 400 `validation_error` whose `error.ruleErrors` is `[{ruleIndex, stat, message}]` (`ruleIndex` null for whole-ruleset problems) so the UI can show each message on its row.
- The active version unlocked: "Save changes" edits it in place. Locked: "Save as new version" creates vN+1 and activates it; older versions stay as history and can be made active again.
- The **preview** table scores the golden-fixture players (2025-26 Wild Card, `@dnp/domain` `GOLDEN_PLAYERS`) under the saved rules and under the unsaved edits. It is the stand-in for the "preview against last year's playoffs" tool until real stats are ingested.
- A change to the active ruleset's points (seed, edit of the active version, create+activate, activate) calls the `onRulesetChange` hook (`apps/api/src/scoring/hooks.ts`), **live since Task 9**: it recomputes POINTS/TEAMSCORE for every non-finalized round (finalized rounds stay frozen) and publishes `scores_updated`; a recompute failure is logged and never fails the save. Locking changes no points and does not call it. The same recompute runs after the draft completes (90th pick), a redraft, and an undo from a completed draft.

## 3. Stats pipeline

```mermaid
flowchart LR
    subgraph Provider["Sports data API"]
        P1[Schedule & scores]
        P2[Player game stats]
    end

    subgraph Ingest["Ingestion job (scheduled)"]
        A[Fetch games for current round] --> B[Fetch box-score stats for live/final games]
        B --> C[Map provider fields → canonical stat keys]
        C --> D[(Upsert PLAYER_GAME_STATS.raw_stats)]
        A --> E[(Update NFL_GAME status / winner)]
    end

    subgraph Compute["Scoring engine"]
        D --> F[Apply STAT_OVERRIDE values]
        F --> G[Apply ruleset → points + breakdown]
        G --> H[(PLAYER_GAME_POINTS)]
        H --> I[Sum rostered players per team per round]
        I --> J[(TEAM_ROUND_SCORE)]
        J --> K[Standings: cumulative, rank, players alive]
    end

    E --> L[Elimination check]
    L --> M[(NFL_TEAM_SEASON.status)]
    M --> K

    O[Commissioner override] --> F
    P1 --> A
    P2 --> B
    K --> R[Realtime: scores_updated]
```

### Ingestion schedule (implemented, Task 9)
The scheduler (`rate(2 minutes)` -> `job-ingest`; `apps/api/src/local.ts` mirrors it every 2 minutes in `pnpm dev`) is only a clock. Each season has a registry item (`INGEST#SEASON#<id>`, doc 10) with `enabled` (the commissioner's switch, Commissioner > Scoring > Live stats) and `nextPollAt`; the job runs the seasons that are due, and every run sets the next time with the pure function `nextPollDelay` (`packages/domain/src/live`):

| Situation | `nextPollAt` = now + |
|-----------|-----------|
| A playoff game is in progress | 2 minutes |
| A game kicks off within 15 minutes | the time until kickoff (at least 2 minutes) |
| A game kicks off later the same day (within 12 hours), or kicked off but the provider has not marked it final | 15 minutes |
| Between rounds, stat-correction period, before the playoffs, nothing scheduled | 6 hours |
| The Super Bowl is final and every round is finalized | off (`nextPollAt = null`) |
| The last run failed | 15 minutes (`lastError` shows why) |

Because the scheduler ticks every 2 minutes, a season counts as due when its `nextPollAt` is at most 30 seconds away, so a 2-minute delay is not stretched to 4. A commissioner can also press "Refresh now" (runs one ingest inline). Final games are re-fetched every 6 hours (stat corrections; after finalization only to flag `providerChangedAt`). Jobs are idempotent: re-running with the same provider data writes nothing (doc 10 §4.4). The pipeline, its field mapping and its matching rules are in doc 12.

### Provider adapter interface
```
interface StatsProvider {
  getPlayoffField(seasonYear)  → teams, seeds, conferences
  getPlayers(teamIds)          → players with positions, injury status
  getGames(round)              → schedule, status, scores, winners
  getPlayerGameStats(gameId)   → per-player stat lines (provider fields)
  mapToCanonical(statLine)     → { canonical_key: value }
}
```
A **manual/CSV adapter** implements the same interface as a fallback if the API fails during a game.

## 4. Elimination & player status

When a game goes final, the loser's `NFL_TEAM_SEASON.status` becomes `eliminated` (with the round), the winner stays `alive`, and the Super Bowl winner becomes `champion`. The number-1 seeds are `bye` until every Wild Card game is final. Statuses are a pure function of the games (`deriveTeamStatuses`), recomputed on every ingest run, so they never need manual repair.

```mermaid
stateDiagram-v2
    [*] --> Bye: No. 1 seed (Wild Card round only)
    [*] --> Alive: seeds 2–7
    Bye --> Alive: Divisional round begins
    Alive --> Eliminated: loses a game
    Alive --> Champion: wins Super Bowl
    Eliminated --> [*]
    Champion --> [*]
```

Each rostered player inherits their NFL team's status. The UI shows per fantasy team:
- **Players alive** (e.g. "6/10 alive")
- **Max games remaining** — sum over alive players of rounds left their team could play. A useful "upside" indicator, especially since #1-seed players play at most 3 games.

## 5. Team scores & standings

```
player_round_points(p, r) = Σ points of p's games in round r   (0 if bye/eliminated)
team_round_points(t, r)   = Σ player_round_points over t's 10 roster slots for round r
team_total(t)             = Σ team_round_points over all rounds
```

- With roster exceptions, a slot may hold different players in different rounds; the transaction's `effective_round` decides which player counts in which round. **Built (Task 12):** the one lookup is `rosterSlotsForRound` in `@dnp/domain`, shared by scoring, standings and the team page. A change may move points of a live or final round, never of a finalized one (doc 10 §4.6).
- Standings sort by `team_total` desc. Ties → tiebreaker rules (Q4); until decided, tied teams share the rank and the commissioner is alerted.
- Final placings (1st/2nd/3rd) are shown once the Super Bowl round is finalized.

**Standings API (implemented, Task 10).** `GET /seasons/:id/standings` (any league member) loads the season once (A1) and runs `computeStandings`:
`{ asOf, rounds: [{round, code, status}], rows: [{rank, tied, teamId, teamName, teamAbbr, rounds: [{round, points|null, provisional}], total, playersAlive, playersTotal, maxGamesRemaining}], placings: [{place, teamId}] | null }`.
- `asOf` is the latest round that has started (round 1 before any has); rows are sorted by rank, then team name. A round that is still `upcoming` has `points: null` (the UI shows a dash) even though it has its zero TEAMSCORE row; `provisional` mirrors the TEAMSCORE item.
- "Players alive" and "max games remaining" use the roster of the **first round that is not yet final** (`currentRound`), so a roster exception effective next round shows as soon as this round is final; a bye team before the Wild Card is final has 3 games left, an alive one 4.
- `placings` is `null` until round 4 is `finalized`; then it lists the teams ranked 1-3, and tied teams share the place (Q4 is open, so two teams can both be 1st and the next place is 3rd).
- No user ids, names or emails: teams are identified by team id, name and abbreviation only.

## 6. Round finalization

```mermaid
stateDiagram-v2
    [*] --> Upcoming
    Upcoming --> Live: first game kicks off
    Live --> Final: all games in round are final
    Final --> Final: stat corrections / overrides (provisional)
    Final --> Finalized: commissioner clicks Finalize
    Finalized --> [*]
```

- **Live/Final**: scores update automatically and are marked provisional.
- **Finalized**: the round's points are frozen. Ingestion keeps raw stats, but late changes no longer move frozen points (the commissioner sees a "provider changed after finalization" warning and can choose to unfreeze — audited).

**As built (Task 10).** Finalization stays manual (no automatic cutoff: Q10 is open).
- `POST /seasons/:id/rounds/:n/finalize` (commissioner): the round must be `final` (409 `round_not_final`; 409 `round_finalized` if it already is). It recomputes first, so the latest stats and overrides are in, then in **one transaction** sets the round `finalized` (`finalizedAt`, `finalizedBy`, `providerChangedAt` removed; condition `status = final`), flips the round's TEAMSCORE items to `provisional = false` (each conditioned on the points that were audited) and writes `round.finalize` `{round, teamScores: {teamId: points}}`. This is the only write ever made to a finalized round's scores, and it changes nothing but `provisional`. Response: the `GET .../ingest` body.
- `POST /seasons/:id/rounds/:n/unfreeze` (commissioner, body `{reason}` 1-200 chars): the round must be `finalized` (409 `round_not_finalized`). One transaction sets it back to `final` (removing `finalizedAt`, `finalizedBy`, `providerChangedAt`) and writes `round.unfreeze` `{round, reason}`; the next recompute (run right away) brings in the current stats and overrides and marks the scores provisional again.
- **Provider changed after finalization:** a finalized round's final games are still re-fetched every 6 hours. When ingest writes a STATS item (insert, change or delete) for a game of a finalized round, it keeps the raw stats and sets `ROUND.providerChangedAt`; POINTS and TEAMSCORE do not move. The Commissioner → Rounds card then shows "ESPN changed stats after you finalized this round" next to Unfreeze. Unfreezing or re-finalizing clears the flag.

## 7. Commissioner overrides

- Edit any canonical stat for a player-game (e.g. "rush_td: 1 → 2, reason: stat correction").
- Overrides are stored separately and re-applied after every ingestion, so the provider can't overwrite them.
- The player page shows overridden stats with a marker and the reason.
- Everything is in the audit log.

**As built (Task 10).** All routes are commissioner-only and checked server-side.
- `GET /seasons/:id/games/:gameId/lines` → `{ game: {gameId, round, roundStatus, home, away, homeScore, awayScore, status}, lines: [{playerId, name, position, nflTeam, provider: {counts, events?} | null, overrides: [{statKey, value, reason, at}], effective: {counts, events?}, points: number | null, breakdown, issue?}] }`. A line is every pool player of the two teams with a STATS item or an override, plus both DSTs, sorted DST last then by points descending. `effective` = the provider line with the overrides applied (`applyOverrides`); `issue` says why a line could not be scored. 404 for an unknown game.
- `PUT /seasons/:id/overrides` `{gameId, playerId, statKey, value, reason}`: `statKey` is a canonical key; `value` a whole number of 0 or more; `reason` 1-200 characters (trimmed). The player must be in the season pool and on one of the game's teams (DSTs included). Field-goal counts follow the domain rule (lowering keeps the first N distances, raising past the distance list is a 400). A finalized round is 409 `round_finalized` ("Unfreeze the round first"). One transaction puts/replaces the override and writes `override.set` `{gameId, playerId, statKey, from, to, reason}` (`from` = the previous effective value); recompute and `scores_updated` follow, and the refreshed lines of that game are returned.
- `DELETE /seasons/:id/overrides/:gameId/:playerId/:statKey`: same rules; one transaction deletes the override and writes `override.clear` `{gameId, playerId, statKey, from}` (404 when there is none).
- A re-ingest never touches OVERRIDE items (they are a separate item type; the acceptance test covers it).

## 8. Testing strategy for scoring

- **Unit tests** per rule type with hand-computed expectations.
- **Golden test:** run the engine against last season's (2025–26) playoffs with the final ruleset and compare a handful of players against hand calculations.
- **Replay test:** feed recorded provider responses for a past playoff weekend through ingestion to check live → final → elimination transitions end to end.

# 06 — UI Screens

Mobile-first. Wireframes are low-fidelity layouts, not visual design.

## 1. Site map

```mermaid
flowchart TB
    L[Sign in] --> H[League home]
    H --> DR[Draft room]
    H --> ST[Standings]
    H --> MT[My team]
    ST --> TP[Team page]
    TP --> PP[Player page]
    MT --> PP
    H --> RU[Rules & scoring]
    H --> HI[Past seasons]
    H --> CC[Commissioner console]
    CC --> CS[Season setup]
    CC --> CP[Player pool]
    CC --> CD[Draft controls]
    CC --> CO[Stat overrides & finalize]
    CC --> CX[Roster exceptions]
    CC --> CA[Audit log]
```

## 2. Screen inventory

| Screen | Primary users | Key content |
|--------|---------------|-------------|
| Sign in | All | Magic-link email field / Google |
| League home | All | Season status banner (setup / draft at… / Round X live), quick links, my rank |
| Draft room | Managers | On-the-clock banner + countdown, available players, my queue, my roster, draft board |
| Standings | All | Rank, team, per-round points, total, players alive, max games left |
| Team page | All | 10 slots with player, NFL team, status chip (Alive/Bye/Out), points per round |
| Player page | All | Game-by-game stat lines, points breakdown, override markers |
| Rules & scoring | All | Human-readable ruleset, roster rules, tiebreakers |
| Past seasons | All | Archived standings and champions |
| Commissioner console | Commissioner | Setup checklist, pool, draft controls, overrides, finalize, exceptions, audit |

## 3. Draft room — phone

```
┌───────────────────────────────┐
│ R3 · Pick 23 of 90            │
│ ON THE CLOCK: Jake's Team 0:47│
│ You pick in 2 (pick 25)       │
├───────────────────────────────┤
│ [Players] [Queue] [Roster] [Board]
├───────────────────────────────┤
│ Search…        Pos: ALL ▾     │
│ Team: ALL ▾    Hide ineligible☑│
├───────────────────────────────┤
│ RB  J. Runner   BUF (2) vs PIT│
│     Proj 14.2   ★ Queue  DRAFT│
│ WR  A. Catcher  KC  (1) BYE   │
│     Proj 11.8   ★ Queue  DRAFT│
│ TE  T. Blocker  PHI (3) Q     │
│     Proj  8.1   ★ Queue  DRAFT│
│ …                             │
├───────────────────────────────┤
│ Last: #22 Mike → QB B. Arm    │
└───────────────────────────────┘
```
- `(2)` = seed; `BYE` = #1 seed sits out Wild Card; `Q` = injury tag.
- DRAFT buttons are enabled only for the manager on the clock and only for eligible players.
- Confirmation sheet before submitting a pick ("Draft J. Runner → RB2?").

## 4. Draft room — desktop

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Round 3 · Pick 23/90   ON THE CLOCK: Jake's Team   ⏱ 0:47     [Pause] (comm) │
├───────────────────────────────┬──────────────────────────────┬───────────────┤
│ AVAILABLE PLAYERS             │ DRAFT BOARD                  │ MY ROSTER     │
│ Search…  Pos▾ Team▾           │      T1   T2   T3 … T9       │ QB   B. Arm   │
│ RB J. Runner BUF(2)  [Draft]  │ R1  QB.. RB.. WR..  …        │ RB1  —        │
│ WR A. Catcher KC(1)  [Draft]  │ R2  ..   ..   ..    …        │ RB2  —        │
│ …                             │ R3  ..   ..   [23]          │ WR1  C. Hands │
│                               │ …                            │ WR2  —        │
│                               │ R10                          │ TE   —        │
├───────────────────────────────┤                              │ FLEX1 —       │
│ MY QUEUE (drag to reorder)    │                              │ FLEX2 —       │
│ 1. J. Runner                  │                              │ DST  —        │
│ 2. T. Blocker                 │                              │ K    —        │
└───────────────────────────────┴──────────────────────────────┴───────────────┘
```
Board cells are colour-coded by position.

## 5. Standings

```
┌───────────────────────────────────────────────────────────────────┐
│ STANDINGS · Divisional round LIVE (provisional)                   │
├────┬────────────────┬──────┬──────┬──────┬──────┬───────┬────────┤
│ #  │ Team           │  WC  │ DIV  │ CONF │  SB  │ TOTAL │ Alive  │
├────┼────────────────┼──────┼──────┼──────┼──────┼───────┼────────┤
│ 1  │ Jake's Team    │ 98.4 │ 41.2*│  —   │  —   │ 139.6 │ 7/10   │
│ 2  │ Mike's Team    │ 104.1│ 30.0*│  —   │  —   │ 134.1 │ 5/10   │
│ …  │                │      │      │      │      │       │        │
└────┴────────────────┴──────┴──────┴──────┴──────┴───────┴────────┘
 * provisional   🥇🥈🥉 shown after Super Bowl is finalized
```
Tap a row → team page. Optional column: max games left.

**Built (Task 10), `/standings`:** the header reads "Standings · <latest started round> <status>" (e.g. "Standings · Divisional Live"). Columns # / Team / WC / DIV / CONF / SB / Total / Alive (`7/10`); a provisional round value carries `*` with a footnote, a round without a score shows "—", tied teams show "T-2", and the medals appear only once the API returns `placings` (Super Bowl finalized). At 375 px the round columns are hidden and each team's rounds appear under its name (the table scrolls inside its own box, never the page). Each team name links to its team page, and a click anywhere else on the row follows the link (Task 11). The page refetches on `scores_updated` from the season's realtime channel (members may subscribe) and, only while a round is live and the socket is down, every 60 seconds.

## 6. Team page

```
┌───────────────────────────────────────────────┐
│ Jake's Team   #1 · 139.6 pts · 7/10 alive     │
├──────┬──────────────┬──────┬──────┬─────┬─────┤
│ Slot │ Player       │ Team │Status│ WC  │ DIV │
├──────┼──────────────┼──────┼──────┼─────┼─────┤
│ QB   │ B. Arm       │ BUF  │ ●    │ 24.1│ 12.3│
│ RB1  │ J. Runner    │ BUF  │ ●    │ 18.0│  6.2│
│ WR1  │ A. Catcher   │ KC   │ ●    │ BYE │  9.9│
│ TE   │ T. Blocker   │ PHI  │ ✕ OUT│  4.1│  —  │
│ …    │              │      │      │     │     │
└──────┴──────────────┴──────┴──────┴─────┴─────┘
 ● alive  ◐ bye  ✕ eliminated
```

**Built (Task 11), `/teams/:teamId`:** the header reads "Team Name · #1 · 139.6 pts · 7/10 alive" (ties show `#T-2`). The roster table has Slot, Player (a link to the player page), Team, a status chip (Alive / Bye / Out, the same NFL-team states the standings "Alive" count uses; a bye counts as alive) and WC / DIV / CONF / SB. A provisional value carries `*` with a footnote, a Wild Card bye shows "BYE", and a round without a score shows "—". An empty slot (the draft is not finished) reads "Empty". At 375 px the Team and round columns are hidden and each player's rounds appear under the name, so the page never scrolls sideways. `GET /seasons/:id/teams/:teamId` (any member; 404 for an unknown team) returns the team's name, rank, total, alive count and the ten slots in slot order. A slot shows the player of the current round, while each round cell carries the player who held the slot in that round (the single per-round lookup is `rosterSlotsForRound` in `@dnp/domain`). Points are the stored POINTS rows summed per round (never recomputed here). The page refetches on `scores_updated` like Standings. **My team** in the main nav (`/my-team`) opens the signed-in member's own team page, and the home page's "Your team" card links to it.

**Built (Task 11), `/players/:playerId`:** the header has the player's name, position, NFL team, an Alive / Bye / Out chip, "Drafted by <team>" (a link to the team page; "Not drafted" otherwise) and the player's total. Below it, one card per playoff game of the player's NFL team: round, "vs"/"at" opponent, the score and game state, the points, the stat line with plain stat names (zero stats are left out), an **Edited** marker with `from → to` on every stat the commissioner overrode, and an expandable **Points breakdown** (rule label and points, from the stored POINTS row, so it follows the active ruleset). `GET /seasons/:id/players/:playerId` (any member; 404 for an unknown player) returns the effective stats (provider stats with the overrides applied) plus `overridden: { key: { from, to } }`; the override reason stays commissioner-only.

**Built (Task 12), roster exceptions on the team and player pages:** each slot also returns `holders` (`playerId`, `name`, `nflTeam`, `position`, `fromRound`). When a slot had more than one holder, a line under the current player links the others with their rounds ("WC: Eric Saubert", "WC–DIV: …"); a change effective in a later round shows as "From DIV: …". A round 1 change replaces the player outright, so the team page shows only the new one. The player page reads "Added by <team> from <round>" for a player added by exception, and adds "· replaced from <round>" for a replaced one. Members see that a change happened, never its reason.

## 6a. Rules & scoring (members) and the Scoring section (commissioner)

- **Rules & scoring** (`/rules`, all members, read-only): the active ruleset in plain sentences grouped Passing, Rushing, Receiving, Touchdowns & 2-pt, Turnovers, Kicking, Defense (DST), Bonuses (e.g. "Rushing yards: 1 pt per 10 yds (fractional)"), with the DST points-allowed table and the field-goal distance table, the version and a Locked badge. No ruleset yet: "Scoring rules haven't been set yet."
- **Commissioner → Scoring**: with no ruleset, "Load league rules" (and a smaller "Load placeholder rules"). Otherwise a grouped form (points; per + fractional with a live example; bonus threshold; editable bands; position checkboxes; add/remove rule; rounding), an "Advanced: edit JSON" box kept in sync and validated on blur, inline per-rule errors, a **Preview** (golden players, saved vs edited), Save changes (unlocked) or Save as new version (locked) with an optional note, Discard, an unsaved-changes indicator with a leave warning, Lock rules (confirm), and a version history with "Make active" (confirm). Details of the API and lifecycle are in [04](04-scoring-design.md) §2.

## 7. Commissioner console

```
┌───────────────────────────────────────────────┐
│ SEASON SETUP CHECKLIST                        │
│ ☑ 9 managers joined                           │
│ ☑ Scoring ruleset locked (v1)                 │
│ ☐ Playoff field imported   [Import now]       │
│ ☐ Draft order set          [Randomize] [Edit] │
│ ☐ Draft time & clock       [Edit]             │
├───────────────────────────────────────────────┤
│ ROUNDS                                        │
│ WC   Final · 3 overrides     [Finalize]       │
│ DIV  Live                                     │
├───────────────────────────────────────────────┤
│ [Stat overrides] [Roster exceptions] [Audit]  │
└───────────────────────────────────────────────┘
```

**Built (Task 10).** The **Rounds** card sits above Live stats: one row per round with its code and name, a status badge (Upcoming / Live / Final / Finalized), the number of overrides, and
- **Finalize** (round is Final), after a confirmation "Freeze Wild Card points? Late stat changes won't move them until you unfreeze.";
- "Finalized <date>" and **Unfreeze** (round is Finalized), which asks for a required reason;
- a warning "ESPN changed stats after you finalized this round" when `providerChangedAt` is set.

The card links to **Stat overrides** (`/commissioner/overrides`, commissioner only): pick a round, then a game (`AWY 24 @ HOME 31 · Final`), then see the game's lines (player, position, points, an "Edited" marker). **Edit** opens every canonical key relevant to the position (QB/RB/WR/TE: passing, rushing, receiving, 2-pt, fumble and return keys; K: kicking keys; DST: defensive keys and `ret_td`), each showing ESPN's value, the current override, a number input and Save; one required reason applies to the save; an existing override shows its reason and **Clear**. A finalized round is read-only with a note to unfreeze it first. The Rounds and Live stats cards share one copy of `GET /seasons/:id/ingest`, which also carries per-round `overrideCount`, `finalizedAt` and `providerChangedAt`.

**Built (Task 12), `/commissioner/roster` "Roster exceptions" (commissioner only):** linked from the Rounds card beside Stat overrides and Audit log; open once the draft is complete. Pick a team, a roster spot (showing its holder), the round it takes effect from (rounds a finalized round blocks are disabled), an eligible available player (search; an eliminated NFL team is marked) and a reason. A confirmation says it in plain words and warns when the round has already started, because points already scored will move. Below it, the history, newest first, with **Undo** (asks for a reason) or why it cannot be undone. `GET /seasons/:id/roster-transactions` returns `{ draftComplete, transactions }`; `POST` there (`{ teamId, slot, playerInId, expectedPlayerOutId, effectiveRound, reason }`) and `POST .../:txnId/undo` (`{ reason }`) return the same shape. Candidates come from `GET /seasons/:id/players`. The audit log shows both actions under League. The draft board and draft room rosters keep showing the picks as made.

**Built (Task 11), `/commissioner/audit` (commissioner only; anyone else sees "Only the commissioner can see this page."):** linked from the Rounds card next to Stat overrides. A newest-first list, one row per event: a plain sentence ("Finalized Wild Card", "Changed Mevis: Extra points missed 1 → 0 · Scorer fix", "Undid pick 23", "Locked scoring rules v1"; an unknown action shows its action name), then the date and time and the actor. Filter chips: All, Draft (draft and player-pool actions), Scoring (rules and rounds), Stats (live stats and overrides), League (managers, team names). **Load more** fetches the next page with the cursor. `GET /seasons/:id/audit?limit=&cursor=` (403 for anyone but the commissioner) is access pattern A9: default 50 events, at most 100, `nextCursor` is opaque and null on the last page. Each event is `{ id, at, action, actor, details }`. The actor is "Commissioner", the manager's team name, or "System" (autopick, ingest, league creation); user ids, emails and names never leave the server: person keys are dropped from `details`, email-like strings are replaced, and `teamName`, `playerName` and `gameLabel` are added next to `teamId`, `playerId` and `gameId`. The finalize event's per-team score map is left out of the list.

**Audit coverage.** Every commissioner-only mutating route writes its AUDIT item in the same transaction as the change, with one exception by nature: **Refresh now** (`ingest.run`) is written right after the run, since a run is not one transaction. `apps/api/src/audit-coverage.test.ts` walks each commissioner route once and fails if it wrote no event, and fails when the app registers a mutating route that the walk does not know (member routes are listed there explicitly).

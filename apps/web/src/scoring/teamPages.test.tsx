import { act, fireEvent, screen, within } from "@testing-library/react";
import type { PlayerPageResponse, TeamPageResponse } from "@dnp/contract";
import { SLOTS } from "@dnp/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meMember, renderRoute, seasonData } from "../test/utils";
import { installMockWebSocket, MockWebSocket } from "../test/ws";

const cell = (
  round: number,
  over: Partial<TeamPageResponse["slots"][number]["rounds"][number]>,
) => ({
  round,
  points: null,
  provisional: false,
  bye: false,
  playerId: "p1",
  ...over,
});

const slotsOf = (): TeamPageResponse["slots"] =>
  SLOTS.map((slot) => ({
    slot,
    player: null,
    holders: [],
    rounds: [1, 2, 3, 4].map((round) => cell(round, { playerId: null })),
  }));

function team(over: Partial<TeamPageResponse> = {}): TeamPageResponse {
  const slots = slotsOf();
  slots[0] = {
    slot: "QB",
    player: {
      playerId: "p1",
      name: "Quinn Quarter",
      position: "QB",
      nflTeam: "BUF",
      status: "alive",
    },
    holders: [],
    rounds: [
      cell(1, { points: 24.1 }),
      cell(2, { points: 12.3, provisional: true }),
      cell(3, {}),
      cell(4, {}),
    ],
  };
  slots[3] = {
    slot: "WR1",
    player: { playerId: "p3", name: "Wes Wideout", position: "WR", nflTeam: "KC", status: "bye" },
    holders: [],
    rounds: [
      cell(1, { bye: true, playerId: "p3" }),
      cell(2, { points: 9.9 }),
      cell(3, {}),
      cell(4, {}),
    ],
  };
  slots[5] = {
    slot: "TE",
    player: { playerId: "p4", name: "Tim Tightend", position: "TE", nflTeam: "PHI", status: "out" },
    holders: [],
    rounds: [cell(1, { points: 4.1 }), cell(2, {}), cell(3, {}), cell(4, {})],
  };
  return {
    teamId: "t1",
    teamName: "Gridiron Gang",
    rank: 1,
    tied: false,
    total: 139.6,
    playersAlive: 2,
    playersTotal: 3,
    rounds: [
      { round: 1, code: "WC", status: "finalized" },
      { round: 2, code: "DIV", status: "live" },
      { round: 3, code: "CONF", status: "upcoming" },
      { round: 4, code: "SB", status: "upcoming" },
    ],
    slots,
    ...over,
  };
}

function setup(path: string, api: Record<string, unknown>) {
  return renderRoute(path, {
    api: {
      me: async () => meMember("manager"),
      season: async () => seasonData(),
      realtimeTicket: async () => ({ ticket: "t", wsUrl: "ws://x.test" }),
      ...api,
    },
  });
}

beforeEach(() => installMockWebSocket());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Team page", () => {
  it("shows the header and one row per slot with status chips and round points", async () => {
    const teamPage = vi.fn(async () => team());
    setup("/teams/t1", { teamPage });
    expect(
      await screen.findByRole("heading", {
        name: "Gridiron Gang · #1 · 139.6 pts · 2/3 alive",
      }),
    ).toBeInTheDocument();
    expect(teamPage).toHaveBeenCalledWith("s2026", "t1");
    const table = within(screen.getByRole("table", { name: "Roster" }));
    expect(table.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Slot",
      "Player",
      "Team",
      "Status",
      "WC",
      "DIV",
      "CONF",
      "SB",
    ]);
    expect(screen.getAllByTestId(/^slot-/).map((r) => r.dataset.testid)).toEqual(
      SLOTS.map((s) => `slot-${s}`),
    );

    const qb = within(screen.getByTestId("slot-QB"));
    expect(qb.getByRole("link", { name: "Quinn Quarter" })).toHaveAttribute("href", "/players/p1");
    expect(qb.getByText("Alive")).toBeInTheDocument();
    expect(qb.getByText("24.1")).toBeInTheDocument();
    expect(qb.getByText("12.3*")).toBeInTheDocument(); // provisional
    expect(qb.getAllByText("—")).toHaveLength(2);
    expect(qb.getByTestId("rounds-inline")).toHaveTextContent(
      "WC 24.1 · DIV 12.3* · CONF — · SB —",
    );

    const wr = within(screen.getByTestId("slot-WR1"));
    expect(wr.getByText("Bye")).toBeInTheDocument();
    expect(wr.getAllByText("BYE").length).toBeGreaterThan(0);
    expect(wr.getByTestId("rounds-inline")).toHaveTextContent("WC BYE · DIV 9.9");
    expect(within(screen.getByTestId("slot-TE")).getByText("Out")).toBeInTheDocument();
    expect(within(screen.getByTestId("slot-RB1")).getByText("Empty")).toBeInTheDocument();
    expect(screen.getByText(/\* provisional/)).toBeInTheDocument();
  });

  it("shows a tied rank as T-n", async () => {
    setup("/teams/t1", { teamPage: async () => team({ rank: 2, tied: true }) });
    expect(
      await screen.findByRole("heading", { name: /^Gridiron Gang · #T-2 · / }),
    ).toBeInTheDocument();
  });

  it("refetches when the season's scores are updated", async () => {
    const teamPage = vi.fn(async () => team());
    setup("/teams/t1", { teamPage });
    await screen.findByRole("table", { name: "Roster" });
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1));
    const ws = MockWebSocket.last();
    act(() => {
      ws.open();
      ws.message({ type: "subscribed", channel: "draft:s2026" });
    });
    const afterConnect = teamPage.mock.calls.length;
    act(() =>
      ws.message({ type: "scores_updated", seasonId: "s2026", at: "2026-01-17T00:00:00Z" }),
    );
    await vi.waitFor(() => expect(teamPage.mock.calls.length).toBe(afterConnect + 1));
  });

  it("shows an error with a retry", async () => {
    const teamPage = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(team());
    setup("/teams/t1", { teamPage });
    expect(await screen.findByRole("alert")).toHaveTextContent("boom");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table", { name: "Roster" })).toBeInTheDocument();
  });

  it("/my-team opens the signed-in member's own team", async () => {
    const teamPage = vi.fn(async () => team());
    const { router } = setup("/my-team", { teamPage });
    await screen.findByRole("table", { name: "Roster" });
    expect(router.state.location.pathname).toBe("/teams/t1");
    expect(teamPage).toHaveBeenCalledWith("s2026", "t1");
  });

  it("/my-team explains when the member has no team", async () => {
    setup("/my-team", { season: async () => seasonData({ myTeamId: null }) });
    expect(await screen.findByText(/do not have a team/)).toBeInTheDocument();
  });
});

const game = (over: Partial<PlayerPageResponse["games"][number]> = {}) => ({
  gameId: "g1",
  round: 1,
  code: "WC" as const,
  roundStatus: "final" as const,
  opponent: "CAR",
  home: false,
  score: { team: 34, opponent: 31 },
  status: "final",
  stats: { pass_yds: 304, pass_td: 3, pass_int: 0 },
  overridden: {},
  breakdown: [
    { ruleIndex: 0, stat: "pass_yds", value: 304, points: 12.16 },
    { ruleIndex: 1, stat: "pass_td", label: "Touchdown passes", value: 3, points: 12 },
  ],
  points: 24.16,
  ...over,
});

function player(over: Partial<PlayerPageResponse> = {}): PlayerPageResponse {
  return {
    playerId: "p1",
    name: "Quinn Quarter",
    position: "QB",
    nflTeam: "LAR",
    status: "alive",
    draftedBy: { teamId: "t2", teamName: "Pray Hard" },
    addedFromRound: null,
    replacedFromRound: null,
    total: 24.16,
    games: [game()],
    ...over,
  };
}

describe("Player page", () => {
  it("shows the header, who drafted the player, and a card per game", async () => {
    const playerPage = vi.fn(async () => player());
    setup("/players/p1", { playerPage });
    expect(await screen.findByRole("heading", { name: "Quinn Quarter" })).toBeInTheDocument();
    expect(playerPage).toHaveBeenCalledWith("s2026", "p1");
    expect(screen.getByText("QB · LAR")).toBeInTheDocument();
    expect(screen.getByText("Alive")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pray Hard" })).toHaveAttribute("href", "/teams/t2");

    const card = within(screen.getByTestId("game-g1"));
    expect(card.getByRole("heading", { name: "Wild Card · at CAR" })).toBeInTheDocument();
    expect(card.getByText(/LAR 34–31 CAR · Final/)).toBeInTheDocument();
    expect(card.getByLabelText("Points")).toHaveTextContent("24.16");
    // plain stat names, never raw keys; zero stats are left out
    const stats = within(card.getByRole("list", { name: "Stat line" }));
    expect(stats.getByText("Passing yards").closest("li")).toHaveTextContent("Passing yards 304");
    expect(stats.getByText("Passing TDs").closest("li")).toHaveTextContent("Passing TDs 3");
    expect(stats.queryByText("Interceptions thrown")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/pass_yds|pass_td|_yds/);
  });

  it("expands a points breakdown with rule labels and points", async () => {
    setup("/players/p1", { playerPage: async () => player() });
    const card = within(await screen.findByTestId("game-g1"));
    const details = card.getByText("Points breakdown").closest("details")!;
    expect(details.open).toBe(false);
    fireEvent.click(card.getByText("Points breakdown"));
    expect(details.open).toBe(true);
    const items = within(details).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Passing yards12.16");
    expect(items[1]).toHaveTextContent("Touchdown passes12");
  });

  it("marks edited stats with Edited and from → to", async () => {
    setup("/players/p1", {
      playerPage: async () =>
        player({
          games: [
            game({
              stats: { pass_yds: 334, pass_td: 3 },
              overridden: { pass_yds: { from: 304, to: 334 } },
            }),
          ],
        }),
    });
    const card = within(await screen.findByTestId("game-g1"));
    const stats = within(card.getByRole("list", { name: "Stat line" }));
    const row = stats.getByText("Passing yards").closest("li")!;
    expect(within(row).getByText("Edited")).toBeInTheDocument();
    expect(row).toHaveTextContent("304 → 334");
    expect(within(stats.getByText("Passing TDs").closest("li")!).queryByText("Edited")).toBeNull();
  });

  it("handles an undrafted player, a game that has not started and a player with no games", async () => {
    setup("/players/p1", {
      playerPage: async () =>
        player({
          draftedBy: null,
          status: "bye",
          total: 0,
          games: [
            game({ status: "scheduled", stats: {}, breakdown: [], points: null, home: true }),
          ],
        }),
    });
    expect(await screen.findByText("Not drafted")).toBeInTheDocument();
    const card = within(screen.getByTestId("game-g1"));
    expect(card.getByRole("heading", { name: "Wild Card · vs CAR" })).toBeInTheDocument();
    expect(card.getByText("Not started")).toBeInTheDocument();
    expect(card.getByText("No stats yet.")).toBeInTheDocument();
    expect(card.getByLabelText("Points")).toHaveTextContent("—");
    expect(card.queryByText("Points breakdown")).not.toBeInTheDocument();
  });

  it("says when there are no playoff games yet", async () => {
    setup("/players/p1", { playerPage: async () => player({ games: [] }) });
    expect(await screen.findByText("No playoff games yet.")).toBeInTheDocument();
  });

  it("refetches on scores_updated", async () => {
    const playerPage = vi.fn(async () => player());
    setup("/players/p1", { playerPage });
    await screen.findByRole("heading", { name: "Quinn Quarter" });
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1));
    const ws = MockWebSocket.last();
    act(() => {
      ws.open();
      ws.message({ type: "subscribed", channel: "draft:s2026" });
    });
    const afterConnect = playerPage.mock.calls.length;
    act(() =>
      ws.message({ type: "scores_updated", seasonId: "s2026", at: "2026-01-17T00:00:00Z" }),
    );
    await vi.waitFor(() => expect(playerPage.mock.calls.length).toBe(afterConnect + 1));
  });
});

describe("Player page ownership after a roster exception", () => {
  it.each([
    [{ addedFromRound: 2 }, "Added by Pray Hard from Divisional"],
    [{ replacedFromRound: 2 }, "Drafted by Pray Hard · replaced from Divisional"],
  ])("%o", async (over, text) => {
    setup("/players/p1", { playerPage: async () => player(over) });
    const link = await screen.findByRole("link", { name: "Pray Hard" });
    expect(link.parentElement).toHaveTextContent(text);
  });
});

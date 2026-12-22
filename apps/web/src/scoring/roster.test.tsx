import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  ListPlayersResponse,
  PoolPlayer,
  RosterTransaction,
  RosterTransactionsResponse,
  TeamPageResponse,
} from "@dnp/contract";
import { SLOTS } from "@dnp/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { meMember, renderRoute, seasonData } from "../test/utils";
import { installMockWebSocket } from "../test/ws";

const saubert = {
  playerId: "es",
  name: "Eric Saubert",
  nflTeam: "SF",
  position: "TE" as const,
  fromRound: 1,
};

function team(
  statuses = ["final", "upcoming", "upcoming", "upcoming"],
  holders: TeamPageResponse["slots"][number]["holders"] = [saubert],
  current = holders.at(-1)!,
): TeamPageResponse {
  return {
    teamId: "t1",
    teamName: "Team Foxtrot",
    rank: 1,
    tied: false,
    total: 10,
    playersAlive: 1,
    playersTotal: 1,
    rounds: statuses.map((status, i) => ({
      round: i + 1,
      code: (["WC", "DIV", "CONF", "SB"] as const)[i]!,
      status: status as TeamPageResponse["rounds"][number]["status"],
    })),
    slots: SLOTS.map((slot) => {
      const te = slot === "TE";
      return {
        slot,
        player: te ? { ...current, status: "alive" as const } : null,
        holders: te ? holders : [],
        rounds: [1, 2, 3, 4].map((round) => ({
          round,
          points: null,
          provisional: false,
          bye: false,
          playerId: null,
        })),
      };
    }),
  };
}

const candidate = (playerId: string, name: string, over: Partial<PoolPlayer> = {}): PoolPlayer => ({
  playerId,
  name,
  position: "TE",
  nflTeam: "BUF",
  seed: 2,
  injuryStatus: null,
  depthChartOrder: 1,
  rank: null,
  inPool: true,
  manualOverride: false,
  draftedByTeamId: null,
  ...over,
});

const pool: ListPlayersResponse = {
  teams: [
    { abbr: "BUF", name: "Buffalo", conference: "AFC", seed: 2, status: "alive" },
    { abbr: "GB", name: "Green Bay", conference: "NFC", seed: 7, status: "eliminated" },
  ],
  players: [
    candidate("dk", "Dalton Kincaid"),
    candidate("tk", "Tucker Kraft", { nflTeam: "GB" }),
    candidate("x1", "Owned Already", { draftedByTeamId: "t2" }),
    candidate("x2", "Left Out", { inPool: false }),
    candidate("x3", "Wrong Position", { position: "QB" }),
  ],
  lastImport: null,
};

const txn = (over: Partial<RosterTransaction> = {}): RosterTransaction => ({
  txnId: "x",
  teamId: "t1",
  teamName: "Team Foxtrot",
  slot: "TE",
  playerOut: { playerId: "es", name: "Eric Saubert" },
  playerIn: { playerId: "dk", name: "Dalton Kincaid" },
  effectiveRound: 2,
  reason: "Knee",
  at: "2026-01-15T00:00:00.000Z",
  undoneAt: null,
  canUndo: true,
  undoBlockedReason: null,
  ...over,
});

const history = (
  transactions: RosterTransaction[] = [],
  draftComplete = true,
): RosterTransactionsResponse => ({ draftComplete, transactions });

function setup(
  api: Record<string, unknown> = {},
  role: "commissioner" | "manager" = "commissioner",
) {
  const user = userEvent.setup();
  renderRoute("/commissioner/roster", {
    api: {
      me: async () => meMember(role),
      season: async () =>
        seasonData({ teams: [{ teamId: "t1", name: "Team Foxtrot", abbr: "FOX", isMine: false }] }),
      rosterTransactions: async () => history(),
      teamPage: async () => team(),
      listPlayers: async () => pool,
      ...api,
    },
  });
  return user;
}

async function fillForm(user: ReturnType<typeof userEvent.setup>, round: string) {
  await user.selectOptions(await screen.findByLabelText("Team"), "t1");
  await user.selectOptions(await screen.findByLabelText("Roster spot"), "TE");
  await user.selectOptions(screen.getByLabelText("Effective from"), round);
  await user.click(screen.getByRole("button", { name: /Dalton Kincaid/ }));
  await user.type(screen.getByLabelText(/Reason/), "Knee");
}

beforeEach(() => installMockWebSocket());
afterEach(() => vi.unstubAllGlobals());

describe("Roster exceptions page", () => {
  it("lists only eligible available players, then confirms in plain words", async () => {
    const apply = vi.fn(async () => history([txn()]));
    const user = setup({ applyRosterException: apply });
    await user.selectOptions(await screen.findByLabelText("Team"), "t1");
    const spot = await screen.findByLabelText("Roster spot");
    expect(within(spot).getByRole("option", { name: "TE: Eric Saubert" })).toBeInTheDocument();
    await user.selectOptions(spot, "TE");
    await user.selectOptions(screen.getByLabelText("Effective from"), "2");
    const list = within(screen.getByRole("list", { name: "Eligible players" }));
    expect(list.getAllByRole("button")).toHaveLength(2);
    expect(list.getByRole("button", { name: /Tucker Kraft/ })).toHaveTextContent("Eliminated");
    await user.type(screen.getByLabelText("Replacement player"), "kinc");
    expect(list.getAllByRole("button")).toHaveLength(1);
    await user.click(list.getByRole("button", { name: /Dalton Kincaid/ }));
    expect(screen.getByRole("button", { name: "Review change" })).toBeDisabled();
    await user.type(screen.getByLabelText(/Reason/), "  Knee ");
    await user.click(screen.getByRole("button", { name: "Review change" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/Team Foxtrot, TE/)).toHaveTextContent(
      "Team Foxtrot, TE: Eric Saubert is replaced by Dalton Kincaid from the Divisional round. Saubert keeps his Wild Card points.",
    );
    expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Replace" }));
    expect(apply).toHaveBeenCalledWith("s2026", {
      teamId: "t1",
      slot: "TE",
      playerInId: "dk",
      expectedPlayerOutId: "es",
      effectiveRound: 2,
      reason: "Knee",
    });
    const rows = await screen.findByRole("list", { name: "Roster exception history" });
    expect(rows).toHaveTextContent("Eric Saubert replaced by Dalton Kincaid from Divisional");
  });

  it("warns when the round has started, and shows a refusal from the server", async () => {
    const user = setup({
      teamPage: async () => team(["final", "live", "upcoming", "upcoming"]),
      applyRosterException: async () => {
        throw new ApiError(409, "player_taken", "That player already belongs to a team.");
      },
    });
    await fillForm(user, "2");
    await user.click(screen.getByRole("button", { name: "Review change" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("alert")).toHaveTextContent(
      "The Divisional round has already started: points already scored will move.",
    );
    await user.click(dialog.getByRole("button", { name: "Replace" }));
    expect(await dialog.findByText("That player already belongs to a team.")).toBeInTheDocument();
  });

  it("disables finalized rounds and those before them, and blocks an earlier second change", async () => {
    const user = setup({
      teamPage: async () => team(["finalized", "final", "upcoming", "upcoming"]),
      rosterTransactions: async () => history([txn({ effectiveRound: 3 })]),
    });
    await user.selectOptions(await screen.findByLabelText("Team"), "t1");
    await user.selectOptions(await screen.findByLabelText("Roster spot"), "TE");
    const rounds = screen.getByLabelText("Effective from");
    expect(within(rounds).getByRole("option", { name: "Wild Card (finalized)" })).toBeDisabled();
    expect(within(rounds).getByRole("option", { name: "Divisional" })).toBeEnabled();
    await user.selectOptions(rounds, "2");
    expect(screen.getByText(/already has a change from Conference/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Replacement player")).not.toBeInTheDocument();
  });

  it("undoes with a reason, and says why a change cannot be undone", async () => {
    const undo = vi.fn(async () =>
      history([txn({ undoneAt: "2026-01-16T00:00:00.000Z", canUndo: false })]),
    );
    const user = setup({
      rosterTransactions: async () =>
        history([
          txn(),
          txn({ txnId: "old", canUndo: false, undoBlockedReason: "Undo the later change first." }),
        ]),
      undoRosterException: undo,
    });
    expect(await screen.findByTestId("txn-old")).toHaveTextContent("Undo the later change first.");
    await user.click(screen.getByRole("button", { name: /^Undo Dalton/ }));
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Undo change" }));
    expect(dialog.getByText("Enter a reason for the undo.")).toBeInTheDocument();
    expect(undo).not.toHaveBeenCalled();
    await user.type(dialog.getByLabelText(/Reason/), "Wrong player");
    await user.click(dialog.getByRole("button", { name: "Undo change" }));
    expect(undo).toHaveBeenCalledWith("s2026", "x", "Wrong player");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("Undone")).toBeInTheDocument();
  });

  it("waits for a complete draft and is commissioner only", async () => {
    setup({ rosterTransactions: async () => history([], false) });
    expect(await screen.findByText(/once the draft is complete/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Team")).not.toBeInTheDocument();
  });

  it("refuses a manager", async () => {
    setup({}, "manager");
    expect(await screen.findByRole("alert")).toHaveTextContent("Only the commissioner");
  });
});

describe("Team page holders after a roster exception", () => {
  const kincaid = { ...saubert, playerId: "dk", name: "Dalton Kincaid", fromRound: 2 };
  const open = (data: TeamPageResponse) =>
    renderRoute("/teams/t1", {
      api: {
        me: async () => meMember("manager"),
        season: async () => seasonData(),
        realtimeTicket: async () => ({ ticket: "t", wsUrl: "ws://x.test" }),
        teamPage: async () => data,
      },
    });

  it("names who earned the earlier rounds", async () => {
    open(team(["final", "live", "upcoming", "upcoming"], [saubert, kincaid]));
    const row = within(await screen.findByTestId("slot-TE"));
    expect(row.getByRole("link", { name: "Eric Saubert" })).toHaveAttribute("href", "/players/es");
    expect(row.getByText("WC:", { exact: false })).toHaveTextContent("WC: Eric Saubert");
  });

  it("shows a change still to come as upcoming", async () => {
    const later = { ...kincaid, fromRound: 3 };
    open(team(["final", "live", "upcoming", "upcoming"], [saubert, later], saubert));
    const row = within(await screen.findByTestId("slot-TE"));
    expect(row.getByText("From CONF:", { exact: false })).toHaveTextContent(
      "From CONF: Dalton Kincaid",
    );
  });
});

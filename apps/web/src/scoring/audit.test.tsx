import { fireEvent, screen, within } from "@testing-library/react";
import type { AuditEvent, AuditResponse } from "@dnp/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meMember, renderRoute, seasonData } from "../test/utils";
import { installMockWebSocket } from "../test/ws";
import { auditCategory, describeAudit } from "./auditText";

const ev = (
  id: string,
  action: string,
  details: Record<string, unknown> = {},
  actor = "Commissioner",
): AuditEvent => ({ id, at: `2026-01-1${id}T12:00:00.000Z`, action, actor, details });

const PAGE1: AuditResponse = {
  events: [
    ev("5", "round.finalize", { round: 1 }),
    ev("4", "override.set", {
      playerName: "Harrison Mevis",
      statKey: "xp_missed",
      from: 1,
      to: 0,
      reason: "Scorer fix",
    }),
    ev("3", "draft.undo_pick", { overallPick: 23 }),
    ev("2", "ruleset.lock", { version: 1 }),
    ev("1", "mystery.action", {}, "System"),
  ],
  nextCursor: "cur1",
};
const PAGE2: AuditResponse = {
  events: [ev("0", "manager_claimed", { teamName: "Pray Hard" }, "Pray Hard")],
  nextCursor: null,
};

function setup(role: "commissioner" | "manager", audit = vi.fn(async () => PAGE1)) {
  renderRoute("/commissioner/audit", {
    api: {
      me: async () => meMember(role),
      season: async () => seasonData(),
      audit,
    },
  });
  return audit;
}

beforeEach(() => installMockWebSocket());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Audit log page", () => {
  it("lists events newest first as plain sentences with the actor and time", async () => {
    const audit = setup("commissioner");
    const list = within(await screen.findByRole("list", { name: "Audit events" }));
    expect(audit).toHaveBeenCalledWith("s2026");
    const items = list.getAllByTestId("audit-event");
    expect(items.map((li) => li.querySelector("p")?.textContent)).toEqual([
      "Finalized Wild Card",
      "Changed Mevis: Extra points missed 1 → 0 · Scorer fix",
      "Undid pick 23",
      "Locked scoring rules v1",
      "mystery.action", // unknown actions fall back to the action name
    ]);
    expect(items[0]).toHaveTextContent("Commissioner");
    expect(items[4]).toHaveTextContent("System");
    expect(items[0]!.querySelector("time")).toHaveAttribute("datetime", "2026-01-15T12:00:00.000Z");
    expect(screen.getByRole("link", { name: "← Commissioner" })).toHaveAttribute(
      "href",
      "/commissioner",
    );
  });

  it("loads older events with the cursor and hides the button on the last page", async () => {
    const audit = vi.fn(async (_id: string, opts?: { cursor?: string | null }) =>
      opts?.cursor ? PAGE2 : PAGE1,
    );
    setup("commissioner", audit as never);
    await screen.findByRole("list", { name: "Audit events" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Pray Hard joined the league")).toBeInTheDocument();
    expect(audit).toHaveBeenLastCalledWith("s2026", { cursor: "cur1" });
    expect(screen.getAllByTestId("audit-event")).toHaveLength(6);
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("filters by category", async () => {
    setup("commissioner");
    await screen.findByRole("list", { name: "Audit events" });
    fireEvent.click(screen.getByRole("button", { name: "Stats" }));
    expect(screen.getAllByTestId("audit-event")).toHaveLength(1);
    expect(screen.getByText(/^Changed Mevis/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Scoring" }));
    expect(screen.getAllByTestId("audit-event")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Draft" }));
    expect(screen.getByText("Undid pick 23")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "League" }));
    expect(screen.getByText("mystery.action")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "League" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getAllByTestId("audit-event")).toHaveLength(5);
  });

  it("shows an empty state and an error with a retry", async () => {
    const audit = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ events: [], nextCursor: null });
    setup("commissioner", audit);
    expect(await screen.findByRole("alert")).toHaveTextContent("boom");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Nothing has been recorded yet.")).toBeInTheDocument();
  });

  it("keeps the loaded events and shows an error when loading more fails", async () => {
    const audit = vi.fn(async (_id: string, opts?: { cursor?: string | null }) => {
      if (opts?.cursor) throw new Error("later");
      return PAGE1;
    });
    setup("commissioner", audit as never);
    await screen.findByRole("list", { name: "Audit events" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("later");
    expect(screen.getAllByTestId("audit-event")).toHaveLength(5);
  });

  it("is not available to a manager, who never calls the API", async () => {
    const audit = setup("manager");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Only the commissioner can see this page.",
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it("is linked from the commissioner console next to Stat overrides", async () => {
    renderRoute("/commissioner", {
      api: {
        me: async () => meMember("commissioner"),
        season: async () => seasonData(),
        listManagers: async () => [],
      },
    });
    expect(await screen.findByRole("link", { name: "Audit log" })).toHaveAttribute(
      "href",
      "/commissioner/audit",
    );
    expect(screen.getByRole("link", { name: "Stat overrides" })).toBeInTheDocument();
  });
});

describe("describeAudit", () => {
  const d = (action: string, details: Record<string, unknown> = {}) =>
    describeAudit({ action, details });

  it("writes a sentence for every known action", () => {
    expect(d("league.bootstrap")).toBe("Created the league");
    expect(d("manager_added", { teamName: "Pray Hard" })).toBe("Added a manager: Pray Hard");
    expect(d("manager_resent", { teamName: "Pray Hard" })).toBe(
      "Resent the invitation for Pray Hard",
    );
    expect(d("manager_updated", { teamName: "Pray Hard" })).toBe(
      "Updated the manager of Pray Hard",
    );
    expect(d("manager_removed")).toBe("Removed a manager before they joined");
    expect(d("manager_claimed", { teamName: "Pray Hard" })).toBe("Pray Hard joined the league");
    expect(d("team_renamed", { teamName: "New Name" })).toBe("Renamed a team to New Name");
    expect(d("pool.import")).toBe("Imported the player pool");
    expect(d("pool.add_player", { playerName: "Pat Kicker" })).toBe("Added Pat Kicker to the pool");
    expect(d("pool.set_in_pool", { playerName: "Pat Kicker", inPool: false })).toBe(
      "Removed Pat Kicker from the pool",
    );
    expect(d("pool.set_in_pool", { playerName: "Pat Kicker", inPool: true })).toBe(
      "Added Pat Kicker to the pool",
    );
    expect(d("ruleset.create", { version: 2 })).toBe("Created scoring rules v2");
    expect(d("ruleset.update", { version: 2 })).toBe("Edited scoring rules v2");
    expect(d("ruleset.activate", { version: 2 })).toBe("Made scoring rules v2 active");
    expect(d("draft.set_order")).toBe("Set the draft order");
    expect(d("draft.start")).toBe("Started the draft");
    expect(d("draft.pause")).toBe("Paused the draft");
    expect(d("draft.resume")).toBe("Resumed the draft");
    expect(d("draft.clock_start", { overallPick: 4 })).toBe("Started the pick clock for pick 4");
    expect(d("draft.clock_clear")).toBe("Cleared the pick clock");
    expect(
      d("draft.pick", { overallPick: 4, teamName: "Pray Hard", playerName: "Rex Rusher" }),
    ).toBe("Pick 4: Pray Hard took Rex Rusher");
    expect(
      d("draft.pick", {
        overallPick: 5,
        madeBy: "autopick",
        teamName: "Pray Hard",
        playerName: "Rex Rusher",
      }),
    ).toBe("Auto-pick 5: Pray Hard took Rex Rusher");
    expect(d("draft.reset", { picksCleared: 12 })).toBe("Reset the draft (12 picks cleared)");
    expect(d("draft.auto_draft", { teamName: "Pray Hard", enabled: true })).toBe(
      "Turned auto-draft on for Pray Hard",
    );
    expect(d("draft.auto_draft", { teamName: "Pray Hard", enabled: false })).toBe(
      "Turned auto-draft off for Pray Hard",
    );
    expect(d("ingest.enable")).toBe("Turned live stats on");
    expect(d("ingest.disable")).toBe("Turned live stats off");
    expect(d("ingest.run")).toBe("Refreshed stats from ESPN");
    expect(
      d("override.clear", { playerName: "Harrison Mevis", statKey: "xp_missed", from: 1 }),
    ).toBe("Cleared the change to Mevis: Extra points missed (was 1)");
    expect(d("round.unfreeze", { round: 2, reason: "Late fix" })).toBe(
      "Unfroze Divisional · Late fix",
    );
  });

  it("copes with missing details and never prints a raw stat key", () => {
    expect(d("override.set")).toBe("Changed a player: a stat ? → ?");
    expect(d("round.finalize", { round: 9 })).toBe("Finalized a round");
    expect(d("draft.undo_pick")).toBe("Undid pick ?");
    expect(d("override.set", { statKey: "xp_missed", from: 1, to: 0 })).not.toContain("xp_missed");
  });

  it("groups actions into the filter categories", () => {
    expect(auditCategory("draft.pick")).toBe("Draft");
    expect(auditCategory("pool.import")).toBe("Draft");
    expect(auditCategory("ruleset.lock")).toBe("Scoring");
    expect(auditCategory("round.finalize")).toBe("Scoring");
    expect(auditCategory("override.set")).toBe("Stats");
    expect(auditCategory("ingest.run")).toBe("Stats");
    expect(auditCategory("manager_added")).toBe("League");
    expect(auditCategory("whatever")).toBe("League");
  });
});

describe("Roster exception audit sentences", () => {
  const details = {
    teamName: "Team Foxtrot",
    slot: "TE",
    playerOutName: "Eric Saubert",
    playerInName: "Dalton Kincaid",
    effectiveRound: 2,
    reason: "Knee",
  };
  it("reads plainly and sits under League", () => {
    expect(describeAudit({ action: "roster.exception", details })).toBe(
      "Team Foxtrot, TE: Eric Saubert replaced by Dalton Kincaid from Divisional · Knee",
    );
    expect(describeAudit({ action: "roster.exception_undo", details })).toBe(
      "Undid a roster exception for Team Foxtrot, TE: Eric Saubert back in place of Dalton Kincaid from Divisional · Knee",
    );
    expect(auditCategory("roster.exception")).toBe("League");
    expect(auditCategory("roster.exception_undo")).toBe("League");
  });
});

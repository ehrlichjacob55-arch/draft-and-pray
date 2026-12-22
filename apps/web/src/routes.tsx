import type { RouteObject } from "react-router";
import { Layout } from "./components/Layout";
import { RequireAuth } from "./components/RequireAuth";
import { DraftRoom } from "./draft/DraftRoom";
import { Commissioner } from "./pages/Commissioner";
import { LeagueHome } from "./pages/LeagueHome";
import { Placeholder } from "./pages/Placeholder";
import { AuditPage } from "./scoring/AuditPage";
import { PlayerPage } from "./scoring/PlayerPage";
import { MyTeamPage, TeamPage } from "./scoring/TeamPage";
import { OverridesPage } from "./scoring/OverridesPage";
import { RosterPage } from "./scoring/RosterPage";
import { RulesPage } from "./scoring/RulesView";
import { StandingsPage } from "./scoring/StandingsPage";
import { SignIn } from "./pages/SignIn";
import { Welcome } from "./pages/Welcome";

export const routes: RouteObject[] = [
  {
    path: "/",
    element: <Layout />,
    children: [
      { path: "signin", element: <SignIn /> },
      { path: "welcome", element: <Welcome /> },
      {
        element: <RequireAuth />,
        children: [
          { index: true, element: <LeagueHome /> },
          {
            path: "draft",
            element: <DraftRoom />,
          },
          {
            path: "standings",
            element: <StandingsPage />,
          },
          {
            path: "my-team",
            element: <MyTeamPage />,
          },
          { path: "teams/:teamId", element: <TeamPage /> },
          { path: "players/:playerId", element: <PlayerPage /> },
          {
            path: "rules",
            element: <RulesPage />,
          },
          { path: "commissioner", element: <Commissioner /> },
          { path: "commissioner/overrides", element: <OverridesPage /> },
          { path: "commissioner/roster", element: <RosterPage /> },
          { path: "commissioner/audit", element: <AuditPage /> },
        ],
      },
      { path: "*", element: <Placeholder title="Not found" note="That page does not exist." /> },
    ],
  },
];

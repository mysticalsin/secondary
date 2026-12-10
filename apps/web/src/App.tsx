import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import { Shell } from "./components/Shell";
import { Empty, Skeleton } from "./components/ui";
import { Home } from "./views/home/Home";

// Code-split every secondary route so Adaptive Home loads instantaneously.
const AgentPage = lazy(() => import("./agent/AgentPage"));
const SharedView = lazy(() => import("./agent/SharedView"));
const McpHub = lazy(() => import("./views/mcp/McpHub").then((m) => ({ default: m.McpHub })));
const BeaconHub = lazy(() =>
  import("./views/beacon/BeaconHub").then((m) => ({ default: m.BeaconHub })),
);
const SkillsHub = lazy(() =>
  import("./views/skills/SkillsHub").then((m) => ({ default: m.SkillsHub })),
);
const ExcomRoom = lazy(() =>
  import("./views/excom/ExcomRoom").then((m) => ({ default: m.ExcomRoom })),
);
const GraphExplorer = lazy(() =>
  import("./views/graph/GraphExplorer").then((m) => ({ default: m.GraphExplorer })),
);
const ChangesPage = lazy(() =>
  import("./views/changes/ChangesPage").then((m) => ({ default: m.ChangesPage })),
);
const Waiting = lazy(() => import("./views/waiting/Waiting").then((m) => ({ default: m.Waiting })));
const ProposalPage = lazy(() =>
  import("./views/waiting/Proposal").then((m) => ({ default: m.ProposalPage })),
);
const SearchPage = lazy(() =>
  import("./views/search/Search").then((m) => ({ default: m.SearchPage })),
);
const Settings = lazy(() =>
  import("./views/settings/Settings").then((m) => ({ default: m.Settings })),
);
const SourceView = lazy(() =>
  import("./views/SourceView").then((m) => ({ default: m.SourceView })),
);
const Directory = lazy(() =>
  import("./views/brains/Directory").then((m) => ({ default: m.Directory })),
);
const BrainPage = lazy(() =>
  import("./views/brains/BrainPage").then((m) => ({ default: m.BrainPage })),
);
const PageView = lazy(() =>
  import("./views/brains/PageView").then((m) => ({ default: m.PageView })),
);
const VersionsPage = lazy(() =>
  import("./views/brains/Versions").then((m) => ({ default: m.VersionsPage })),
);
const AccessPage = lazy(() =>
  import("./views/brains/Access").then((m) => ({ default: m.AccessPage })),
);
const FieldsPage = lazy(() =>
  import("./views/brains/Fields").then((m) => ({ default: m.FieldsPage })),
);
const ImportPage = lazy(() =>
  import("./views/brains/Import").then((m) => ({ default: m.ImportPage })),
);
const JournalPage = lazy(() =>
  import("./views/brains/Journal").then((m) => ({ default: m.JournalPage })),
);
const CoachPage = lazy(() =>
  import("./views/brains/Coach").then((m) => ({ default: m.CoachPage })),
);
const ActivityPage = lazy(() =>
  import("./views/brains/Extras").then((m) => ({ default: m.ActivityPage })),
);
const TrashPage = lazy(() =>
  import("./views/brains/Extras").then((m) => ({ default: m.TrashPage })),
);

const PageFallback = () => (
  <div className="page v4page">
    <Skeleton n={3} />
  </div>
);

export function App() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Home />} />
          <Route path="excom" element={<ExcomRoom />} />
          <Route path="graph" element={<GraphExplorer />} />
          <Route path="changes" element={<ChangesPage />} />
          <Route path="skills" element={<SkillsHub />} />
          <Route path="beacon" element={<BeaconHub />} />
          <Route path="connectors" element={<McpHub />} />
          <Route path="waiting" element={<Waiting />} />
          <Route path="waiting/:id" element={<ProposalPage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="brains" element={<Directory />} />
          <Route path="brains/:id" element={<BrainPage />} />
          <Route path="brains/:id/pages/:pid" element={<PageView />} />
          <Route path="brains/:id/pages/:pid/versions" element={<VersionsPage />} />
          <Route path="brains/:id/access" element={<AccessPage />} />
          <Route path="brains/:id/fields" element={<FieldsPage />} />
          <Route path="brains/:id/import" element={<ImportPage />} />
          <Route path="brains/:id/journal" element={<JournalPage />} />
          <Route path="brains/:id/coach" element={<CoachPage />} />
          <Route path="brains/:id/activity" element={<ActivityPage />} />
          <Route path="brains/:id/trash" element={<TrashPage />} />
          <Route path="agent" element={<AgentPage />} />
          <Route path="agent/shared/:shareId" element={<SharedView />} />
          <Route path="settings/*" element={<Settings />} />
          <Route path="sources/:id" element={<SourceView />} />
          <Route
            path="*"
            element={
              <div className="page v4page">
                <Empty title="Page not found">Use the sidebar to go back.</Empty>
              </div>
            }
          />
        </Route>
      </Routes>
    </Suspense>
  );
}

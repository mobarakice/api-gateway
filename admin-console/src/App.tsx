import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { ChunkBoundary, Loading } from './components/ui';
import { AuditPage } from './pages/AuditPage';
import { ChangeSetPage, ChangeSetsPage } from './pages/ChangeSets';
import { DashboardPage } from './pages/DashboardPage';
import { HistoryEntryPage, HistoryPage } from './pages/History';
import { NotFound } from './pages/NotFound';
import { ObjectPage } from './pages/ObjectPage';
import { ObjectsPage } from './pages/ObjectsPage';
import { PluginsPage } from './pages/PluginsPage';
import { SettingsPage } from './pages/SettingsPage';

// The docs text is large and rarely needed, so it loads on first visit.
const DocsPage = lazy(async () => ({ default: (await import('./pages/DocsPage')).DocsPage }));

const docs = (
  <ChunkBoundary what="docs">
    <Suspense fallback={<Loading what="docs" />}><DocsPage /></Suspense>
  </ChunkBoundary>
);

export function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/docs" element={docs} />
        <Route path="/docs/:topic" element={docs} />
        <Route path="/objects/:slug" element={<ObjectsPage />} />
        <Route path="/objects/:slug/new" element={<ObjectPage />} />
        <Route path="/objects/:slug/:id" element={<ObjectPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/plugins" element={<PluginsPage />} />
        <Route path="/changesets" element={<ChangeSetsPage />} />
        <Route path="/changesets/:id" element={<ChangeSetPage />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/history/:seq" element={<HistoryEntryPage />} />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Layout>
  );
}

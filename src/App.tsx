import { Suspense, lazy } from 'react';
import { SectionBoundary } from './components/SectionBoundary';

export type { ShellRoute, Sport } from './lib/navigation';
export type { FootballSection } from './features/football/FootballView';

const MiniWindow = lazy(() =>
  import('./features/football/MiniWindow').then((m) => ({ default: m.MiniWindow })),
);
const MainApp = lazy(() => import('./app/MainApp').then((m) => ({ default: m.MainApp })));

/** Route wrapper: #mini renders the compact live window instead of the main UI. */
export default function App() {
  const isMini = typeof window !== 'undefined' && window.location.hash === '#mini';
  if (isMini) {
    return (
      <Suspense fallback={null}>
        <MiniWindow />
      </Suspense>
    );
  }
  return (
    <SectionBoundary resetKey="application" name="SportsDesk">
      <Suspense fallback={null}>
        <MainApp />
      </Suspense>
    </SectionBoundary>
  );
}

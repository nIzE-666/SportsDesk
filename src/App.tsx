import { Suspense, lazy } from 'react';
import { SectionBoundary } from './components/SectionBoundary';

export type { ShellRoute, Sport } from './lib/navigation';
export type { FootballSection } from './features/football/FootballView';

const OPEN_ONBOARDING_EVENT = 'sportsdesk-open-onboarding';

let pendingOnboarding = false;
let mainAppMounted = 0;

if (typeof window !== 'undefined') {
  window.addEventListener(OPEN_ONBOARDING_EVENT, () => {
    if (mainAppMounted === 0 && window.location.hash !== '#mini') pendingOnboarding = true;
  });
}

function attachMainApp(): () => void {
  mainAppMounted += 1;
  if (pendingOnboarding) {
    pendingOnboarding = false;
    window.dispatchEvent(new Event(OPEN_ONBOARDING_EVENT));
  }
  return () => {
    mainAppMounted = Math.max(0, mainAppMounted - 1);
  };
}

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
        <MainApp onReady={attachMainApp} />
      </Suspense>
    </SectionBoundary>
  );
}

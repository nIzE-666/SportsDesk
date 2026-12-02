import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { SectionBoundary, retryableLazy } from '../components/SectionBoundary';
import { SportsNotifications } from '../features/football/SportsNotifications';
import { FinishCelebration } from '../features/atmosphere/FinishCelebration';
import { GoalCelebration } from '../features/atmosphere/GoalCelebration';
import { TeamRadioSignal } from '../features/atmosphere/TeamRadioSignal';
import { getString, setString } from '../features/football/storage';
import { onboardingBootDecision, OPEN_ONBOARDING_EVENT } from '../features/onboarding/onboarding';
import { UpdateProvider } from '../features/settings/Updates';
import {
  competitionKind,
  defaultFootballTab,
  isCompetitionId,
  isLeagueId,
  isLeagueTab,
  isMyTab,
  isValidSettingsCategory,
  MATCHES_FILTER_VIEW_KEY,
} from '../lib/navigation';
import { isCompetitionVisible, isModuleOn } from '../lib/modules';
import { isTauriRuntime, rpc } from '../lib/bridge';
import { useShellNavigation } from '../lib/useShellNavigation';
import { viewState } from '../lib/viewState';
import type { SearchTarget } from '../lib/searchIndex';
import { WatchActionContext } from '../lib/watchIntent';
import { startOfflineRunner } from '../features/offline/offlineQueue';
import { AppShell } from './AppShell';
import { lastAnalysisMode } from './shellModel';
import type { FrameProps } from './frame';

const WHATS_NEW_SEEN_KEY = 'sportsdesk.whatsnew.seen';

const WhatsNewDialog = retryableLazy(() => import('../components/WhatsNewDialog'));
const FirstRunWizard = retryableLazy(() =>
  import('../features/onboarding/FirstRunWizard').then((m) => ({
    default: m.FirstRunWizard,
  })),
);

function ReplayWizardOpen({ pendingRef }: { pendingRef: { current: boolean } }) {
  useEffect(() => {
    if (!pendingRef.current) return;
    pendingRef.current = false;
    window.dispatchEvent(new Event(OPEN_ONBOARDING_EVENT));
  }, [pendingRef]);
  return null;
}

export function MainApp({ onReady }: { onReady?: () => (() => void) | void } = {}) {
  useEffect(startOfflineRunner, []);
  const navigation = useShellNavigation();
  const { cupId, route, leagueId, navigate, back, canBack } = navigation;
  const [scheme, setScheme] = useState<'dark' | 'light'>(() =>
    getString('sportsdesk.scheme') === 'light' ? 'light' : 'dark',
  );
  const [density, setDensity] = useState<'default' | 'compact'>(() =>
    getString('sportsdesk.density') === 'compact' ? 'compact' : 'default',
  );
  const [whatsNewNeeded, setWhatsNewNeeded] = useState(false);
  const [wizardMounted, setWizardMounted] = useState(
    () => isTauriRuntime() && onboardingBootDecision().show,
  );
  const wizardMountedRef = useRef(wizardMounted);
  wizardMountedRef.current = wizardMounted;
  const pendingManualWizard = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    const onOpenWizard = () => {
      if (wizardMountedRef.current) return;
      pendingManualWizard.current = true;
      setWizardMounted(true);
    };
    window.addEventListener(OPEN_ONBOARDING_EVENT, onOpenWizard);
    const detach = onReadyRef.current?.();
    return () => {
      detach?.();
      window.removeEventListener(OPEN_ONBOARDING_EVENT, onOpenWizard);
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    void (async () => {
      try {
        const mod = await import('@tauri-apps/api/app');
        const version = await mod.getVersion();
        if (!active) return;
        if (getString(WHATS_NEW_SEEN_KEY) === version) return;
        if (onboardingBootDecision().show) {
          setString(WHATS_NEW_SEEN_KEY, version);
          return;
        }
        setWhatsNewNeeded(true);
      } catch {
        /* версия недоступна — не показываем */
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => setString('sportsdesk.scheme', scheme), [scheme]);
  useEffect(() => {
    document.documentElement.dataset.scheme = scheme;
    document.documentElement.style.colorScheme = scheme;
    document.documentElement.style.backgroundColor = scheme === 'light' ? '#f3f6fb' : '#181818';
    if (isTauriRuntime()) void rpc('apply_window_appearance', { scheme }).catch(() => {});
  }, [scheme]);
  useEffect(() => setString('sportsdesk.density', density), [density]);
  // Appearance (theme/density) changes from the settings without a reload.
  useEffect(() => {
    const onAppearance = () => {
      setScheme(getString('sportsdesk.scheme') === 'light' ? 'light' : 'dark');
      setDensity(getString('sportsdesk.density') === 'compact' ? 'compact' : 'default');
    };
    window.addEventListener('sportsdesk-appearance-changed', onAppearance);
    return () => window.removeEventListener('sportsdesk-appearance-changed', onAppearance);
  }, []);
  const setLeagueId = (id: string) => {
    const next = isLeagueId(id) ? id : leagueId;
    if (route.kind === 'football' || route.kind === 'football-match')
      navigate({ ...route, competitionId: next }, { leagueId: next });
    else navigate(route, { leagueId: next });
  };
  const openFootballMatch = useCallback(
    (matchId: string, eventLeague?: string) => {
      const eventKind = competitionKind(eventLeague);
      const contextId = eventKind ? eventLeague! : leagueId;
      // An external link to a hidden competition lands on «Сегодня», not on
      // another league the user did not ask for.
      if (!isCompetitionVisible(contextId)) {
        navigate({ kind: 'today', mode: 'today' });
        return;
      }
      navigate(
        { kind: 'football-match', matchId, competitionId: contextId },
        eventKind === 'league'
          ? { leagueId: contextId }
          : eventKind === 'cup'
            ? { cupId: contextId }
            : {},
      );
    },
    [leagueId, navigate],
  );
  const openWeekend = useCallback(
    (season: string | number, round: string | number) => {
      viewState.write('f1.year', Number(season));
      viewState.write(`f1.${season}.calendar.filter`, 'all');
      viewState.write(`f1.${season}.calendar.round`, Number(round));
      navigate({ kind: 'f1', tab: 'calendar' });
    },
    [navigate],
  );
  const searchTarget = (target: SearchTarget) => {
    switch (target.kind) {
      case 'team': {
        const teamLeague = isLeagueId(target.leagueId) ? target.leagueId : leagueId;
        navigate(
          { kind: 'football', competitionId: teamLeague, tab: 'team', teamId: target.id },
          { leagueId: teamLeague },
        );
        break;
      }
      case 'match':
        openFootballMatch(target.id, target.leagueId);
        break;
      case 'player':
        viewState.write('players.requested', target.player);
        viewState.write('players.selected', target.player.id);
        navigate({ kind: 'football', competitionId: leagueId, tab: 'players' });
        break;
      case 'driver':
        viewState.write('f1.year', target.year);
        viewState.write(`f1.${target.year}.compare.a`, target.id);
        navigate({ kind: 'f1', tab: 'compare' });
        break;
      case 'channel':
        navigate({ kind: 'watch', channelId: target.id });
        break;
      case 'competition':
        if (isCompetitionId(target.id) && isCompetitionVisible(target.id))
          navigate({
            kind: 'football',
            competitionId: target.id,
            tab: defaultFootballTab(target.id),
          });
        else navigate({ kind: 'today', mode: 'today' });
        break;
      case 'settings':
        if (isValidSettingsCategory(target.category))
          navigate({ kind: 'settings', category: target.category });
        break;
      case 'section':
        if (target.id === 'home') {
          if (isModuleOn('home')) navigate({ kind: 'home' });
          else navigate({ kind: 'today', mode: 'today' });
        } else if (target.id === 'football.live') {
          viewState.write(MATCHES_FILTER_VIEW_KEY, 'live');
          navigate({ kind: 'football', competitionId: leagueId, tab: 'matches' });
        } else if (target.id.startsWith('football.')) {
          const tab = target.id.slice('football.'.length);
          if (isLeagueTab(tab)) navigate({ kind: 'football', competitionId: leagueId, tab });
        } else if (target.id === 'football')
          navigate({
            kind: 'football',
            competitionId: leagueId,
            tab: defaultFootballTab(leagueId),
          });
        else if (target.id === 'f1') navigate({ kind: 'f1', tab: 'overview' });
        else if (target.id === 'f1.calendar') navigate({ kind: 'f1', tab: 'calendar' });
        else if (target.id === 'f1.standings') navigate({ kind: 'f1', tab: 'standings' });
        else if (target.id === 'f1.analysis') navigate({ kind: 'f1', tab: lastAnalysisMode() });
        else if (target.id === 'today' || target.id === 'today.week')
          navigate({ kind: 'today', mode: target.id === 'today' ? 'today' : 'week' });
        else if (target.id === 'today.plan') navigate({ kind: 'today', mode: 'plan' });
        else if (target.id === 'watch') navigate({ kind: 'watch' });
        else if (target.id === 'my') navigate({ kind: 'my', tab: 'favorites' });
        else if (target.id.startsWith('my.')) {
          const tab = target.id.slice('my.'.length);
          if (isMyTab(tab)) navigate({ kind: 'my', tab });
        } else if (target.id === 'events') navigate({ kind: 'events' });
        else if (target.id === 'offline') navigate({ kind: 'settings', category: 'data' });
        else if (target.id === 'settings') navigate({ kind: 'settings' });
    }
  };
  useEffect(() => {
    let active = true,
      stop: (() => void) | undefined;
    void (async () => {
      if (!isTauriRuntime()) return;
      const { listen } = await import('@tauri-apps/api/event');
      const off = await listen<{
        kind: string;
        matchId?: string;
        leagueId?: string;
        season?: string | number;
        round?: string | number;
      }>('sportsdesk://open-event', ({ payload: e }) => {
        if (e.kind === 'match' && e.matchId) openFootballMatch(e.matchId, e.leagueId);
        if (e.kind === 'f1' && e.season !== undefined && e.round !== undefined)
          openWeekend(e.season, e.round);
        // Notification and legacy links without a place open the event list.
        if (e.kind === 'events') navigate({ kind: 'events' });
      });
      if (active) stop = off;
      else off();
    })().catch(() => {});
    return () => {
      active = false;
      stop?.();
    };
  }, [navigate, openFootballMatch, openWeekend]);
  const openMini = async () => {
    try {
      await rpc('open_mini_window');
    } catch {
      /* non-Tauri: ignore */
    }
  };
  const frame: FrameProps = {
    route,
    leagueId,
    cupId,
    scheme,
    density,
    canBack,
    onBack: back,
    navigate,
    changeSection: navigation.changeSection,
    setLeagueId,
    searchTarget,
    openFootballMatch,
    openWeekend,
    openMini,
  };
  const overlays = (
    <>
      <SportsNotifications />
      <GoalCelebration />
      <FinishCelebration />
      <TeamRadioSignal />
      {whatsNewNeeded && (
        <SectionBoundary resetKey="whats-new" name="Что нового" fallback={null}>
          <Suspense fallback={null}>
            <WhatsNewDialog />
          </Suspense>
        </SectionBoundary>
      )}
      {wizardMounted && (
        <SectionBoundary resetKey="first-run-wizard" name="Мастер настройки" fallback={null}>
          <Suspense fallback={null}>
            <FirstRunWizard
              onLeagueChange={setLeagueId}
              onOpenSettings={() => navigate({ kind: 'settings' })}
              onOpenWatch={() => navigate({ kind: 'watch' })}
            />
            <ReplayWizardOpen pendingRef={pendingManualWizard} />
          </Suspense>
        </SectionBoundary>
      )}
    </>
  );
  return (
    <UpdateProvider>
      <WatchActionContext.Provider value={(intent) => navigate({ kind: 'watch', intent })}>
        <AppShell {...frame}>{overlays}</AppShell>
      </WatchActionContext.Provider>
    </UpdateProvider>
  );
}

export default MainApp;

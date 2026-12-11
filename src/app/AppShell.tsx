import { Suspense, useEffect, useRef, useState } from 'react';
import { SectionBoundary, retryableLazy } from '../components/SectionBoundary';
import { LEAGUES } from '../lib/navigationMetadata';
import { competitionKind, type ShellRoute } from '../lib/navigation';
import { useModules } from '../lib/modules';
import type { SportsEvent } from '../features/events/EventCenter';
import { useUnreadEvents } from '../features/events/unreadEvents';
import { useHiddenCompetitionRedirect } from './competitionRouting';
import { NavRail } from './NavRail';
import { PageHeader } from './PageHeader';
import { RouteContent } from './RouteContent';
import { headerTabs } from './shellModel';
import type { FrameProps } from './frame';
import './shell.css';
import './focus.css';

const EventsDrawer = retryableLazy(() =>
  import('./EventsDrawer').then((m) => ({ default: m.EventsDrawer })),
);

const TODAY: ShellRoute = { kind: 'today', mode: 'today' };

/** Permanent rail, thin header and page content. */
export function AppShell(props: FrameProps) {
  const {
    route,
    leagueId,
    cupId,
    scheme,
    density,
    canBack,
    onBack,
    navigate,
    changeSection,
    setLeagueId,
    searchTarget,
    openFootballMatch,
    openWeekend,
    openMini,
    children,
  } = props;
  const modules = useModules();
  const unread = useUnreadEvents();
  const [eventsOpen, setEventsOpen] = useState(false);
  const [headerScrolled, setHeaderScrolled] = useState(false);
  const bellRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const hiddenSection = (route.kind === 'watch' || route.kind === 'home') && !modules[route.kind];
  const normalizedRoute = hiddenSection ? TODAY : route;
  const previousRoute = useRef<ShellRoute>(
    normalizedRoute.kind === 'events' ? TODAY : normalizedRoute,
  );
  useEffect(() => {
    if (normalizedRoute.kind !== 'events') previousRoute.current = normalizedRoute;
  }, [normalizedRoute]);
  useEffect(() => {
    if (hiddenSection) navigate(TODAY);
  }, [hiddenSection, navigate]);
  useEffect(() => setEventsOpen(false), [route]);
  // The events route of search and old links is a drawer over the last page.
  const rememberedPage = route.kind === 'events' ? previousRoute.current : normalizedRoute;
  const pageRoute =
    (rememberedPage.kind === 'home' || rememberedPage.kind === 'watch') &&
    !modules[rememberedPage.kind]
      ? TODAY
      : rememberedPage;
  const drawerOpen = eventsOpen || route.kind === 'events';
  const wasDrawerOpen = useRef(false);
  useEffect(() => {
    if (wasDrawerOpen.current && !drawerOpen) bellRef.current?.focus();
    wasDrawerOpen.current = drawerOpen;
  }, [drawerOpen]);
  const closeEvents = () => {
    setEventsOpen(false);
    if (route.kind === 'events') navigate(pageRoute);
  };
  const openEvent = (event: SportsEvent) => {
    setEventsOpen(false);
    if (event.sport === 'f1' && event.season && event.round) {
      openWeekend(event.season, event.round);
      return;
    }
    if (event.matchId) {
      openFootballMatch(event.matchId, event.leagueId);
      return;
    }
    if (route.kind === 'events') navigate(pageRoute);
  };
  const service =
    pageRoute.kind === 'settings' || pageRoute.kind === 'events' || pageRoute.kind === 'watch';
  const football = pageRoute.kind === 'football' || pageRoute.kind === 'football-match';
  const competition = football ? competitionKind(pageRoute.competitionId) : undefined;
  const leagueTheme = football
    ? (LEAGUES.find((league) => league.id === pageRoute.competitionId)?.theme ?? 'neutral')
    : 'neutral';
  const appSport = service ? 'neutral' : pageRoute.kind === 'f1' ? 'f1' : 'football';
  // The competition accent belongs to «Футбол»; «Сегодня», «Моё» and service pages stay neutral.
  const appTheme = service
    ? 'neutral'
    : pageRoute.kind === 'f1'
      ? 'f1'
      : football
        ? competition === 'ucl' || competition === 'cup'
          ? 'ucl'
          : leagueTheme
        : 'neutral';
  const contentSport = pageRoute.kind === 'f1' ? 'f1' : 'football';
  // The header tab strip controls this panel, so it names and owns the page content.
  const activeTab = headerTabs(pageRoute).find((tab) => tab.active);

  useHiddenCompetitionRedirect(route, navigate);

  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const next = main.scrollTop > 8;
    setHeaderScrolled((prev) => (prev === next ? prev : next));
  }, [pageRoute]);

  return (
    <div
      className="app-root app-root-shell"
      data-sport={appSport}
      data-theme={appTheme}
      data-scheme={scheme}
      data-density={density}
    >
      {children}
      <div className="shell-frame">
        <NavRail
          route={pageRoute}
          eventsOpen={drawerOpen}
          unreadCount={unread}
          eventsButtonRef={bellRef}
          onChangeSection={(section) => {
            setEventsOpen(false);
            changeSection(section);
          }}
          onOpenEvents={() => {
            if (drawerOpen) closeEvents();
            else setEventsOpen(true);
          }}
          onOpenSettings={() => {
            setEventsOpen(false);
            navigate({ kind: 'settings' });
          }}
        />
        <div className="shell-main">
          <PageHeader
            route={pageRoute}
            leagueId={leagueId}
            sport={contentSport}
            canBack={canBack}
            scrolled={headerScrolled}
            onBack={onBack}
            onNavigate={navigate}
            onSearchTarget={searchTarget}
            onOpenMini={openMini}
          />
          <main
            ref={mainRef}
            className="content shell-content"
            tabIndex={-1}
            onScroll={(event) => {
              const next = event.currentTarget.scrollTop > 8;
              setHeaderScrolled((prev) => (prev === next ? prev : next));
            }}
          >
            <div
              className="content-inner"
              id="shell-page-panel"
              role={activeTab ? 'tabpanel' : undefined}
              aria-labelledby={activeTab ? `shell-tab-${activeTab.key}` : undefined}
            >
              <RouteContent
                route={pageRoute}
                sport={contentSport}
                leagueId={leagueId}
                cupId={cupId}
                onNavigate={navigate}
                onLeagueChange={setLeagueId}
                onOpenMatch={openFootballMatch}
                onOpenWeekend={openWeekend}
              />
            </div>
          </main>
          {drawerOpen && (
            <SectionBoundary resetKey="events-drawer" name="События" fallback={null}>
              <Suspense fallback={null}>
                <EventsDrawer
                  open
                  onClose={closeEvents}
                  onOpenEvent={openEvent}
                  returnFocusRef={bellRef}
                />
              </Suspense>
            </SectionBoundary>
          )}
        </div>
      </div>
    </div>
  );
}

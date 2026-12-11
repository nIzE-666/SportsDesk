import { classifyMatchStatus, matchStateLabel } from '../../lib/sportsIdentity';
import { ArrowLeft, ArrowLeftRight, Radio, RefreshCw, Target } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SectionBoundary } from '../../components/SectionBoundary';
import { LoadingBlock } from '../../components/StateViews';
import TeamBadge from '../../components/TeamBadge';
import { SourceLine } from '../../components/SourceLine';
import {
  Badge,
  Button,
  Dialog,
  Disclosure,
  EmptyState,
  IconButton,
  Panel,
  PanelHeader,
  Tabs,
} from '../../kit';
import { api, isTauriRuntime, rpc } from '../../lib/bridge';
import { useModules } from '../../lib/modules';
import { migrateMatchTab, type MatchTab } from '../../lib/navigation';
import { LEAGUES } from '../../lib/navigationMetadata';
import { useViewState } from '../../lib/useViewState';
import { useNow } from '../../lib/useNow';
import { retainResource } from '../../lib/resourceHealth';
import { WatchEventButton } from '../../lib/watchIntent';
import { CUP_COMPETITIONS } from '../ucl/cupMetadata';
import { MatchPlayersComparison } from './MatchPlayers';
import './matchStats.css';
import './matchDetail.css';
import { MatchStatsTab } from './MatchStatsTab';
import { MatchLineups } from './MatchLineups';
import { MatchAnalysis } from './MatchAnalysis';
import { TacticsBoard } from '../tactics/TacticsBoard';
import { DiaryMarkButton } from '../diary/DiaryMarkButton';
import { footballDiaryEvent } from '../diary/diaryModel';
import { HiddenScore, SpoilerGate } from '../spoilers/SpoilerGate';
import { SpoilerToggle } from '../spoilers/SpoilerToggle';
import { useResultHidden } from '../spoilers/spoilerStore';
import { PredictionPanel, toObservedMatch } from '../games/PredictionPanel';
import { PREDICTION_LEAGUES, observeMatchResult, usePredictions } from '../games/predictions';
import '../spoilers/spoilers.css';
import { formatHumanDateTime } from '../../lib/humanDate';
import { minuteLabel } from './liveFeed';
import {
  fetchLiveMatchSnapshot,
  isMatchPotentiallyLive,
  resolveLiveMatchRef,
  type LiveMatchCommentaryItem,
  type LiveMatchSnapshot,
  type ResolvedLiveMatchRef,
} from './liveMatchDetail';
import { formatUpdatedAt, useUserTimezone } from './storage';
import type {
  EventsPayload,
  LineupsPayload,
  MatchDetail,
  MatchEvent,
  MatchSummary,
  PlayerMatchEntry,
  StatGroup,
  StatsPayload,
} from './types';
export { FavoritePlayersPanel } from './MatchPlayers';

interface Loaded {
  detail: MatchDetail | null;
  players: PlayerMatchEntry[];
  lineups: LineupsPayload | null;
  stats: StatsPayload | null;
  events: EventsPayload | null;
}

type OptionalKey = 'players' | 'lineups' | 'stats' | 'events';

const EMPTY: Loaded = { detail: null, players: [], lineups: null, stats: null, events: null };
const matchStatusLabel = matchStateLabel;

let watchIpcQueue: Promise<void> = Promise.resolve();

function enqueueWatchIpc(task: () => Promise<void>): Promise<void> {
  const next = watchIpcQueue.then(task, task);
  watchIpcQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return watchIpcQueue;
}

/**
 * Cell keys that are additive counting stats. Only these are mathematically
 * meaningful when normalised per 90 minutes. Ratios/scores/minutes must be
 * shown raw because dividing them by minutes inverts their semantics.
 */
function isPlayerEntry(value: unknown): value is PlayerMatchEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const player = v.player as Record<string, unknown> | undefined;
  return Boolean(
    player &&
    typeof player.id === 'string' &&
    typeof player.name === 'string' &&
    Array.isArray(v.stats),
  );
}

function normalizePlayersPayload(payload: any): PlayerMatchEntry[] {
  if (Array.isArray(payload)) return payload.filter(isPlayerEntry);
  if (payload && Array.isArray(payload.players)) return payload.players.filter(isPlayerEntry);
  return [];
}

export function MatchDetailView({
  matchId,
  seasonMatches = [],
  onOpenMatch,
  onBack,
}: {
  matchId: string;
  seasonMatches?: MatchSummary[];
  onOpenMatch?: (id: string) => void;
  /** Local competition screens keep their own way back; the route match uses the header. */
  onBack?: () => void;
}) {
  const modules = useModules();
  const timezone = useUserTimezone();
  const resultHidden = useResultHidden('football', matchId);
  const [storedTab, setStoredTab] = useViewState<unknown>(
    `match.${matchId}.tab`,
    'overview',
    (v) => migrateMatchTab(v) !== undefined,
  );
  const tab: MatchTab = migrateMatchTab(storedTab) ?? 'overview';
  const [boardOpen, setBoardOpen] = useState(() => storedTab === 'tactics' && modules.tactics);
  const [loaded, setLoaded] = useState<Loaded>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [refreshingDetail, setRefreshingDetail] = useState(false);
  const [optionalErrors, setOptionalErrors] = useState<Partial<Record<OptionalKey, string>>>({});
  const [optionalLoading, setOptionalLoading] = useState<Partial<Record<OptionalKey, boolean>>>({});
  const [sources, setSources] = useState<
    Record<string, { fetchedAt: string | null; stale: boolean }>
  >({});
  const [analysisSource, setAnalysisSource] = useState<{
    fetchedAt: string | null;
    stale: boolean;
  } | null>(null);
  const updateAnalysisSource = useCallback(
    (status: { fetchedAt: string | null; stale: boolean }) => setAnalysisSource(status),
    [],
  );
  const reqRef = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    const release = ['', '/players', '/lineups', '/stats', '/events'].map((suffix) =>
      retainResource('pitch', `matches/${matchId}${suffix}`),
    );
    return () => release.forEach((stop) => stop());
  }, [matchId]);

  useEffect(() => {
    if (!modules.tactics) setBoardOpen(false);
  }, [modules.tactics]);

  const closeBoard = useCallback(() => {
    setBoardOpen(false);
    setStoredTab('lineups');
  }, [setStoredTab]);

  const changeTab = useCallback(
    (id: string) => {
      const next = migrateMatchTab(id);
      if (!next) return;
      setBoardOpen(false);
      setStoredTab(next);
    },
    [setStoredTab],
  );

  const loadOptional = useCallback(
    async (key: OptionalKey, automatic = false, force = false) => {
      const requestId = reqRef.current;
      const map: Record<OptionalKey, string> = {
        players: `matches/${matchId}/players`,
        lineups: `matches/${matchId}/lineups`,
        stats: `matches/${matchId}/stats`,
        events: `matches/${matchId}/events`,
      };
      setOptionalLoading((prev) => ({ ...prev, [key]: true }));
      try {
        const reply = force
          ? await api('pitch', map[key], { automatic, force: true })
          : await api('pitch', map[key], { automatic });
        if (!mounted.current || requestId !== reqRef.current) return;
        setSources((prev) => ({
          ...prev,
          [key]: { fetchedAt: reply.fetchedAt ?? null, stale: reply.stale },
        }));
        const payload = reply.payload?.data ?? reply.payload;
        setLoaded((prev) => {
          if (key === 'players') return { ...prev, players: normalizePlayersPayload(payload) };
          if (key === 'lineups')
            return { ...prev, lineups: (payload ?? null) as LineupsPayload | null };
          if (key === 'stats') return { ...prev, stats: (payload ?? null) as StatsPayload | null };
          return { ...prev, events: (payload ?? null) as EventsPayload | null };
        });
        setOptionalErrors((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      } catch (e) {
        if (!mounted.current || requestId !== reqRef.current) return;
        setSources((prev) =>
          prev[key] ? { ...prev, [key]: { ...prev[key]!, stale: true } } : prev,
        );
        setOptionalErrors((prev) => ({
          ...prev,
          [key]: e instanceof Error ? e.message : 'Нет данных',
        }));
      } finally {
        if (mounted.current && requestId === reqRef.current)
          setOptionalLoading((prev) => ({ ...prev, [key]: false }));
      }
    },
    [matchId],
  );

  const tabRef = useRef<MatchTab>(tab);
  tabRef.current = tab;
  const seasonMatchesRef = useRef<MatchSummary[]>(seasonMatches);
  seasonMatchesRef.current = seasonMatches;

  useEffect(() => {
    const reqId = ++reqRef.current;
    mounted.current = true;
    setLoaded(EMPTY);
    setError(null);
    setLoading(true);
    setRefreshingDetail(false);
    setOptionalErrors({});
    setSources({});
    setAnalysisSource(null);

    const knownSummary = seasonMatchesRef.current.find((m) => m.id === matchId);
    const knownScheduled = knownSummary
      ? classifyMatchStatus(knownSummary.status, knownSummary.status_text) === 'scheduled'
      : false;
    const knownStarted = knownSummary ? !knownScheduled : false;
    const initialTab = tabRef.current;

    const parallelKeys: OptionalKey[] = [];
    if (initialTab === 'lineups') {
      parallelKeys.push('lineups');
      if (knownStarted) parallelKeys.push('players');
    } else if (knownStarted) {
      if (initialTab === 'overview') parallelKeys.push('events');
      else if (initialTab === 'stats') parallelKeys.push('stats');
    }

    setOptionalLoading(
      knownScheduled
        ? { lineups: true }
        : { events: true, lineups: true, players: true, stats: true },
    );

    const startedSet = new Set<OptionalKey>(parallelKeys);
    const parallelTasks = parallelKeys.map((key) => loadOptional(key));

    void (async () => {
      try {
        const detailReply = await api('pitch', `matches/${matchId}`);
        if (reqRef.current !== reqId) return;
        const detail = (detailReply.payload?.data ?? detailReply.payload) as MatchDetail | null;
        if (!detail || !detail.home_team || !detail.away_team) throw new Error('Матч не найден');
        setSources((prev) => ({
          ...prev,
          detail: { fetchedAt: detailReply.fetchedAt ?? null, stale: detailReply.stale },
        }));
        setLoaded((prev) => ({ ...prev, detail }));
        setLoading(false);

        const isScheduled = classifyMatchStatus(detail.status, detail.status_text) === 'scheduled';
        if (isScheduled) {
          // Do not request events, stats, or players for not-yet-started scheduled matches.
          setOptionalLoading((prev) => ({
            ...prev,
            events: false,
            players: false,
            stats: false,
          }));
          if (!startedSet.has('lineups')) {
            await loadOptional('lineups');
          } else {
            await Promise.all(parallelTasks);
          }
          return;
        }

        const activeNow = tabRef.current;
        const firstWaveKeys: OptionalKey[] = [];
        if (activeNow === 'stats' && !startedSet.has('stats')) firstWaveKeys.push('stats');
        if (!startedSet.has('events')) firstWaveKeys.push('events');
        if (!startedSet.has('lineups')) firstWaveKeys.push('lineups');
        for (const key of firstWaveKeys) startedSet.add(key);

        await Promise.all([...parallelTasks, ...firstWaveKeys.map((key) => loadOptional(key))]);
        if (reqRef.current !== reqId) return;

        const secondWaveKeys = (['players', 'stats'] as const).filter(
          (key) => !startedSet.has(key),
        );
        if (secondWaveKeys.length > 0) {
          await Promise.all(secondWaveKeys.map((key) => loadOptional(key)));
        }
      } catch (e) {
        if (reqRef.current !== reqId) return;
        setError(e instanceof Error ? e.message : 'Не удалось загрузить матч');
        setLoading(false);
      }
    })();

    return () => {
      mounted.current = false;
    };
  }, [matchId, loadOptional, retry]);

  // Живой центр матча: пока матч открыт, Rust опрашивает его каждые 60 с и
  // присылает sportsdesk://match-update при изменениях — обновляем экран.
  const [liveTick, setLiveTick] = useState(0);
  const [manualTick, setManualTick] = useState(0);
  const lastLiveTick = useRef(0);
  const lastManualTick = useRef(0);
  const [liveAt, setLiveAt] = useState<string | null>(null);
  const [liveSnap, setLiveSnap] = useState<LiveMatchSnapshot | null>(null);
  const liveRef = useRef<ResolvedLiveMatchRef | null>(null);
  const liveInFlight = useRef(false);
  const detailRef = useRef<MatchDetail | null>(null);
  detailRef.current = loaded.detail;
  const hasPitchLineupsRef = useRef(false);
  hasPitchLineupsRef.current = Boolean(loaded.lineups?.home?.starters?.length);
  const [tauriWatchActive, setTauriWatchActive] = useState(false);

  useEffect(() => {
    setLiveSnap(null);
    liveRef.current = null;
    liveInFlight.current = false;
  }, [matchId]);

  const refreshLiveCenter = useCallback(
    async (automatic: boolean) => {
      const base = detailRef.current;
      if (!base || !isMatchPotentiallyLive(base, Date.now()) || liveInFlight.current) return;
      const requestId = reqRef.current;
      liveInFlight.current = true;
      try {
        let resolved = liveRef.current;
        if (!resolved) {
          resolved = await resolveLiveMatchRef(base, timezone, new Date(), automatic);
          if (!mounted.current || requestId !== reqRef.current) return;
          liveRef.current = resolved;
        }
        if (!resolved) return;
        const snap = await fetchLiveMatchSnapshot(base, resolved, {
          automatic,
          includeStats: true,
          includeLineups: !hasPitchLineupsRef.current,
        });
        if (!mounted.current || requestId !== reqRef.current || !snap) return;
        setLiveSnap(snap);
        if (snap.fetchedAt) setLiveAt(snap.fetchedAt);
      } catch {
        /* keep previous live snapshot when free feed temporarily fails */
      } finally {
        if (requestId === reqRef.current) liveInFlight.current = false;
      }
    },
    [timezone],
  );

  const now = useNow();
  const potentiallyLive = isMatchPotentiallyLive(loaded.detail, now);
  useEffect(() => {
    if (!potentiallyLive) return;
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!isHidden()) {
      void refreshLiveCenter(true);
    }

    // In Tauri mode with active sportsdesk://match-update listener, do not duplicate the 20s JS timer.
    const shouldRunJsInterval = !(isTauriRuntime() && tauriWatchActive);
    let timer: number | null = null;
    const stopTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      if (shouldRunJsInterval && timer === null && !isHidden()) {
        timer = window.setInterval(() => {
          if (!isHidden()) void refreshLiveCenter(true);
        }, 20_000);
      }
    };
    startTimer();

    const onVisibilityChange = () => {
      if (isHidden()) {
        stopTimer();
      } else {
        void refreshLiveCenter(true);
        startTimer();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [potentiallyLive, matchId, refreshLiveCenter, tauriWatchActive]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      setTauriWatchActive(false);
      return;
    }
    let stop: (() => void) | null = null;
    let active = true;
    let minGeneration = 0;

    // Рефреш без сброса state: тихо перезагружаем деталь и события.
    const softRefresh = () => {
      setLiveTick((n) => n + 1);
    };

    void enqueueWatchIpc(async () => {
      try {
        const gen = await rpc<number>('watch_match', { matchId });
        if (!active) return;
        if (typeof gen === 'number' && Number.isFinite(gen) && gen > 0) {
          minGeneration = gen;
        }
        const mod = await import('@tauri-apps/api/event');
        if (!active) return;
        const un = await mod.listen<{
          matchId?: string;
          fetchedAt?: string;
          generation?: number;
        }>('sportsdesk://match-update', (e) => {
          if (!active || e.payload?.matchId !== matchId) return;
          const eventGen = e.payload?.generation;
          if (typeof eventGen === 'number' && Number.isFinite(eventGen)) {
            if (eventGen < minGeneration) return;
            minGeneration = eventGen;
          } else if (minGeneration > 0) {
            return;
          }
          setLiveAt(e.payload.fetchedAt ?? null);
          softRefresh();
        });
        if (!active) {
          un();
          return;
        }
        stop = un;
        setTauriWatchActive(true);
      } catch {
        if (active) setTauriWatchActive(false);
      }
    });

    return () => {
      active = false;
      setTauriWatchActive(false);
      stop?.();
      stop = null;
      void enqueueWatchIpc(async () => {
        await rpc('unwatch_match').catch(() => undefined);
      });
    };
  }, [matchId]);

  // Тихий рефреш: деталь + события, без спиннеров и сброса вкладки.
  useEffect(() => {
    const liveChanged = liveTick !== lastLiveTick.current;
    const manualChanged = manualTick !== lastManualTick.current;
    lastLiveTick.current = liveTick;
    lastManualTick.current = manualTick;
    if (!liveChanged && !manualChanged) return;
    let active = true;
    const requestId = reqRef.current;
    const automatic = !manualChanged;
    const currentTab = tabRef.current;
    const currentlyScheduled = detailRef.current
      ? classifyMatchStatus(detailRef.current.status, detailRef.current.status_text) === 'scheduled'
      : false;

    void refreshLiveCenter(automatic);
    if (!currentlyScheduled) {
      void loadOptional('events', automatic, manualChanged).catch(() => undefined);
      if (!automatic || currentTab === 'stats') {
        void loadOptional('stats', automatic, manualChanged);
      }
    }
    if (!automatic || currentTab === 'lineups') {
      void loadOptional('lineups', automatic, manualChanged);
      if (!currentlyScheduled) {
        void loadOptional('players', automatic, manualChanged);
      }
    }
    setRefreshingDetail(true);
    void (async () => {
      try {
        const reply = manualChanged
          ? await api('pitch', `matches/${matchId}`, { automatic, force: true })
          : await api('pitch', `matches/${matchId}`, { automatic });
        const detail = (reply.payload?.data ?? reply.payload) as MatchDetail | null;
        if (detail && detail.home_team && detail.away_team) {
          if (!active || !mounted.current || requestId !== reqRef.current) return;
          setSources((prev) => ({
            ...prev,
            detail: { fetchedAt: reply.fetchedAt ?? null, stale: reply.stale },
          }));
          setLoaded((prev) => (prev.detail?.id === detail.id ? { ...prev, detail } : prev));
          const nowScheduled =
            classifyMatchStatus(detail.status, detail.status_text) === 'scheduled';
          if (currentlyScheduled && !nowScheduled) {
            void loadOptional('events', automatic, manualChanged).catch(() => undefined);
            void loadOptional('stats', automatic, manualChanged).catch(() => undefined);
            void loadOptional('players', automatic, manualChanged).catch(() => undefined);
          }
        }
      } catch {
        if (active && mounted.current && requestId === reqRef.current) {
          setSources((prev) =>
            prev.detail ? { ...prev, detail: { ...prev.detail, stale: true } } : prev,
          );
        }
      } finally {
        if (active && mounted.current && requestId === reqRef.current) setRefreshingDetail(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [liveTick, manualTick, matchId, loadOptional, refreshLiveCenter]);

  const pitchFinished =
    loaded.detail !== null && classifyMatchStatus(loaded.detail.status) === 'finished';
  const useLiveOverlay = Boolean(liveSnap && loaded.detail && !pitchFinished);
  const detail: MatchDetail | null =
    loaded.detail && useLiveOverlay && liveSnap
      ? {
          ...loaded.detail,
          status: liveSnap.status,
          score_home: liveSnap.scoreHome ?? loaded.detail.score_home,
          score_away: liveSnap.scoreAway ?? loaded.detail.score_away,
        }
      : loaded.detail;
  const effectiveEvents: EventsPayload | null =
    useLiveOverlay &&
    liveSnap?.events &&
    (liveSnap.events.events.length > 0 || !loaded.events?.events.length)
      ? liveSnap.events
      : loaded.events;
  const effectiveStats: StatsPayload | null =
    useLiveOverlay && liveSnap?.stats && !loaded.stats?.periods?.length
      ? liveSnap.stats
      : loaded.stats;
  const effectiveLineups: LineupsPayload | null =
    useLiveOverlay && liveSnap?.lineups && !loaded.lineups?.home?.starters?.length
      ? liveSnap.lineups
      : loaded.lineups;
  const liveCommentary: LiveMatchCommentaryItem[] =
    useLiveOverlay && liveSnap ? liveSnap.commentary : [];
  const tacticsOn = modules.tactics;
  const activeTab: MatchTab = tab;
  const sourceEntries = [
    ...Object.values(sources),
    ...(useLiveOverlay && liveSnap
      ? [{ fetchedAt: liveSnap.fetchedAt, stale: liveSnap.stale }]
      : []),
    ...(activeTab === 'analysis' && analysisSource ? [analysisSource] : []),
  ];
  const sourceIds =
    useLiveOverlay && liveSnap ? (['pitch', liveSnap.source] as const) : (['pitch'] as const);
  const datedSources = sourceEntries
    .map((source) => source.fetchedAt)
    .filter((date): date is string => !!date && Number.isFinite(Date.parse(date)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const oldestSource = datedSources[0] ?? null;

  if (loading) {
    return (
      <div className="match-detail">
        {onBack && (
          <Button onClick={onBack}>
            <ArrowLeft size={14} /> Назад
          </Button>
        )}
        <LoadingBlock label="Загрузка матча и составов…" rows={5} />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="match-detail">
        {onBack && (
          <Button onClick={onBack}>
            <ArrowLeft size={14} /> Назад
          </Button>
        )}
        <EmptyState
          tone="error"
          title="Матч недоступен"
          message={error ?? 'Пустой ответ'}
          action={<Button onClick={() => setRetry((value) => value + 1)}>Повторить</Button>}
        />
      </div>
    );
  }

  const matchState = classifyMatchStatus(detail.status, detail.status_text);
  const isUpcoming = matchState === 'scheduled';
  const scoreMasked = resultHidden && !isUpcoming;
  const liveMinute =
    matchState === 'live'
      ? (minuteLabel(useLiveOverlay ? liveSnap?.minute : null) ?? minuteLabel(detail.status_text))
      : null;
  const tabs: Array<{ id: MatchTab; label: string }> = [
    { id: 'overview', label: 'Обзор' },
    { id: 'lineups', label: 'Составы' },
    { id: 'stats', label: 'Статистика' },
    { id: 'analysis', label: 'Разбор' },
  ];
  const tabLoading =
    !boardOpen &&
    ((activeTab === 'overview' && optionalLoading.events && !loaded.events) ||
      (activeTab === 'lineups' && optionalLoading.lineups && !loaded.lineups) ||
      (activeTab === 'stats' && optionalLoading.stats && !loaded.stats));

  return (
    <div className="match-detail">
      <Panel className="md-header md-hero">
        <div className="md-meta-row">
          {onBack && (
            <Button small variant="quiet" onClick={onBack} icon={<ArrowLeft size={14} />}>
              Назад
            </Button>
          )}
          <MatchMeta detail={detail} timezone={timezone} />
          <IconButton
            small
            aria-label="Обновить данные"
            title="Обновить данные"
            disabled={refreshingDetail || Object.values(optionalLoading).some(Boolean)}
            icon={<RefreshCw size={15} />}
            onClick={() => setManualTick((value) => value + 1)}
          />
        </div>

        <div className="md-scoreboard">
          <div className="md-side home">
            <TeamBadge
              name={detail.home_team.name}
              imageUrl={detail.home_team.image_url}
              size={44}
              side="home"
            />
            <span className="md-team-name" title={detail.home_team.name}>
              {detail.home_team.name}
            </span>
          </div>
          <div className="md-center">
            <strong className="md-score">
              {isUpcoming ? (
                `${detail.score_home ?? '—'} : ${detail.score_away ?? '—'}`
              ) : (
                <HiddenScore kind="football" id={detail.id}>
                  {detail.score_home ?? '—'} : {detail.score_away ?? '—'}
                </HiddenScore>
              )}
            </strong>
            <Badge>{liveMinute ?? matchStatusLabel(detail.status, detail.status_text)}</Badge>
            {matchState === 'live' && (isTauriRuntime() || useLiveOverlay) && (
              <Badge variant="live">
                <Radio size={10} className="watch-spin-slow" /> следим{' '}
                {liveAt ? `· обновлено ${formatUpdatedAt(liveAt, timezone)}` : '· автообновление'}
              </Badge>
            )}
          </div>
          <div className="md-side away">
            <span className="md-team-name" title={detail.away_team.name}>
              {detail.away_team.name}
            </span>
            <TeamBadge
              name={detail.away_team.name}
              imageUrl={detail.away_team.image_url}
              size={44}
              side="away"
            />
          </div>
        </div>

        <div className="md-actions">
          <WatchEventButton
            intent={{
              sport: 'football',
              key: `match:${detail.id}`,
              title: `${detail.home_team.name} — ${detail.away_team.name}`,
            }}
          />
          <DiaryMarkButton
            event={footballDiaryEvent(detail)}
            label="Просмотрено"
            bypassSpoiler={isUpcoming}
          />
          <MatchPredictionModalButton key={detail.id} detail={detail} />
          {!scoreMasked && (
            <SpoilerToggle
              kind="football"
              id={detail.id}
              label={`${detail.home_team.name} — ${detail.away_team.name}`}
              eventTime={detail.time_utc ?? detail.date}
              scheduled={isUpcoming}
              compact
            />
          )}
        </div>
      </Panel>

      <Tabs ariaLabel="Разделы матча" active={activeTab} onChange={changeTab} items={tabs} />

      <SpoilerGate kind="football" id={detail.id} bypass={isUpcoming}>
        <SectionBoundary resetKey={`${matchId}.${activeTab}.${boardOpen}`} name="Вкладка матча">
          {tabLoading ? (
            <LoadingBlock
              label={
                activeTab === 'overview'
                  ? 'Загружаем события матча…'
                  : activeTab === 'lineups'
                    ? 'Загружаем составы и расстановку…'
                    : 'Загружаем статистику матча…'
              }
              rows={3}
            />
          ) : (
            <>
              {activeTab === 'overview' && (
                <Overview
                  detail={detail}
                  events={effectiveEvents}
                  eventsError={effectiveEvents ? undefined : optionalErrors.events}
                  stats={effectiveStats}
                  lineups={effectiveLineups}
                  commentary={liveCommentary}
                  timezone={timezone}
                />
              )}
              {activeTab === 'lineups' && boardOpen && tacticsOn && (
                <div className="md-board">
                  <div className="md-board-back">
                    <Button
                      small
                      variant="quiet"
                      onClick={closeBoard}
                      icon={<ArrowLeft size={14} />}
                    >
                      К составам
                    </Button>
                  </div>
                  <TacticsBoard
                    key={matchId}
                    detail={detail}
                    payload={effectiveLineups}
                    loading={optionalLoading.lineups && !effectiveLineups}
                    error={effectiveLineups ? undefined : optionalErrors.lineups}
                  />
                </div>
              )}
              {activeTab === 'lineups' && !(boardOpen && tacticsOn) && (
                <>
                  <MatchLineups
                    detail={detail}
                    payload={effectiveLineups}
                    entries={loaded.players}
                    events={effectiveEvents?.events}
                    seasonMatches={seasonMatches}
                    error={effectiveLineups ? undefined : optionalErrors.lineups}
                    playersError={optionalErrors.players}
                    playersLoading={optionalLoading.players}
                    onOpenTactics={tacticsOn ? () => setBoardOpen(true) : undefined}
                    onOpenMatch={onOpenMatch}
                  />
                  {loaded.players.length >= 2 && (
                    <Panel className="md-compare-disclosure">
                      <Disclosure label="Сравнить двух игроков матча">
                        <SectionBoundary
                          resetKey={`${matchId}.comparison`}
                          name="Сравнение игроков"
                        >
                          <MatchPlayersComparison detail={detail} entries={loaded.players} />
                        </SectionBoundary>
                      </Disclosure>
                    </Panel>
                  )}
                </>
              )}
              {activeTab === 'stats' && (
                <MatchStatsTab
                  payload={effectiveStats}
                  error={effectiveStats ? undefined : optionalErrors.stats}
                  detail={detail}
                />
              )}
              {activeTab === 'analysis' && (
                <MatchAnalysis
                  key={matchId}
                  detail={detail}
                  liveTick={liveTick}
                  refreshToken={manualTick}
                  onSourceStatus={updateAnalysisSource}
                />
              )}
            </>
          )}
        </SectionBoundary>
      </SpoilerGate>
      <SourceLine
        role="status"
        sources={sourceIds}
        fetchedAt={oldestSource}
        oldest
        stale={sourceEntries.some((source) => source.stale)}
        timezone={timezone}
      />
    </div>
  );
}

function MatchPredictionModalButton({ detail }: { detail: MatchDetail }) {
  const predictionsOn = useModules().predictions;
  const { items } = usePredictions();
  const [open, setOpen] = useState(false);
  const prediction = items.find((item) => item.matchId === detail.id);
  const supported = Boolean(detail.league?.id && PREDICTION_LEAGUES.includes(detail.league.id));

  useEffect(() => {
    if (supported && predictionsOn) observeMatchResult(toObservedMatch(detail));
  }, [supported, predictionsOn, detail]);

  if (!predictionsOn || !supported) return null;
  if (!prediction && classifyMatchStatus(detail.status) === 'finished') return null;

  return (
    <>
      <Button
        small
        variant="quiet"
        type="button"
        icon={<Target size={14} />}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Мой прогноз
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Угадай счёт · мой прогноз"
        className="md-prediction-dialog"
      >
        <PredictionPanel key={detail.id} detail={detail} />
      </Dialog>
    </>
  );
}

function canonicalLeagueName(league?: MatchDetail['league']): string | undefined {
  if (!league) return undefined;
  return (
    LEAGUES.find((item) => item.id === league.id)?.label ??
    CUP_COMPETITIONS.find((item) => item.id === league.id)?.title ??
    league.name
  );
}

/** Одна строка: турнир · тур · дата и время · стадион · арбитр; только известное. */
function MatchMeta({ detail, timezone }: { detail: MatchDetail; timezone: string }) {
  const date = formatHumanDateTime(detail.time_utc ?? detail.date, timezone);
  const parts = [
    canonicalLeagueName(detail.league),
    detail.round_name ? roundLabel(detail.round_name) : null,
    date && date !== '—' ? date : null,
    detail.stadium,
    detail.referee ? `Арбитр: ${detail.referee}` : null,
  ].filter((part): part is string => Boolean(part));
  if (!parts.length) return <span className="md-meta-line" />;
  const line = parts.join(' · ');
  return (
    <span className="md-meta-line" title={line}>
      {line}
    </span>
  );
}

function roundLabel(value: string) {
  return (
    (
      {
        final: 'Финал',
        '1/2': 'Полуфинал',
        '1/4': 'Четвертьфинал',
        '1/8': '1/8 финала',
        '1/16': 'Стыковые матчи',
      } as Record<string, string>
    )[value.toLowerCase()] ?? `Тур ${value}`
  );
}

function formatEventMinute(ev: MatchEvent): string {
  if (ev.minute == null || !Number.isFinite(ev.minute)) return '—';
  return ev.minute_added ? `${ev.minute}+${ev.minute_added}′` : `${ev.minute}′`;
}

function cardLabel(eventType: string): string {
  if (eventType === 'yellowcard' || eventType === 'yellow_card') return 'жёлтая';
  if (eventType === 'second_yellow') return '2-я жёлтая';
  return 'красная';
}

function normalizeTimelineName(name: string | undefined): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, ' ')
    .trim();
}

function matchesLineupList(
  ref: { id?: string; name?: string } | undefined,
  list: ReadonlyArray<{ player_id: string; name: string }>,
): boolean {
  if (!ref) return false;
  if (ref.id && list.some((p) => p.player_id === ref.id)) return true;
  const norm = normalizeTimelineName(ref.name);
  if (!norm) return false;
  const surname = norm.split(' ').at(-1) ?? '';
  return list.some((p) => {
    const pNorm = normalizeTimelineName(p.name);
    return pNorm === norm || (surname.length >= 3 && (pNorm.split(' ').at(-1) ?? '') === surname);
  });
}

export function resolveSubstitutionPlayers(
  ev: MatchEvent,
  lineups: LineupsPayload | null | undefined,
  detail: MatchDetail,
): { playerIn: string | null; playerOut: string | null } {
  const first = ev.player;
  const second = ev.related_player ?? ev.assist_player;
  const firstName = first?.name?.trim() || null;
  const secondName = second?.name?.trim() || null;
  if (!firstName && !secondName) return { playerIn: null, playerOut: null };
  if (!secondName) return { playerIn: firstName, playerOut: null };
  if (!firstName) return { playerIn: secondName, playerOut: null };

  const teamLineup =
    ev.team_id === detail.home_team.id
      ? lineups?.home
      : ev.team_id === detail.away_team.id
        ? lineups?.away
        : null;
  if (teamLineup) {
    const firstIsStarter = matchesLineupList(first, teamLineup.starters ?? []);
    const secondIsStarter = matchesLineupList(second, teamLineup.starters ?? []);
    const firstIsSub = matchesLineupList(first, teamLineup.subs ?? []);
    const secondIsSub = matchesLineupList(second, teamLineup.subs ?? []);
    if ((firstIsStarter && !secondIsStarter) || (secondIsSub && !firstIsSub)) {
      return { playerIn: secondName, playerOut: firstName };
    }
    if ((secondIsStarter && !firstIsStarter) || (firstIsSub && !secondIsSub)) {
      return { playerIn: firstName, playerOut: secondName };
    }
  }
  return { playerIn: firstName, playerOut: secondName };
}

function Overview({
  detail,
  events,
  eventsError,
  stats,
  lineups,
  commentary = [],
  timezone,
}: {
  detail: MatchDetail;
  events: EventsPayload | null;
  eventsError?: string;
  stats: StatsPayload | null;
  lineups?: LineupsPayload | null;
  commentary?: LiveMatchCommentaryItem[];
  timezone: string;
}) {
  const eventsList = events?.events ?? [];
  const goals = eventsList.filter((e) => e.event_type === 'goal' || e.event_type === 'own_goal');
  const cards = eventsList.filter(
    (e) =>
      e.event_type === 'yellowcard' ||
      e.event_type === 'yellow_card' ||
      e.event_type === 'redcard' ||
      e.event_type === 'red_card' ||
      e.event_type === 'second_yellow',
  );
  const allPeriod = stats?.periods?.find((p) => p.period === 'All');
  const allGroups: StatGroup[] = allPeriod?.groups ?? [];

  const summaryLines: string[] = [];
  if (classifyMatchStatus(detail.status, detail.status_text) === 'finished') {
    summaryLines.push(
      `${detail.home_team.name} — ${detail.away_team.name}, счёт ${detail.score_home ?? '—'}:${detail.score_away ?? '—'}.`,
    );
    if (goals.length > 0) {
      summaryLines.push(
        'Голы: ' +
          goals
            .map(
              (g) =>
                `${formatEventMinute(g)} ${g.player?.name ?? '—'}${g.is_penalty ? ' (пен.)' : ''}${g.is_own_goal || g.event_type === 'own_goal' ? ' (авт.)' : ''}`,
            )
            .join(', ') +
          '.',
      );
    } else if (events?.events) {
      summaryLines.push('Голы не указаны.');
    } else {
      summaryLines.push('События матча пока недоступны.');
    }
    if (cards.length > 0) {
      summaryLines.push(
        'Карточки: ' +
          cards
            .map(
              (c) =>
                `${formatEventMinute(c)} ${c.player?.name ?? '—'} (${cardLabel(c.event_type)})`,
            )
            .join(', ') +
          '.',
      );
    }
    const fouls = allGroups.flatMap((g) => g.items).find((i) => i.key === 'fouls');
    if (fouls) {
      summaryLines.push(`Фолы: ${fouls.home} — ${fouls.away}.`);
    }
  } else {
    summaryLines.push(
      `Начало ${formatHumanDateTime(detail.time_utc ?? detail.date, timezone)} · ${matchStatusLabel(detail.status, detail.status_text)}.`,
    );
  }

  return (
    <div className="md-overview">
      <Panel className="md-summary">
        <PanelHeader title="Сводка матча" />
        {summaryLines.map((line, i) => (
          <p key={i} className="summary-p">
            {line}
          </p>
        ))}
      </Panel>

      <Panel className="md-events">
        <PanelHeader title="Хронология событий" />
        {eventsError ? (
          <EmptyState tone="error" title="События недоступны" message={eventsError} />
        ) : !events ? (
          <EmptyState message="События матча пока недоступны." />
        ) : eventsList.length === 0 ? (
          <EmptyState message="Лента событий пуста." />
        ) : (
          <>
            <div className="md-timeline-teams" aria-hidden="true">
              <span className="md-timeline-teams__side md-timeline-teams__side--home">
                <TeamBadge
                  name={detail.home_team.name}
                  imageUrl={detail.home_team.image_url}
                  size={20}
                  side="home"
                />
                <span>{detail.home_team.name}</span>
              </span>
              <span className="md-timeline-teams__axis">Минута</span>
              <span className="md-timeline-teams__side md-timeline-teams__side--away">
                <span>{detail.away_team.name}</span>
                <TeamBadge
                  name={detail.away_team.name}
                  imageUrl={detail.away_team.image_url}
                  size={20}
                  side="away"
                />
              </span>
            </div>
            <ul className="md-timeline" aria-label="Двусторонний таймлайн событий">
              {eventsList.map((ev, i) => (
                <TimelineEventRow key={i} ev={ev} detail={detail} lineups={lineups} />
              ))}
            </ul>
          </>
        )}
      </Panel>

      {commentary.length > 0 && (
        <Panel className="md-events">
          <PanelHeader title="Ход матча" />
          <ul className="event-list">
            {commentary.map((item, i) => (
              <li key={i} className="event-row">
                <span className="event-min">
                  {minuteLabel(item.minute) ?? (item.minute || '—')}
                </span>
                <span className="event-player">{item.text}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function EventIcon({ ev }: { ev: MatchEvent }) {
  const type = ev.event_type.toLowerCase();
  const isOwnGoal = Boolean(ev.is_own_goal) || type === 'own_goal';
  if (type === 'goal' || type === 'penalty' || isOwnGoal) {
    return (
      <span
        className={`md-timeline__icon ${isOwnGoal ? 'md-timeline__icon--own-goal' : 'md-timeline__icon--goal'}`}
        aria-hidden="true"
      >
        ⚽
      </span>
    );
  }
  if (type === 'yellowcard' || type === 'yellow_card') {
    return (
      <span className="md-timeline__icon" aria-hidden="true">
        <span className="pitch-ev-card yellow inline" />
      </span>
    );
  }
  if (type === 'second_yellow') {
    return (
      <span className="md-timeline__icon" aria-hidden="true">
        <span className="pitch-ev-card second-yellow inline" />
      </span>
    );
  }
  if (type === 'redcard' || type === 'red_card') {
    return (
      <span className="md-timeline__icon" aria-hidden="true">
        <span className="pitch-ev-card red inline" />
      </span>
    );
  }
  if (type === 'substitution') {
    return (
      <span className="md-timeline__icon md-timeline__icon--sub" aria-hidden="true">
        <ArrowLeftRight size={13} />
      </span>
    );
  }
  return (
    <span className="md-timeline__icon" aria-hidden="true">
      •
    </span>
  );
}

function TimelineEventCard({
  ev,
  detail,
  lineups,
}: {
  ev: MatchEvent;
  detail: MatchDetail;
  lineups?: LineupsPayload | null;
}) {
  const type = ev.event_type.toLowerCase();
  const isOwnGoal = Boolean(ev.is_own_goal) || type === 'own_goal';
  const isGoal = type === 'goal' || type === 'penalty' || isOwnGoal;
  const isSub = type === 'substitution';
  const sub = isSub ? resolveSubstitutionPlayers(ev, lineups, detail) : null;

  return (
    <div className="md-timeline__card">
      <EventIcon ev={ev} />
      <div className="md-timeline__body">
        {isSub && sub && sub.playerIn && sub.playerOut ? (
          <>
            <span className="md-sub-in">{`↑ ${sub.playerIn}`}</span>
            <span className="md-sub-out">{`↓ ${sub.playerOut}`}</span>
          </>
        ) : (
          <>
            <span className="md-timeline__primary">
              <span>{ev.player?.name ?? '—'}</span>
              {isGoal && ev.score_home != null && ev.score_away != null && (
                <span className="md-timeline__score">
                  {ev.score_home} : {ev.score_away}
                </span>
              )}
              {ev.is_penalty && <Badge>пенальти</Badge>}
              {isOwnGoal && <Badge variant="loss">автогол</Badge>}
            </span>
            <span className="md-timeline__secondary">
              {isGoal && ev.assist_player?.name && !isOwnGoal
                ? `Голевая передача: ${ev.assist_player.name}`
                : labelEvent(ev.event_type)}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

function TimelineEventRow({
  ev,
  detail,
  lineups,
}: {
  ev: MatchEvent;
  detail: MatchDetail;
  lineups?: LineupsPayload | null;
}) {
  const side =
    ev.team_id === detail.home_team.id
      ? 'home'
      : ev.team_id === detail.away_team.id
        ? 'away'
        : 'neutral';
  const isGoal = ev.event_type === 'goal' || ev.event_type === 'penalty' || Boolean(ev.is_own_goal);
  const minute = formatEventMinute(ev);

  if (side === 'neutral') {
    return (
      <li className={`md-timeline__row${isGoal ? ' md-timeline__row--goal' : ''}`}>
        <div className="md-timeline__neutral">
          <span className="md-timeline__axis">{minute}</span>
          <TimelineEventCard ev={ev} detail={detail} lineups={lineups} />
        </div>
      </li>
    );
  }

  return (
    <li
      className={`md-timeline__row md-timeline__row--${side}${isGoal ? ' md-timeline__row--goal' : ''}`}
    >
      <div
        className={`md-timeline__slot md-timeline__slot--home${side !== 'home' ? ' md-timeline__slot--empty' : ''}`}
      >
        {side === 'home' && <TimelineEventCard ev={ev} detail={detail} lineups={lineups} />}
      </div>
      <span className="md-timeline__axis">{minute}</span>
      <div
        className={`md-timeline__slot md-timeline__slot--away${side !== 'away' ? ' md-timeline__slot--empty' : ''}`}
      >
        {side === 'away' && <TimelineEventCard ev={ev} detail={detail} lineups={lineups} />}
      </div>
    </li>
  );
}

function labelEvent(type: string): string {
  const map: Record<string, string> = {
    goal: 'Гол',
    yellowcard: 'Жёлтая карточка',
    yellow_card: 'Жёлтая карточка',
    redcard: 'Красная карточка',
    red_card: 'Красная карточка',
    second_yellow: '2-я жёлтая (удаление)',
    substitution: 'Замена',
    penalty: 'Пенальти',
    own_goal: 'Автогол',
  };
  return map[type] ?? type;
}

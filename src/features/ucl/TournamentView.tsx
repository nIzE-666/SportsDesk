import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight, EyeOff, GitBranch, Search, X } from 'lucide-react';
import { useViewState } from '../../lib/useViewState';
import { usePageScroll } from '../../lib/usePageScroll';
import { FeaturedMatchCover, selectFeaturedMatch } from '../football/FeaturedMatchCover';
import { PersonAvatar } from '../../components/PersonAvatar';
import TeamBadge from '../../components/TeamBadge';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Panel,
  PanelHeader,
  SegmentedControl,
  StatTile,
} from '../../kit';
import { SourceLine } from '../../components/SourceLine';
import { MatchDetailView } from '../football/MatchDetailView';
import { MatchList } from '../football/MatchList';
import { clubKey } from '../football/clubNames';
import {
  matchCanAffectStandings,
  nextUpcomingKickoffDelayMs,
  shouldAutoRefreshStandings,
  sportScoreStandingsPath,
  standingsPrimaryResource,
  standingsResourcesFor,
  type StandingsResource,
  type StandingsSource,
} from '../football/standingsData';
import {
  StandingsTable,
  type StandingsTableRow,
  type StandingsZone,
} from '../football/StandingsView';
import { CompetitionInsights, statSummaryTiles, type StatTileId } from './CompetitionInsights';
import { TournamentBracket } from './TournamentBracket';
import { countRu, MATCHES, pluralRu } from '../../lib/plural';
import { formatHumanTime } from '../../lib/humanDate';
import { getString, normalizeName, setString, useUserTimezone } from '../football/storage';
import { spoilerKey, useSpoilerSet } from '../spoilers/spoilerStore';
import {
  currentUclSeason,
  fetchUclSeason,
  fetchUclStandings,
  fetchUclPlayer,
  fetchUclScorers,
  uclPlayerPath,
  uclScorersPath,
  uclSeasons,
} from './data';
import type { UclSeasonData, UclScorer, UclTableRow } from './data';
import { fetchBracketFor, fetchUclBracket } from './bracket';
import type { BracketData, BracketFormat } from './bracket';
import {
  CUP_COMPETITIONS,
  cupSeasons,
  currentCrossSeason,
  fetchCupSeason,
  fetchCupStandings,
  type CupTableRow,
} from './cups';
import type { MatchSummary } from '../football/types';
import { openExternal } from '../../lib/bridge';
import { resourceKey, retainResource } from '../../lib/resourceHealth';
import { useDataRecovery } from '../../lib/useDataRecovery';
import { classifyMatchStatus } from '../../lib/sportsIdentity';
import { CHAMPIONS_LEAGUE_ID } from '../../lib/navigation';
import { UclError, UclLoading } from './uclStates';
import { UclMatchRow } from './UclMatchRow';
import './ucl.css';

const LIVE_TABLE_POLL_MS = 30_000;

export type TournamentTab = 'matches' | 'table' | 'bracket' | 'clubs' | 'players';
export type UclTab = TournamentTab;
export type CupTab = 'matches' | 'table' | 'bracket';

export const UCL_ZONES: StandingsZone[] = [
  { from: 1, to: 8, tone: 'direct' },
  { from: 9, to: 24, tone: 'playoff' },
];

const UEFA_LEAGUE_PHASE_IDS = new Set(['l_0bfbkO', 'l_38d9HA', 'l_2WZ2tt']);

const STAT_CAPTIONS: Record<StatTileId, string> = {
  played: 'Матчей сыграно',
  goals: 'Голов забито',
  average: 'Голов за матч',
  teams: 'Участников',
};

function normalizeTeam(s: string) {
  return normalizeName(s)
    .replace(/\b(fc|cf|afc)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tableRow(row: UclTableRow | CupTableRow): StandingsTableRow {
  return {
    position: row.position,
    team: row.team,
    logo: row.logo,
    played: row.played,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    goalsFor: row.gf,
    goalsAgainst: row.ga,
    goalDifference: row.gd,
    points: row.points,
    live: row.live,
  };
}

type TableGroup = { name?: string; rows: StandingsTableRow[] };

/**
 * One screen for a tournament: matches, the shared table, the knockout board,
 * the season's clubs and the player statistics. The Champions League and the
 * cups differ only by the data layer and by which tabs they have.
 */
export function TournamentView({
  competitionId,
  tab,
  onTabChange,
  matchId,
  onOpenMatch,
}: {
  competitionId: string;
  tab: TournamentTab;
  onTabChange: (tab: TournamentTab) => void;
  matchId?: string | null;
  onOpenMatch?: (matchId: string, competitionId?: string) => void;
}) {
  const isUcl = competitionId === CHAMPIONS_LEAGUE_ID;
  const cup = isUcl
    ? undefined
    : CUP_COMPETITIONS.find((competition) => competition.id === competitionId);
  const title = isUcl ? 'Лига чемпионов' : (cup?.title ?? 'Турнир');
  const sportscoreSlug = isUcl ? 'uefa-champions-league' : cup?.sportscoreSlug;
  const bracketFormat: BracketFormat = isUcl ? 'two-leg' : (cup?.bracketFormat ?? 'two-leg');
  const seasonKey = isUcl ? 'sportsdesk.ucl.season' : `sportsdesk.cup.${competitionId}.season`;

  const [currentSeason, setCurrentSeason] = useState('');
  const [season, setSeason] = useState(() => getString(seasonKey) || '');
  const [seasons, setSeasons] = useState<string[]>([]);
  const [data, setData] = useState<{
    matches: MatchSummary[];
    fetchedAt: string;
    stale: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoSeq, setAutoSeq] = useState(0);
  const [manualSeq, setManualSeq] = useState(0);
  const [tableAutoTick, setTableAutoTick] = useState(0);
  const triggerManualRefresh = useCallback(() => setManualSeq((value) => value + 1), []);
  const seasonManualRef = useRef(0);
  const tableManualRef = useRef(0);
  const scorersManualRef = useRef(0);
  const loadedSeasonScopeRef = useRef<string | null>(null);
  const loadedTableScopeRef = useRef<string | null>(null);

  const primaryTableResource = useMemo(
    () =>
      sportscoreSlug
        ? (standingsPrimaryResource(competitionId) ?? standingsPrimaryResource(sportscoreSlug))
        : null,
    [competitionId, sportscoreSlug],
  );
  const candidateTableResources = useMemo(() => {
    if (!sportscoreSlug) return [];
    const byId = standingsResourcesFor(competitionId);
    if (byId.length > 0) return byId;
    const bySlug = standingsResourcesFor(sportscoreSlug);
    if (bySlug.length > 0) return bySlug;
    return [{ source: 'sportscore' as const, path: sportScoreStandingsPath(sportscoreSlug) }];
  }, [competitionId, sportscoreSlug]);

  useDataRecovery(
    (key) =>
      key === 'pitch:leagues' ||
      key.startsWith(`pitch:leagues/${competitionId}/`) ||
      (key.startsWith('sportscore:') &&
        !!sportscoreSlug &&
        key.includes(`slug=${sportscoreSlug}`)) ||
      candidateTableResources.some(
        (resource) => key === resourceKey(resource.source, resource.path),
      ),
    () => setAutoSeq((value) => value + 1),
  );

  const [tableGroups, setTableGroups] = useState<TableGroup[] | null>(null);
  const [tableBusy, setTableBusy] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);
  const [tableSource, setTableSource] = useState<StandingsSource | null>(null);
  const [tablePath, setTablePath] = useState<string | null>(null);
  const [tableFetchedAt, setTableFetchedAt] = useState<string | null>(null);
  const [tableStale, setTableStale] = useState(false);
  const [tableHasLive, setTableHasLive] = useState(false);
  const [, setClockMs] = useState(() => Date.now());
  const [bracket, setBracket] = useState<BracketData | null>(null);
  const [bracketBusy, setBracketBusy] = useState(false);
  const [bracketError, setBracketError] = useState<string | null>(null);
  const [progress, setProgress] = useState<[number, number]>([0, 0]);
  const [scorers, setScorers] = useState<UclScorer[]>([]);
  const [scorerError, setScorerError] = useState<string | null>(null);
  const [scorersBusy, setScorersBusy] = useState(false);
  const [ranking, setRanking] = useViewState<'goals' | 'assists'>(
    'ucl.ranking',
    'goals',
    (value) => value === 'goals' || value === 'assists',
  );
  const viewScope = isUcl ? 'ucl' : `cup.${competitionId}`;
  const [selectedMatch, setSelectedMatch] = useViewState<string | null>(
    `${viewScope}.match`,
    null,
    (value) => value === null || typeof value === 'string',
  );
  const [query, setQuery] = useViewState(`${viewScope}.query`, '');
  const [status, setStatus] = useViewState<'all' | 'finished' | 'upcoming'>(
    `${viewScope}.status`,
    'all',
    (value) => ['all', 'finished', 'upcoming'].includes(String(value)),
  );
  const [selectedPlayer, setSelectedPlayer] = useState<UclScorer | null>(null);
  const [playerInfo, setPlayerInfo] = useState<Record<string, unknown> | null>(null);
  const [revealedTableScope, setRevealedTableScope] = useState<string | null>(null);
  const [revealedPlayersScope, setRevealedPlayersScope] = useState<string | null>(null);
  const activeMatch = matchId !== undefined ? matchId : selectedMatch;

  const retainedTableResourcesJson = JSON.stringify(
    tab !== 'table' || !season || season !== currentSeason || candidateTableResources.length === 0
      ? []
      : tableGroups !== null && !tableError && tableSource && tablePath
        ? [{ source: tableSource, path: tablePath }]
        : candidateTableResources,
  );
  useEffect(() => {
    const resources = JSON.parse(retainedTableResourcesJson) as StandingsResource[];
    if (resources.length === 0) return undefined;
    const releases = resources.map((resource) => retainResource(resource.source, resource.path));
    return () => {
      for (const release of releases) release();
    };
  }, [retainedTableResourcesJson]);

  usePageScroll(`${viewScope}.${season}.${activeMatch ? `match.${activeMatch}` : tab}`);
  const previousContext = useRef(`${tab}.${season}`);
  useEffect(() => {
    const context = `${tab}.${season}`;
    if (previousContext.current !== context) setSelectedMatch(null);
    previousContext.current = context;
  }, [tab, season, setSelectedMatch]);

  // Resolve available seasons from the catalogue first so a stale saved
  // season or an unannounced cross-year season never traps the screen.
  useEffect(() => {
    let active = true;
    const loadCatalogue = isUcl
      ? typeof uclSeasons === 'function'
        ? uclSeasons()
        : Promise.resolve([currentUclSeason()])
      : cupSeasons(competitionId);
    loadCatalogue
      .then((list) => {
        if (!active) return;
        if (list.length === 0) {
          setSeasons([]);
          setError('Сезоны турнира недоступны.');
          setLoading(false);
          return;
        }
        setSeasons(list);
        const preferred = isUcl ? currentUclSeason() : currentCrossSeason();
        const resolvedCurrent = list.includes(preferred) ? preferred : list[0]!;
        setCurrentSeason(resolvedCurrent);
        setSeason((previous) => (previous && list.includes(previous) ? previous : resolvedCurrent));
      })
      .catch((reason) => {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : 'Не удалось загрузить турнир.');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isUcl, competitionId, autoSeq, manualSeq]);

  useEffect(() => {
    if (!season || !currentSeason) return;
    let active = true;
    const force = manualSeq > seasonManualRef.current;
    queueMicrotask(() => {
      if (active) seasonManualRef.current = manualSeq;
    });
    const scope = `${competitionId}:${season}`;
    const sameScope = loadedSeasonScopeRef.current === scope;
    if (sameScope) {
      setRefreshing(true);
    } else {
      loadedSeasonScopeRef.current = null;
      setRefreshing(false);
      setLoading(true);
      setError(null);
      setData(null);
      setBracket(null);
      setTableGroups(null);
      setTableSource(null);
      setTablePath(null);
      setTableFetchedAt(null);
      setTableStale(false);
      setTableHasLive(false);
      setTableError(null);
      loadedTableScopeRef.current = null;
    }
    setString(seasonKey, season);
    const request: Promise<UclSeasonData> = isUcl
      ? fetchUclSeason(season, force ? { force: true } : undefined)
      : fetchCupSeason(competitionId, season, force ? { force: true } : undefined);
    request
      .then((result) => {
        if (!active) return;
        loadedSeasonScopeRef.current = scope;
        setData({
          matches: result.matches,
          fetchedAt: result.fetchedAt,
          stale: result.stale,
        });
        setSeasons(result.seasons);
        setError(null);
      })
      .catch((reason) => {
        if (!active) return;
        if (sameScope) {
          setData((prev) => (prev ? { ...prev, stale: true } : prev));
        } else {
          setError(reason instanceof Error ? reason.message : 'Не удалось загрузить турнир.');
        }
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [season, currentSeason, competitionId, isUcl, seasonKey, autoSeq, manualSeq]);

  useEffect(() => {
    if (tab !== 'table' || !sportscoreSlug) {
      tableManualRef.current = manualSeq;
      return;
    }
    if (!season || !currentSeason) return;
    if (season !== currentSeason) {
      tableManualRef.current = manualSeq;
      setTableGroups(null);
      setTableError(null);
      setTableSource(null);
      setTablePath(null);
      setTableFetchedAt(null);
      setTableStale(false);
      setTableHasLive(false);
      loadedTableScopeRef.current = null;
      return;
    }
    let active = true;
    const force = manualSeq > tableManualRef.current;
    queueMicrotask(() => {
      if (active) tableManualRef.current = manualSeq;
    });
    const scope = `${competitionId}:${season}`;
    const sameTableScope = loadedTableScopeRef.current === scope;
    if (!sameTableScope) {
      loadedTableScopeRef.current = null;
      setTableGroups(null);
      setTableSource(null);
      setTablePath(null);
      setTableFetchedAt(null);
      setTableStale(false);
      setTableHasLive(false);
    }
    const controller = new AbortController();
    setClockMs(Date.now());
    setTableBusy(true);
    setTableError(null);
    const options = force
      ? { force: true, signal: controller.signal }
      : { signal: controller.signal };
    const request = isUcl ? fetchUclStandings(options) : fetchCupStandings(sportscoreSlug, options);
    request
      .then((result) => {
        if (!active) return;
        setClockMs(Date.now());
        loadedTableScopeRef.current = scope;
        setTableGroups(
          result.groups.map((group) => ({
            name: group.name,
            rows: group.rows.map(tableRow),
          })),
        );
        setTableSource(result.source ?? 'sportscore');
        setTablePath(result.path ?? null);
        setTableFetchedAt(result.fetchedAt || null);
        setTableStale(Boolean(result.stale));
        setTableHasLive(Boolean(result.hasLive));
        setTableError(null);
      })
      .catch((reason) => {
        if (!active) return;
        setClockMs(Date.now());
        setTableError(reason instanceof Error ? reason.message : 'Не удалось загрузить таблицу.');
        setTableStale(true);
      })
      .finally(() => {
        if (active) setTableBusy(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    tab,
    sportscoreSlug,
    season,
    currentSeason,
    competitionId,
    isUcl,
    autoSeq,
    manualSeq,
    tableAutoTick,
  ]);

  useEffect(() => {
    if (tab !== 'players' || !isUcl || !season || season !== currentSeason) {
      scorersManualRef.current = manualSeq;
      return;
    }
    const scorersPath = typeof uclScorersPath === 'function' ? uclScorersPath(ranking) : null;
    const release = scorersPath ? retainResource('sportscore', scorersPath) : null;
    let active = true;
    const force = manualSeq > scorersManualRef.current;
    queueMicrotask(() => {
      if (active) scorersManualRef.current = manualSeq;
    });
    setScorers([]);
    setScorerError(null);
    setScorersBusy(true);
    fetchUclScorers(ranking, force ? { force: true } : undefined)
      .then((result) => {
        if (active) setScorers(result.players);
      })
      .catch((reason) => {
        if (active)
          setScorerError(
            reason instanceof Error ? reason.message : 'Не удалось загрузить рейтинг.',
          );
      })
      .finally(() => {
        if (active) setScorersBusy(false);
      });
    return () => {
      active = false;
      release?.();
    };
  }, [tab, isUcl, season, currentSeason, ranking, autoSeq, manualSeq]);

  useEffect(() => {
    if (tab !== 'bracket' || !data || !season) return;
    let active = true;
    setBracketBusy(true);
    setBracketError(null);
    setProgress([0, 0]);
    const onProgress = (done: number, total: number) => {
      if (active) setProgress([done, total]);
    };
    const request = isUcl
      ? fetchUclBracket(data.matches, season, onProgress)
      : fetchBracketFor(data.matches, season, onProgress, bracketFormat);
    request
      .then((result) => {
        if (active) setBracket(result);
      })
      .catch((reason) => {
        if (active)
          setBracketError(reason instanceof Error ? reason.message : 'Не удалось загрузить сетку.');
      })
      .finally(() => {
        if (active) setBracketBusy(false);
      });
    return () => {
      active = false;
    };
  }, [tab, data, season, isUcl, bracketFormat]);

  useEffect(() => {
    let active = true;
    setPlayerInfo(null);
    const playerPath =
      selectedPlayer?.slug && typeof uclPlayerPath === 'function'
        ? uclPlayerPath(selectedPlayer.slug)
        : null;
    const release = playerPath ? retainResource('sportscore', playerPath) : null;
    if (selectedPlayer?.slug)
      fetchUclPlayer(selectedPlayer.slug)
        .then((result) => {
          if (active) setPlayerInfo(result);
        })
        .catch(() => {});
    return () => {
      active = false;
      release?.();
    };
  }, [selectedPlayer]);

  const timezone = useUserTimezone();
  const spoilers = useSpoilerSet();
  const matches = data?.matches ?? [];
  const nowMs = Date.now();
  const shouldPollTable =
    tab === 'table' &&
    !!sportscoreSlug &&
    season !== '' &&
    season === currentSeason &&
    shouldAutoRefreshStandings(tableHasLive, matches, nowMs);

  const nextKickoffDelay =
    tab === 'table' && season === currentSeason ? nextUpcomingKickoffDelayMs(matches, nowMs) : null;
  useEffect(() => {
    if (nextKickoffDelay === null) return undefined;
    const timer = setTimeout(() => setClockMs(Date.now()), nextKickoffDelay);
    return () => clearTimeout(timer);
  }, [nextKickoffDelay]);

  useEffect(() => {
    if (!shouldPollTable) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      setClockMs(Date.now());
      setTableAutoTick((value) => value + 1);
    };
    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        tick();
      }, LIVE_TABLE_POLL_MS);
    };
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        tick();
        start();
      }
    };
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      start();
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [shouldPollTable]);

  const finishedMatches = matches.filter(
    (match) => classifyMatchStatus(match.status, match.status_text) === 'finished',
  );
  const hiddenFinishedIds = finishedMatches
    .filter((match) => spoilers.has(spoilerKey('football', match.id)))
    .map((match) => match.id)
    .sort();
  const hiddenStandingsIds = matches
    .filter(
      (match) =>
        spoilers.has(spoilerKey('football', match.id)) && matchCanAffectStandings(match, nowMs),
    )
    .map((match) => match.id)
    .sort();
  const tableSpoilerScope =
    hiddenStandingsIds.length > 0
      ? `${competitionId}:${season}:${hiddenStandingsIds.join(',')}`
      : null;
  const playersSpoilerScope =
    hiddenFinishedIds.length > 0
      ? `${competitionId}:${season}:${hiddenFinishedIds.join(',')}`
      : null;
  const tableGated = tableSpoilerScope !== null && revealedTableScope !== tableSpoilerScope;
  const playersGated = playersSpoilerScope !== null && revealedPlayersScope !== playersSpoilerScope;
  const played = finishedMatches.filter(
    (match) =>
      !spoilers.has(spoilerKey('football', match.id)) &&
      match.score_home != null &&
      match.score_away != null,
  );
  const totalGoals = played.reduce(
    (sum, match) => sum + (match.score_home ?? 0) + (match.score_away ?? 0),
    0,
  );
  const teams = useMemo(() => {
    const map = new Map<string, MatchSummary['home_team']>();
    for (const match of matches) {
      map.set(match.home_team.id, match.home_team);
      map.set(match.away_team.id, match.away_team);
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [data]);
  const teamLogos = useMemo(() => {
    const grouped = new Map<string, string[]>();
    for (const team of teams) {
      if (!team.image_url) continue;
      const key = clubKey(team.name);
      const list = grouped.get(key) ?? [];
      list.push(team.image_url);
      grouped.set(key, list);
    }
    const unique = new Map<string, string>();
    for (const [key, logos] of grouped) {
      if (logos.length === 1 && logos[0]) unique.set(key, logos[0]);
    }
    return unique;
  }, [teams]);
  const statTiles = statSummaryTiles({
    teams: teams.length,
    played: played.length,
    goals: totalGoals,
  });
  const filtered = matches
    .filter((match) => {
      const state = classifyMatchStatus(match.status, match.status_text);
      if (status === 'finished' && state !== 'finished') return false;
      if (status === 'upcoming' && !['scheduled', 'live'].includes(state)) return false;
      const team = normalizeTeam(query);
      return (
        !team || normalizeTeam(`${match.home_team.name} ${match.away_team.name}`).includes(team)
      );
    })
    .sort((a, b) =>
      status === 'upcoming'
        ? (a.time_utc ?? '').localeCompare(b.time_utc ?? '')
        : (b.time_utc ?? '').localeCompare(a.time_utc ?? ''),
    );

  const [cupSubTab, setCupSubTab] = useViewState<'matches' | 'clubs'>(
    `cup.${competitionId}.subtab`,
    'matches',
    (v) => v === 'matches' || v === 'clubs',
  );
  const isUefaLeaguePhase = UEFA_LEAGUE_PHASE_IDS.has(competitionId);
  const effectiveTab: TournamentTab =
    !isUcl && tab === 'matches' && cupSubTab === 'clubs' ? 'clubs' : tab;

  const teamMatches = (name: string) => {
    const targetKey = clubKey(name);
    const normalized = normalizeTeam(name);
    const exact =
      (targetKey
        ? teams.find((team) => {
            const key = clubKey(team.name);
            return key !== '' && key === targetKey;
          })
        : undefined) ??
      (normalized ? teams.find((team) => normalizeTeam(team.name) === normalized) : undefined);
    setQuery(exact?.name ?? name);
    setStatus('all');
    setSelectedMatch(null);
    setCupSubTab('matches');
    onTabChange('matches');
  };
  const openMatch = (id: string) => {
    if (onOpenMatch) {
      onOpenMatch(id, competitionId);
      return;
    }
    setSelectedMatch(id);
  };
  const chooseTab = (nextTab: TournamentTab) => {
    setSelectedMatch(null);
    onTabChange(nextTab);
  };

  if (activeMatch) {
    return (
      <MatchDetailView
        key={activeMatch}
        matchId={activeMatch}
        seasonMatches={matches}
        onOpenMatch={openMatch}
        onBack={matchId !== undefined ? undefined : () => setSelectedMatch(null)}
      />
    );
  }

  const hasTableRows = tableGroups?.some((group) => group.rows.length > 0) ?? false;
  const singleSeason = seasons.length === 1 ? seasons[0] : null;
  const featured = selectFeaturedMatch(matches);
  // The cover keeps the date and the score; the round is already on the bracket,
  // so the provider's round label is not repeated here.
  const coverMatch = featured ? { ...featured, round_name: undefined } : undefined;

  return (
    <div className="ucl-view" data-competition={competitionId}>
      <div className="ucl-toolbar">
        {!isUcl && tab === 'matches' && !loading && !error && data ? (
          <SegmentedControl
            className="ucl-toolbar__tabs"
            ariaLabel="Раздел турнира"
            value={cupSubTab}
            onChange={(id) => setCupSubTab(id === 'clubs' ? 'clubs' : 'matches')}
            items={[
              { id: 'matches', label: 'Матчи' },
              { id: 'clubs', label: 'Клубы' },
            ]}
          />
        ) : (
          <span className="ucl-competition-pill">
            <i className="ucl-competition-pill__dot" aria-hidden="true" />
            {title}
          </span>
        )}
        {singleSeason ? (
          <span className="ucl-season__value">Сезон {singleSeason}</span>
        ) : seasons.length > 1 ? (
          <div className="ucl-season">
            <label htmlFor="tournament-season">Сезон</label>
            <select
              id="tournament-season"
              value={season}
              onChange={(event) => {
                setSeason(event.target.value);
                setQuery('');
              }}
            >
              {seasons.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </div>
        ) : null}
        <Button
          small
          variant="quiet"
          onClick={triggerManualRefresh}
          disabled={loading}
          busy={refreshing || (effectiveTab === 'table' && tableBusy && tableGroups !== null)}
        >
          Обновить
        </Button>
      </div>

      {loading && <UclLoading label="Загружаем турнир…" rows={4} />}
      {error && !loading && (
        <UclError
          title="Турнир временно недоступен"
          message={error}
          onRetry={triggerManualRefresh}
        />
      )}
      {data?.stale && (
        <Badge variant="warning">Сохранённые данные · обновление временно недоступно</Badge>
      )}

      {!loading && !error && data && effectiveTab === 'matches' && (
        <>
          {matches.length === 0 ? (
            <EmptyState message="Матчи появятся после жеребьёвки." />
          ) : (
            <>
              <FeaturedMatchCover
                sport="ucl"
                match={coverMatch}
                league={title}
                season={season}
                onOpenMatch={openMatch}
                onSeeAllMatches={() => chooseTab('matches')}
              />
              <CompetitionInsights
                teams={teams.length}
                played={played.length}
                goals={totalGoals}
                hiddenCount={hiddenFinishedIds.length}
              />
              <Panel className="filters-bar">
                <SegmentedControl
                  ariaLabel="Статус матчей"
                  value={status}
                  onChange={(id) => setStatus(id as 'all' | 'finished' | 'upcoming')}
                  items={[
                    { id: 'all', label: 'Все матчи' },
                    { id: 'upcoming', label: 'Предстоящие' },
                    { id: 'finished', label: 'Результаты' },
                  ]}
                />
                <div className="input-wrap grow">
                  <Search size={15} aria-hidden="true" />
                  <input
                    aria-label="Поиск матчей"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Найти команду"
                  />
                  {query && (
                    <IconButton
                      icon={<X size={14} aria-hidden="true" />}
                      onClick={() => setQuery('')}
                      aria-label="Очистить поиск"
                    />
                  )}
                </div>
                <span className="muted small">{countRu(filtered.length, MATCHES)}</span>
              </Panel>
              <div className="ucl-match-list">
                <h2 className="visually-hidden">Матчи</h2>
                <MatchList
                  items={filtered}
                  getKey={(match) => match.id}
                  getTime={(match) => match.time_utc ?? match.date}
                  timezone={timezone}
                  renderRow={(match) => (
                    <UclMatchRow
                      match={match}
                      time={formatHumanTime(match.time_utc ?? match.date, timezone)}
                      onClick={() => openMatch(match.id)}
                    />
                  )}
                />
                {!filtered.length && (
                  <EmptyState message="Совпадений нет — измените команду или статус." />
                )}
              </div>
            </>
          )}
        </>
      )}

      {!loading && !error && effectiveTab === 'table' && (
        <Panel>
          {season !== currentSeason ? (
            <EmptyState message="Архивная таблица недоступна — таблица есть только для текущего сезона." />
          ) : tableError && tableGroups === null ? (
            <UclError
              title="Таблица недоступна"
              message={tableError}
              onRetry={triggerManualRefresh}
            />
          ) : tableGroups === null ? (
            <UclLoading label="Загрузка таблицы…" rows={8} />
          ) : tableGated ? (
            <EmptyState
              className="spoiler-gate"
              icon={<EyeOff size={20} />}
              title="Таблица скрыта"
              message="В этом сезоне есть скрытые матчи — очки и разница мячей могут раскрыть счёт."
              action={
                <Button small onClick={() => setRevealedTableScope(tableSpoilerScope)}>
                  Показать таблицу
                </Button>
              }
            />
          ) : hasTableRows ? (
            <>
              {tableError && (
                <div className="standings-refresh-warning" role="status" title={tableError}>
                  <Badge variant="warning">
                    Не удалось обновить таблицу · показаны прежние данные
                  </Badge>
                </div>
              )}
              {(isUefaLeaguePhase || tableHasLive) && (
                <div className="standings-legend">
                  {isUefaLeaguePhase && (
                    <>
                      <span>
                        <i className="standings-legend__dot standings-legend__dot--direct" />
                        Места 1–8: прямой выход в 1/8 финала
                      </span>
                      <span>
                        <i className="standings-legend__dot standings-legend__dot--playoff" />
                        Места 9–24: стыковые матчи
                      </span>
                    </>
                  )}
                  {tableHasLive && <Badge variant="live">Включая идущие матчи</Badge>}
                </div>
              )}
              <div className="ucl-table-groups">
                {tableGroups.map((group, index) => (
                  <div className="ucl-table-group" key={group.name ?? index}>
                    {group.name && <h2 className="ui-section-title">{group.name}</h2>}
                    <StandingsTable
                      ariaLabel={group.name ?? 'Турнирная таблица'}
                      rows={group.rows.map((row) => ({
                        ...row,
                        logo: teamLogos.get(clubKey(row.team)) ?? row.logo,
                      }))}
                      zones={isUefaLeaguePhase ? UCL_ZONES : []}
                      onTeam={(row) => teamMatches(row.team)}
                    />
                  </div>
                ))}
              </div>
            </>
          ) : (
            <EmptyState message="Таблица пока пуста." />
          )}
        </Panel>
      )}

      {!loading && !error && effectiveTab === 'bracket' && (
        <>
          <div className="bracket-intro">
            <GitBranch size={19} aria-hidden="true" />
            <p>Откройте пару, чтобы увидеть матчи.</p>
            <Badge>{season}</Badge>
          </div>
          {bracketBusy && (
            <UclLoading
              label={`Собираем подтверждённые пары${
                progress[1] ? `: ${progress[0]} / ${progress[1]}` : ''
              }…`}
              rows={3}
            />
          )}
          {bracketError && (
            <UclError
              title="Не удалось загрузить сетку"
              message={bracketError}
              onRetry={triggerManualRefresh}
            />
          )}
          {!bracketBusy && bracket && bracket.ties.length === 0 && (
            <EmptyState message="Сетка появится после жеребьёвки." />
          )}
          {!bracketBusy && bracket && bracket.ties.length > 0 && (
            <TournamentBracket
              bracket={bracket}
              format={bracketFormat}
              season={season}
              onOpenMatch={openMatch}
            />
          )}
        </>
      )}

      {!loading && !error && effectiveTab === 'clubs' && (
        <Panel>
          {teams.length > 0 ? (
            <div className="ucl-logo-wall">
              {teams.map((team) => (
                <Button
                  key={team.id}
                  variant="quiet"
                  className="ucl-team-chip"
                  onClick={() => teamMatches(team.name)}
                  title={team.name}
                >
                  <TeamBadge name={team.name} imageUrl={team.image_url} size={31} />
                  <span>{team.name}</span>
                </Button>
              ))}
            </div>
          ) : (
            <EmptyState message="Клубы появятся после жеребьёвки." />
          )}
        </Panel>
      )}

      {!loading && !error && effectiveTab === 'players' && isUcl && (
        <>
          {statTiles.length > 0 && (
            <div className="ucl-stat-summary">
              {statTiles.map(({ id, value }) => (
                <StatTile key={id} label={STAT_CAPTIONS[id]} value={value} />
              ))}
            </div>
          )}
          {hiddenFinishedIds.length > 0 && (
            <p className="muted small ucl-insights-note">
              Сводка без скрытых матчей ({hiddenFinishedIds.length}).
            </p>
          )}
          <Panel>
            <PanelHeader
              title="Рейтинг игроков"
              action={
                <SegmentedControl
                  ariaLabel="Рейтинг игроков"
                  value={ranking}
                  onChange={(id) => setRanking(id as 'goals' | 'assists')}
                  items={[
                    { id: 'goals', label: 'Голы' },
                    { id: 'assists', label: 'Ассисты' },
                  ]}
                />
              }
            />
            {season !== currentSeason ? (
              <EmptyState message="Рейтинг игроков есть только для текущего розыгрыша." />
            ) : playersGated ? (
              <EmptyState
                className="spoiler-gate"
                icon={<EyeOff size={20} />}
                title="Рейтинг скрыт"
                message="В этом сезоне есть скрытые матчи — статистика игроков может раскрыть счёт."
                action={
                  <Button small onClick={() => setRevealedPlayersScope(playersSpoilerScope)}>
                    Показать рейтинг
                  </Button>
                }
              />
            ) : scorerError ? (
              <UclError
                title="Рейтинг недоступен"
                message={scorerError}
                onRetry={triggerManualRefresh}
              />
            ) : scorersBusy ? (
              <UclLoading label="Загружаем рейтинг игроков…" rows={4} />
            ) : scorers.length ? (
              <div className="scorer-grid">
                {scorers.map((player) => {
                  const metricValue = ranking === 'goals' ? player.goals : player.assists;
                  const metricUnit =
                    metricValue == null
                      ? ranking === 'goals'
                        ? 'голов'
                        : 'ассистов'
                      : ranking === 'goals'
                        ? pluralRu(metricValue, ['гол', 'гола', 'голов'])
                        : pluralRu(metricValue, ['ассист', 'ассиста', 'ассистов']);
                  return (
                    <Button
                      key={player.slug ?? player.name}
                      variant="quiet"
                      className="scorer-card"
                      onClick={() => setSelectedPlayer(player)}
                    >
                      <span className="scorer-rank">{String(player.rank).padStart(2, '0')}</span>
                      <span className="scorer-photo">
                        <PersonAvatar name={player.name} src={player.photo} size={48} />
                      </span>
                      <strong>{player.name}</strong>
                      <small>{player.team}</small>
                      <span className="scorer-value">
                        {metricValue ?? '—'}
                        <small>{metricUnit}</small>
                      </span>
                    </Button>
                  );
                })}
              </div>
            ) : (
              <EmptyState message="Рейтинг пока пуст." />
            )}
          </Panel>
        </>
      )}

      <SourceLine
        sources={
          tab === 'table' && season === currentSeason
            ? (tableSource ??
              primaryTableResource?.source ??
              (sportscoreSlug ? 'sportscore' : null))
              ? [
                  'pitch',
                  (tableSource ?? primaryTableResource?.source ?? 'sportscore') as StandingsSource,
                ]
              : ['pitch']
            : sportscoreSlug
              ? ['pitch', 'sportscore']
              : ['pitch']
        }
        fetchedAt={
          tab === 'table' && season === currentSeason
            ? (tableFetchedAt ?? data?.fetchedAt)
            : data?.fetchedAt
        }
        stale={
          tab === 'table' && season === currentSeason
            ? (tableStale && tableGroups !== null) || Boolean(data?.stale)
            : Boolean(data?.stale)
        }
      />

      <Dialog
        open={!!selectedPlayer && !playersGated}
        onClose={() => setSelectedPlayer(null)}
        title={selectedPlayer?.name ?? ''}
        closeLabel="Закрыть профиль игрока"
        footer={
          selectedPlayer ? (
            <>
              <Button
                variant="primary"
                onClick={() => {
                  const name = selectedPlayer.team;
                  setSelectedPlayer(null);
                  teamMatches(name);
                }}
              >
                Матчи команды <ChevronRight size={14} aria-hidden="true" />
              </Button>
              {selectedPlayer.slug && (
                <Button
                  variant="quiet"
                  onClick={() =>
                    openExternal(`https://sportscore.com/football/player/${selectedPlayer.slug}/`)
                  }
                >
                  Открыть внешний профиль <ArrowUpRight size={14} aria-hidden="true" />
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {selectedPlayer && (
          <div className="ucl-player">
            <div className="ucl-player__badge">
              <PersonAvatar name={selectedPlayer.name} src={selectedPlayer.photo} size={72} />
            </div>
            <p className="ucl-player__team">
              {selectedPlayer.teamLogo && (
                <TeamBadge
                  name={selectedPlayer.team}
                  imageUrl={selectedPlayer.teamLogo}
                  size={18}
                />
              )}{' '}
              {selectedPlayer.team}
            </p>
            <div className="ucl-player__metrics">
              {[
                { label: 'Голы', value: selectedPlayer.goals },
                { label: 'Ассисты', value: selectedPlayer.assists },
                { label: 'Матчи', value: selectedPlayer.matches },
                { label: 'Минуты', value: selectedPlayer.minutes },
              ].map((metric) => (
                <StatTile
                  key={metric.label}
                  label={metric.label}
                  value={metric.value ?? undefined}
                />
              ))}
            </div>
            {playerInfo && typeof playerInfo.nationality === 'string' && (
              <p className="ucl-player__note">{playerInfo.nationality}</p>
            )}
            <p className="ucl-player__note">Подробности — в статистике матча.</p>
          </div>
        )}
      </Dialog>
    </div>
  );
}

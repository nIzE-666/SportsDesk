import { EyeOff, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TeamBadge from '../../components/TeamBadge';
import { LEAGUES } from '../../lib/navigationMetadata';
import { resourceKey, retainResource } from '../../lib/resourceHealth';
import { useDataRecovery } from '../../lib/useDataRecovery';
import { LoadingBlock, ErrorBlock, EmptyBlock } from '../../components/StateViews';
import { SourceLine } from '../../components/SourceLine';
import { Badge, Button, EmptyState, Panel } from '../../kit';
import { teamMatchesFavorite } from '../../lib/sportsIdentity';
import { spoilerKey, useSpoilerSet } from '../spoilers/spoilerStore';
import { clubKey } from './clubNames';
import { useFavorites } from './FavoritesProvider';
import {
  fetchCompetitionStandings,
  hasStandingsFor,
  matchCanAffectStandings,
  nextUpcomingKickoffDelayMs,
  shouldAutoRefreshStandings,
  standingsPrimaryResource,
  standingsResourcesFor,
  type StandingRow,
  type StandingsResource,
  type StandingsResult,
} from './standingsData';
import type { TeamCatalogueEntry, UseFootballResult } from './useFootballData';
import './standingsTable.css';

const LIVE_POLL_INTERVAL_MS = 30_000;
const LIVE_ROW_LABEL = 'Матч идёт — очки обновляются в реальном времени';

/** One row of the shared table; unknown numbers stay `null` and become a dash. */
export interface StandingsTableRow {
  position: number;
  team: string;
  logo?: string | null;
  played?: number | null;
  wins?: number | null;
  draws?: number | null;
  losses?: number | null;
  goalsFor?: number | null;
  goalsAgainst?: number | null;
  goalDifference?: number | null;
  points?: number | null;
  /** A club page to open; the table itself does not know pages. */
  teamId?: string;
  /** Keeps the name visible but not clickable, with `teamNote` as the reason. */
  disabled?: boolean;
  teamNote?: string;
  /** Promotion or relegation note of the source, shown as the row tooltip. */
  promo?: string;
  /** True while this team is currently playing and its points update live. */
  live?: boolean;
}

export type StandingsZoneTone = 'direct' | 'playoff' | 'qualification' | 'relegation';
export interface StandingsZone {
  from: number;
  to: number;
  tone: StandingsZoneTone;
}

function zoneOf(position: number, zones: readonly StandingsZone[]) {
  return zones.find((zone) => position >= zone.from && position <= zone.to);
}

/**
 * The one table of the app: a sticky header, badges, the favourite row and the
 * optional qualification and relegation zones. League, Champions League and
 * cup group tables all use it.
 */
export function StandingsTable({
  rows,
  zones = [],
  onTeam,
  ariaLabel,
}: {
  rows: readonly StandingsTableRow[];
  zones?: readonly StandingsZone[];
  onTeam?: (row: StandingsTableRow) => void;
  ariaLabel?: string;
}) {
  const { favoriteTeamNames } = useFavorites();
  return (
    <div className="ui-table-scroll standings-table-scroll">
      <table className="ui-table standings-table" aria-label={ariaLabel}>
        <thead>
          <tr>
            <th className="ui-table__num">#</th>
            <th>Команда</th>
            <th className="ui-table__num">И</th>
            <th className="ui-table__num">В</th>
            <th className="ui-table__num">Н</th>
            <th className="ui-table__num">П</th>
            <th className="ui-table__num">ЗМ</th>
            <th className="ui-table__num">ПМ</th>
            <th className="ui-table__num">РМ</th>
            <th className="ui-table__num">О</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const zone = zoneOf(row.position, zones);
            const favorite = teamMatchesFavorite(row.team, favoriteTeamNames);
            return (
              <tr
                key={`${row.position}:${row.team}`}
                title={row.promo}
                className={[
                  zone ? `standings-table__row--${zone.tone}` : '',
                  favorite ? 'ui-table__favorite' : '',
                  row.live ? 'standings-table__row--live' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <td className="ui-table__num">
                  <span className="standings-table__pos-wrap">
                    <span
                      className={[
                        'standings-table__position',
                        zone ? `standings-table__position--${zone.tone}` : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {row.position}
                    </span>
                    {row.live && (
                      <span
                        className="standings-table__live-dot"
                        role="img"
                        title={LIVE_ROW_LABEL}
                        aria-label={LIVE_ROW_LABEL}
                      />
                    )}
                  </span>
                </td>
                <td>
                  {onTeam ? (
                    <Button
                      variant="quiet"
                      small
                      className="ui-table__team st-team-open"
                      onClick={() => onTeam(row)}
                      disabled={row.disabled}
                      title={row.teamNote}
                    >
                      <TeamBadge name={row.team} imageUrl={row.logo ?? undefined} size={20} />
                      <span className="ui-table__team-name">{row.team}</span>
                    </Button>
                  ) : (
                    <span className="ui-table__team">
                      <TeamBadge name={row.team} imageUrl={row.logo ?? undefined} size={20} />
                      <span className="ui-table__team-name">{row.team}</span>
                    </span>
                  )}
                </td>
                <td className="ui-table__num">{row.played ?? '—'}</td>
                <td className="ui-table__num">{row.wins ?? '—'}</td>
                <td className="ui-table__num">{row.draws ?? '—'}</td>
                <td className="ui-table__num">{row.losses ?? '—'}</td>
                <td className="ui-table__num">{row.goalsFor ?? '—'}</td>
                <td className="ui-table__num">{row.goalsAgainst ?? '—'}</td>
                <td className="ui-table__num">
                  {row.goalDifference != null
                    ? row.goalDifference > 0
                      ? `+${row.goalDifference}`
                      : row.goalDifference
                    : '—'}
                </td>
                <td className="ui-table__num">
                  <strong>{row.points ?? '—'}</strong>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function StandingsView({
  data,
  onOpenTeam,
}: {
  data: UseFootballResult;
  onOpenTeam: (id: string) => void;
}) {
  const leagueId = data.selectedLeagueId;
  const supported = hasStandingsFor(leagueId);
  const primaryResource = useMemo(() => standingsPrimaryResource(leagueId), [leagueId]);
  const candidateResources = useMemo(() => standingsResourcesFor(leagueId), [leagueId]);
  const spoilers = useSpoilerSet();
  const [stored, setStored] = useState<{ leagueId: string; result: StandingsResult } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [revealedScope, setRevealedScope] = useState<string | null>(null);
  const [, setClockMs] = useState(() => Date.now());
  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const standings = stored && stored.leagueId === leagueId ? stored.result : null;
  const activeResource = standings
    ? { source: standings.source, path: standings.path }
    : primaryResource;
  const activeSource = activeResource?.source ?? 'sportscore';
  const fetchedAt = standings?.fetchedAt ?? null;
  const hasLive = standings?.hasLive ?? false;

  const currentSeason = useMemo(() => {
    const option = data.leagues.find((league) => league.id === leagueId);
    return option?.season ?? option?.seasons?.[0] ?? data.season;
  }, [data.leagues, data.season, leagueId]);

  const currentSeasonMatches = useMemo(() => {
    if (typeof data.currentSeasonMatchesForLeague === 'function') {
      const fromCurrent = data.currentSeasonMatchesForLeague(leagueId);
      if (fromCurrent.length > 0) return fromCurrent;
      if (currentSeason && data.season && data.season !== currentSeason) return [];
    } else if (data.allMatches && data.allMatches.length > 0) {
      const leagueTeamIds = new Set(
        (data.teams ?? []).filter((team) => team.leagueId === leagueId).map((team) => team.id),
      );
      if (leagueTeamIds.size > 0) {
        const scoped = data.allMatches.filter(
          (match) => leagueTeamIds.has(match.home_team.id) || leagueTeamIds.has(match.away_team.id),
        );
        if (scoped.length > 0) return scoped;
      }
      if (currentSeason && data.season && data.season !== currentSeason) return data.allMatches;
    }
    return data.matches ?? [];
  }, [data, leagueId, currentSeason]);

  const currentSeasonTeams = useMemo<TeamCatalogueEntry[]>(() => {
    const map = new Map<string, TeamCatalogueEntry>();
    const leagueName = data.leagues.find((league) => league.id === leagueId)?.name ?? leagueId;
    for (const match of currentSeasonMatches) {
      if (!match?.home_team || !match?.away_team) continue;
      if (match.home_team.id && !map.has(match.home_team.id)) {
        map.set(match.home_team.id, { ...match.home_team, leagueId, leagueName });
      }
      if (match.away_team.id && !map.has(match.away_team.id)) {
        map.set(match.away_team.id, { ...match.away_team, leagueId, leagueName });
      }
    }
    return [...map.values()];
  }, [currentSeasonMatches, data.leagues, leagueId]);

  const footballSpoilerIds = useMemo(
    () => [...spoilers].filter((key) => key.startsWith('football:')).sort(),
    [spoilers],
  );
  const hasFootballSpoilers = footballSpoilerIds.length > 0;
  const waitingForSpoilerCheck =
    hasFootballSpoilers && currentSeasonMatches.length === 0 && Boolean(data.matchesLoading);
  const spoilerCheckUnavailable =
    hasFootballSpoilers && currentSeasonMatches.length === 0 && !data.matchesLoading;

  const nowMs = Date.now();
  const hiddenLeagueMatchIds = currentSeasonMatches
    .filter(
      (match) =>
        spoilers.has(spoilerKey('football', match.id)) && matchCanAffectStandings(match, nowMs),
    )
    .map((match) => match.id)
    .sort();
  const spoilerScope =
    hiddenLeagueMatchIds.length > 0
      ? `${leagueId}:${currentSeason ?? 'current'}:${hiddenLeagueMatchIds.join(',')}`
      : spoilerCheckUnavailable
        ? `${leagueId}:${currentSeason ?? 'current'}:unverified:${footballSpoilerIds.join(',')}`
        : null;
  const tableGated =
    !waitingForSpoilerCheck && spoilerScope !== null && revealedScope !== spoilerScope;

  const nextKickoffDelay = nextUpcomingKickoffDelayMs(currentSeasonMatches, nowMs);
  useEffect(() => {
    if (nextKickoffDelay === null) return undefined;
    const timer = setTimeout(() => setClockMs(Date.now()), nextKickoffDelay);
    return () => clearTimeout(timer);
  }, [nextKickoffDelay]);

  const retainedResourcesJson = JSON.stringify(
    standings && !error ? [{ source: standings.source, path: standings.path }] : candidateResources,
  );
  useEffect(() => {
    const resources = JSON.parse(retainedResourcesJson) as StandingsResource[];
    const releases = resources.map((resource) => retainResource(resource.source, resource.path));
    return () => {
      for (const release of releases) release();
    };
  }, [retainedResourcesJson]);

  const load = useCallback(
    async (force = false) => {
      const reqId = ++reqIdRef.current;
      abortRef.current?.abort();
      setClockMs(Date.now());
      if (!supported) {
        abortRef.current = null;
        setStored(null);
        setError(null);
        setStale(false);
        setLoading(false);
        return;
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      try {
        const result = await fetchCompetitionStandings(leagueId, {
          force,
          signal: controller.signal,
        });
        if (reqId !== reqIdRef.current) return;
        setClockMs(Date.now());
        setStored({ leagueId, result });
        setStale(result.stale);
      } catch (e) {
        if (reqId !== reqIdRef.current) return;
        setClockMs(Date.now());
        setStored((prev) => (prev && prev.leagueId === leagueId ? prev : null));
        setError(e instanceof Error ? e.message : 'Ошибка загрузки таблицы');
        setStale(true);
      } finally {
        if (reqId === reqIdRef.current) setLoading(false);
      }
    },
    [leagueId, supported],
  );

  useEffect(() => {
    void load(false);
    return () => {
      reqIdRef.current += 1;
      abortRef.current?.abort();
    };
  }, [load]);

  useDataRecovery(
    (key) =>
      candidateResources.some((resource) => key === resourceKey(resource.source, resource.path)),
    () => {
      void load(false);
    },
  );

  const shouldPoll = supported && shouldAutoRefreshStandings(hasLive, currentSeasonMatches, nowMs);

  useEffect(() => {
    if (!shouldPoll) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void load(false);
      }, LIVE_POLL_INTERVAL_MS);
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
        void load(false);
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
  }, [shouldPoll, load]);

  const tables = standings?.groups ?? [];

  return (
    <div className="standings-view">
      <div className="dashboard-head">
        <div>
          <h2 className="screen-title">Текущая таблица</h2>
          <p className="muted small">
            {LEAGUES.find((l) => l.id === leagueId)?.label ??
              standings?.competition ??
              data.leagues.find((l) => l.id === leagueId)?.name ??
              'Лига'}{' '}
            · текущий сезон
          </p>
        </div>
        <div className="dashboard-head-actions">
          {hasLive && !tableGated && !waitingForSpoilerCheck && (
            <Badge variant="live">Включая идущие матчи</Badge>
          )}
          <Button
            variant="quiet"
            onClick={() => void load(true)}
            disabled={!supported}
            busy={loading}
            icon={<RefreshCw size={14} aria-hidden="true" />}
          >
            Обновить
          </Button>
        </div>
      </div>

      {!supported && (
        <EmptyBlock
          title="Таблица недоступна для этой лиги"
          message="Таблицы доступны для Premier League, Ла Лиги, Серии A, Бундеслиги, Лиги 1 и MLS."
        />
      )}

      {supported && ((loading && !standings) || (waitingForSpoilerCheck && standings !== null)) && (
        <LoadingBlock label="Загрузка таблицы…" rows={6} />
      )}
      {supported && error && !standings && (
        <ErrorBlock title="Таблица недоступна" message={error} onRetry={() => void load(true)} />
      )}
      {supported && error && standings && (
        <div className="standings-refresh-warning" role="status" title={error}>
          <Badge variant="warning">Не удалось обновить таблицу · показаны прежние данные</Badge>
        </div>
      )}

      {tableGated && tables.length > 0 && (
        <EmptyState
          className="spoiler-gate"
          icon={<EyeOff size={20} />}
          title="Таблица скрыта"
          message={
            spoilerCheckUnavailable
              ? 'Не удалось проверить скрытые матчи этой лиги — таблица скрыта, чтобы не раскрыть результат.'
              : 'В этой лиге есть матчи со скрытым счётом — таблица может раскрыть их результат.'
          }
          action={
            <Button small onClick={() => setRevealedScope(spoilerScope)}>
              Показать таблицу
            </Button>
          }
        />
      )}

      {!tableGated &&
        !waitingForSpoilerCheck &&
        tables.map((table, i) => (
          <Panel key={i} className="standings-panel">
            {table.name && <h2 className="ui-panel__title">{table.name}</h2>}
            <StandingsTable
              ariaLabel={table.name ?? 'Турнирная таблица'}
              rows={table.rows.map((row) => leagueRow(row, currentSeasonTeams, data))}
              onTeam={(row) => row.teamId && onOpenTeam(row.teamId)}
            />
          </Panel>
        ))}

      {standings && !waitingForSpoilerCheck && tables.length === 0 && (
        <EmptyBlock title="Пустая таблица" message="Источник вернул таблицу без строк." />
      )}

      <SourceLine sources={[activeSource]} fetchedAt={fetchedAt} stale={stale && !!standings} />
    </div>
  );
}

function leagueRow(
  row: StandingRow,
  currentSeasonTeams: readonly TeamCatalogueEntry[],
  data: UseFootballResult,
): StandingsTableRow {
  const team = matchTeam(row.team, currentSeasonTeams, data);
  return {
    position: row.position,
    team: team?.name ?? row.team,
    logo: team?.image_url ?? row.logo,
    played: row.played,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    goalsFor: row.goalsFor,
    goalsAgainst: row.goalsAgainst,
    goalDifference: row.goalDifference,
    points: row.points,
    teamId: team?.id,
    disabled: !team?.id,
    teamNote: team?.id ? 'Открыть команду' : 'Для этого клуба нет страницы',
    promo: row.promo,
    live: row.live,
  };
}

function findUniqueClub(
  name: string,
  teams: readonly TeamCatalogueEntry[],
): TeamCatalogueEntry | undefined {
  const target = clubKey(name);
  if (!target) return undefined;
  const candidates = teams.filter((team) => clubKey(team.name) === target);
  return candidates.length === 1 ? candidates[0] : undefined;
}

function matchTeam(
  name: string,
  currentSeasonTeams: readonly TeamCatalogueEntry[],
  data: UseFootballResult,
): TeamCatalogueEntry | undefined {
  if (currentSeasonTeams.length > 0) {
    const currentMatch = findUniqueClub(name, currentSeasonTeams);
    if (currentMatch) return currentMatch;
  }
  const leagueScoped = (data.teams ?? []).filter((team) => team.leagueId === data.selectedLeagueId);
  if (leagueScoped.length > 0) {
    const scopedMatch = findUniqueClub(name, leagueScoped);
    if (scopedMatch) return scopedMatch;
  }
  const fallback = data.leagueTeams.length ? data.leagueTeams : data.teams;
  return findUniqueClub(name, fallback ?? []);
}

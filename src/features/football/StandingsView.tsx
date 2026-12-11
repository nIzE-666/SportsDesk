import { EyeOff, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TeamBadge from '../../components/TeamBadge';
import { LEAGUES } from '../../lib/navigationMetadata';
import { resourceKey, retainResource } from '../../lib/resourceHealth';
import { useDataRecovery } from '../../lib/useDataRecovery';
import { LoadingBlock, ErrorBlock, EmptyBlock } from '../../components/StateViews';
import { SourceLine } from '../../components/SourceLine';
import { Badge, Button, EmptyState, Panel } from '../../kit';
import { classifyMatchStatus, teamMatchesFavorite } from '../../lib/sportsIdentity';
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
import type { MatchSummary } from './types';
import type { TeamCatalogueEntry, UseFootballResult } from './useFootballData';
import './standingsTable.css';

const LIVE_POLL_INTERVAL_MS = 30_000;
const LIVE_ROW_LABEL = 'Матч идёт — очки обновляются в реальном времени';
const FORM_WINDOW = 5;

export type StandingsFormToken = 'W' | 'D' | 'L' | '?';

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
  /** Recent 5-match form (oldest -> newest); `'?'` masks spoiler-protected matches. */
  form?: readonly StandingsFormToken[];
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

export type StandingsZoneTone =
  'direct' | 'qualification' | 'conference' | 'playoff' | 'relegation-playoff' | 'relegation';

export interface StandingsZone {
  from: number;
  to: number;
  tone: StandingsZoneTone;
  label?: string;
}

export interface StandingsLegendItem {
  tone: StandingsZoneTone;
  range: string;
  label: string;
}

const FALLBACK_LEAGUE_ZONES: Readonly<Record<string, readonly StandingsZone[]>> = {
  // Premier League (20 teams)
  l_4WFCIZ: [
    { from: 1, to: 4, tone: 'direct', label: 'Лига чемпионов' },
    { from: 5, to: 5, tone: 'qualification', label: 'Лига Европы' },
    { from: 6, to: 6, tone: 'conference', label: 'Лига конференций' },
    { from: 18, to: 20, tone: 'relegation', label: 'Вылет в Чемпионшип' },
  ],
  // La Liga (20 teams)
  l_0ErfuF: [
    { from: 1, to: 4, tone: 'direct', label: 'Лига чемпионов' },
    { from: 5, to: 5, tone: 'qualification', label: 'Лига Европы' },
    { from: 6, to: 6, tone: 'conference', label: 'Лига конференций' },
    { from: 18, to: 20, tone: 'relegation', label: 'Вылет в Сегунду' },
  ],
  // Serie A (20 teams)
  l_0ALvwF: [
    { from: 1, to: 4, tone: 'direct', label: 'Лига чемпионов' },
    { from: 5, to: 5, tone: 'qualification', label: 'Лига Европы' },
    { from: 6, to: 6, tone: 'conference', label: 'Лига конференций' },
    { from: 18, to: 20, tone: 'relegation', label: 'Вылет в Серию B' },
  ],
  // Bundesliga (18 teams)
  l_1Isor4: [
    { from: 1, to: 4, tone: 'direct', label: 'Лига чемпионов' },
    { from: 5, to: 5, tone: 'qualification', label: 'Лига Европы' },
    { from: 6, to: 6, tone: 'conference', label: 'Лига конференций' },
    { from: 16, to: 16, tone: 'relegation-playoff', label: 'Стыковые матчи за место в лиге' },
    { from: 17, to: 18, tone: 'relegation', label: 'Вылет во Вторую Бундеслигу' },
  ],
  // Ligue 1 (18 teams)
  l_3FJFUl: [
    { from: 1, to: 3, tone: 'direct', label: 'Лига чемпионов' },
    { from: 4, to: 4, tone: 'qualification', label: 'Квалификация ЛЧ' },
    { from: 5, to: 5, tone: 'qualification', label: 'Лига Европы' },
    { from: 6, to: 6, tone: 'conference', label: 'Лига конференций' },
    { from: 16, to: 16, tone: 'relegation-playoff', label: 'Стыковые матчи за место в лиге' },
    { from: 17, to: 18, tone: 'relegation', label: 'Вылет в Лигу 2' },
  ],
  // MLS
  l_0eg6C9: [
    { from: 1, to: 7, tone: 'direct', label: 'Плей-офф MLS' },
    { from: 8, to: 9, tone: 'playoff', label: 'Стыковой раунд (Wild Card)' },
  ],
};

function classifyPromo(rawPromo: string): { tone: StandingsZoneTone; label: string } | null {
  const promo = rawPromo.trim();
  if (!promo) return null;
  if (/relegation.*play|play.*relegation|стык.*вылет|переходн/i.test(promo)) {
    return { tone: 'relegation-playoff', label: 'Стыковые матчи за место в лиге' };
  }
  if (/relegation|вылет|понижен/i.test(promo)) {
    return { tone: 'relegation', label: 'Вылет' };
  }
  if (/champions league.*qual|квалиф.*чемпионов/i.test(promo)) {
    return { tone: 'qualification', label: 'Квалификация ЛЧ' };
  }
  if (/champions league|лига чемпионов/i.test(promo)) {
    return { tone: 'direct', label: 'Лига чемпионов' };
  }
  if (/europa league|лига европы/i.test(promo)) {
    return { tone: 'qualification', label: 'Лига Европы' };
  }
  if (/conference league|лига конференций/i.test(promo)) {
    return { tone: 'conference', label: 'Лига конференций' };
  }
  if (/wild\s*card|play-?in|стык/i.test(promo)) {
    return { tone: 'playoff', label: 'Стыковые матчи' };
  }
  if (/final series|play-?offs?|плей-офф|next round|1\/8/i.test(promo)) {
    return { tone: 'direct', label: 'Плей-офф' };
  }
  return { tone: 'direct', label: promo };
}

function rangeLabel(from: number, to: number): string {
  return from === to ? String(from) : `${from}–${to}`;
}

export function resolveLeagueZones(
  leagueId: string,
  rows: readonly Pick<StandingRow, 'position' | 'promo'>[],
): { zones: StandingsZone[]; legend: StandingsLegendItem[] } {
  if (rows.length === 0) return { zones: [], legend: [] };

  const sorted = [...rows].sort((a, b) => a.position - b.position);
  const parsedZones: StandingsZone[] = [];
  for (const row of sorted) {
    if (!row.promo) continue;
    const classified = classifyPromo(row.promo);
    if (!classified) continue;
    const last = parsedZones[parsedZones.length - 1];
    if (
      last &&
      last.tone === classified.tone &&
      last.label === classified.label &&
      row.position <= last.to + 1
    ) {
      last.to = Math.max(last.to, row.position);
    } else {
      parsedZones.push({
        from: row.position,
        to: row.position,
        tone: classified.tone,
        label: classified.label,
      });
    }
  }

  const zones =
    parsedZones.length > 0
      ? parsedZones
      : (FALLBACK_LEAGUE_ZONES[leagueId] ?? []).map((zone) => ({ ...zone }));

  const legend: StandingsLegendItem[] = zones
    .filter((zone) => Boolean(zone.label))
    .map((zone) => ({
      tone: zone.tone,
      range: rangeLabel(zone.from, zone.to),
      label: zone.label!,
    }));

  return { zones, legend };
}

function zoneOf(position: number, zones: readonly StandingsZone[]) {
  return zones.find((zone) => position >= zone.from && position <= zone.to);
}

const FORM_DISPLAY: Record<StandingsFormToken, { text: string; title: string; className: string }> =
  {
    W: { text: 'В', title: 'Победа', className: 'standings-form__pill--w' },
    D: { text: 'Н', title: 'Ничья', className: 'standings-form__pill--d' },
    L: { text: 'П', title: 'Поражение', className: 'standings-form__pill--l' },
    '?': { text: '?', title: 'Результат скрыт', className: 'standings-form__pill--hidden' },
  };

export function StandingsZoneLegend({ items }: { items: readonly StandingsLegendItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="standings-legend" aria-label="Условные обозначения таблицы">
      {items.map((item) => (
        <span key={`${item.range}:${item.label}`} className="standings-legend__item">
          <span
            className={`standings-legend__dot standings-legend__dot--${item.tone}`}
            aria-hidden="true"
          />
          <span>
            <strong>{item.range}</strong> — {item.label}
          </span>
        </span>
      ))}
    </div>
  );
}

/**
 * The one table of the app: a sticky header, badges, the favourite row and the
 * optional qualification and relegation zones. League, Champions League and
 * cup group tables all use it.
 */
export function StandingsTable({
  rows,
  zones = [],
  showForm,
  onTeam,
  ariaLabel,
}: {
  rows: readonly StandingsTableRow[];
  zones?: readonly StandingsZone[];
  showForm?: boolean;
  onTeam?: (row: StandingsTableRow) => void;
  ariaLabel?: string;
}) {
  const { favoriteTeamNames } = useFavorites();
  const hasFormColumn = showForm ?? rows.some((row) => row.form !== undefined);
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
            {hasFormColumn && <th className="standings-table__form-col">Форма</th>}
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
                <td className="ui-table__num standings-table__points">
                  <strong>{row.points ?? '—'}</strong>
                </td>
                {hasFormColumn && (
                  <td className="standings-table__form-col">
                    {row.form && row.form.length > 0 ? (
                      <span className="standings-form">
                        {row.form.map((token, idx) => {
                          const display = FORM_DISPLAY[token];
                          return (
                            <span
                              key={idx}
                              className={`standings-form__pill ${display.className}`}
                              title={display.title}
                              aria-label={display.title}
                            >
                              {display.text}
                            </span>
                          );
                        })}
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                )}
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
        tables.map((table, i) => {
          const { zones, legend } = resolveLeagueZones(leagueId, table.rows);
          const showForm = currentSeasonMatches.length > 0;
          return (
            <Panel key={i} className="standings-panel">
              {table.name && <h2 className="ui-panel__title">{table.name}</h2>}
              <StandingsTable
                ariaLabel={table.name ?? 'Турнирная таблица'}
                zones={zones}
                showForm={showForm}
                rows={table.rows.map((row) =>
                  leagueRow(row, currentSeasonTeams, data, currentSeasonMatches, spoilers, nowMs),
                )}
                onTeam={(row) => row.teamId && onOpenTeam(row.teamId)}
              />
              <StandingsZoneLegend items={legend} />
            </Panel>
          );
        })}

      {standings && !waitingForSpoilerCheck && tables.length === 0 && (
        <EmptyBlock title="Пустая таблица" message="Источник вернул таблицу без строк." />
      )}

      <SourceLine sources={[activeSource]} fetchedAt={fetchedAt} stale={stale && !!standings} />
    </div>
  );
}

function matchTimestamp(match: MatchSummary): number | null {
  const raw = match.time_utc ?? match.date;
  if (!raw) return null;
  const parsed = /^\d{4}-\d{2}-\d{2}$/u.test(raw)
    ? Date.parse(`${raw}T12:00:00Z`)
    : Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function computeTeamStandingsForm(
  teamId: string | undefined,
  teamName: string,
  matches: readonly MatchSummary[],
  spoilers: ReadonlySet<string>,
  nowMs: number,
): StandingsFormToken[] | undefined {
  if (matches.length === 0) return undefined;
  const targetKey = clubKey(teamName);
  const candidates: Array<{ match: MatchSummary; isHome: boolean; hidden: boolean; ts: number }> =
    [];
  let hasUndatedHiddenMatch = false;

  for (const match of matches) {
    if (!match?.home_team || !match?.away_team) continue;
    let isHome: boolean | null = null;
    if (teamId && match.home_team.id === teamId) isHome = true;
    else if (teamId && match.away_team.id === teamId) isHome = false;
    else if (targetKey) {
      if (clubKey(match.home_team.name) === targetKey) isHome = true;
      else if (clubKey(match.away_team.name) === targetKey) isHome = false;
    }
    if (isHome === null) continue;

    const hidden = spoilers.has(spoilerKey('football', match.id));
    const state = classifyMatchStatus(match.status, match.status_text);
    const affects = matchCanAffectStandings(match, nowMs);
    if (state !== 'finished' && !(hidden && affects)) continue;
    if (!hidden && (match.score_home == null || match.score_away == null)) continue;

    const ts = matchTimestamp(match);
    if (ts === null) {
      if (hidden) hasUndatedHiddenMatch = true;
      continue;
    }
    candidates.push({ match, isHome, hidden, ts });
  }

  // Fail-closed: if a hidden match of this team lacks a timestamp, we cannot know its slot.
  if (hasUndatedHiddenMatch) return ['?'];
  if (candidates.length === 0) return undefined;

  candidates.sort((a, b) => b.ts - a.ts || a.match.id.localeCompare(b.match.id));
  const recent = candidates.slice(0, FORM_WINDOW).reverse();

  return recent.map(({ match, isHome, hidden }): StandingsFormToken => {
    if (hidden) return '?';
    const own = (isHome ? match.score_home : match.score_away) ?? 0;
    const opp = (isHome ? match.score_away : match.score_home) ?? 0;
    if (own > opp) return 'W';
    if (own < opp) return 'L';
    return 'D';
  });
}

function leagueRow(
  row: StandingRow,
  currentSeasonTeams: readonly TeamCatalogueEntry[],
  data: UseFootballResult,
  currentSeasonMatches: readonly MatchSummary[],
  spoilers: ReadonlySet<string>,
  nowMs: number,
): StandingsTableRow {
  const team = matchTeam(row.team, currentSeasonTeams, data);
  const resolvedName = team?.name ?? row.team;
  return {
    position: row.position,
    team: resolvedName,
    logo: team?.image_url ?? row.logo,
    played: row.played,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    goalsFor: row.goalsFor,
    goalsAgainst: row.goalsAgainst,
    goalDifference: row.goalDifference,
    points: row.points,
    form: computeTeamStandingsForm(team?.id, resolvedName, currentSeasonMatches, spoilers, nowMs),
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

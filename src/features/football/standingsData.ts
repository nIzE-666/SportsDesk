import { api } from '../../lib/bridge';
import { clearResourceFailure } from '../../lib/resourceHealth';
import { classifyMatchStatus } from '../../lib/sportsIdentity';
import type { MatchSummary } from './types';

export type StandingsSource = 'livescore' | 'sportscore';

export interface StandingsResource {
  source: StandingsSource;
  path: string;
}

export interface StandingRow {
  position: number;
  team: string;
  logo?: string;
  slug?: string;
  played: number | null;
  wins: number | null;
  draws: number | null;
  losses: number | null;
  goalsFor: number | null;
  goalsAgainst: number | null;
  goalDifference: number | null;
  points: number | null;
  promo?: string;
  live: boolean;
}

export interface StandingGroup {
  name?: string;
  rows: StandingRow[];
}

export interface StandingsResult {
  competition?: string;
  groups: StandingGroup[];
  source: StandingsSource;
  path: string;
  fetchedAt: string | null;
  stale: boolean;
  hasLive: boolean;
}

interface StandingsConfig {
  liveScorePath?: string;
  sportScoreSlug: string;
}

const STANDINGS_BY_COMPETITION: Record<string, StandingsConfig> = {
  l_4WFCIZ: {
    liveScorePath: 'stage/soccer/england/premier-league/0?MD=1',
    sportScoreSlug: 'english-premier-league',
  },
  l_0ErfuF: {
    liveScorePath: 'stage/soccer/spain/laliga/0?MD=1',
    sportScoreSlug: 'spanish-la-liga',
  },
  l_0ALvwF: {
    liveScorePath: 'stage/soccer/italy/serie-a/0?MD=1',
    sportScoreSlug: 'italian-serie-a',
  },
  l_1Isor4: {
    liveScorePath: 'stage/soccer/germany/bundesliga/0?MD=1',
    sportScoreSlug: 'bundesliga',
  },
  l_3FJFUl: {
    liveScorePath: 'stage/soccer/france/ligue-1/0?MD=1',
    sportScoreSlug: 'french-ligue-1',
  },
  l_0eg6C9: {
    sportScoreSlug: 'united-states-major-league-soccer',
  },
  l_0bfbkO: {
    liveScorePath: 'stage/soccer/champions-league/league-stage/0?MD=1',
    sportScoreSlug: 'uefa-champions-league',
  },
  l_38d9HA: {
    liveScorePath: 'stage/soccer/europa-league/league-stage/0?MD=1',
    sportScoreSlug: 'uefa-europa-league',
  },
  l_2WZ2tt: {
    liveScorePath: 'stage/soccer/conference-league/league-stage/0?MD=1',
    sportScoreSlug: 'uefa-europa-conference-league',
  },
};

const STANDINGS_BY_SLUG: Record<string, StandingsConfig> = Object.fromEntries(
  Object.values(STANDINGS_BY_COMPETITION).map((config) => [config.sportScoreSlug, config]),
);

const LIVESCORE_IMG_BASE = 'https://lsm-static-prod.livescore.com/medium/';
const RECENT_KICKOFF_WINDOW_MS = 3 * 60 * 60 * 1000;
const MAX_KICKOFF_TIMER_MS = 24 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function asInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) ? parsed : null;
  }
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * LiveScore crest URLs are served over HTTPS (`tauri.conf.json` allows `img-src 'self' https: data:`).
 * PitchAPI catalogue crests take precedence in the views; this serves only as a fallback crest.
 */
function liveScoreLogoUrl(raw: unknown): string | undefined {
  const value = asString(raw);
  if (!value || /\s/.test(value) || value.includes('\\')) return undefined;
  if (/^https:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' ? parsed.toString() : undefined;
    } catch {
      return undefined;
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) return undefined;
  if (value.startsWith('/') || value.includes('..') || value.includes('//')) return undefined;
  return `${LIVESCORE_IMG_BASE}${value}`;
}

export function sportScoreStandingsPath(slug: string): string {
  return `standings/?sport=football&slug=${encodeURIComponent(slug)}`;
}

function resolveConfig(competitionIdOrSlug: string): StandingsConfig | undefined {
  return STANDINGS_BY_COMPETITION[competitionIdOrSlug] ?? STANDINGS_BY_SLUG[competitionIdOrSlug];
}

export function hasStandingsFor(competitionIdOrSlug: string): boolean {
  return resolveConfig(competitionIdOrSlug) !== undefined;
}

export function standingsPrimaryResource(competitionIdOrSlug: string): StandingsResource | null {
  const config = resolveConfig(competitionIdOrSlug);
  if (!config) return null;
  if (config.liveScorePath) {
    return { source: 'livescore', path: config.liveScorePath };
  }
  return {
    source: 'sportscore',
    path: sportScoreStandingsPath(config.sportScoreSlug),
  };
}

export function standingsResourcesFor(competitionIdOrSlug: string): StandingsResource[] {
  const config = resolveConfig(competitionIdOrSlug);
  if (!config) return [];
  const resources: StandingsResource[] = [];
  if (config.liveScorePath) {
    resources.push({ source: 'livescore', path: config.liveScorePath });
  }
  resources.push({
    source: 'sportscore',
    path: sportScoreStandingsPath(config.sportScoreSlug),
  });
  return resources;
}

function parseLiveScoreRow(raw: unknown): StandingRow | undefined {
  if (!isRecord(raw)) return undefined;
  const position = asInt(raw.rnk);
  const team = asString(raw.Tnm);
  if (position === null || !team) return undefined;
  return {
    position,
    team,
    logo: liveScoreLogoUrl(raw.Img),
    played: asInt(raw.pld),
    wins: asInt(raw.win),
    draws: asInt(raw.drw),
    losses: asInt(raw.lst),
    goalsFor: asInt(raw.gf),
    goalsAgainst: asInt(raw.ga),
    goalDifference: asInt(raw.gd),
    points: asInt(raw.pts),
    live: raw.Ipr === 1 || raw.Ipr === true,
  };
}

function pickLiveScoreTable(
  tables: Record<string, unknown>[],
): Record<string, unknown> | undefined {
  const overall = tables.find(
    (table) => table.LTT === 1 && Array.isArray(table.team) && table.team.length > 0,
  );
  if (overall) return overall;
  return tables.find((table) => Array.isArray(table.team) && table.team.length > 0);
}

export function parseLiveScoreStandings(
  payload: unknown,
): { competition?: string; groups: StandingGroup[]; hasLive: boolean } | null {
  if (!isRecord(payload)) return null;
  const stages = asArray(payload.Stages).filter(isRecord);
  if (stages.length === 0) return null;

  let competition: string | undefined;
  const groups: StandingGroup[] = [];

  for (const stage of stages) {
    competition ??= asString(stage.CompN) ?? asString(stage.Snm);
    const leagueTable = isRecord(stage.LeagueTable) ? stage.LeagueTable : undefined;
    const lists = leagueTable ? asArray(leagueTable.L).filter(isRecord) : [];
    for (const entry of lists) {
      const tables = asArray(entry.Tables).filter(isRecord);
      const chosen = pickLiveScoreTable(tables);
      if (!chosen) continue;
      const rows: StandingRow[] = [];
      for (const rawRow of asArray(chosen.team)) {
        const row = parseLiveScoreRow(rawRow);
        if (row) rows.push(row);
      }
      if (rows.length === 0) continue;
      rows.sort((a, b) => a.position - b.position);
      const groupName = asString(chosen.N) ?? asString(entry.N);
      groups.push({ name: groupName, rows });
    }
  }

  if (groups.length === 0) return null;
  const hasLive = groups.some((group) => group.rows.some((row) => row.live));
  return { competition, groups, hasLive };
}

function parseSportScoreRow(raw: unknown): StandingRow | undefined {
  if (!isRecord(raw)) return undefined;
  const team = asString(raw.team);
  const position = asInt(raw.pos ?? raw.position);
  if (!team || position === null) return undefined;
  return {
    position,
    team,
    logo: asString(raw.team_logo ?? raw.logo),
    slug: asString(raw.team_slug ?? raw.slug),
    played: asInt(raw.p ?? raw.played),
    wins: asInt(raw.w ?? raw.wins),
    draws: asInt(raw.d ?? raw.draws),
    losses: asInt(raw.l ?? raw.losses),
    goalsFor: asInt(raw.gf ?? raw.goalsFor),
    goalsAgainst: asInt(raw.ga ?? raw.goalsAgainst),
    goalDifference: asInt(raw.gd ?? raw.goalDifference),
    points: asInt(raw.pts ?? raw.points),
    promo: asString(raw.promo_name ?? raw.promo),
    live: false,
  };
}

export function parseSportScoreStandings(
  payload: unknown,
): { competition?: string; groups: StandingGroup[] } | null {
  if (!isRecord(payload) || !Array.isArray(payload.tables)) return null;
  const tables = payload.tables.filter(isRecord);
  const groups: StandingGroup[] = [];
  for (const table of tables) {
    const rows: StandingRow[] = [];
    for (const rawRow of asArray(table.rows)) {
      const row = parseSportScoreRow(rawRow);
      if (row) rows.push(row);
    }
    rows.sort((a, b) => a.position - b.position);
    groups.push({
      name: asString(table.group),
      rows,
    });
  }
  return {
    competition: asString(payload.competition),
    groups,
  };
}

export interface FetchStandingsOptions {
  force?: boolean;
  automatic?: boolean;
  signal?: AbortSignal;
  /** Fallback SportScore slug when caller passes a raw slug outside the static map. */
  fallbackSlug?: string;
}

export async function fetchCompetitionStandings(
  competitionIdOrSlug: string,
  options: FetchStandingsOptions = {},
): Promise<StandingsResult> {
  const config =
    resolveConfig(competitionIdOrSlug) ??
    (options.fallbackSlug ? { sportScoreSlug: options.fallbackSlug } : undefined);
  if (!config) {
    throw new Error('Таблица недоступна для этой лиги.');
  }

  const apiOptions =
    options.force || options.automatic
      ? {
          ...(options.automatic ? { automatic: true } : {}),
          ...(options.force ? { force: true } : {}),
        }
      : undefined;

  const ssPath = sportScoreStandingsPath(config.sportScoreSlug);
  let liveError: unknown = null;
  let staleLiveResult: StandingsResult | null = null;
  if (config.liveScorePath) {
    try {
      const reply = apiOptions
        ? await api('livescore', config.liveScorePath, apiOptions)
        : await api('livescore', config.liveScorePath);
      const parsed = parseLiveScoreStandings(reply.payload);
      if (parsed) {
        const result: StandingsResult = {
          competition: parsed.competition,
          groups: parsed.groups,
          source: 'livescore',
          path: config.liveScorePath,
          fetchedAt: reply.fetchedAt ?? null,
          stale: Boolean(reply.stale),
          hasLive: parsed.hasLive,
        };
        if (!result.stale) {
          clearResourceFailure('sportscore', ssPath);
          return result;
        }
        staleLiveResult = result;
      }
    } catch (error) {
      liveError = error;
    }
    if (options.signal?.aborted) {
      throw liveError instanceof Error ? liveError : new Error('Запрос таблицы отменён.');
    }
  }

  try {
    const reply = apiOptions
      ? await api('sportscore', ssPath, apiOptions)
      : await api('sportscore', ssPath);
    const parsed = parseSportScoreStandings(reply.payload);
    if (!parsed) {
      throw new Error('Источник не вернул таблицу для этой лиги');
    }
    const ssResult: StandingsResult = {
      competition: parsed.competition,
      groups: parsed.groups,
      source: 'sportscore',
      path: ssPath,
      fetchedAt: reply.fetchedAt ?? null,
      stale: Boolean(reply.stale),
      hasLive: false,
    };
    if (staleLiveResult && ssResult.stale) {
      return staleLiveResult;
    }
    return ssResult;
  } catch (error) {
    if (staleLiveResult) {
      return staleLiveResult;
    }
    throw error;
  }
}

/**
 * True when a match may already affect live standings: finished, live, or a
 * non-cancelled/non-postponed fixture whose kickoff time has passed.
 */
export function matchCanAffectStandings(match: MatchSummary, nowMs = Date.now()): boolean {
  const state = classifyMatchStatus(match.status, match.status_text);
  if (state === 'cancelled' || state === 'postponed') return false;
  if (state === 'finished' || state === 'live') return true;
  const kickoff = match.time_utc ? Date.parse(match.time_utc) : Number.NaN;
  return Number.isFinite(kickoff) && kickoff <= nowMs;
}

/**
 * Milliseconds until the earliest hidden non-terminal fixture kicks off (within 24h),
 * so standings can re-evaluate spoiler gating as soon as kickoff passes.
 */
export function nextHiddenKickoffDelayMs(
  matches: readonly MatchSummary[],
  isHidden: (matchId: string) => boolean,
  nowMs = Date.now(),
): number | null {
  let soonest: number | null = null;
  for (const match of matches) {
    if (!isHidden(match.id)) continue;
    const state = classifyMatchStatus(match.status, match.status_text);
    if (
      state === 'finished' ||
      state === 'live' ||
      state === 'cancelled' ||
      state === 'postponed'
    ) {
      continue;
    }
    const kickoff = match.time_utc ? Date.parse(match.time_utc) : Number.NaN;
    if (!Number.isFinite(kickoff)) continue;
    const delay = kickoff - nowMs;
    if (delay > 0 && delay <= MAX_KICKOFF_TIMER_MS && (soonest === null || delay < soonest)) {
      soonest = delay;
    }
  }
  return soonest;
}

/**
 * Milliseconds until the earliest upcoming non-terminal fixture kicks off (within 24h),
 * so standings can wake 30s live polling and re-evaluate spoiler gating at kickoff.
 */
export function nextUpcomingKickoffDelayMs(
  matches: readonly MatchSummary[],
  nowMs = Date.now(),
): number | null {
  return nextHiddenKickoffDelayMs(matches, () => true, nowMs);
}

/**
 * Standings need periodic 30s updates while LiveScore reports live rows, a match
 * is classified as live, or a non-finished match kicked off within the last 3 hours.
 */
export function shouldAutoRefreshStandings(
  hasLive: boolean,
  matches: readonly MatchSummary[],
  nowMs = Date.now(),
): boolean {
  if (hasLive) return true;
  return matches.some((match) => {
    const state = classifyMatchStatus(match.status, match.status_text);
    if (state === 'live') return true;
    if (state === 'finished' || state === 'cancelled' || state === 'postponed') return false;
    const kickoff = match.time_utc ? Date.parse(match.time_utc) : Number.NaN;
    if (!Number.isFinite(kickoff)) return false;
    const elapsed = nowMs - kickoff;
    return elapsed >= 0 && elapsed < RECENT_KICKOFF_WINDOW_MS;
  });
}

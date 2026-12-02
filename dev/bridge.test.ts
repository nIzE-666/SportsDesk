import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { __resetApiCacheForTest, handleApi, ttlFor, validLiveScorePath, validPath } from './bridge';

describe('livescore bridge paths', () => {
  it('accepts the date/live lists, stage standings and numeric soccer detail endpoints only', () => {
    for (const path of [
      'date/soccer/20261108/-12?MD=1',
      'date/soccer/20261108/0?MD=1',
      'date/soccer/20261108/14?MD=1',
      'live/soccer/-12?MD=1',
      'live/soccer/0?MD=1',
      'live/soccer/14?MD=1',
      'scoreboard/soccer/1873661',
      'incidents/soccer/1873661',
      'statistics/soccer/1873661',
      'lineups/soccer/1873661',
      'stage/soccer/england/premier-league/0?MD=1',
      'stage/soccer/spain/laliga/0?MD=1',
      'stage/soccer/italy/serie-a/0?MD=1',
      'stage/soccer/germany/bundesliga/0?MD=1',
      'stage/soccer/france/ligue-1/0?MD=1',
      'stage/soccer/champions-league/league-stage/0?MD=1',
      'stage/soccer/europa-league/league-stage/0?MD=1',
      'stage/soccer/conference-league/league-stage/0?MD=1',
    ]) {
      expect(validLiveScorePath(path), path).toBe(true);
      expect(validPath('livescore', path), path).toBe(true);
    }
    for (const path of [
      'date/soccer/20261108/15?MD=1',
      'date/soccer/20261108/-13?MD=1',
      'date/soccer/20261108/9',
      'date/soccer/20261108/9?MD=2',
      'date/soccer/20261108/9?MD=1&x=1',
      'date/soccer/20261308/9?MD=1',
      'date/soccer/2026118/9?MD=1',
      'date/soccer/20261108/+9?MD=1',
      'date/soccer/20261108/9.0?MD=1',
      'date/soccer/20261108/9/extra?MD=1',
      'live/soccer/9?MD=1&x=1',
      'live/soccer/15?MD=1',
      'live/soccer/9',
      'live/soccer/+9?MD=1',
      'live/soccer/9.0?MD=1',
      'live/soccer/9/extra?MD=1',
      'live/rugby/9?MD=1',
      'incidents/soccer/abc',
      'incidents/soccer/1873661?x=1',
      'incidents/rugby/1873661',
      'statistics/soccer/',
      'stage/soccer/England/premier-league/0?MD=1',
      'stage/soccer/england/Premier-League/0?MD=1',
      'stage/soccer//premier-league/0?MD=1',
      'stage/soccer/england//0?MD=1',
      'stage/soccer/../premier-league/0?MD=1',
      'stage/soccer/england/premier-league/1?MD=1',
      'stage/soccer/england/premier-league/0',
      'stage/soccer/england/premier-league/0?MD=2',
      'stage/soccer/england/premier-league/0?MD=1&x=1',
      'stage/soccer/england/premier-league/extra/0?MD=1',
      'stage/rugby/england/premier-league/0?MD=1',
      'stage/soccer/eng_land/premier-league/0?MD=1',
      `stage/soccer/${'a'.repeat(65)}/premier-league/0?MD=1`,
    ]) {
      expect(validLiveScorePath(path), path).toBe(false);
      expect(validPath('livescore', path), path).toBe(false);
    }
  });

  it('does not narrow the other sources', () => {
    expect(validPath('espn', 'eng.1/scoreboard?dates=20261108')).toBe(true);
    expect(validPath('espn', 'eng.1/summary?event=401879233')).toBe(true);
    expect(validPath('pitch', 'leagues/l_4WFCIZ/matches?status=all')).toBe(true);
    expect(validPath('livescore', 'eng.1/scoreboard?dates=20261108')).toBe(false);
  });
});

describe('livescore cache times', () => {
  it('keeps days for ten minutes, lineups for one minute, live stage tables for 25 seconds and idle tables for 2 minutes', () => {
    expect(ttlFor('livescore', 'date/soccer/20261108/9?MD=1', {})).toBe(600_000);
    expect(ttlFor('livescore', 'live/soccer/9?MD=1', {})).toBe(15_000);
    expect(ttlFor('livescore', 'incidents/soccer/1873661', {})).toBe(15_000);
    expect(ttlFor('livescore', 'statistics/soccer/1873661', {})).toBe(15_000);
    expect(ttlFor('livescore', 'lineups/soccer/1873661', {})).toBe(60_000);
    const stagePath = 'stage/soccer/england/premier-league/0?MD=1';
    expect(
      ttlFor('livescore', stagePath, {
        Stages: [{ LeagueTable: { L: [{ Tables: [{ team: [{ Ipr: 0 }, { Ipr: 1 }] }] }] } }],
      }),
    ).toBe(25_000);
    expect(
      ttlFor('livescore', stagePath, {
        Stages: [{ LeagueTable: { L: [{ Tables: [{ team: [{ Ipr: true }] }] }] } }],
      }),
    ).toBe(25_000);
    expect(
      ttlFor('livescore', stagePath, {
        Stages: [{ LeagueTable: { L: [{ Tables: [{ team: [{ Ipr: 0 }] }] }] } }],
      }),
    ).toBe(120_000);
    expect(ttlFor('livescore', stagePath, {})).toBe(120_000);
    expect(ttlFor('sportscore', 'standings/?sport=football&slug=english-premier-league', {})).toBe(
      120_000,
    );
    expect(
      ttlFor('sportscore', 'standings/?sport=football&slug=united-states-major-league-soccer', {}),
    ).toBe(120_000);
    expect(ttlFor('jolpica', '2026/driverStandings.json', {})).toBe(15 * 60_000);
    expect(ttlFor('espn', 'eng.1/scoreboard?dates=20261108', {})).toBe(20_000);
    expect(ttlFor('espn', 'eng.1/summary?event=401879233', {})).toBe(15_000);
  });
});

describe('dev bridge force cache bypass', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-22T12:00:00Z'));
    __resetApiCacheForTest();
  });

  afterEach(() => {
    __resetApiCacheForTest();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function callApi(source: string, path: string, force = false) {
    const q = new URLSearchParams({ source, path });
    if (force) q.set('force', '1');
    const url = new URL(`http://127.0.0.1:1420/bridge/api?${q.toString()}`);
    let statusCode = 0;
    let body = '';
    const res = {
      setHeader: vi.fn(),
      set statusCode(code: number) {
        statusCode = code;
      },
      get statusCode() {
        return statusCode;
      },
      end(chunk: string) {
        body = chunk;
      },
    } as unknown as ServerResponse;
    await handleApi({} as IncomingMessage, res, url);
    return { statusCode, json: JSON.parse(body) as Record<string, unknown> };
  }

  it('bypasses TTL after 5s floor, obeys anti-spam floor under 5s, and falls back to stale cache on error', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 1 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 2 }), { status: 200 }))
      .mockRejectedValueOnce(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);

    const path = 'standings/?sport=football&slug=english-premier-league';
    const first = await callApi('sportscore', path, false);
    expect(first.statusCode).toBe(200);
    expect(first.json.payload).toEqual({ version: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within 5s anti-spam floor, even force=1 serves cache.
    vi.advanceTimersByTime(3_000);
    const throttled = await callApi('sportscore', path, true);
    expect(throttled.json.payload).toEqual({ version: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // At 10s (< 2m TTL, >= 5s floor): non-force serves cache, force=1 fetches upstream.
    vi.advanceTimersByTime(7_000);
    const stillCached = await callApi('sportscore', path, false);
    expect(stillCached.json.payload).toEqual({ version: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const forced = await callApi('sportscore', path, true);
    expect(forced.json.payload).toEqual({ version: 2 });
    expect(forced.json.stale).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // After another 6s, upstream error on force=1 falls back to stale cached entry.
    vi.advanceTimersByTime(6_000);
    const fallback = await callApi('sportscore', path, true);
    expect(fallback.statusCode).toBe(200);
    expect(fallback.json.payload).toEqual({ version: 2 });
    expect(fallback.json.stale).toBe(true);
    expect((fallback.json.failure as { code: string }).code).toBe('Upstream');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

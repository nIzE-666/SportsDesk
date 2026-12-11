// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetBridgeCacheForTest, api, RESPONSE_CACHE_MAX_ENTRIES, rpc } from './bridge';
import { __resetForTest } from './resourceHealth';
import * as searchIndex from './searchIndex';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-16T12:00:00Z'));
  localStorage.clear();
  __resetForTest();
  __resetBridgeCacheForTest();
});

afterEach(() => {
  __resetBridgeCacheForTest();
  __resetForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('bridge response memo and search-index deduplication', () => {
  it('memoizes fresh non-live replies for 5 seconds and refetches after TTL expiry', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          payload: { data: { leagues: [] } },
          source: 'pitch',
          fetchedAt: '2026-11-16T12:00:00Z',
          stale: false,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const first = await api('pitch', 'leagues');
    const second = await api('pitch', 'leagues');
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4_999);
    await api('pitch', 'leagues');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await api('pitch', 'leagues');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never caches stale replies, live endpoints, date endpoints or rpc commands', async () => {
    const fetchMock = vi.fn().mockImplementation((input: string) => {
      if (input === '/bridge/command') return Promise.resolve(jsonResponse({ ok: true }));
      const stale = input.includes('stale-test');
      return Promise.resolve(
        jsonResponse({
          payload: [],
          source: 'test',
          fetchedAt: '2026-11-16T12:00:00Z',
          stale,
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    await api('pitch', 'stale-test');
    await api('pitch', 'stale-test');
    await api('livescore', 'live/soccer/0?MD=1');
    await api('livescore', 'live/soccer/0?MD=1');
    await api('espn', 'eng.1/scoreboard?dates=20261116');
    await api('espn', 'eng.1/scoreboard?dates=20261116');
    await api('espn', 'eng.1/summary?event=123');
    await api('espn', 'eng.1/summary?event=123');
    await api('pitch', 'date/2026-11-16?status=all');
    await api('pitch', 'date/2026-11-16?status=all');
    await rpc('ping');
    await rpc('ping');

    expect(fetchMock).toHaveBeenCalledTimes(12);
  });

  it('bounds the response cache to 192 entries using LRU eviction', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          payload: { ok: true },
          source: 'jolpica',
          fetchedAt: '2026-11-16T12:00:00Z',
          stale: false,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    expect(RESPONSE_CACHE_MAX_ENTRIES).toBe(192);
    for (let i = 0; i < RESPONSE_CACHE_MAX_ENTRIES; i += 1) {
      await api('jolpica', `resource-${i}.json`);
    }
    expect(fetchMock).toHaveBeenCalledTimes(RESPONSE_CACHE_MAX_ENTRIES);

    // Touch resource-0 so resource-1 becomes the oldest.
    await api('jolpica', 'resource-0.json');
    expect(fetchMock).toHaveBeenCalledTimes(RESPONSE_CACHE_MAX_ENTRIES);

    // Adding one entry past capacity evicts resource-1, not resource-0.
    await api('jolpica', `resource-${RESPONSE_CACHE_MAX_ENTRIES}.json`);
    expect(fetchMock).toHaveBeenCalledTimes(RESPONSE_CACHE_MAX_ENTRIES + 1);

    await api('jolpica', 'resource-0.json');
    expect(fetchMock).toHaveBeenCalledTimes(RESPONSE_CACHE_MAX_ENTRIES + 1);

    await api('jolpica', 'resource-1.json');
    expect(fetchMock).toHaveBeenCalledTimes(RESPONSE_CACHE_MAX_ENTRIES + 2);
  });

  it('uses an extended TTL for immutable/historical queries while keeping force: true bypass', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          payload: { ok: true },
          source: 'openf1',
          fetchedAt: '2026-11-16T12:00:00Z',
          stale: false,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api('openf1', 'laps?session_key=9158');
    await api('jolpica', '2024/driverStandings.json');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Past the 5s default TTL, immutable/historical entries remain cached.
    await vi.advanceTimersByTimeAsync(30_000);
    await api('openf1', 'laps?session_key=9158');
    await api('jolpica', '2024/driverStandings.json');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // force: true still bypasses immediately.
    await api('openf1', 'laps?session_key=9158', { force: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('deduplicates indexSportsPayload for identical (source, path, fetchedAt) and re-indexes on change', async () => {
    const indexSpy = vi.spyOn(searchIndex, 'indexSportsPayload');
    let fetchedAt = '2026-11-16T12:00:00Z';
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          payload: { data: { matches: [] } },
          source: 'pitch',
          fetchedAt,
          stale: false,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    // pitch:date/* bypasses response memo so both calls hit fetch, but same fetchedAt skips re-indexing.
    await api('pitch', 'date/2026-11-16?status=all');
    await api('pitch', 'date/2026-11-16?status=all');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(indexSpy).toHaveBeenCalledTimes(1);

    // New fetchedAt triggers indexing again.
    fetchedAt = '2026-11-16T12:05:00Z';
    await api('pitch', 'date/2026-11-16?status=all');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(indexSpy).toHaveBeenCalledTimes(2);
  });

  it('invalidates cached entries when the global fetch mock is replaced between tests', async () => {
    const firstFetch = vi.fn().mockResolvedValue(
      jsonResponse({
        payload: { v: 1 },
        source: 'pitch',
        fetchedAt: '2026-11-16T12:00:00Z',
        stale: false,
      }),
    );
    vi.stubGlobal('fetch', firstFetch);
    expect((await api('pitch', 'leagues')).payload).toEqual({ v: 1 });

    const secondFetch = vi.fn().mockResolvedValue(
      jsonResponse({
        payload: { v: 2 },
        source: 'pitch',
        fetchedAt: '2026-11-16T12:00:01Z',
        stale: false,
      }),
    );
    vi.stubGlobal('fetch', secondFetch);
    expect((await api('pitch', 'leagues')).payload).toEqual({ v: 2 });
    expect(secondFetch).toHaveBeenCalledTimes(1);
  });

  it('bypasses the 5s response memo when force: true is requested and refreshes the cached entry', async () => {
    let version = 1;
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          payload: { v: version },
          source: 'jolpica',
          fetchedAt: `2026-11-16T12:00:0${version}Z`,
          stale: false,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    expect((await api('jolpica', '2026.json')).payload).toEqual({ v: 1 });
    expect((await api('jolpica', '2026.json')).payload).toEqual({ v: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    version = 2;
    expect((await api('jolpica', '2026.json', { force: true })).payload).toEqual({ v: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('force=1');

    // Subsequent passive read sees the refreshed entry within TTL.
    expect((await api('jolpica', '2026.json')).payload).toEqual({ v: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never overwrites responseCache or searchIndex with a slower reply that has an older fetchedAt', async () => {
    const indexSpy = vi.spyOn(searchIndex, 'indexSportsPayload');
    let resolveSlow!: (response: Response) => void;
    let resolveFast!: (response: Response) => void;
    const slowPromise = new Promise<Response>((resolve) => {
      resolveSlow = resolve;
    });
    const fastPromise = new Promise<Response>((resolve) => {
      resolveFast = resolve;
    });
    const fetchMock = vi.fn().mockImplementation((input: string) => {
      if (String(input).includes('force=1')) return fastPromise;
      return slowPromise;
    });
    vi.stubGlobal('fetch', fetchMock);

    // Start slow passive request, then fast forced refresh concurrently.
    const slowReq = api('jolpica', 'race-order.json');
    const fastReq = api('jolpica', 'race-order.json', { force: true });

    // Newer forced reply settles first.
    resolveFast(
      jsonResponse({
        payload: { v: 'newer' },
        source: 'jolpica',
        fetchedAt: '2026-11-16T12:00:10Z',
        stale: false,
      }),
    );
    expect((await fastReq).payload).toEqual({ v: 'newer' });
    expect(indexSpy).toHaveBeenCalledTimes(1);

    // Older slow reply settles second -> must NOT overwrite responseCache or re-index searchIndex.
    resolveSlow(
      jsonResponse({
        payload: { v: 'older' },
        source: 'jolpica',
        fetchedAt: '2026-11-16T12:00:01Z',
        stale: false,
      }),
    );
    expect((await slowReq).payload).toEqual({ v: 'older' });
    expect(indexSpy).toHaveBeenCalledTimes(1);

    // Next passive read within 5s must return the newer reply, not the older slow one.
    expect((await api('jolpica', 'race-order.json')).payload).toEqual({ v: 'newer' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

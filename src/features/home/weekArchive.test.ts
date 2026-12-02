// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEAGUES } from '../../lib/navigationMetadata';
import type { MatchEvent, MatchSummary } from '../football/types';
import {
  archiveDay,
  archiveEvents,
  pruneWeekArchive,
  readArchivedDay,
  readArchivedEvents,
} from './weekArchive';
import type { DateMatchSummary } from './weekData';

const EPL = LEAGUES[0].id;
const NOW = Date.parse('2026-11-16T12:00:00Z');

function makeMatch(id: string, timeUtc: string): DateMatchSummary {
  return {
    id,
    league: { id: EPL, name: 'Premier League' },
    home_team: { id: `home-${id}`, name: `Home ${id}` },
    away_team: { id: `away-${id}`, name: `Away ${id}` },
    status: 'finished',
    time_utc: timeUtc,
    score_home: 1,
    score_away: 0,
  };
}

function goalEvent(match: MatchSummary, extraText = ''): MatchEvent[] {
  return [
    {
      event_type: 'goal',
      minute: 12,
      team_id: match.home_team.id,
      player: { name: extraText || 'Scorer' },
      score_home: 1,
      score_away: 0,
    },
  ];
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('weekArchive indexed cache', () => {
  it('avoids rescanning localStorage across burst archive writes', () => {
    const keySpy = vi.spyOn(Storage.prototype, 'key');
    for (let i = 0; i < 30; i += 1) {
      const m = makeMatch(`burst-${i}`, '2026-11-15T18:00:00Z');
      archiveEvents(m, goalEvent(m));
    }
    // At most one initial scan (0 keys when empty) — never O(N^2) rescans per write.
    expect(keySpy.mock.calls.length).toBeLessThanOrEqual(5);
    expect(readArchivedEvents(makeMatch('burst-29', '2026-11-15T18:00:00Z'))).toHaveLength(1);
  });

  it('preserves 35-day retention expiry and oldest-first eviction at the 1 MB limit', () => {
    const oldMatch = makeMatch('expired', '2026-09-01T12:00:00Z');
    const recentOld = makeMatch('recent-old', '2026-10-20T12:00:00Z');
    const recentMid = makeMatch('recent-mid', '2026-11-01T12:00:00Z');
    const recentNew = makeMatch('recent-new', '2026-11-15T12:00:00Z');

    // Seed an expired entry directly so it exists in storage.
    localStorage.setItem(
      `sportsdesk.home.archive.events.2026-09-01.${oldMatch.id}`,
      JSON.stringify({ result: '1:0', events: goalEvent(oldMatch) }),
    );
    pruneWeekArchive(NOW);
    expect(
      localStorage.getItem(`sportsdesk.home.archive.events.2026-09-01.${oldMatch.id}`),
    ).toBeNull();

    // Each payload ~240k chars (~480 KB in UTF-16) so 2 fit under 1 MB and 3rd evicts oldest.
    const bigPad = 'x'.repeat(240_000);
    archiveEvents(recentOld, goalEvent(recentOld, bigPad));
    archiveEvents(recentMid, goalEvent(recentMid, bigPad));
    expect(readArchivedEvents(recentOld)).not.toBeNull();
    expect(readArchivedEvents(recentMid)).not.toBeNull();

    archiveEvents(recentNew, goalEvent(recentNew, bigPad));
    expect(readArchivedEvents(recentOld)).toBeNull();
    expect(readArchivedEvents(recentMid)).not.toBeNull();
    expect(readArchivedEvents(recentNew)).not.toBeNull();
  });

  it('recovers cleanly when localStorage.clear() resets storage between tests', () => {
    const first = makeMatch('m-1', '2026-11-15T18:00:00Z');
    archiveDay('2026-11-15', [first], '2026-11-16T10:00:00Z');
    expect(readArchivedDay('2026-11-15')?.matches).toHaveLength(1);

    // Simulate a test clearing localStorage and re-seeding the exact same key count.
    localStorage.clear();
    localStorage.setItem('sportsdesk.timezone', 'UTC');

    const second = makeMatch('m-2', '2026-11-16T18:00:00Z');
    archiveDay('2026-11-16', [second], '2026-11-16T11:00:00Z');
    expect(readArchivedDay('2026-11-15')).toBeNull();
    expect(readArchivedDay('2026-11-16')?.matches[0]?.id).toBe('m-2');
  });

  it('invalidates the cached index on cross-window storage events and preserves lastKey when overwriting an earlier key', () => {
    const first = makeMatch('first', '2026-11-10T12:00:00Z');
    const second = makeMatch('second', '2026-11-15T12:00:00Z');
    archiveDay('2026-11-10', [first], '2026-11-16T08:00:00Z');
    archiveDay('2026-11-15', [second], '2026-11-16T09:00:00Z');

    // Overwrite the first key: lastKey must stay on 2026-11-15 (not regress to 2026-11-10).
    archiveDay('2026-11-10', [first], '2026-11-16T10:00:00Z');

    // Externally grow the true last key (2026-11-15) without changing localStorage.length.
    const bigPad = 'x'.repeat(240_000);
    const bigSecond = makeMatch('second-big', '2026-11-15T12:00:00Z');
    bigSecond.home_team.name = bigPad;
    localStorage.setItem(
      'sportsdesk.home.archive.day.2026-11-15',
      JSON.stringify({ matches: [bigSecond], fetchedAt: '2026-11-16T10:30:00Z' }),
    );
    const keySpy = vi.spyOn(Storage.prototype, 'key');
    const third = makeMatch('third', '2026-11-16T12:00:00Z');
    archiveDay('2026-11-16', [third], '2026-11-16T11:00:00Z');
    // Because lastKey stayed pointing at 2026-11-15, sampleMatches detected the size change and rebuilt.
    expect(keySpy).toHaveBeenCalled();

    // Cross-window storage event also invalidates the cached index immediately.
    keySpy.mockClear();
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'sportsdesk.home.archive.day.2026-11-10' }),
    );
    archiveDay('2026-11-16', [third], '2026-11-16T11:30:00Z');
    expect(keySpy).toHaveBeenCalled();
  });
});

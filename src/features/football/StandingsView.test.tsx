// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const apiMock = vi.fn();
vi.mock('../../lib/bridge', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

import { StandingsView } from './StandingsView';
import type { UseFootballResult } from './useFootballData';
import { hideResult, revealResult } from '../spoilers/spoilerStore';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function footballData(leagueId: string): UseFootballResult {
  return {
    leagues: [],
    leagueTeams: [],
    teams: [],
    selectedLeagueId: leagueId,
    setSelectedLeagueId: () => {},
    season: '2026/2027',
    setSeason: () => {},
    seasons: ['2026/2027'],
    matches: [],
    matchesLoading: false,
    matchesError: null,
    matchesFetchedAt: null,
    matchesStale: false,
    leaguesLoading: false,
    leaguesError: null,
    reload: () => {},
  } as unknown as UseFootballResult;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  apiMock.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it('drops stale responses when switching leagues before an earlier request settles', async () => {
  const first = deferred<{ payload: unknown; fetchedAt: string; stale: boolean }>();
  const second = deferred<{ payload: unknown; fetchedAt: string; stale: boolean }>();

  apiMock.mockImplementation((_source: string, path: string) => {
    if (path.includes('premier-league')) return first.promise;
    return second.promise;
  });

  await act(async () => {
    root.render(<StandingsView data={footballData('l_4WFCIZ')} onOpenTeam={() => {}} />);
  });
  await act(async () => {
    root.render(<StandingsView data={footballData('l_0ErfuF')} onOpenTeam={() => {}} />);
  });

  await act(async () => {
    second.resolve({
      payload: {
        tables: [
          {
            rows: [{ position: 1, team: 'Real Madrid', played: 10, points: 28 }],
          },
        ],
      },
      fetchedAt: '2026-11-22T12:00:00Z',
      stale: false,
    });
    await second.promise;
  });
  expect(host.textContent).toContain('Real Madrid');

  await act(async () => {
    first.resolve({
      payload: {
        tables: [
          {
            rows: [{ position: 1, team: 'Arsenal', played: 10, points: 27 }],
          },
        ],
      },
      fetchedAt: '2026-11-22T11:59:00Z',
      stale: false,
    });
    await first.promise;
  });
  expect(host.textContent).toContain('Real Madrid');
  expect(host.textContent).not.toContain('Arsenal');
});

it('gates standings when a finished match in the league is hidden and reveals on request', async () => {
  localStorage.clear();
  hideResult({ kind: 'football', id: 'hidden-epl-match' });
  apiMock.mockResolvedValue({
    payload: {
      tables: [{ rows: [{ position: 1, team: 'Arsenal', played: 10, points: 27 }] }],
    },
    fetchedAt: '2026-11-22T12:00:00Z',
    stale: false,
  });

  const data = {
    ...footballData('l_4WFCIZ'),
    matches: [
      {
        id: 'hidden-epl-match',
        status: 'finished',
        home_team: { id: 'arsenal', name: 'Arsenal' },
        away_team: { id: 'chelsea', name: 'Chelsea' },
        score_home: 2,
        score_away: 1,
      },
    ],
  } as unknown as UseFootballResult;

  await act(async () => {
    root.render(<StandingsView data={data} onOpenTeam={() => {}} />);
  });

  expect(host.textContent).toContain('Таблица скрыта');
  expect(host.textContent).not.toContain('Arsenal');

  const reveal = [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Показать таблицу'),
  );
  expect(reveal).toBeDefined();
  await act(async () => reveal!.click());
  expect(host.textContent).toContain('Arsenal');
  await act(async () => revealResult('football', 'hidden-epl-match'));
});

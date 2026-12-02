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
import { __resetForTest, getHealthSnapshot, recordFailure } from '../../lib/resourceHealth';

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

it('renders LiveScore stage standings with Ipr live indicator, badge, and LiveScore source line', async () => {
  apiMock.mockResolvedValue({
    source: 'livescore',
    fetchedAt: '2026-11-22T15:00:00Z',
    stale: false,
    payload: {
      Stages: [
        {
          CompN: 'Premier League',
          LeagueTable: {
            L: [
              {
                Tables: [
                  {
                    LTT: 1,
                    team: [
                      {
                        rnk: 1,
                        Tnm: 'Arsenal',
                        pld: 12,
                        win: 9,
                        drw: 2,
                        lst: 1,
                        gf: 25,
                        ga: 8,
                        gd: 17,
                        pts: 29,
                        Ipr: 1,
                      },
                      {
                        rnk: 2,
                        Tnm: 'Chelsea',
                        pld: 12,
                        win: 8,
                        drw: 2,
                        lst: 2,
                        gf: 22,
                        ga: 10,
                        gd: 12,
                        pts: 26,
                        Ipr: 0,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  });

  await act(async () => {
    root.render(<StandingsView data={footballData('l_4WFCIZ')} onOpenTeam={() => {}} />);
  });

  expect(apiMock).toHaveBeenCalledTimes(1);
  expect(apiMock).toHaveBeenCalledWith('livescore', 'stage/soccer/england/premier-league/0?MD=1');
  expect(host.textContent).toContain('Arsenal');
  expect(host.textContent).toContain('Включая идущие матчи');
  const liveDots = host.querySelectorAll('.standings-table__live-dot');
  expect(liveDots).toHaveLength(1);
  expect(liveDots[0]?.getAttribute('aria-label')).toBe(
    'Матч идёт — очки обновляются в реальном времени',
  );
  expect(host.querySelector('.source-foot')?.textContent).toContain('Данные: LiveScore');
});

it('falls back to SportScore on LiveScore failure and passes force: true only on manual refresh without wiping table on error', async () => {
  apiMock
    .mockRejectedValueOnce(new Error('LiveScore unavailable'))
    .mockResolvedValueOnce({
      source: 'sportscore',
      fetchedAt: '2026-11-22T15:00:00Z',
      stale: false,
      payload: {
        competition: 'Premier League',
        tables: [{ rows: [{ pos: 1, team: 'Arsenal', p: 12, pts: 29 }] }],
      },
    })
    .mockRejectedValueOnce(new Error('LiveScore still down'))
    .mockRejectedValueOnce(new Error('SportScore timeout'));

  await act(async () => {
    root.render(<StandingsView data={footballData('l_4WFCIZ')} onOpenTeam={() => {}} />);
  });

  expect(apiMock).toHaveBeenNthCalledWith(
    1,
    'livescore',
    'stage/soccer/england/premier-league/0?MD=1',
  );
  expect(apiMock).toHaveBeenNthCalledWith(
    2,
    'sportscore',
    'standings/?sport=football&slug=english-premier-league',
  );
  expect(host.textContent).toContain('Arsenal');
  expect(host.querySelector('.source-foot')?.textContent).toContain('Powered by SportScore');

  const refreshBtn = [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Обновить'),
  );
  expect(refreshBtn).toBeDefined();
  await act(async () => refreshBtn!.click());

  expect(apiMock).toHaveBeenNthCalledWith(
    3,
    'livescore',
    'stage/soccer/england/premier-league/0?MD=1',
    { force: true },
  );
  expect(apiMock).toHaveBeenNthCalledWith(
    4,
    'sportscore',
    'standings/?sport=football&slug=english-premier-league',
    { force: true },
  );
  // Existing table stays rendered with a non-destructive warning.
  expect(host.textContent).toContain('Arsenal');
  expect(host.textContent).toContain('Не удалось обновить таблицу');
  expect(host.querySelector('.source-foot')?.textContent).toContain('устаревшими');
});

it('auto-refreshes every 30s without force when live, pauses while hidden, and refreshes on visible', async () => {
  vi.useFakeTimers();
  const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  let visibility: DocumentVisibilityState = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });

  try {
    apiMock.mockResolvedValue({
      source: 'livescore',
      fetchedAt: '2026-11-22T15:00:00Z',
      stale: false,
      payload: {
        Stages: [
          {
            CompN: 'Premier League',
            LeagueTable: {
              L: [
                {
                  Tables: [
                    {
                      LTT: 1,
                      team: [{ rnk: 1, Tnm: 'Arsenal', pld: 12, pts: 29, Ipr: 1 }],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    });

    await act(async () => {
      root.render(<StandingsView data={footballData('l_4WFCIZ')} onOpenTeam={() => {}} />);
    });
    expect(apiMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(apiMock).toHaveBeenLastCalledWith(
      'livescore',
      'stage/soccer/england/premier-league/0?MD=1',
    );

    // Pause while document is hidden.
    visibility = 'hidden';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(apiMock).toHaveBeenCalledTimes(2);

    // Immediate cached refresh when tab becomes visible again.
    visibility = 'visible';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(apiMock).toHaveBeenCalledTimes(3);
    expect(apiMock).toHaveBeenLastCalledWith(
      'livescore',
      'stage/soccer/england/premier-league/0?MD=1',
    );
  } finally {
    if (originalVisibility) {
      Object.defineProperty(document, 'visibilityState', originalVisibility);
    } else {
      delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
    }
    vi.useRealTimers();
  }
});

it('gates live standings behind spoiler protection when an in-progress match is hidden', async () => {
  localStorage.clear();
  hideResult({ kind: 'football', id: 'hidden-live-match' });
  apiMock.mockResolvedValue({
    source: 'livescore',
    fetchedAt: '2026-11-22T15:00:00Z',
    stale: false,
    payload: {
      Stages: [
        {
          CompN: 'Premier League',
          LeagueTable: {
            L: [
              {
                Tables: [
                  {
                    LTT: 1,
                    team: [{ rnk: 1, Tnm: 'Arsenal', pld: 12, pts: 30, Ipr: 1 }],
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  });

  const data = {
    ...footballData('l_4WFCIZ'),
    matches: [
      {
        id: 'hidden-live-match',
        status: 'live',
        home_team: { id: 'arsenal', name: 'Arsenal' },
        away_team: { id: 'chelsea', name: 'Chelsea' },
        score_home: 1,
        score_away: 0,
      },
    ],
  } as unknown as UseFootballResult;

  await act(async () => {
    root.render(<StandingsView data={data} onOpenTeam={() => {}} />);
  });

  expect(host.textContent).toContain('Таблица скрыта');
  expect(host.textContent).not.toContain('Arsenal');
  expect(host.textContent).not.toContain('Включая идущие матчи');

  const reveal = [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Показать таблицу'),
  );
  expect(reveal).toBeDefined();
  await act(async () => reveal!.click());
  expect(host.textContent).toContain('Arsenal');
  expect(host.textContent).toContain('Включая идущие матчи');
  await act(async () => revealResult('football', 'hidden-live-match'));
});

it('gates live standings for a pre-hidden scheduled match once kickoff passes even while PitchAPI still says scheduled', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-22T14:55:00Z'));
  localStorage.clear();
  hideResult({ kind: 'football', id: 'prehidden-kickoff-match' });
  apiMock.mockResolvedValue({
    source: 'livescore',
    fetchedAt: '2026-11-22T15:01:00Z',
    stale: false,
    payload: {
      Stages: [
        {
          CompN: 'Premier League',
          LeagueTable: {
            L: [
              {
                Tables: [
                  {
                    LTT: 1,
                    team: [{ rnk: 1, Tnm: 'Arsenal', pld: 12, pts: 30, Ipr: 1 }],
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  });

  const data = {
    ...footballData('l_4WFCIZ'),
    matches: [
      {
        id: 'prehidden-kickoff-match',
        status: 'scheduled',
        time_utc: '2026-11-22T15:00:00Z',
        home_team: { id: 'arsenal', name: 'Arsenal' },
        away_team: { id: 'chelsea', name: 'Chelsea' },
        score_home: null,
        score_away: null,
      },
    ],
  } as unknown as UseFootballResult;

  try {
    await act(async () => {
      root.render(<StandingsView data={data} onOpenTeam={() => {}} />);
    });
    // Before kickoff (14:55 < 15:00), table is not gated yet.
    expect(host.textContent).toContain('Arsenal');
    expect(host.textContent).not.toContain('Таблица скрыта');

    // Once kickoff passes (15:00), standings immediately hide behind the spoiler gate.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(host.textContent).toContain('Таблица скрыта');
    expect(host.textContent).not.toContain('Arsenal');
    expect(host.textContent).not.toContain('Включая идущие матчи');
  } finally {
    await act(async () => revealResult('football', 'prehidden-kickoff-match'));
    vi.useRealTimers();
  }
});

it('keeps current-season standings spoiler-gated even when an archived season is selected in Matches', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-22T16:00:00Z'));
  localStorage.clear();
  hideResult({ kind: 'football', id: 'current-season-hidden' });
  apiMock.mockResolvedValue({
    source: 'livescore',
    fetchedAt: '2026-11-22T16:00:00Z',
    stale: false,
    payload: {
      Stages: [
        {
          CompN: 'Premier League',
          LeagueTable: {
            L: [
              {
                Tables: [
                  {
                    LTT: 1,
                    team: [{ rnk: 1, Tnm: 'Arsenal', pld: 12, pts: 30, Ipr: 1 }],
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  });

  const currentSeasonMatch = {
    id: 'current-season-hidden',
    status: 'scheduled',
    time_utc: '2026-11-22T15:00:00Z',
    home_team: { id: 'arsenal', name: 'Arsenal' },
    away_team: { id: 'chelsea', name: 'Chelsea' },
    score_home: null,
    score_away: null,
  };
  const data = {
    ...footballData('l_4WFCIZ'),
    leagues: [
      {
        id: 'l_4WFCIZ',
        name: 'Premier League',
        season: '2026/2027',
        seasons: ['2026/2027', '2024/2025'],
      },
    ],
    season: '2024/2025',
    matches: [
      {
        id: 'archived-match-1',
        status: 'finished',
        home_team: { id: 'arsenal', name: 'Arsenal' },
        away_team: { id: 'chelsea', name: 'Chelsea' },
        score_home: 2,
        score_away: 0,
      },
    ],
    currentSeasonMatchesForLeague: (id: string) => (id === 'l_4WFCIZ' ? [currentSeasonMatch] : []),
  } as unknown as UseFootballResult;

  try {
    await act(async () => {
      root.render(<StandingsView data={data} onOpenTeam={() => {}} />);
    });
    expect(host.textContent).toContain('Таблица скрыта');
    expect(host.textContent).not.toContain('Arsenal');
  } finally {
    await act(async () => revealResult('football', 'current-season-hidden'));
    vi.useRealTimers();
  }
});

it('releases both LiveScore and SportScore resourceHealth failures cleanly after dual outage unmount', async () => {
  __resetForTest();
  apiMock.mockImplementation(async (source: string, path: string) => {
    const err = new Error(`${source} offline`);
    recordFailure(source, path, err);
    throw err;
  });

  await act(async () => {
    root.render(<StandingsView data={footballData('l_4WFCIZ')} onOpenTeam={() => {}} />);
  });
  expect(getHealthSnapshot().failures.map((f) => f.key)).toEqual([
    'livescore:stage/soccer/england/premier-league/0?MD=1',
    'sportscore:standings/?sport=football&slug=english-premier-league',
  ]);

  await act(async () => root.unmount());
  root = createRoot(host);
  expect(getHealthSnapshot().failures).toEqual([]);
  __resetForTest();
});

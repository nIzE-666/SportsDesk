// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/bridge';
import {
  __resetForTest,
  getHealthSnapshot,
  recordFailure,
  recordFreshSuccess,
} from '../../lib/resourceHealth';
import { viewState } from '../../lib/viewState';
import { hideResult, revealResult } from '../spoilers/spoilerStore';
import { ChampionsView } from './ChampionsView';
import { CupsView } from './CupsView';
import type { MatchSummary } from '../football/types';

vi.mock('../../lib/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/bridge')>()),
  api: vi.fn(),
}));

const LIVE_UCL_TABLE = {
  Stages: [
    {
      CompN: 'Champions League',
      LeagueTable: {
        L: [
          {
            Tables: [
              {
                LTT: 1,
                team: [
                  {
                    rnk: 1,
                    Tnm: 'Real Madrid',
                    pld: 5,
                    win: 4,
                    drw: 1,
                    lst: 0,
                    gf: 12,
                    ga: 4,
                    gd: 8,
                    pts: 13,
                    Ipr: 1,
                  },
                  {
                    rnk: 2,
                    Tnm: 'Bayern Munich',
                    pld: 5,
                    win: 4,
                    drw: 0,
                    lst: 1,
                    gf: 11,
                    ga: 5,
                    gd: 6,
                    pts: 12,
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
};

const makeMatch = (id: string, status: string): MatchSummary => ({
  id,
  status,
  time_utc: '2026-10-25T19:00:00Z',
  home_team: { id: 'rm', name: 'Real Madrid', image_url: 'https://example.com/rm.png' },
  away_team: { id: 'fcb', name: 'Bayern Munich', image_url: 'https://example.com/fcb.png' },
  score_home: 2,
  score_away: 1,
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-25T19:30:00Z'));
  localStorage.clear();
  sessionStorage.clear();
  viewState.reset();
  vi.mocked(api).mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

describe('TournamentView live standings, force refresh & spoiler S1', () => {
  it('loads UCL live standings from LiveScore, passes force only on manual refresh, keeps table on transient error, and polls every 30s', async () => {
    let failNextTable = false;
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: {
            data: {
              leagues: [
                { id: 'l_0bfbkO', seasons: ['2026/2027'] },
                { id: 'l_38d9HA', seasons: ['2026/2027'] },
              ],
            },
          },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { matches: [makeMatch('ucl-live-1', 'live')] } },
        };
      }
      if (failNextTable) throw new Error('temporary outage');
      if (source === 'livescore') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:10Z',
          stale: false,
          payload: LIVE_UCL_TABLE,
        };
      }
      return {
        source,
        fetchedAt: '2026-10-25T19:30:00Z',
        stale: false,
        payload: { tables: [{ rows: [] }] },
      };
    });

    await act(async () => root.render(<ChampionsView tab="table" onTabChange={() => {}} />));
    await flush();

    expect(host.textContent).toContain('Real Madrid');
    expect(host.textContent).toContain('Включая идущие матчи');
    expect(host.querySelectorAll('.standings-table__live-dot')).toHaveLength(1);
    expect(host.querySelector('.source-foot')?.textContent).toContain(
      'Данные: PitchAPI, LiveScore',
    );
    expect(host.querySelector('.source-foot')?.textContent).not.toContain('Powered by SportScore');

    // Initial load never sends force: true.
    expect(
      vi
        .mocked(api)
        .mock.calls.some(([, , opts]) => (opts as { force?: boolean } | undefined)?.force === true),
    ).toBe(false);

    // Manual «Обновить» sends force: true to season and standings requests.
    vi.mocked(api).mockClear();
    const refreshBtn = [...host.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Обновить',
    );
    expect(refreshBtn).toBeDefined();
    await act(async () => refreshBtn!.click());
    await flush();

    expect(vi.mocked(api)).toHaveBeenCalledWith(
      'pitch',
      'leagues/l_0bfbkO/matches?season=2026%2F2027&status=all',
      { force: true },
    );
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      'livescore',
      'stage/soccer/champions-league/league-stage/0?MD=1',
      { force: true },
    );

    // 30s live auto-refresh polls ONLY the table without force: true, and keeps table visible on transient error.
    vi.mocked(api).mockClear();
    failNextTable = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await flush();

    expect(vi.mocked(api)).toHaveBeenCalledWith(
      'livescore',
      'stage/soccer/champions-league/league-stage/0?MD=1',
    );
    expect(
      vi
        .mocked(api)
        .mock.calls.some(([, , opts]) => (opts as { force?: boolean } | undefined)?.force === true),
    ).toBe(false);
    expect(host.textContent).toContain('Real Madrid');
    expect(host.textContent).toContain('Не удалось обновить таблицу');
  });

  it('falls back to SportScore for Europa League table and preserves Powered by SportScore attribution', async () => {
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { leagues: [{ id: 'l_38d9HA', seasons: ['2026/2027'] }] } },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { matches: [makeMatch('uel-1', 'finished')] } },
        };
      }
      if (source === 'livescore') {
        throw new Error('LiveScore down');
      }
      return {
        source,
        fetchedAt: '2026-10-25T19:30:00Z',
        stale: false,
        payload: {
          tables: [{ rows: [{ pos: 1, team: 'Roma', p: 4, pts: 10 }] }],
        },
      };
    });

    await act(async () =>
      root.render(<CupsView competitionId="l_38d9HA" tab="table" onTabChange={() => {}} />),
    );
    await flush();

    expect(vi.mocked(api)).toHaveBeenCalledWith(
      'livescore',
      'stage/soccer/europa-league/league-stage/0?MD=1',
    );
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      'sportscore',
      'standings/?sport=football&slug=uefa-europa-league',
    );
    expect(host.textContent).toContain('Roma');
    expect(host.querySelector('.source-foot')?.textContent).toContain('Powered by SportScore');
    expect(host.querySelector('.standings-legend')?.textContent).toContain(
      'Места 1–8: прямой выход в 1/8 финала',
    );
    expect(host.querySelector('.standings-legend')?.textContent).toContain(
      'Места 9–24: стыковые матчи',
    );
  });

  it('exposes Клубы sub-tab in Europa League and uses EmptyState.spoiler-gate on gated table', async () => {
    hideResult({ kind: 'football', id: 'uel-hidden-1' });
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { leagues: [{ id: 'l_38d9HA', seasons: ['2026/2027'] }] } },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { matches: [makeMatch('uel-hidden-1', 'finished')] } },
        };
      }
      return {
        source: 'sportscore',
        fetchedAt: '2026-10-25T19:30:00Z',
        stale: false,
        payload: { tables: [{ rows: [{ pos: 1, team: 'Roma', p: 4, pts: 10 }] }] },
      };
    });

    await act(async () =>
      root.render(<CupsView competitionId="l_38d9HA" tab="table" onTabChange={() => {}} />),
    );
    await flush();
    expect(host.querySelector('.ui-empty.spoiler-gate')).not.toBeNull();
    await act(async () => revealResult('football', 'uel-hidden-1'));

    await act(async () =>
      root.render(<CupsView competitionId="l_38d9HA" tab="matches" onTabChange={() => {}} />),
    );
    await flush();
    const clubsRadio = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) =>
      b.textContent?.includes('Клубы'),
    );
    expect(clubsRadio).toBeDefined();
    await act(async () => clubsRadio!.click());
    expect(host.querySelector('.ucl-logo-wall')).not.toBeNull();
  });

  it('gates UCL live standings behind spoiler protection when a live match is hidden', async () => {
    hideResult({ kind: 'football', id: 'ucl-hidden-live' });
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { leagues: [{ id: 'l_0bfbkO', seasons: ['2026/2027'] }] } },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { matches: [makeMatch('ucl-hidden-live', 'live')] } },
        };
      }
      return {
        source,
        fetchedAt: '2026-10-25T19:30:10Z',
        stale: false,
        payload: LIVE_UCL_TABLE,
      };
    });

    await act(async () => root.render(<ChampionsView tab="table" onTabChange={() => {}} />));
    await flush();

    expect(host.textContent).toContain('Таблица скрыта');
    expect(host.textContent).not.toContain('Real Madrid');
    expect(host.textContent).not.toContain('Включая идущие матчи');

    const reveal = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Показать таблицу'),
    );
    expect(reveal).toBeDefined();
    await act(async () => reveal!.click());
    expect(host.textContent).toContain('Real Madrid');
    expect(host.textContent).toContain('Включая идущие матчи');
    await act(async () => revealResult('football', 'ucl-hidden-live'));
  });

  it('gates UCL live standings for a pre-hidden scheduled match whose kickoff has passed', async () => {
    hideResult({ kind: 'football', id: 'ucl-prehidden-kickoff' });
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { leagues: [{ id: 'l_0bfbkO', seasons: ['2026/2027'] }] } },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: {
            data: {
              matches: [
                {
                  ...makeMatch('ucl-prehidden-kickoff', 'scheduled'),
                  time_utc: '2026-10-25T19:00:00Z',
                  score_home: null,
                  score_away: null,
                },
              ],
            },
          },
        };
      }
      return {
        source,
        fetchedAt: '2026-10-25T19:30:10Z',
        stale: false,
        payload: LIVE_UCL_TABLE,
      };
    });

    await act(async () => root.render(<ChampionsView tab="table" onTabChange={() => {}} />));
    await flush();

    expect(host.textContent).toContain('Таблица скрыта');
    expect(host.textContent).not.toContain('Real Madrid');
    expect(host.textContent).not.toContain('Включая идущие матчи');
    await act(async () => revealResult('football', 'ucl-prehidden-kickoff'));
  });

  it('clears errors and avoids a blank screen when switching season A -> B (failed or pending) -> back to A', async () => {
    // Expire the 10-minute UCL season catalogue cache populated by earlier tests.
    vi.setSystemTime(new Date('2026-10-25T20:00:00Z'));
    let failA = false;
    let pendingB = false;
    let failB = true;
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: {
            data: { leagues: [{ id: 'l_0bfbkO', seasons: ['2026/2027', '2025/2026'] }] },
          },
        };
      }
      if (source === 'pitch' && path.includes('2025%2F2026')) {
        if (pendingB) return new Promise(() => {});
        if (failB) throw new Error('Season B unavailable');
      }
      if (source === 'pitch' && path.includes('2026%2F2027')) {
        if (failA) throw new Error('Season A unavailable');
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { matches: [makeMatch('ucl-a-1', 'finished')] } },
        };
      }
      return {
        source,
        fetchedAt: '2026-10-25T19:30:00Z',
        stale: false,
        payload: LIVE_UCL_TABLE,
      };
    });

    await act(async () => root.render(<ChampionsView tab="matches" onTabChange={() => {}} />));
    await flush();
    expect(host.textContent).toContain('Real Madrid');

    const pickSeason = async (value: string) => {
      const select = host.querySelector<HTMLSelectElement>('#tournament-season')!;
      expect(select).not.toBeNull();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(
          select,
          value,
        );
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();
    };

    // Switch A -> B (fails) -> back to A (succeeds): B's error must clear and A must render.
    await pickSeason('2025/2026');
    expect(host.textContent).toContain('Season B unavailable');

    await pickSeason('2026/2027');
    expect(host.textContent).not.toContain('Season B unavailable');
    expect(host.textContent).toContain('Real Madrid');

    // Switch A -> B (stays pending) -> back to A (fails): error block must render, never a blank screen.
    pendingB = true;
    failB = false;
    await pickSeason('2025/2026');

    failA = true;
    await pickSeason('2026/2027');
    expect(host.textContent).toContain('Season A unavailable');
    expect(host.textContent).toContain('Турнир временно недоступен');
  });

  it('releases both LiveScore and SportScore resourceHealth failures cleanly on unmount after dual table outage', async () => {
    __resetForTest();
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { leagues: [{ id: 'l_0bfbkO', seasons: ['2026/2027'] }] } },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { matches: [makeMatch('ucl-1', 'finished')] } },
        };
      }
      const err = new Error(`${source} down`);
      recordFailure(source, path, err);
      throw err;
    });

    await act(async () => root.render(<ChampionsView tab="table" onTabChange={() => {}} />));
    await flush();

    expect(getHealthSnapshot().failures.map((f) => f.key)).toEqual([
      'livescore:stage/soccer/champions-league/league-stage/0?MD=1',
      'sportscore:standings/?sport=football&slug=uefa-champions-league',
    ]);

    await act(async () => root.unmount());
    root = createRoot(host);
    expect(getHealthSnapshot().failures).toEqual([]);
    __resetForTest();
  });

  it('clears fallback SportScore failure when UCL LiveScore table recovers and releases failed scorers on tab switch', async () => {
    __resetForTest();
    let failTable = true;
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { leagues: [{ id: 'l_0bfbkO', seasons: ['2026/2027'] }] } },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { matches: [makeMatch('ucl-1', 'finished')] } },
        };
      }
      if (source === 'sportscore' && path.startsWith('topscorers/')) {
        const err = new Error('Scorers down');
        recordFailure(source, path, err);
        throw err;
      }
      if (failTable) {
        const err = new Error(`${source} down`);
        recordFailure(source, path, err);
        throw err;
      }
      recordFreshSuccess(source, path, '2026-10-25T19:35:00Z');
      return {
        source,
        fetchedAt: '2026-10-25T19:35:00Z',
        stale: false,
        payload: LIVE_UCL_TABLE,
      };
    });

    await act(async () => root.render(<ChampionsView tab="table" onTabChange={() => {}} />));
    await flush();
    expect(getHealthSnapshot().failures.map((f) => f.key)).toEqual([
      'livescore:stage/soccer/champions-league/league-stage/0?MD=1',
      'sportscore:standings/?sport=football&slug=uefa-champions-league',
    ]);

    failTable = false;
    const refreshBtn = [...host.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Обновить',
    )!;
    await act(async () => refreshBtn.click());
    await flush();
    expect(host.textContent).toContain('Real Madrid');
    expect(getHealthSnapshot().failures).toEqual([]);

    // Switch to players tab: scorer error is retained while on players tab, then released on tab switch.
    await act(async () => root.render(<ChampionsView tab="players" onTabChange={() => {}} />));
    await flush();
    expect(getHealthSnapshot().failures.map((f) => f.key)).toEqual([
      'sportscore:topscorers/?sport=football&slug=uefa-champions-league&limit=50&stat=goals',
    ]);

    await act(async () => root.render(<ChampionsView tab="matches" onTabChange={() => {}} />));
    await flush();
    expect(getHealthSnapshot().failures).toEqual([]);
    __resetForTest();
  });

  it('matches club names across LiveScore and PitchAPI spellings via clubKey() when clicking a table row', async () => {
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: { data: { leagues: [{ id: 'l_0bfbkO', seasons: ['2026/2027'] }] } },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T19:30:00Z',
          stale: false,
          payload: {
            data: {
              matches: [
                {
                  id: 'ucl-bayern-1',
                  status: 'finished',
                  time_utc: '2026-10-25T19:00:00Z',
                  home_team: { id: 'rm', name: 'Real Madrid' },
                  away_team: { id: 'fcb', name: 'Bayern München' },
                  score_home: 2,
                  score_away: 1,
                },
              ],
            },
          },
        };
      }
      return {
        source: 'livescore',
        fetchedAt: '2026-10-25T19:30:10Z',
        stale: false,
        payload: LIVE_UCL_TABLE,
      };
    });

    const onTabChange = vi.fn();
    await act(async () => root.render(<ChampionsView tab="table" onTabChange={onTabChange} />));
    await flush();

    const bayernBtn = [...host.querySelectorAll<HTMLButtonElement>('button.st-team-open')].find(
      (b) => b.textContent?.includes('Bayern Munich'),
    );
    expect(bayernBtn).toBeDefined();
    await act(async () => bayernBtn!.click());
    expect(onTabChange).toHaveBeenCalledWith('matches');

    // Render matches tab and confirm query resolved to "Bayern München" and shows the match.
    await act(async () => root.render(<ChampionsView tab="matches" onTabChange={onTabChange} />));
    await flush();
    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="Поиск матчей"]');
    expect(searchInput?.value).toBe('Bayern München');
    expect(host.textContent).toContain('Bayern München');
    expect(host.textContent).not.toContain('Совпадений нет');
  });

  it('wakes 30s UCL table polling at kickoff even without spoilers', async () => {
    vi.setSystemTime(new Date('2026-10-25T18:55:00Z'));
    vi.mocked(api).mockImplementation(async (source, path) => {
      if (source === 'pitch' && path === 'leagues') {
        return {
          source,
          fetchedAt: '2026-10-25T18:55:00Z',
          stale: false,
          payload: { data: { leagues: [{ id: 'l_0bfbkO', seasons: ['2026/2027'] }] } },
        };
      }
      if (source === 'pitch') {
        return {
          source,
          fetchedAt: '2026-10-25T18:55:00Z',
          stale: false,
          payload: {
            data: {
              matches: [
                {
                  ...makeMatch('ucl-upcoming', 'scheduled'),
                  time_utc: '2026-10-25T19:00:00Z',
                  score_home: null,
                  score_away: null,
                },
              ],
            },
          },
        };
      }
      return {
        source: 'livescore',
        fetchedAt: '2026-10-25T18:55:00Z',
        stale: false,
        payload: {
          Stages: [
            {
              CompN: 'Champions League',
              LeagueTable: {
                L: [
                  {
                    Tables: [
                      {
                        LTT: 1,
                        team: [{ rnk: 1, Tnm: 'Real Madrid', pld: 5, pts: 13, Ipr: 0 }],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      };
    });

    await act(async () => root.render(<ChampionsView tab="table" onTabChange={() => {}} />));
    await flush();
    const liveScoreCalls = () =>
      vi.mocked(api).mock.calls.filter(([src]) => src === 'livescore').length;
    expect(liveScoreCalls()).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    expect(liveScoreCalls()).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await flush();
    expect(liveScoreCalls()).toBe(2);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/bridge';
import {
  __resetForTest,
  getHealthSnapshot,
  recordFailure,
  recordStale,
} from '../../lib/resourceHealth';
import {
  fetchCompetitionStandings,
  hasStandingsFor,
  matchCanAffectStandings,
  nextHiddenKickoffDelayMs,
  nextUpcomingKickoffDelayMs,
  parseLiveScoreStandings,
  parseSportScoreStandings,
  shouldAutoRefreshStandings,
  standingsPrimaryResource,
  standingsResourcesFor,
} from './standingsData';
import type { MatchSummary } from './types';

vi.mock('../../lib/bridge', () => ({
  api: vi.fn(),
}));

function makeMatch(overrides: Partial<MatchSummary> = {}): MatchSummary {
  return {
    id: 'm1',
    status: 'scheduled',
    home_team: { id: 'h', name: 'Home' },
    away_team: { id: 'a', name: 'Away' },
    score_home: null,
    score_away: null,
    ...overrides,
  };
}

describe('standingsData mappings', () => {
  it('maps the eight LiveScore stage competitions and sends MLS directly to SportScore', () => {
    expect(standingsPrimaryResource('l_4WFCIZ')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/england/premier-league/0?MD=1',
    });
    expect(standingsPrimaryResource('l_0ErfuF')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/spain/laliga/0?MD=1',
    });
    expect(standingsPrimaryResource('l_0ALvwF')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/italy/serie-a/0?MD=1',
    });
    expect(standingsPrimaryResource('l_1Isor4')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/germany/bundesliga/0?MD=1',
    });
    expect(standingsPrimaryResource('l_3FJFUl')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/france/ligue-1/0?MD=1',
    });
    expect(standingsPrimaryResource('l_0bfbkO')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/champions-league/league-stage/0?MD=1',
    });
    expect(standingsPrimaryResource('l_38d9HA')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/europa-league/league-stage/0?MD=1',
    });
    expect(standingsPrimaryResource('l_2WZ2tt')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/conference-league/league-stage/0?MD=1',
    });
    expect(standingsPrimaryResource('l_0eg6C9')).toEqual({
      source: 'sportscore',
      path: 'standings/?sport=football&slug=united-states-major-league-soccer',
    });
    expect(standingsPrimaryResource('uefa-europa-league')).toEqual({
      source: 'livescore',
      path: 'stage/soccer/europa-league/league-stage/0?MD=1',
    });
    expect(hasStandingsFor('l_1XLtP0')).toBe(false);
    expect(standingsPrimaryResource('l_1XLtP0')).toBeNull();
    expect(standingsResourcesFor('l_4WFCIZ')).toHaveLength(2);
    expect(standingsResourcesFor('l_0eg6C9')).toHaveLength(1);
  });
});

describe('parseLiveScoreStandings', () => {
  it('prefers LTT === 1 over other tables and parses Ipr live flags and negative GD', () => {
    const payload = {
      Stages: [
        {
          CompN: 'Premier League',
          LeagueTable: {
            L: [
              {
                Tables: [
                  {
                    LTT: 2,
                    team: [{ rnk: 1, Tnm: 'Home Only FC', pld: 5, pts: 15 }],
                  },
                  {
                    LTT: 1,
                    team: [
                      {
                        rnk: 2,
                        Tnm: 'Chelsea',
                        Img: 'enet/8455.png',
                        pld: 12,
                        win: 7,
                        drw: 2,
                        lst: 3,
                        gf: 20,
                        ga: 22,
                        gd: -2,
                        pts: 23,
                        Ipr: 0,
                      },
                      {
                        rnk: 1,
                        Tnm: 'Arsenal',
                        Img: 'teambadge/arsenal.png',
                        pld: 12,
                        win: 9,
                        drw: 2,
                        lst: 1,
                        gf: 25,
                        ga: 8,
                        gd: '+17',
                        pts: 29,
                        Ipr: 1,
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

    const parsed = parseLiveScoreStandings(payload);
    expect(parsed).not.toBeNull();
    expect(parsed!.competition).toBe('Premier League');
    expect(parsed!.hasLive).toBe(true);
    expect(parsed!.groups).toHaveLength(1);
    expect(parsed!.groups[0]!.rows).toEqual([
      {
        position: 1,
        team: 'Arsenal',
        logo: 'https://lsm-static-prod.livescore.com/medium/teambadge/arsenal.png',
        played: 12,
        wins: 9,
        draws: 2,
        losses: 1,
        goalsFor: 25,
        goalsAgainst: 8,
        goalDifference: 17,
        points: 29,
        live: true,
      },
      {
        position: 2,
        team: 'Chelsea',
        logo: 'https://lsm-static-prod.livescore.com/medium/enet/8455.png',
        played: 12,
        wins: 7,
        draws: 2,
        losses: 3,
        goalsFor: 20,
        goalsAgainst: 22,
        goalDifference: -2,
        points: 23,
        live: false,
      },
    ]);
  });

  it('falls back to the first non-empty table when LTT === 1 is absent and handles boolean Ipr', () => {
    const parsed = parseLiveScoreStandings({
      Stages: [
        {
          Snm: 'League Stage',
          LeagueTable: {
            L: [
              {
                Tables: [
                  { LTT: 1, team: [] },
                  {
                    LTT: 4,
                    team: [
                      { rnk: 1, Tnm: 'Liverpool', Img: '../bad.png', pld: 4, pts: 12, Ipr: true },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    expect(parsed?.hasLive).toBe(true);
    expect(parsed?.groups[0]?.rows[0]).toMatchObject({
      position: 1,
      team: 'Liverpool',
      logo: undefined,
      played: 4,
      points: 12,
      live: true,
    });
  });

  it('returns null when payload has no LiveScore tables', () => {
    expect(
      parseLiveScoreStandings({ tables: [{ rows: [{ pos: 1, team: 'Arsenal' }] }] }),
    ).toBeNull();
    expect(parseLiveScoreStandings({ Stages: [{ Events: [] }] })).toBeNull();
    expect(parseLiveScoreStandings(null)).toBeNull();
  });

  it('validates LiveScore crest Img URLs against whitespace and disallowed schemes', () => {
    const teamRow = (rnk: number, Tnm: string, Img: string) => ({ rnk, Tnm, Img, pld: 1, pts: 3 });
    const parsed = parseLiveScoreStandings({
      Stages: [
        {
          LeagueTable: {
            L: [
              {
                Tables: [
                  {
                    LTT: 1,
                    team: [
                      teamRow(1, 'Valid HTTPS', 'https://cdn.example.com/crest.png'),
                      teamRow(2, 'Valid Relative', 'enet/8455.png'),
                      teamRow(3, 'HTTPS Whitespace', 'https://cdn.example.com/a b.png'),
                      teamRow(4, 'HTTP Scheme', 'http://cdn.example.com/crest.png'),
                      teamRow(5, 'Data Scheme', 'data:image/svg+xml,<svg/>'),
                      teamRow(6, 'JS Scheme', 'javascript:alert(1)'),
                      teamRow(7, 'Protocol Relative', '//evil.example/crest.png'),
                      teamRow(8, 'Leading Slash', '/abs/crest.png'),
                      teamRow(9, 'Traversal', '../secret.png'),
                      teamRow(10, 'Backslash', 'enet\\8455.png'),
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    expect(parsed?.groups[0]?.rows.map((row) => [row.team, row.logo])).toEqual([
      ['Valid HTTPS', 'https://cdn.example.com/crest.png'],
      ['Valid Relative', 'https://lsm-static-prod.livescore.com/medium/enet/8455.png'],
      ['HTTPS Whitespace', undefined],
      ['HTTP Scheme', undefined],
      ['Data Scheme', undefined],
      ['JS Scheme', undefined],
      ['Protocol Relative', undefined],
      ['Leading Slash', undefined],
      ['Traversal', undefined],
      ['Backslash', undefined],
    ]);
  });
});

describe('parseSportScoreStandings', () => {
  it('parses SportScore rows and leaves unknown numbers as null', () => {
    const parsed = parseSportScoreStandings({
      competition: 'MLS',
      tables: [
        {
          group: 'Eastern Conference',
          rows: [{ pos: 1, team: 'Inter Miami', p: 10, pts: 24, promo_name: 'Playoffs' }],
        },
      ],
    });
    expect(parsed).toEqual({
      competition: 'MLS',
      groups: [
        {
          name: 'Eastern Conference',
          rows: [
            {
              position: 1,
              team: 'Inter Miami',
              logo: undefined,
              slug: undefined,
              played: 10,
              wins: null,
              draws: null,
              losses: null,
              goalsFor: null,
              goalsAgainst: null,
              goalDifference: null,
              points: 24,
              promo: 'Playoffs',
              live: false,
            },
          ],
        },
      ],
    });
  });
});

describe('fetchCompetitionStandings', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset();
    __resetForTest();
  });

  it('loads LiveScore first and surfaces source, path, stale and hasLive', async () => {
    vi.mocked(api).mockResolvedValueOnce({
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

    const result = await fetchCompetitionStandings('l_4WFCIZ', { force: true });
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith('livescore', 'stage/soccer/england/premier-league/0?MD=1', {
      force: true,
    });
    expect(result.source).toBe('livescore');
    expect(result.path).toBe('stage/soccer/england/premier-league/0?MD=1');
    expect(result.hasLive).toBe(true);
    expect(result.fetchedAt).toBe('2026-11-22T15:00:00Z');
    expect(result.groups[0]?.rows[0]?.team).toBe('Arsenal');
  });

  it('falls back to SportScore when LiveScore errors or returns empty tables', async () => {
    vi.mocked(api)
      .mockRejectedValueOnce(new Error('LiveScore down'))
      .mockResolvedValueOnce({
        source: 'sportscore',
        fetchedAt: '2026-11-22T14:55:00Z',
        stale: true,
        payload: {
          competition: 'Premier League',
          tables: [{ rows: [{ pos: 1, team: 'Arsenal', p: 12, pts: 28 }] }],
        },
      });

    const result = await fetchCompetitionStandings('l_4WFCIZ');
    expect(api).toHaveBeenNthCalledWith(
      1,
      'livescore',
      'stage/soccer/england/premier-league/0?MD=1',
    );
    expect(api).toHaveBeenNthCalledWith(
      2,
      'sportscore',
      'standings/?sport=football&slug=english-premier-league',
    );
    expect(result.source).toBe('sportscore');
    expect(result.stale).toBe(true);
    expect(result.hasLive).toBe(false);
    expect(result.groups[0]?.rows[0]?.points).toBe(28);
  });

  it('calls SportScore directly for MLS without querying LiveScore', async () => {
    vi.mocked(api).mockResolvedValueOnce({
      source: 'sportscore',
      fetchedAt: '2026-11-22T14:00:00Z',
      stale: false,
      payload: {
        competition: 'MLS',
        tables: [{ rows: [{ pos: 1, team: 'Inter Miami', p: 20, pts: 45 }] }],
      },
    });

    const result = await fetchCompetitionStandings('l_0eg6C9');
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith(
      'sportscore',
      'standings/?sport=football&slug=united-states-major-league-soccer',
    );
    expect(result.source).toBe('sportscore');
  });

  it('clears a previous SportScore failure when primary LiveScore succeeds fresh', async () => {
    recordFailure('sportscore', 'standings/?sport=football&slug=english-premier-league');
    expect(getHealthSnapshot().failures.map((f) => f.key)).toContain(
      'sportscore:standings/?sport=football&slug=english-premier-league',
    );
    vi.mocked(api).mockResolvedValueOnce({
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
                      team: [{ rnk: 1, Tnm: 'Arsenal', pld: 12, pts: 29, Ipr: 0 }],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    });

    const result = await fetchCompetitionStandings('l_4WFCIZ');
    expect(result.source).toBe('livescore');
    expect(result.stale).toBe(false);
    expect(getHealthSnapshot().failures).toEqual([]);
  });

  it('tries fresh SportScore when LiveScore returns stale, and keeps LiveScore stale error when both fail', async () => {
    const staleLiveReply = {
      source: 'livescore',
      fetchedAt: '2026-11-21T15:00:00Z',
      stale: true,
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
                      team: [{ rnk: 1, Tnm: 'Arsenal', pld: 11, pts: 26, Ipr: 0 }],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    };

    // Stale LiveScore + fresh SportScore -> prefers fresh SportScore.
    vi.mocked(api)
      .mockResolvedValueOnce(staleLiveReply)
      .mockResolvedValueOnce({
        source: 'sportscore',
        fetchedAt: '2026-11-22T15:00:00Z',
        stale: false,
        payload: {
          competition: 'Premier League',
          tables: [{ rows: [{ pos: 1, team: 'Arsenal', p: 12, pts: 29 }] }],
        },
      });
    const freshFallback = await fetchCompetitionStandings('l_4WFCIZ');
    expect(freshFallback.source).toBe('sportscore');
    expect(freshFallback.stale).toBe(false);
    expect(freshFallback.groups[0]?.rows[0]?.points).toBe(29);

    // Stale LiveScore + failing SportScore -> returns stale LiveScore and preserves its failure in health.
    __resetForTest();
    vi.mocked(api).mockReset();
    vi.mocked(api)
      .mockImplementationOnce(async (source, path) => {
        recordStale(source, path, staleLiveReply.fetchedAt);
        return staleLiveReply;
      })
      .mockRejectedValueOnce(new Error('SportScore offline'));

    const bothDegraded = await fetchCompetitionStandings('l_4WFCIZ');
    expect(bothDegraded.source).toBe('livescore');
    expect(bothDegraded.stale).toBe(true);
    expect(bothDegraded.groups[0]?.rows[0]?.points).toBe(26);
    expect(getHealthSnapshot().failures.map((f) => f.key)).toContain(
      'livescore:stage/soccer/england/premier-league/0?MD=1',
    );
  });
});

describe('shouldAutoRefreshStandings', () => {
  const now = Date.parse('2026-11-22T16:00:00Z');

  it('returns true when hasLive is true or a match is live or kicked off within 3 hours', () => {
    expect(shouldAutoRefreshStandings(true, [], now)).toBe(true);
    expect(shouldAutoRefreshStandings(false, [makeMatch({ status: 'live' })], now)).toBe(true);
    expect(
      shouldAutoRefreshStandings(false, [makeMatch({ status: 'unknown', status_text: '1H' })], now),
    ).toBe(true);
    expect(
      shouldAutoRefreshStandings(
        false,
        [makeMatch({ status: 'scheduled', time_utc: '2026-11-22T14:30:00Z' })],
        now,
      ),
    ).toBe(true);
  });

  it('returns false when matches are finished, future, or older than 3 hours', () => {
    expect(
      shouldAutoRefreshStandings(
        false,
        [makeMatch({ status: 'finished', time_utc: '2026-11-22T14:30:00Z' })],
        now,
      ),
    ).toBe(false);
    expect(
      shouldAutoRefreshStandings(
        false,
        [makeMatch({ status: 'scheduled', time_utc: '2026-11-22T18:00:00Z' })],
        now,
      ),
    ).toBe(false);
    expect(
      shouldAutoRefreshStandings(
        false,
        [makeMatch({ status: 'scheduled', time_utc: '2026-11-22T12:00:00Z' })],
        now,
      ),
    ).toBe(false);
  });
});

describe('matchCanAffectStandings & nextHiddenKickoffDelayMs', () => {
  const now = Date.parse('2026-11-22T16:00:00Z');

  it('includes finished, live, and non-cancelled/postponed matches whose kickoff has passed', () => {
    expect(matchCanAffectStandings(makeMatch({ status: 'finished' }), now)).toBe(true);
    expect(matchCanAffectStandings(makeMatch({ status: 'live' }), now)).toBe(true);
    expect(matchCanAffectStandings(makeMatch({ status: 'unknown', status_text: '1H' }), now)).toBe(
      true,
    );
    expect(
      matchCanAffectStandings(
        makeMatch({ status: 'scheduled', time_utc: '2026-11-22T16:00:00Z' }),
        now,
      ),
    ).toBe(true);
    expect(
      matchCanAffectStandings(
        makeMatch({ status: 'not_started', time_utc: '2026-11-22T15:30:00Z' }),
        now,
      ),
    ).toBe(true);
  });

  it('excludes future scheduled, missing-time scheduled, cancelled, and postponed matches', () => {
    expect(
      matchCanAffectStandings(
        makeMatch({ status: 'scheduled', time_utc: '2026-11-22T16:01:00Z' }),
        now,
      ),
    ).toBe(false);
    expect(matchCanAffectStandings(makeMatch({ status: 'scheduled' }), now)).toBe(false);
    expect(
      matchCanAffectStandings(
        makeMatch({ status: 'cancelled', time_utc: '2026-11-22T14:00:00Z' }),
        now,
      ),
    ).toBe(false);
    expect(
      matchCanAffectStandings(
        makeMatch({ status: 'postponed', time_utc: '2026-11-22T14:00:00Z' }),
        now,
      ),
    ).toBe(false);
  });

  it('computes the delay to the soonest hidden future match within 24 hours', () => {
    const matches = [
      makeMatch({ id: 'past', status: 'scheduled', time_utc: '2026-11-22T15:50:00Z' }),
      makeMatch({ id: 'unhidden', status: 'scheduled', time_utc: '2026-11-22T16:05:00Z' }),
      makeMatch({ id: 'later', status: 'scheduled', time_utc: '2026-11-22T17:00:00Z' }),
      makeMatch({ id: 'soon', status: 'scheduled', time_utc: '2026-11-22T16:10:00Z' }),
      makeMatch({ id: 'cancelled', status: 'cancelled', time_utc: '2026-11-22T16:02:00Z' }),
    ];
    const hidden = new Set(['past', 'later', 'soon', 'cancelled']);
    expect(nextHiddenKickoffDelayMs(matches, (id) => hidden.has(id), now)).toBe(10 * 60_000);
    expect(nextHiddenKickoffDelayMs(matches, () => false, now)).toBeNull();
    expect(nextUpcomingKickoffDelayMs(matches, now)).toBe(5 * 60_000);
  });
});

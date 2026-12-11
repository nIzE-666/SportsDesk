// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/bridge';
import { viewState } from '../../lib/viewState';
import { f1SpoilerId, hideResult, revealResult } from '../spoilers/spoilerStore';
import { F1Analysis } from './F1Analysis';
import { Overview } from './Overview';
import { RaceWeekend } from './RaceWeekend';
import { SeasonProvider } from './SeasonContext';
import { Standings } from './Standings';
import type { F1AnalysisMode } from './f1Tabs';
import type { JolpicaRace } from './types';

vi.mock('../../lib/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/bridge')>()),
  api: vi.fn(),
}));
vi.mock('./ComparisonChart', () => ({ ComparisonChart: () => null }));
vi.mock('./useWeekendSeason', () => ({
  useWeekendSeason: () => ({
    data: {
      races: [
        {
          season: '2026',
          round: '1',
          raceName: 'Australian Grand Prix',
          date: '2026-03-08',
          Circuit: { circuitId: 'australia', circuitName: 'Albert Park' },
          Results: [
            {
              position: '1',
              positionText: '1',
              points: '25',
              status: 'Finished',
              Driver: {
                driverId: 'max_verstappen',
                givenName: 'Max',
                familyName: 'Verstappen',
                code: 'VER',
              },
              Constructor: { constructorId: 'red_bull', name: 'Red Bull' },
            },
            {
              position: '2',
              positionText: '2',
              points: '18',
              status: 'Finished',
              Driver: { driverId: 'norris', givenName: 'Lando', familyName: 'Norris', code: 'NOR' },
              Constructor: { constructorId: 'mclaren', name: 'McLaren' },
            },
          ],
        },
        {
          season: '2026',
          round: '3',
          raceName: 'Japanese Grand Prix',
          date: '2026-04-05',
          Circuit: { circuitId: 'japan', circuitName: 'Suzuka' },
          Results: [
            {
              position: '1',
              positionText: '1',
              points: '25',
              status: 'Finished',
              Driver: { driverId: 'norris', givenName: 'Lando', familyName: 'Norris', code: 'NOR' },
              Constructor: { constructorId: 'mclaren', name: 'McLaren' },
            },
            {
              position: '2',
              positionText: '2',
              points: '18',
              status: 'Finished',
              Driver: {
                driverId: 'max_verstappen',
                givenName: 'Max',
                familyName: 'Verstappen',
                code: 'VER',
              },
              Constructor: { constructorId: 'red_bull', name: 'Red Bull' },
            },
          ],
        },
      ],
      sprints: [],
      qualifying: [],
      issues: [],
      stale: false,
      fetchedAt: '2026-05-01T00:00:00Z',
    },
    busy: false,
    error: null,
    reload: vi.fn(),
  }),
}));

const DRIVER_MAX = {
  driverId: 'max_verstappen',
  givenName: 'Max',
  familyName: 'Verstappen',
  code: 'VER',
  permanentNumber: '1',
  nationality: 'Dutch',
  dateOfBirth: '1997-09-30',
};
const DRIVER_NOR = {
  driverId: 'norris',
  givenName: 'Lando',
  familyName: 'Norris',
  code: 'NOR',
  permanentNumber: '4',
  nationality: 'British',
  dateOfBirth: '1999-11-13',
};
const TEAM_RB = { constructorId: 'red_bull', name: 'Red Bull', nationality: 'Austrian' };
const TEAM_MCL = { constructorId: 'mclaren', name: 'McLaren', nationality: 'British' };

const RACES: JolpicaRace[] = [
  {
    season: '2026',
    round: '1',
    raceName: 'Australian Grand Prix',
    date: '2026-03-08',
    time: '05:00:00Z',
    Circuit: { circuitId: 'australia', circuitName: 'Albert Park' },
  },
  {
    season: '2026',
    round: '3',
    raceName: 'Japanese Grand Prix',
    date: '2026-04-05',
    time: '05:00:00Z',
    Circuit: { circuitId: 'japan', circuitName: 'Suzuka' },
  },
  {
    season: '2026',
    round: '4',
    raceName: 'Las Vegas Grand Prix',
    date: '2026-11-22',
    time: '06:00:00Z',
    Circuit: { circuitId: 'vegas', circuitName: 'Las Vegas Strip' },
  },
];

const MEETINGS = [
  {
    meeting_key: 1001,
    meeting_name: 'Australian Grand Prix',
    date_start: '2026-03-06T00:00:00Z',
    date_end: '2026-03-08T12:00:00Z',
    year: 2026,
  },
  {
    meeting_key: 1003,
    meeting_name: 'Japanese Grand Prix',
    date_start: '2026-04-03T00:00:00Z',
    date_end: '2026-04-05T12:00:00Z',
    year: 2026,
  },
];

const SESSIONS = [
  {
    session_key: 5202,
    meeting_key: 1003,
    session_name: 'Race',
    session_type: 'Race',
    date_start: '2026-04-05T05:00:00Z',
    date_end: '2026-04-05T07:00:00Z',
    year: 2026,
    circuit_short_name: 'Suzuka',
  },
];

const OPENF1_DRIVERS = [
  { driver_number: 1, full_name: 'Max Verstappen', name_acronym: 'VER', team_name: 'Red Bull' },
  { driver_number: 4, full_name: 'Lando Norris', name_acronym: 'NOR', team_name: 'McLaren' },
];

const reply = (payload: unknown, source = 'jolpica') => ({
  payload,
  source,
  stale: false,
  fetchedAt: '2026-05-01T00:00:00Z',
});

let host: HTMLDivElement;
let root: Root;

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-05-01T00:00:00Z'));
  localStorage.clear();
  sessionStorage.clear();
  viewState.reset();
  viewState.write('f1.year', 2026);
  localStorage.setItem('sportsdesk.f1.favDrivers', JSON.stringify(['max_verstappen']));
  localStorage.setItem('sportsdesk.f1.favTeams', JSON.stringify(['red_bull']));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async (source, path) => {
    if (source === 'jolpica') {
      if (path.startsWith('2026.json'))
        return reply({ MRData: { RaceTable: { season: '2026', Races: RACES } } });
      if (path.includes('driverStandings'))
        return reply({
          MRData: {
            StandingsTable: {
              StandingsLists: [
                {
                  season: '2026',
                  round: '3',
                  DriverStandings: [
                    {
                      position: '1',
                      points: '321',
                      wins: '5',
                      Driver: DRIVER_MAX,
                      Constructors: [TEAM_RB, TEAM_MCL],
                    },
                    {
                      position: '2',
                      points: '299',
                      wins: '4',
                      Driver: DRIVER_NOR,
                      Constructors: [TEAM_MCL],
                    },
                  ],
                },
              ],
            },
          },
        });
      if (path.includes('constructorStandings'))
        return reply({
          MRData: {
            StandingsTable: {
              StandingsLists: [
                {
                  season: '2026',
                  round: '3',
                  ConstructorStandings: [
                    { position: '1', points: '521', wins: '5', Constructor: TEAM_RB },
                  ],
                },
              ],
            },
          },
        });
      if (path.includes('last/results') || path.startsWith('2026/3/results.json'))
        return reply({
          MRData: {
            RaceTable: {
              Races: [
                {
                  ...RACES[1]!,
                  Results: [
                    {
                      position: '1',
                      positionText: '1',
                      points: '25',
                      status: 'Finished',
                      Driver: DRIVER_MAX,
                      Constructor: TEAM_RB,
                    },
                  ],
                },
              ],
            },
          },
        });
      return reply({ MRData: { RaceTable: { Races: [] } } });
    }
    if (source === 'openf1') {
      if (path.startsWith('meetings')) return reply(MEETINGS, 'openf1');
      if (path.startsWith('sessions')) return reply(SESSIONS, 'openf1');
      if (path.startsWith('drivers')) return reply(OPENF1_DRIVERS, 'openf1');
      if (path.startsWith('laps'))
        return reply(
          [{ driver_number: 1, lap_number: 1, lap_duration: 91.5, st_speed: 320 }],
          'openf1',
        );
      return reply([], 'openf1');
    }
    return reply(null, source);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function AnalysisHarness({ initial }: { initial: F1AnalysisMode }) {
  const [mode, setMode] = useState<F1AnalysisMode>(initial);
  return (
    <SeasonProvider>
      <F1Analysis mode={mode} onModeChange={setMode} />
    </SeasonProvider>
  );
}

describe('F1 spoiler protection and presentation', () => {
  it('gates Overview Championship and Favourites when an early round is hidden, without gating latest race', async () => {
    hideResult({ kind: 'f1', id: f1SpoilerId('2026', '1'), label: 'Гран-при Австралии' });
    await act(async () =>
      root.render(
        <SeasonProvider>
          <Overview />
        </SeasonProvider>,
      ),
    );
    await settle();

    const latest = host.querySelector('[aria-label="Последняя гонка"]')!;
    const champ = host.querySelector('[aria-label="Чемпионат"]')!;
    const favs = host.querySelector('[aria-label="Избранные пилоты"]')!;

    expect(latest.textContent).toContain('Max Verstappen');
    expect(champ.textContent).toContain('Результат скрыт');
    expect(champ.textContent).not.toContain('321');
    expect(favs.textContent).toContain('Результат скрыт');
    expect(favs.textContent).not.toContain('321');

    // Reveal the single hidden round and confirm standings + points return with proper plural.
    const revealBtn = champ.querySelector<HTMLButtonElement>('.spoiler-gate button');
    expect(revealBtn?.textContent).toContain('Показать результат');
    await act(async () => revealBtn!.click());
    await settle();

    expect(champ.textContent).toContain('321');
    expect(champ.textContent).toContain('521 очко');
    expect(favs.textContent).toContain('Max Verstappen');
  });

  it('offers temporary standings peek and per-stage chips when multiple rounds are hidden without removing round protection', async () => {
    hideResult({ kind: 'f1', id: f1SpoilerId('2026', '1') });
    hideResult({ kind: 'f1', id: f1SpoilerId('2026', '3') });
    await act(async () =>
      root.render(
        <SeasonProvider>
          <Overview />
        </SeasonProvider>,
      ),
    );
    await settle();

    const latest = host.querySelector('[aria-label="Последняя гонка"]')!;
    const champ = host.querySelector('[aria-label="Чемпионат"]')!;

    // Latest race has exactly one «Показать результат» button (from SpoilerGate, not duplicated in header).
    const latestRevealButtons = [...latest.querySelectorAll('button')].filter((b) =>
      b.textContent?.includes('Показать результат'),
    );
    expect(latestRevealButtons).toHaveLength(1);

    // Championship lists both hidden rounds with individual stage chips + temporary peek button.
    expect(champ.textContent).toContain('Скрыты этапы: 1, 3.');
    const stageChip = champ.querySelector<HTMLButtonElement>(
      'button[aria-label="Показать этап 1"]',
    );
    expect(stageChip?.textContent).toContain('Этап 1');
    const peekBtn = [...champ.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Показать зачёт на этот раз'),
    );
    expect(peekBtn).toBeDefined();
    await act(async () => peekBtn!.click());
    await settle();
    expect(champ.textContent).toContain('321');
    // Latest race (round 3) remains spoiler-protected!
    expect(latest.textContent).toContain('Результат скрыт');
  });

  it('does not gate 2026 Standings when a 2025 round is hidden, and localizes Standings metadata', async () => {
    hideResult({ kind: 'f1', id: f1SpoilerId('2025', '1') });
    await act(async () =>
      root.render(
        <SeasonProvider>
          <Standings />
        </SeasonProvider>,
      ),
    );
    await settle();

    expect(host.textContent).not.toContain('Результат скрыт');
    expect(host.textContent).toContain('Max Verstappen');

    // Expand first driver row: Russian country, Russian date, no false «Показана последняя.» note.
    const expandBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label*="Показать подробности: Max Verstappen"]',
    );
    await act(async () => expandBtn!.click());
    const expandText = host.querySelector('.f1-expand')?.textContent ?? '';
    expect(expandText).toContain('Нидерланды');
    expect(expandText).toContain('30 сентября 1997');
    expect(expandText).not.toContain('Dutch');
    expect(expandText).not.toContain('1997-09-30');
    expect(expandText).not.toContain('Показана последняя.');

    // Hiding a 2026 round immediately gates Standings, and revealing restores it.
    await act(async () => hideResult({ kind: 'f1', id: f1SpoilerId('2026', '1') }));
    expect(host.textContent).toContain('Результат скрыт');
    expect(host.textContent).not.toContain('Max Verstappen');

    await act(async () => revealResult('f1', f1SpoilerId('2026', '1')));
    expect(host.textContent).toContain('Max Verstappen');
  });

  it('gates fallback OpenF1 session and race pace in F1Analysis when the displayed weekend is hidden', async () => {
    hideResult({ kind: 'f1', id: f1SpoilerId('2026', '3') });
    await act(async () => root.render(<AnalysisHarness initial="session" />));
    await settle();

    // Season choice falls back locally to round 3 (Japanese Grand Prix), which is hidden.
    expect(host.querySelector('.f1-analysis-note')?.textContent).toContain(
      'Показан последний завершённый этап.',
    );
    expect(host.textContent).toContain('Результат скрыт');
    expect(host.textContent).not.toContain('91.500');

    // Switching to race pace also gates the fallback round 3.
    const paceTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) =>
      t.textContent?.includes('Темп по кругам'),
    )!;
    await act(async () => paceTab.click());
    await settle();
    expect(host.textContent).toContain('Результат скрыт');
    expect(host.querySelector('.race-pace-panel')).toBeNull();

    // Revealing round 3 restores RacePacePanel immediately.
    const revealBtn = host.querySelector<HTMLButtonElement>('.spoiler-gate button')!;
    await act(async () => revealBtn.click());
    await settle();
    expect(host.querySelector('.race-pace-panel')).not.toBeNull();
  });

  it('gates season Compare when any covered round is hidden', async () => {
    hideResult({ kind: 'f1', id: f1SpoilerId('2026', '1') });
    await act(async () => root.render(<AnalysisHarness initial="compare" />));
    await settle();

    expect(host.textContent).toContain('Результат скрыт');
    expect(host.textContent).not.toContain('Уикенды в цифрах');

    await act(async () => revealResult('f1', f1SpoilerId('2026', '1')));
    await settle();
    expect(host.textContent).toContain('Уикенды в цифрах');
  });

  it('renders only one reveal button on finished RaceWeekend and keeps header toggle on upcoming weekend', async () => {
    hideResult({ kind: 'f1', id: f1SpoilerId('2026', '3') });
    await act(async () => root.render(<RaceWeekend race={RACES[1]!} />));
    await settle();

    const finishedRevealBtns = [...host.querySelectorAll('button')].filter((b) =>
      b.textContent?.includes('Показать результат'),
    );
    expect(finishedRevealBtns).toHaveLength(1);

    // Upcoming race pre-hidden: bypasses SpoilerGate, keeps header toggle so user can cancel.
    await act(async () => {
      hideResult({ kind: 'f1', id: f1SpoilerId('2026', '4') });
    });
    await act(async () => root.render(<RaceWeekend race={RACES[2]!} />));
    await settle();

    const headerToggle = host.querySelector('.ui-panel__header .spoiler-toggle');
    expect(headerToggle).not.toBeNull();
  });
});

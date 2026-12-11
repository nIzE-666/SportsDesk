import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { E2E_ORIGIN } from './origin';

const home = { id: 'arsenal', name: 'Arsenal' };
const away = { id: 'chelsea', name: 'Chelsea' };
const match = {
  id: 'analysis-fixture',
  home_team: home,
  away_team: away,
  status: 'finished',
  score_home: 2,
  score_away: 1,
  time_utc: '2026-11-08T18:00:00Z',
};
const shot = (id: string, minute: number, team = home.id, extra: Record<string, unknown> = {}) => ({
  id,
  team_id: team,
  player: { name: team === home.id ? 'Bukayo Saka' : 'Cole Palmer' },
  minute,
  x: 91,
  y: 30,
  expected_goals: 0.18,
  event_type: 'AttemptSaved',
  ...extra,
});
const shots = {
  match_id: match.id,
  periods: [
    {
      period: 'FirstHalf',
      shots: [
        shot('a', 11, home.id, { event_type: 'Goal', expected_goals: 0.46, x: 98, y: 32 }),
        shot('b', 23, away.id, { x: 78, y: 43, expected_goals: 0.04 }),
        shot('c', 45, home.id, { minute_added: 4, x: 94, y: 39, expected_goals: 0.32 }),
      ],
    },
    {
      period: 'SecondHalf',
      shots: [
        shot('d', 54, away.id, { x: 96, y: 28, expected_goals: 0.52, event_type: 'Goal' }),
        shot('e', 67, home.id, { x: null, y: null, expected_goals: null, event_type: 'Miss' }),
        shot('f', 82, home.id, { x: 99, y: 35, expected_goals: 0.61, event_type: 'Goal' }),
      ],
    },
  ],
};

/** Every tournament theme name that src/tokens.css defines. */
const TOURNAMENT_THEMES = [
  ...new Set(
    [...readFileSync('src/tokens.css', 'utf8').matchAll(/data-theme='([^']+)'/g)].map(
      (found) => found[1]!,
    ),
  ),
];

async function setup(page: Page, scheme: string, unavailable = false) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/bridge/api') {
      const path = url.searchParams.get('path') ?? '';
      let data: unknown = {};
      if (path === 'leagues')
        data = { leagues: [{ id: 'l_4WFCIZ', name: 'Premier League', seasons: ['2026/2027'] }] };
      else if (path.startsWith('leagues/'))
        data = { league: { id: 'l_4WFCIZ', name: 'Premier League' }, matches: [match] };
      else if (path === `matches/${match.id}`) data = match;
      else if (path.endsWith('/shots'))
        data = unavailable ? { match_id: match.id, periods: null } : shots;
      else if (path.endsWith('/momentum'))
        data = {
          points: unavailable
            ? []
            : Array.from({ length: 91 }, (_, minute) => ({
                minute,
                value: Math.round(Math.sin(minute * 0.18) * 54 + Math.cos(minute * 0.48) * 25),
              })),
        };
      else if (path.endsWith('/events')) data = { events: [] };
      else if (path.endsWith('/players')) data = [];
      else if (path.endsWith('/stats')) data = { periods: [] };
      return route.fulfill({
        json: {
          payload: { data },
          source: 'fixture',
          stale: false,
          fetchedAt: '2026-11-09T00:00:00Z',
        },
      });
    }
    if (url.pathname.startsWith('/bridge/')) return route.fulfill({ json: {} });
    if (url.origin !== E2E_ORIGIN)
      return route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" />',
      });
    return route.continue();
  });
  await page.addInitScript(
    ({ scheme, matchId }) => {
      localStorage.setItem('sportsdesk.scheme', scheme);
      localStorage.setItem('sportsdesk.sport', 'football');
      localStorage.setItem('sportsdesk.league', 'l_4WFCIZ');
      sessionStorage.setItem(`sportsdesk.view.match.${matchId}.tab`, JSON.stringify('analysis'));
    },
    { scheme, matchId: match.id },
  );
  await page.clock.setFixedTime(new Date('2026-11-09T00:00:00Z'));
  return errors;
}

async function openMatch(page: import('@playwright/test').Page) {
  await page
    .getByRole('navigation', { name: 'Разделы' })
    .getByRole('button', { name: 'Футбол', exact: true })
    .click();
  await page.locator('.shell-tabs').getByRole('tab', { name: 'Матчи', exact: true }).click();
  await page.locator(`[data-match-id="${match.id}"] .mt-open`).first().click();
  await page.getByRole('tab', { name: 'Разбор', exact: true }).click();
}

for (const scheme of ['dark', 'light'])
  for (const width of [1100, 1440]) {
    test(`${scheme} ${width}: analysis and filters`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      const errors = await setup(page, scheme);
      await page.goto('/');
      await openMatch(page);
      await page.evaluate(() => document.fonts.ready);
      const feature = page.locator('.match-analysis');
      await expect(page.locator('.app-root')).toHaveAttribute('data-scheme', scheme);
      const usesTeamPair = await feature.evaluate((element) => {
        const resolve = (value: string) => {
          const probe = document.createElement('span');
          probe.style.color = value;
          element.append(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        };
        return {
          home: resolve('var(--color-team-home)'),
          analysisHome: resolve('var(--analysis-home)'),
          away: resolve('var(--color-team-away)'),
          analysisAway: resolve('var(--analysis-away)'),
        };
      });
      expect(usesTeamPair.analysisHome).toBe(usesTeamPair.home);
      expect(usesTeamPair.analysisAway).toBe(usesTeamPair.away);
      const huePairs = await page.evaluate(
        ({ themes }) => {
          const root = document.querySelector<HTMLElement>('.app-root');
          if (!root) throw new Error('app root is missing');
          const originalScheme = root.getAttribute('data-scheme');
          const originalTheme = root.getAttribute('data-theme');
          const homeProbe = document.createElement('span');
          const awayProbe = document.createElement('span');
          homeProbe.style.color = 'var(--color-team-home)';
          awayProbe.style.color = 'var(--color-team-away)';
          root.append(homeProbe, awayProbe);
          const rgb = (value: string): [number, number, number] => {
            const found = /rgba?\((\d+)[\s,]+(\d+)[\s,]+(\d+)/u.exec(value);
            if (!found) throw new Error(`not an rgb colour: ${value}`);
            return [Number(found[1]), Number(found[2]), Number(found[3])];
          };
          const hue = ([red, green, blue]: [number, number, number]) => {
            const r = red / 255;
            const g = green / 255;
            const b = blue / 255;
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const delta = max - min;
            if (!delta) return 0;
            const raw =
              max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
            const degrees = raw * 60;
            return degrees < 0 ? degrees + 360 : degrees;
          };
          const pairs: Array<{ scheme: string; theme: string; difference: number }> = [];
          for (const scheme of ['dark', 'light']) {
            root.setAttribute('data-scheme', scheme);
            for (const theme of themes) {
              root.setAttribute('data-theme', theme);
              const home = hue(rgb(getComputedStyle(homeProbe).color));
              const away = hue(rgb(getComputedStyle(awayProbe).color));
              const distance = Math.abs(home - away);
              pairs.push({
                scheme,
                theme,
                difference: Math.round(Math.min(distance, 360 - distance)),
              });
            }
          }
          if (originalScheme === null) root.removeAttribute('data-scheme');
          else root.setAttribute('data-scheme', originalScheme);
          if (originalTheme === null) root.removeAttribute('data-theme');
          else root.setAttribute('data-theme', originalTheme);
          homeProbe.remove();
          awayProbe.remove();
          return pairs;
        },
        { themes: TOURNAMENT_THEMES },
      );
      for (const pair of huePairs)
        expect(
          pair.difference,
          `${pair.scheme} ${pair.theme}: home and away hue differ by ${pair.difference}°`,
        ).toBeGreaterThanOrEqual(60);
      await expect(feature.locator('.analysis-shot')).toHaveCount(5);
      await expect(feature).toContainText('Неполная кривая xG');
      await expect(page.getByRole('tab', { name: 'Разбор' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      // Expand scroll ancestors only for capture: Chromium clips a long element
      // screenshot at the app's internal scroll viewport otherwise.
      const captureStyle = await page.addStyleTag({
        content:
          '.app-root { height: auto; min-height: 100vh; overflow: visible; } .shell, .content { overflow: visible; } .shell-header { position: relative; }',
      });
      await expect(feature).toHaveScreenshot(`${scheme}-${width}-analysis.png`);
      await captureStyle.evaluate((element) => element.parentNode?.removeChild(element));
      await page
        .getByRole('radiogroup', { name: 'Команда', exact: true })
        .getByRole('radio', { name: home.name, exact: true })
        .click();
      await page
        .getByRole('radiogroup', { name: 'Период', exact: true })
        .getByRole('radio', { name: '1-й тайм', exact: true })
        .click();
      await expect(feature.locator('.analysis-shot')).toHaveCount(2);
      await expect(feature.locator('.analysis-shots tbody tr')).toHaveCount(2);
      await expect(feature.locator('.analysis-total.home')).toContainText('0,78');
      await page
        .getByRole('button', { name: 'Показать удар: Bukayo Saka, 11′', exact: true })
        .focus();
      await page.keyboard.press('Enter');
      await expect(feature.locator('.analysis-shot.selected')).toHaveCount(1);
      await page.getByRole('tab', { name: 'Обзор', exact: true }).click();
      await page.getByRole('tab', { name: 'Разбор', exact: true }).click();
      await expect(
        page
          .getByRole('radiogroup', { name: 'Команда', exact: true })
          .getByRole('radio', { name: home.name, exact: true }),
      ).toHaveAttribute('aria-checked', 'true');
      await expect(feature.locator('.analysis-shots tbody tr')).toHaveCount(2);
      expect(errors).toEqual([]);
    });
  }

test('unavailable analytics preserve the score and other match tabs', async ({ page }) => {
  await setup(page, 'dark', true);
  await page.goto('/');
  await openMatch(page);
  await expect(page.locator('.match-analysis')).toContainText(
    'Данных об ударах для этого матча нет.',
  );
  await expect(page.locator('.match-analysis')).toContainText(
    'Данных о давлении для этого матча нет.',
  );
  await expect(page.locator('.md-score')).toContainText('2 : 1');
  await page.getByRole('tab', { name: 'Обзор', exact: true }).click();
  await expect(page.locator('.md-events')).toContainText('Лента событий пуста.');
});

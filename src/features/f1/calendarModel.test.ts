import { describe, expect, it, vi } from 'vitest';
import f1Contracts from '../../shared/f1Contracts.json';
import { calendarMonth, countryLabel, grandPrixTitle } from './calendarModel';
import type { JolpicaRace } from './types';

const makeRace = (date: string, time?: string): JolpicaRace => ({
  season: '2026',
  round: '1',
  raceName: 'Madrid Grand Prix',
  date,
  time,
  Circuit: { circuitId: 'madrid', circuitName: 'Madring' },
});

describe('grandPrixTitle', () => {
  it('matches every shared F1 title contract case', () => {
    for (const c of f1Contracts.titleCases) {
      expect(grandPrixTitle(c.input).title, JSON.stringify(c)).toBe(c.expected);
    }
  });

  it('resolves every contract race with its country code and flag', () => {
    for (const [name, entry] of Object.entries(f1Contracts.races)) {
      const [expectedTitle, expectedCountry] = entry;
      const result = grandPrixTitle(name);
      expect(result.title, name).toBe(expectedTitle);
      expect(result.country, name).toBe(expectedCountry);
      expect(result.flag, name).not.toBe('🏁');
    }
    expect(grandPrixTitle('Madrid Grand Prix')).toEqual({
      title: 'Гран-при Мадрида',
      country: 'ES',
      flag: '🇪🇸',
    });
    expect(grandPrixTitle('  Monaco Grand Prix  ')).toEqual({
      title: 'Гран-при Монако',
      country: 'MC',
      flag: '🇲🇨',
    });
    expect(grandPrixTitle('Bahrain Grand Prix in Malaysia')).toEqual({
      title: 'Гран-при Бахрейна в Малайзии',
      country: 'MY',
      flag: '🇲🇾',
    });
    expect(countryLabel('Malaysia')).toBe('Малайзия');
  });

  it('keeps unknown or blank names with a fallback flag', () => {
    expect(grandPrixTitle('Custom Prix')).toEqual({
      title: 'Custom Prix',
      country: '',
      flag: '🏁',
    });
    expect(grandPrixTitle('')).toEqual({
      title: '',
      country: '',
      flag: '🏁',
    });
  });
});

describe('calendarMonth', () => {
  it('reuses cached Intl.DateTimeFormat instances per time zone and handles fallbacks', () => {
    const spy = vi.spyOn(Intl, 'DateTimeFormat');
    try {
      const race = makeRace('2026-09-13', '13:00:00Z');
      const first = calendarMonth(race, 'Europe/Madrid');
      const callsAfterFirst = spy.mock.calls.length;
      const second = calendarMonth(race, 'Europe/Madrid');

      expect(first).toContain('сентябрь');
      expect(second).toBe(first);
      expect(spy.mock.calls.length).toBe(callsAfterFirst);

      expect(calendarMonth(race, 'Invalid/Zone')).toBe('2026-09');
      expect(calendarMonth(makeRace('invalid-date'), 'UTC')).toBe('Дата уточняется');
    } finally {
      spy.mockRestore();
    }
  });
});

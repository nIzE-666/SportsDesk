import { afterEach, describe, expect, it } from 'vitest';
import {
  __resetIntlCacheForTest,
  getDateTimeFormatter,
  tryGetDateTimeFormatter,
} from './intlCache';

afterEach(() => {
  __resetIntlCacheForTest();
});

describe('intlCache', () => {
  it('reuses the same DateTimeFormat instance regardless of option property order', () => {
    const a = getDateTimeFormatter('ru-RU', {
      timeZone: 'Asia/Yakutsk',
      hour: '2-digit',
      minute: '2-digit',
    });
    const b = getDateTimeFormatter('ru-RU', {
      minute: '2-digit',
      timeZone: 'Asia/Yakutsk',
      hour: '2-digit',
    });
    const c = getDateTimeFormatter('ru-RU', {
      minute: '2-digit',
      timeZone: 'Asia/Yakutsk',
      hour: '2-digit',
      second: undefined,
    });
    expect(a).toBe(b);
    expect(a).toBe(c);
  });

  it('distinguishes different locales and options', () => {
    const ru = getDateTimeFormatter('ru-RU', { timeZone: 'UTC', hour: '2-digit' });
    const en = getDateTimeFormatter('en-US', { timeZone: 'UTC', hour: '2-digit' });
    const tokyo = getDateTimeFormatter('ru-RU', { timeZone: 'Asia/Tokyo', hour: '2-digit' });
    expect(ru).not.toBe(en);
    expect(ru).not.toBe(tokyo);
  });

  it('throws on invalid timezone in getDateTimeFormatter and returns null in tryGetDateTimeFormatter', () => {
    expect(() => getDateTimeFormatter('en-US', { timeZone: 'Invalid/Zone' })).toThrow(RangeError);
    expect(tryGetDateTimeFormatter('en-US', { timeZone: 'Invalid/Zone' })).toBeNull();
  });

  it('evicts the least-recently-used formatter when exceeding the 256-entry cap', () => {
    const first = getDateTimeFormatter('en-US', { timeZone: 'UTC', year: 'numeric' });
    const second = getDateTimeFormatter('en-US', { timeZone: 'UTC', month: 'numeric' });
    // Touch `first` so `second` becomes the oldest entry.
    expect(getDateTimeFormatter('en-US', { timeZone: 'UTC', year: 'numeric' })).toBe(first);

    const locales = ['en-US', 'ru-RU', 'de-DE', 'fr-FR', 'es-ES', 'it-IT', 'ja-JP', 'ko-KR'];
    const zones = [
      'UTC',
      'Europe/London',
      'Europe/Moscow',
      'Europe/Berlin',
      'Europe/Paris',
      'Europe/Madrid',
      'Europe/Rome',
      'Asia/Tokyo',
      'Asia/Yakutsk',
      'Asia/Seoul',
      'Asia/Shanghai',
      'Asia/Dubai',
      'Asia/Kolkata',
      'Asia/Singapore',
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'America/Sao_Paulo',
      'America/Toronto',
      'America/Mexico_City',
      'America/Argentina/Buenos_Aires',
      'Australia/Sydney',
      'Australia/Melbourne',
      'Pacific/Auckland',
      'Pacific/Honolulu',
      'Africa/Cairo',
      'Africa/Johannesburg',
      'Africa/Lagos',
      'Atlantic/Reykjavik',
      'Europe/Istanbul',
      'Europe/Warsaw',
    ];
    let created = 0;
    for (const loc of locales) {
      for (const tz of zones) {
        if (created >= 255) break;
        getDateTimeFormatter(loc, { timeZone: tz, day: '2-digit' });
        created += 1;
      }
    }
    // `second` was evicted; `first` is still cached if within 256 (255 + 1 = 256).
    expect(getDateTimeFormatter('en-US', { timeZone: 'UTC', year: 'numeric' })).toBe(first);
    expect(getDateTimeFormatter('en-US', { timeZone: 'UTC', month: 'numeric' })).not.toBe(second);
  });
});

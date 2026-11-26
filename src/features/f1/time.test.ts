import { describe, expect, it } from 'vitest';
import { formatRaceDateTime, parseUtc } from './time';

describe('f1/time data honesty', () => {
  it('returns null instead of inventing midnight UTC when time is omitted', () => {
    expect(parseUtc('2026-11-21')).toBeNull();
    expect(parseUtc('2026-11-21', '')).toBeNull();
    expect(parseUtc('2026-11-21', '   ')).toBeNull();
    expect(parseUtc('2026-11-21', '06:00:00Z')).not.toBeNull();
  });

  it('formats races without time as date plus "время уточняется"', () => {
    const label = formatRaceDateTime('2026-11-21', undefined, 'UTC');
    expect(label).toContain('время уточняется');
    expect(label).not.toContain('00:00');
  });
});

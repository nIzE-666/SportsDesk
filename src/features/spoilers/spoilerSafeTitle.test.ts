import { describe, expect, it } from 'vitest';
import {
  HIDDEN_EVENT_TITLE,
  HIDDEN_F1_EVENT_TITLE,
  f1SpoilerId,
  spoilerKey,
  spoilerSafeTitle,
} from './spoilerStore';

describe('spoilerSafeTitle', () => {
  it('masks football goal/score titles when match is hidden', () => {
    const hidden = new Set([spoilerKey('football', 'm1')]);
    expect(
      spoilerSafeTitle(hidden, {
        sport: 'football',
        kind: 'goal',
        matchId: 'm1',
        title: 'Гол! 2:1 Арсенал',
      }),
    ).toBe(HIDDEN_EVENT_TITLE);
  });

  it('masks F1 result titles when round is hidden', () => {
    const hidden = new Set([spoilerKey('f1', f1SpoilerId('2026', '21'))]);
    expect(
      spoilerSafeTitle(hidden, {
        sport: 'f1',
        kind: 'result',
        season: '2026',
        round: '21',
        title: 'Гран-при Бразилии · победа Ферстаппена',
      }),
    ).toBe(HIDDEN_F1_EVENT_TITLE);
  });

  it('keeps non-result reminders and unhidden titles intact', () => {
    const hidden = new Set([spoilerKey('football', 'm1')]);
    expect(
      spoilerSafeTitle(hidden, {
        sport: 'football',
        kind: 'reminder',
        matchId: 'm1',
        title: 'Матч скоро начнётся',
      }),
    ).toBe('Матч скоро начнётся');
    expect(
      spoilerSafeTitle(new Set(), {
        sport: 'football',
        kind: 'goal',
        matchId: 'm1',
        title: 'Гол! 2:1 Арсенал',
      }),
    ).toBe('Гол! 2:1 Арсенал');
  });
});

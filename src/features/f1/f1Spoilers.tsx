import type { ReactNode } from 'react';
import { EyeOff } from 'lucide-react';
import { EmptyState } from '../../kit';
import { SpoilerGate } from '../spoilers/SpoilerGate';
import { f1SpoilerId } from '../spoilers/spoilerStore';

/**
 * Finds hidden F1 rounds in a given season that overlap with displayed season data.
 *
 * When `maxCoveredRound` is known (e.g. standings after round N or latest finished round),
 * pre-hidden future rounds (`round > maxCoveredRound`) are ignored so upcoming spoiler flags
 * do not blank out already-completed standings.
 */
export function hiddenRoundsInSeason(
  hidden: ReadonlySet<string>,
  season: number | string,
  options?: {
    maxCoveredRound?: number | null;
    coveredRounds?: ReadonlySet<string>;
    upcomingRounds?: ReadonlySet<string>;
  },
): string[] {
  const prefix = `f1:${String(season)}|`;
  const rounds: string[] = [];
  for (const key of hidden) {
    if (!key.startsWith(prefix)) continue;
    const round = key.slice(prefix.length).trim();
    if (!round) continue;
    if (options?.coveredRounds && options.coveredRounds.size > 0) {
      if (options.coveredRounds.has(round)) rounds.push(round);
      continue;
    }
    const num = Number(round);
    if (options?.maxCoveredRound != null && Number.isFinite(num)) {
      if (num <= options.maxCoveredRound) rounds.push(round);
      continue;
    }
    if (options?.upcomingRounds?.has(round)) continue;
    rounds.push(round);
  }
  return rounds.sort((a, b) => Number(a) - Number(b));
}

export function parseRoundNumber(value: string | number | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (!value || !value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Gates F1 season aggregates (standings, comparison) when one or more covered rounds are hidden.
 *
 * With a single hidden round, delegates to `SpoilerGate` so the user can reveal that round.
 * With multiple hidden rounds, avoids a single "reveal all" button and lists the hidden rounds.
 */
export function F1SeasonSpoilerGate({
  year,
  hiddenRounds,
  children,
}: {
  year: number | string;
  hiddenRounds: readonly string[];
  children: ReactNode;
}) {
  if (hiddenRounds.length === 0) return <>{children}</>;
  if (hiddenRounds.length === 1) {
    return (
      <SpoilerGate kind="f1" id={f1SpoilerId(String(year), hiddenRounds[0]!)}>
        {children}
      </SpoilerGate>
    );
  }
  return (
    <EmptyState
      className="spoiler-gate"
      icon={<EyeOff size={20} />}
      title="Результаты скрыты"
      message={`Скрыты этапы: ${hiddenRounds.join(', ')}.`}
    />
  );
}

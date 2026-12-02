import f1Contracts from '../../shared/f1Contracts.json';
import type { JolpicaRace } from './types';
import { weekendSchedule } from './weekendSchedule';

const TITLES = new Map<string, readonly [string, string]>(
  Object.entries(f1Contracts.races).map(([name, entry]) => [
    name,
    [entry[0] ?? name, entry[1] ?? ''] as const,
  ]),
);
const COUNTRIES_RU: Record<string, string> = {
  Australia: 'Австралия',
  Austria: 'Австрия',
  Azerbaijan: 'Азербайджан',
  Bahrain: 'Бахрейн',
  Belgium: 'Бельгия',
  Brazil: 'Бразилия',
  Canada: 'Канада',
  China: 'Китай',
  France: 'Франция',
  Germany: 'Германия',
  Hungary: 'Венгрия',
  Italy: 'Италия',
  Japan: 'Япония',
  Mexico: 'Мексика',
  Monaco: 'Монако',
  Netherlands: 'Нидерланды',
  Portugal: 'Португалия',
  Qatar: 'Катар',
  'Saudi Arabia': 'Саудовская Аравия',
  Singapore: 'Сингапур',
  Spain: 'Испания',
  Turkey: 'Турция',
  UAE: 'ОАЭ',
  'United Arab Emirates': 'ОАЭ',
  UK: 'Великобритания',
  'United Kingdom': 'Великобритания',
  USA: 'США',
  'United States': 'США',
};

export function countryLabel(country?: string | null): string {
  if (!country) return '';
  const trimmed = country.trim();
  return COUNTRIES_RU[trimmed] ?? trimmed;
}

/** Русское название Гран-при и флаг страны по английскому названию из Jolpica. */
export function grandPrixTitle(raceName: string) {
  const [title, country] = TITLES.get(raceName) ?? TITLES.get(raceName.trim()) ?? [raceName, ''];
  const flag = country
    ? [...country].map((c) => String.fromCodePoint(127397 + c.charCodeAt(0))).join('')
    : '🏁';
  return { title, country, flag };
}
export function racePresentation(race: JolpicaRace) {
  return grandPrixTitle(race.raceName);
}
export function raceStart(race: JolpicaRace): Date | null {
  return weekendSchedule(race).find((s) => s.id === 'race')?.start ?? null;
}
export function calendarPhase(race: JolpicaRace, now: number): 'upcoming' | 'past' {
  const start = raceStart(race);
  // The label is about the schedule, never a claim that results are published.
  return (
    start
      ? start.getTime() + 3 * 60 * 60_000 < now
      : /^\d{4}-\d{2}-\d{2}$/.test(race.date) &&
        race.date < new Date(now).toISOString().slice(0, 10)
  )
    ? 'past'
    : 'upcoming';
}
export function orderedCalendar(races: JolpicaRace[]) {
  return [...new Map(races.map((r) => [`${r.season}:${r.round}`, r])).values()].sort(
    (a, b) => a.date.localeCompare(b.date) || Number(a.round) - Number(b.round),
  );
}
const monthFormatters = new Map<string, Intl.DateTimeFormat>();

function monthFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = monthFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('ru-RU', {
      month: 'long',
      year: 'numeric',
      timeZone,
    });
    if (monthFormatters.size >= 32) monthFormatters.clear();
    monthFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function calendarMonth(race: JolpicaRace, timeZone: string) {
  const exact = raceStart(race);
  const date = exact ?? new Date(`${race.date}T12:00:00Z`);
  if (!Number.isFinite(date.getTime())) return 'Дата уточняется';
  try {
    return monthFormatter(exact ? timeZone : 'UTC').format(date);
  } catch {
    return race.date.slice(0, 7);
  }
}

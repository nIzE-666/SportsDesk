/**
 * Time helpers scoped to F1 feature. Time zone comes from localStorage
 * `sportsdesk.timezone` (default Asia/Yakutsk). All upstream times are UTC.
 */

import { formatHumanDate, formatHumanDateTime } from '../../lib/humanDate';
import { tryGetDateTimeFormatter } from '../../lib/intlCache';
import { isValidTimezone } from '../football/storage';

export const DEFAULT_TZ = 'Asia/Yakutsk';

export function getTimeZone(): string {
  try {
    const raw = localStorage.getItem('sportsdesk.timezone');
    if (raw && raw.trim() && isValidTimezone(raw.trim())) return raw.trim();
  } catch {
    /* ignore */
  }
  return DEFAULT_TZ;
}

export function parseUtc(date?: string | null, time?: string | null): Date | null {
  if (!date || !time || !time.trim()) return null;
  const trimmed = time.trim();
  const t = trimmed.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(trimmed) ? trimmed : trimmed + 'Z';
  const d = new Date(`${date.trim()}T${t}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Honest race/session datetime label: never invents midnight when time is unknown.
 * If only the calendar date is known, shows date + «время уточняется».
 */
export function formatRaceDateTime(
  date?: string | null,
  time?: string | null,
  tz = getTimeZone(),
): string {
  const dt = parseUtc(date, time);
  if (dt) return formatHumanDateTime(dt, tz);
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
    return `${formatHumanDate(date.trim(), tz)} · время уточняется`;
  }
  return '—';
}

/** «сегодня 12:00», «сб, 22 нояб., 12:00»; без даты — «—». */
export function formatDateTime(d: Date | null, tz = getTimeZone()): string {
  return formatHumanDateTime(d, tz);
}

/** «сегодня», «сб, 22 нояб.», для другого года — с годом. */
export function formatDate(d: Date | null, tz = getTimeZone()): string {
  return formatHumanDate(d, tz);
}

/** Раньше был компактный числовой вид; теперь везде один человеческий формат. */
export function formatShort(d: Date | null, tz = getTimeZone()): string {
  return formatHumanDateTime(d, tz);
}

export function formatFetchedAt(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const fmt = tryGetDateTimeFormatter('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: getTimeZone(),
  });
  return fmt ? fmt.format(d) : iso;
}

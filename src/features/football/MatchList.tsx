import { useId, useMemo, useRef, type ReactNode } from 'react';
import { formatHumanDate } from '../../lib/humanDate';
import { tryGetDateTimeFormatter } from '../../lib/intlCache';
import { cx } from '../../kit/classes';
import './MatchList.css';

/**
 * One list of rows grouped by day or by month. The kit `MatchRow` decides how
 * a row looks; screens pass already formatted times and build each row
 * themselves, so the same grouping works for league, cup and club lists.
 */
export interface MatchListProps<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  /** Calendar date (`2026-11-22`) or an ISO timestamp of the kick-off. */
  getTime: (item: T) => string | null | undefined;
  renderRow: (item: T) => ReactNode;
  timezone: string;
  now?: number;
  /**
   * `nearest` shows today first, then coming and past days by distance from it;
   * `ascending` is calendar order. Rows inside a group always go by time.
   */
  dayOrder?: 'nearest' | 'ascending';
  /** `day` is the list of U4.2; `month` is for a season schedule of one club. */
  grouping?: 'day' | 'month';
  /** Show at most this many rows in group order; the caller adds «Показать все». */
  limit?: number;
  className?: string;
}

export interface MatchDayGroup<T> {
  key: string | null;
  label: string;
  items: T[];
}

const DAY_MS = 86_400_000;

function dayFormatter(timezone: string): Intl.DateTimeFormat | null {
  return tryGetDateTimeFormatter('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function monthFormatter(timezone: string): Intl.DateTimeFormat | null {
  return tryGetDateTimeFormatter('ru-RU', {
    timeZone: timezone,
    month: 'long',
    year: 'numeric',
  });
}

function formatDayFromFormatter(
  value: string | null | undefined,
  formatter: Intl.DateTimeFormat | null,
): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) return value;
  if (!formatter) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = formatter.formatToParts(date);
  let year: string | undefined;
  let month: string | undefined;
  let day: string | undefined;
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  if (!year || !month || !day) return null;
  return `${year}-${month}-${day}`;
}

/** Local calendar day of a value: the date itself or the day of a timestamp in the timezone. */
export function matchDayKey(value: string | null | undefined, timezone: string): string | null {
  return formatDayFromFormatter(value, dayFormatter(timezone));
}

function capitalize(value: string): string {
  return value ? `${value[0]!.toLocaleUpperCase('ru')}${value.slice(1)}` : value;
}

/** «Сегодня», «Завтра», «сб, 22 нояб.»; a missing day stays honest. */
export function matchDayLabel(day: string | null, timezone: string, now: number): string {
  if (!day) return 'Без даты';
  const label = formatHumanDate(day, timezone, now);
  return /^(сегодня|завтра|вчера)(?:\s|$)/u.test(label) ? capitalize(label) : label;
}

/** «Ноябрь 2026» from a `YYYY-MM` key, in the same timezone as the matches. */
export function matchMonthLabel(month: string | null, timezone: string): string {
  if (!month) return 'Без даты';
  const match = /^(\d{4})-(\d{2})$/u.exec(month);
  if (!match) return 'Без даты';
  const year = Number(match[1]);
  const number = Number(match[2]);
  if (!Number.isFinite(year) || !Number.isFinite(number)) return 'Без даты';
  const formatter = monthFormatter(timezone);
  if (!formatter) return 'Без даты';
  const date = new Date(Date.UTC(year, number - 1, 15, 12));
  const parts = formatter.formatToParts(date);
  const monthName = parts.find((part) => part.type === 'month')?.value;
  const yearName = parts.find((part) => part.type === 'year')?.value;
  if (!monthName || !yearName) return 'Без даты';
  return capitalize(`${monthName} ${yearName}`);
}

/** `YYYY-MM` of the local calendar day; a missing date stays ungrouped. */
export function matchMonthKey(value: string | null | undefined, timezone: string): string | null {
  const day = matchDayKey(value, timezone);
  return day ? day.slice(0, 7) : null;
}

function dayNumber(day: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  if (!match) return null;
  return Math.round(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS);
}

function monthNumber(month: string): number | null {
  const match = /^(\d{4})-(\d{2})$/u.exec(month);
  if (!match) return null;
  return Number(match[1]) * 12 + Number(match[2]) - 1;
}

function sortValue(value: string | null | undefined): number {
  if (!value) return Number.POSITIVE_INFINITY;
  const parsed = /^\d{4}-\d{2}-\d{2}$/u.test(value)
    ? Date.parse(`${value}T00:00:00Z`)
    : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function orderGroups<T>(
  groups: Map<string | null, MatchDayGroup<T>>,
  keyNumber: (key: string) => number | null,
  todayNumber: number | null,
  dayOrder: 'nearest' | 'ascending',
): MatchDayGroup<T>[] {
  const ordered = [...groups.values()];
  ordered.sort((first, second) => {
    const firstDay = first.key ? keyNumber(first.key) : null;
    const secondDay = second.key ? keyNumber(second.key) : null;
    if (firstDay === null || secondDay === null) {
      if (firstDay === secondDay) return 0;
      return firstDay === null ? 1 : -1;
    }
    if (dayOrder === 'ascending' || todayNumber === null) return firstDay - secondDay;
    const distance = Math.abs(firstDay - todayNumber) - Math.abs(secondDay - todayNumber);
    if (distance !== 0) return distance;
    const firstFuture = firstDay >= todayNumber ? 0 : 1;
    const secondFuture = secondDay >= todayNumber ? 0 : 1;
    return firstFuture - secondFuture || firstDay - secondDay;
  });
  return ordered;
}

function sortGroupItems<T>(
  ordered: MatchDayGroup<T>[],
  getTime: (item: T) => string | null | undefined,
): MatchDayGroup<T>[] {
  for (const group of ordered) {
    if (group.items.length > 1) {
      const decorated = group.items.map((item, idx) => ({
        item,
        ts: sortValue(getTime(item)),
        idx,
      }));
      decorated.sort((first, second) => first.ts - second.ts || first.idx - second.idx);
      group.items = decorated.map((entry) => entry.item);
    }
  }
  return ordered;
}

export function groupMatchesByDay<T>(
  items: readonly T[],
  getTime: (item: T) => string | null | undefined,
  timezone: string,
  now: number,
  dayOrder: 'nearest' | 'ascending' = 'nearest',
): MatchDayGroup<T>[] {
  const formatter = dayFormatter(timezone);
  const today = formatDayFromFormatter(new Date(now).toISOString(), formatter);
  const todayNumber = today ? dayNumber(today) : null;
  const groups = new Map<string | null, MatchDayGroup<T>>();
  for (const item of items) {
    const day = formatDayFromFormatter(getTime(item), formatter);
    let group = groups.get(day);
    if (!group) {
      group = { key: day, label: matchDayLabel(day, timezone, now), items: [] };
      groups.set(day, group);
    }
    group.items.push(item);
  }
  const ordered = orderGroups(groups, dayNumber, todayNumber, dayOrder);
  return sortGroupItems(ordered, getTime);
}

/** Month groups for a club season; the same ordering rules as the day list. */
export function groupMatchesByMonth<T>(
  items: readonly T[],
  getTime: (item: T) => string | null | undefined,
  timezone: string,
  now: number,
  dayOrder: 'nearest' | 'ascending' = 'nearest',
): MatchDayGroup<T>[] {
  const formatter = dayFormatter(timezone);
  const todayDay = formatDayFromFormatter(new Date(now).toISOString(), formatter);
  const today = todayDay ? todayDay.slice(0, 7) : null;
  const todayNumber = today ? monthNumber(today) : null;
  const groups = new Map<string | null, MatchDayGroup<T>>();
  for (const item of items) {
    const day = formatDayFromFormatter(getTime(item), formatter);
    const month = day ? day.slice(0, 7) : null;
    let group = groups.get(month);
    if (!group) {
      group = { key: month, label: matchMonthLabel(month, timezone), items: [] };
      groups.set(month, group);
    }
    group.items.push(item);
  }
  const ordered = orderGroups(groups, monthNumber, todayNumber, dayOrder);
  return sortGroupItems(ordered, getTime);
}

function limitGroups<T>(groups: MatchDayGroup<T>[], limit: number | undefined): MatchDayGroup<T>[] {
  if (limit === undefined || !Number.isFinite(limit) || limit < 0) return groups;
  let remaining = limit;
  return groups.flatMap((group) => {
    if (remaining <= 0) return [];
    const items = group.items.slice(0, remaining);
    remaining -= items.length;
    return items.length ? [{ ...group, items }] : [];
  });
}

export function MatchList<T>({
  items,
  getKey,
  getTime,
  renderRow,
  timezone,
  now,
  dayOrder = 'nearest',
  grouping = 'day',
  limit,
  className,
}: MatchListProps<T>) {
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const getTimeRef = useRef(getTime);
  getTimeRef.current = getTime;

  const rawNow = now ?? Date.now();
  const dayBucket =
    matchDayKey(new Date(rawNow).toISOString(), timezone) ?? String(Math.floor(rawNow / DAY_MS));
  const nowBucketKey = `${timezone}|${dayBucket}`;
  const quantizedNowRef = useRef<{ key: string; value: number }>({
    key: nowBucketKey,
    value: rawNow,
  });
  if (quantizedNowRef.current.key !== nowBucketKey) {
    quantizedNowRef.current = { key: nowBucketKey, value: rawNow };
  }
  const quantizedNow = quantizedNowRef.current.value;

  const groups = useMemo(
    () =>
      limitGroups(
        grouping === 'month'
          ? groupMatchesByMonth(items, getTimeRef.current, timezone, quantizedNow, dayOrder)
          : groupMatchesByDay(items, getTimeRef.current, timezone, quantizedNow, dayOrder),
        limit,
      ),
    [items, timezone, quantizedNow, dayOrder, grouping, limit],
  );
  return (
    <div className={cx('match-list', className)}>
      {groups.map((group, index) => {
        const headingId = `${baseId}-group-${index}`;
        return (
          <section
            className="match-list__day"
            key={group.key ?? 'none'}
            aria-labelledby={headingId}
          >
            <h3 className="match-list__heading" id={headingId}>
              {group.label}
            </h3>
            <ul className="match-list__rows">
              {group.items.map((item) => (
                <li key={getKey(item)}>{renderRow(item)}</li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

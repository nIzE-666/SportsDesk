import { getJson } from '../football/storage';
import type { MatchEvent, MatchSummary } from '../football/types';
import {
  FOLLOWED_COMPETITION_IDS,
  goalSteps,
  matchStartMs,
  parseDateMatches,
  parseEvents,
  scoreValue,
  shiftDayKey,
  type DateMatchSummary,
} from './weekData';

const PREFIX = 'sportsdesk.home.archive.';
const RETENTION_MS = 35 * 24 * 60 * 60 * 1000;
const MAX_ARCHIVE_BYTES = 1024 * 1024;
const followed = new Set(FOLLOWED_COMPETITION_IDS);

interface ArchivedDay {
  matches: DateMatchSummary[];
  fetchedAt: string;
}

interface ArchivedEvents {
  result: string;
  events: MatchEvent[];
}

function matchDay(match: MatchSummary): string | null {
  const start = matchStartMs(match);
  return start === null ? null : new Date(start).toISOString().slice(0, 10);
}

function resultKey(match: MatchSummary): string | null {
  const home = scoreValue(match.score_home);
  const away = scoreValue(match.score_away);
  return home === null || away === null ? null : `${home}:${away}`;
}

interface ArchiveIndexEntry {
  date: number;
  size: number;
}

interface ArchiveIndex {
  storage: Storage;
  storageLength: number;
  entries: Map<string, ArchiveIndexEntry>;
  totalBytes: number;
  minDate: number;
  hasInvalidDate: boolean;
  lastKey: string | null;
}

let archiveIndex: ArchiveIndex | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (!event.key || event.key.startsWith(PREFIX)) {
      archiveIndex = null;
    }
  });
}

function keyDate(key: string): number {
  return Date.parse(key.slice(PREFIX.length).split('.')[1] ?? '');
}

function entryBytes(key: string, value: string | null): number {
  return 2 * (key.length + (value?.length ?? 0));
}

function recomputeMeta(idx: ArchiveIndex): void {
  let minDate = Infinity;
  let hasInvalidDate = false;
  let lastKey: string | null = null;
  for (const [key, entry] of idx.entries) {
    lastKey = key;
    if (!Number.isFinite(entry.date)) hasInvalidDate = true;
    else if (entry.date < minDate) minDate = entry.date;
  }
  idx.minDate = minDate;
  idx.hasInvalidDate = hasInvalidDate;
  idx.lastKey = lastKey;
}

function rebuildArchiveIndex(): ArchiveIndex {
  const entries = new Map<string, ArchiveIndexEntry>();
  let totalBytes = 0;
  let minDate = Infinity;
  let hasInvalidDate = false;
  let lastKey: string | null = null;
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(PREFIX)) continue;
    const date = keyDate(key);
    const size = entryBytes(key, localStorage.getItem(key));
    entries.set(key, { date, size });
    totalBytes += size;
    lastKey = key;
    if (!Number.isFinite(date)) hasInvalidDate = true;
    else if (date < minDate) minDate = date;
  }
  archiveIndex = {
    storage: localStorage,
    storageLength: localStorage.length,
    entries,
    totalBytes,
    minDate,
    hasInvalidDate,
    lastKey,
  };
  return archiveIndex;
}

function sampleMatches(key: string, entry: ArchiveIndexEntry): boolean {
  const raw = localStorage.getItem(key);
  return raw !== null && entryBytes(key, raw) === entry.size;
}

function ensureArchiveIndex(): ArchiveIndex {
  if (
    archiveIndex &&
    archiveIndex.storage === localStorage &&
    archiveIndex.storageLength === localStorage.length
  ) {
    if (archiveIndex.entries.size === 0) {
      if (localStorage.length === 0) return archiveIndex;
      return rebuildArchiveIndex();
    }
    const first = archiveIndex.entries.entries().next().value;
    const lastKey = archiveIndex.lastKey;
    const lastEntry = lastKey ? archiveIndex.entries.get(lastKey) : undefined;
    if (
      first &&
      sampleMatches(first[0], first[1]) &&
      (!lastKey || !lastEntry || lastKey === first[0] || sampleMatches(lastKey, lastEntry))
    ) {
      return archiveIndex;
    }
  }
  return rebuildArchiveIndex();
}

function trimWeekArchive(
  now: number,
  limit: number,
  replacing?: string,
  forceRebuild = false,
): void {
  const idx = forceRebuild ? rebuildArchiveIndex() : ensureArchiveIndex();
  const cutoff = now - RETENTION_MS;
  let removed = false;

  if (idx.hasInvalidDate || idx.minDate < cutoff) {
    for (const [key, entry] of idx.entries) {
      if (key === replacing) continue;
      if (!Number.isFinite(entry.date) || entry.date < cutoff) {
        localStorage.removeItem(key);
        idx.entries.delete(key);
        idx.totalBytes -= entry.size;
        removed = true;
      }
    }
  }

  const replacingSize = replacing ? (idx.entries.get(replacing)?.size ?? 0) : 0;
  let used = idx.totalBytes - replacingSize;

  if (used > limit) {
    const candidates: Array<{ key: string; date: number; size: number }> = [];
    for (const [key, entry] of idx.entries) {
      if (key === replacing) continue;
      candidates.push({ key, date: entry.date, size: entry.size });
    }
    candidates.sort((a, b) => a.date - b.date);
    for (const item of candidates) {
      if (used <= limit) break;
      localStorage.removeItem(item.key);
      idx.entries.delete(item.key);
      idx.totalBytes -= item.size;
      used -= item.size;
      removed = true;
    }
  }

  if (removed) {
    recomputeMeta(idx);
    idx.storageLength = localStorage.length;
  }
}

function saveArchive(key: string, data: ArchivedDay | ArchivedEvents): void {
  try {
    const value = JSON.stringify(data);
    const size = 2 * (key.length + value.length);
    if (size > MAX_ARCHIVE_BYTES || localStorage.getItem(key) === value) return;
    trimWeekArchive(Date.now(), MAX_ARCHIVE_BYTES - size, key);
    localStorage.setItem(key, value);
    if (archiveIndex && archiveIndex.storage === localStorage) {
      const previous = archiveIndex.entries.get(key);
      const date = keyDate(key);
      if (previous) archiveIndex.totalBytes -= previous.size;
      archiveIndex.entries.set(key, { date, size });
      archiveIndex.totalBytes += size;
      if (!previous) archiveIndex.lastKey = key;
      if (!Number.isFinite(date)) archiveIndex.hasInvalidDate = true;
      else if (date < archiveIndex.minDate) archiveIndex.minDate = date;
      archiveIndex.storageLength = localStorage.length;
    }
  } catch {
    archiveIndex = null;
    // The archive is optional when storage is unavailable.
  }
}

export function readArchivedDay(date: string): ArchivedDay | null {
  const saved = getJson<ArchivedDay | null>(`${PREFIX}day.${date}`, null);
  const matches = parseDateMatches(saved);
  if (!matches || !saved || !Number.isFinite(Date.parse(saved.fetchedAt))) return null;
  return { matches, fetchedAt: saved.fetchedAt };
}

export function archiveDay(date: string, matches: DateMatchSummary[], fetchedAt: string): void {
  if (!Number.isFinite(Date.parse(fetchedAt))) return;
  const current = readArchivedDay(date);
  if (current && Date.parse(current.fetchedAt) > Date.parse(fetchedAt)) return;
  saveArchive(`${PREFIX}day.${date}`, {
    matches: matches.filter((match) => match.league && followed.has(match.league.id)),
    fetchedAt,
  });
}

function canArchive(match: MatchSummary, events: MatchEvent[]): boolean {
  // Persist only feeds that can show the scoring sequence for the final result.
  const goals = goalSteps(match, events);
  const home = goals.filter((goal) => goal.side === 'home').length;
  return events.length > 0 && home === match.score_home && goals.length - home === match.score_away;
}

export function readArchivedEvents(match: MatchSummary): MatchEvent[] | null {
  const day = matchDay(match);
  const result = resultKey(match);
  if (!day || !result) return null;
  const saved = getJson<ArchivedEvents | null>(`${PREFIX}events.${day}.${match.id}`, null);
  const events = parseEvents(saved);
  return saved?.result === result && events && canArchive(match, events) ? events : null;
}

export function archiveEvents(match: MatchSummary, events: MatchEvent[]): void {
  const day = matchDay(match);
  const result = resultKey(match);
  if (!day || !result || !canArchive(match, events)) return;
  saveArchive(`${PREFIX}events.${day}.${match.id}`, { result, events });
}

export function pruneWeekArchive(now: number): void {
  try {
    trimWeekArchive(now, MAX_ARCHIVE_BYTES, undefined, true);
  } catch {
    archiveIndex = null;
    // Browsing still works if storage is unavailable.
  }
}

/** The planner needs selected cup fixtures as well as the league schedules it already loads. */
export function archivedPlannedFixtures(today: string, includes: (id: string) => boolean) {
  const matches = new Map<string, DateMatchSummary>();
  for (let offset = -2; offset <= 8; offset += 1) {
    for (const match of readArchivedDay(shiftDayKey(today, offset))?.matches ?? []) {
      if (typeof match.id === 'string' && match.home_team && match.away_team && includes(match.id))
        matches.set(match.id, match);
    }
  }
  return matches;
}

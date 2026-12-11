import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import '../../kit/showcaseFonts';
import { api } from '../../lib/bridge';
import { isCompetitionVisibleWith, useModules } from '../../lib/modules';
import { retainResource } from '../../lib/resourceHealth';
import { useUserTimezone } from '../football/storage';
import type { MatchSummary } from '../football/types';
import {
  archiveDay,
  archiveEvents,
  pruneWeekArchive,
  readArchivedDay,
  readArchivedEvents,
} from './weekArchive';
import {
  appendError,
  buildWeekDays,
  createTaskQueue,
  earlierFetchedAt,
  EVENTS_CONCURRENCY,
  FOLLOWED_COMPETITION_IDS,
  localDayKey,
  orderFinishedForEvents,
  parseDateMatches,
  parseEvents,
  parseSeasonMatches,
  resolveWeekWindow,
  selectWeekMatches,
  weekProgress,
  type WeekDay,
  type WeekError,
  type WeekEventState,
  type WeekMatch,
} from './weekData';

export const BATCH_FLUSH_MS = 60;
export const MAX_PREFETCH_EVENTS = 20;

export interface HomeWeekData {
  /** Local days, oldest first; includes the week selected on the track. */
  days: WeekDay[];
  /** Details of finished matches, keyed by match id. */
  events: Record<string, WeekEventState>;
  /** Season matches of every followed competition, keyed by league id. */
  seasonMatches: Record<string, MatchSummary[]>;
  /** «загружено 34 из 61» for the event requests. */
  progress: ReturnType<typeof weekProgress>;
  errors: WeekError[];
  /** Oldest data timestamp of the week, for the screen's source line. */
  fetchedAt: string | null;
  /** At least one reply came from the local cache after a network failure. */
  stale: boolean;
  /** A day list, a season list or an event request is still running. */
  loading: boolean;
  timezone: string;
  reload: () => void;
}

interface WeekState {
  matches: Record<string, WeekMatch>;
  events: Record<string, WeekEventState>;
  seasons: Record<string, SeasonState>;
  errors: WeekError[];
  fetchedAt: string | null;
  stale: boolean;
  datesPending: number;
  eventsTotal: number;
}

interface SeasonState {
  matches: MatchSummary[] | null;
  fetchedAt: string | null;
  stale: boolean;
  loading: boolean;
}

function emptyState(): WeekState {
  return {
    matches: {},
    events: {},
    seasons: {},
    errors: [],
    fetchedAt: null,
    stale: false,
    datesPending: 0,
    eventsTotal: 0,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : 'Не удалось загрузить данные.';
}

function calendarDay(now: number, timeZone: string): string {
  return localDayKey(now, timeZone);
}

function weekRequests(queue: ReturnType<typeof createTaskQueue>, force = false) {
  let active = true;
  const releases: Array<() => void> = [];
  return {
    alive: () => active,
    load: (path: string) =>
      queue.run(async () => {
        if (!active) return null;
        releases.push(retainResource('pitch', path));
        return force ? api('pitch', path, { force: true }) : api('pitch', path);
      }),
    dispose: () => {
      active = false;
      releases.forEach((release) => release());
    },
  };
}

/**
 * The week of the «Главное» screen: matches of the followed competitions from
 * seven days back to seven days ahead, their events and the season matches
 * used by the interest model. Results arrive progressively; nothing waits for
 * the whole week.
 */
export function useHomeWeek(now: number, weekStart?: string, enabled = true): HomeWeekData {
  const timeZone = useUserTimezone();
  const modules = useModules();
  const followedIds = useMemo(
    () =>
      enabled ? FOLLOWED_COMPETITION_IDS.filter((id) => isCompetitionVisibleWith(id, modules)) : [],
    [enabled, modules],
  );
  const followedKey = followedIds.join(',');
  const today = calendarDay(now, timeZone);
  const window = useMemo(
    () => resolveWeekWindow(now, timeZone, weekStart),
    [today, timeZone, weekStart],
  );
  const windowKey = `${window.startMs}:${window.endMs}:${window.days[0] ?? ''}:${followedKey}`;
  const [state, setState] = useState<WeekState>(emptyState);
  const [retry, setRetry] = useState(0);
  const lastDayRetryRef = useRef(0);
  const lastSeasonRetryRef = useRef(0);
  const [queue] = useState(() => createTaskQueue(EVENTS_CONCURRENCY));
  const reload = useCallback(() => setRetry((value) => value + 1), []);

  type StateRecipe = (prev: WeekState) => WeekState;
  const batchRef = useRef<{
    timer: ReturnType<typeof globalThis.setTimeout> | null;
    lastFlushAt: number;
    queue: StateRecipe[];
  }>({ timer: null, lastFlushAt: 0, queue: [] });

  const flushBatch = useCallback(() => {
    const batch = batchRef.current;
    if (batch.timer !== null) {
      globalThis.clearTimeout(batch.timer);
      batch.timer = null;
    }
    if (batch.queue.length === 0) return;
    batch.lastFlushAt = Date.now();
    const pending = batch.queue.splice(0, batch.queue.length);
    setState((prev) => pending.reduce((acc, recipe) => recipe(acc), prev));
  }, []);

  const enqueueState = useCallback(
    (alive: () => boolean, recipe: StateRecipe, immediate = false) => {
      const guarded: StateRecipe = (prev) => (alive() ? recipe(prev) : prev);
      const batch = batchRef.current;
      if (immediate) {
        batch.queue.push(guarded);
        flushBatch();
        return;
      }
      const nowMs = Date.now();
      const elapsed = nowMs - batch.lastFlushAt;
      if (batch.timer === null && batch.queue.length === 0 && elapsed >= BATCH_FLUSH_MS) {
        batch.lastFlushAt = nowMs;
        setState(guarded);
        return;
      }
      batch.queue.push(guarded);
      if (batch.timer === null) {
        const waitMs = Math.max(1, BATCH_FLUSH_MS - Math.max(0, elapsed));
        batch.timer = globalThis.setTimeout(() => {
          batch.timer = null;
          if (batch.queue.length === 0) return;
          batch.lastFlushAt = Date.now();
          const pending = batch.queue.splice(0, batch.queue.length);
          setState((prev) => pending.reduce((acc, fn) => fn(acc), prev));
        }, waitMs);
      }
    },
    [flushBatch],
  );

  useEffect(() => {
    return () => {
      const batch = batchRef.current;
      if (batch.timer !== null) {
        globalThis.clearTimeout(batch.timer);
        batch.timer = null;
      }
      batch.queue.length = 0;
    };
  }, []);

  useEffect(() => pruneWeekArchive(Date.now()), [today]);

  // Day lists: every UTC date that overlaps the local window. They are
  // requested through the same pool as details, so the app never exceeds four
  // requests at once.
  useEffect(() => {
    const force = retry !== lastDayRetryRef.current;
    const { alive, load, dispose } = weekRequests(queue, force);
    queueMicrotask(() => {
      if (alive()) lastDayRetryRef.current = retry;
    });
    batchRef.current.lastFlushAt = 0;
    const followed = new Set(followedIds);
    const matchesById = new Map<string, WeekMatch>();

    setState((prev) => ({
      ...prev,
      matches: {},
      events: {},
      eventsTotal: 0,
      fetchedAt: null,
      stale: false,
      datesPending: followed.size ? window.utcDates.length : 0,
      errors: prev.errors.filter((error) => error.scope === 'season'),
    }));

    if (!followed.size) return dispose;

    let datesRemaining = window.utcDates.length;

    const buildDayRecipe = (
      summaries: Parameters<typeof selectWeekMatches>[0],
      fetchedAt: string,
      stale: boolean,
    ): StateRecipe => {
      const selected = selectWeekMatches(summaries, followed, window);
      for (const match of selected) matchesById.set(match.summary.id, match);
      return (prev) => {
        const matches = { ...prev.matches };
        const events = { ...prev.events };
        let added = 0;
        for (const match of selected) {
          matches[match.summary.id] = match;
          if (match.state === 'finished' && !events[match.summary.id]) {
            events[match.summary.id] = { status: 'pending', events: [] };
            added += 1;
          }
        }
        return {
          ...prev,
          matches,
          events,
          eventsTotal: prev.eventsTotal + added,
          fetchedAt: earlierFetchedAt(prev.fetchedAt, fetchedAt),
          stale: prev.stale || stale,
          datesPending: Math.max(0, prev.datesPending - 1),
        };
      };
    };

    const loadDay = async (date: string) => {
      let dayRecipe: StateRecipe | null = null;
      try {
        const reply = await load(`date/${date}?status=all`);
        if (!alive() || !reply) return;
        const summaries = parseDateMatches(reply.payload);
        if (!summaries) throw new Error('Не удалось прочитать расписание.');
        archiveDay(date, summaries, reply.fetchedAt);
        dayRecipe = buildDayRecipe(summaries, reply.fetchedAt, reply.stale);
      } catch (error) {
        if (!alive()) return;
        const saved = readArchivedDay(date);
        if (saved) {
          dayRecipe = buildDayRecipe(saved.matches, saved.fetchedAt, true);
        } else {
          const message = messageOf(error);
          dayRecipe = (prev) => {
            const errors = appendError(prev.errors, { scope: 'day', key: date, message });
            return {
              ...prev,
              errors,
              datesPending: Math.max(0, prev.datesPending - 1),
            };
          };
        }
      }
      if (!alive()) return;
      datesRemaining = Math.max(0, datesRemaining - 1);
      const isLastDay = datesRemaining === 0;
      enqueueState(
        alive,
        dayRecipe ??
          ((prev) => ({
            ...prev,
            datesPending: Math.max(0, prev.datesPending - 1),
          })),
        isLastDay,
      );
    };

    const dayTasks = window.utcDates.map((date) => loadDay(date));
    void Promise.allSettled(dayTasks).then(() => {
      if (!alive()) return;
      const finished = orderFinishedForEvents(matchesById.values());
      const archivedHits = new Map<string, NonNullable<ReturnType<typeof readArchivedEvents>>>();
      const unarchived: WeekMatch[] = [];
      for (const match of finished) {
        const saved = readArchivedEvents(match.summary);
        if (saved) {
          archivedHits.set(match.summary.id, saved);
        } else {
          unarchived.push(match);
        }
      }
      const toFetch = unarchived.slice(0, MAX_PREFETCH_EVENTS);
      const toFetchIds = new Set(toFetch.map((match) => match.summary.id));

      // Apply ALL synchronous archive hits and cap pending prefetch to top-20 in ONE batch!
      enqueueState(
        alive,
        (prev) => {
          const events = { ...prev.events };
          for (const [id, event] of Object.entries(events)) {
            if (event.status === 'pending' && !toFetchIds.has(id) && !archivedHits.has(id)) {
              delete events[id];
            }
          }
          for (const [id, savedEvents] of archivedHits) {
            events[id] = { status: 'loaded', events: savedEvents };
          }
          for (const match of toFetch) {
            if (!events[match.summary.id]) {
              events[match.summary.id] = { status: 'pending', events: [] };
            }
          }
          return {
            ...prev,
            events,
            eventsTotal: archivedHits.size + toFetch.length,
          };
        },
        true,
      );

      let eventsRemaining = toFetch.length;
      for (const match of toFetch) {
        const id = match.summary.id;
        void load(`matches/${id}/events`)
          .then((reply) => {
            if (!alive() || !reply) return;
            const events = parseEvents(reply.payload);
            if (!events) throw new Error('Не удалось прочитать события матча.');
            if (!reply.stale) archiveEvents(match.summary, events);
            eventsRemaining = Math.max(0, eventsRemaining - 1);
            enqueueState(
              alive,
              (prev) => ({
                ...prev,
                events: {
                  ...prev.events,
                  [id]: events.length
                    ? { status: 'loaded', events }
                    : { status: 'missing', events: [] },
                },
                fetchedAt: earlierFetchedAt(prev.fetchedAt, reply.fetchedAt),
                stale: prev.stale || reply.stale,
              }),
              eventsRemaining === 0,
            );
          })
          .catch((error) => {
            if (!alive()) return;
            const message = messageOf(error);
            eventsRemaining = Math.max(0, eventsRemaining - 1);
            enqueueState(
              alive,
              (prev) => {
                const errors = appendError(prev.errors, {
                  scope: 'events',
                  key: id,
                  message,
                });
                return {
                  ...prev,
                  events: {
                    ...prev.events,
                    [id]: { status: 'failed', events: [], error: message },
                  },
                  errors,
                };
              },
              eventsRemaining === 0,
            );
          });
      }
    });
    return dispose;
  }, [windowKey, followedKey, queue, retry, enqueueState]);

  // Keep prior seasons visible during refresh and account for their own freshness.
  useEffect(() => {
    const force = retry !== lastSeasonRetryRef.current;
    const { alive, load, dispose } = weekRequests(queue, force);
    queueMicrotask(() => {
      if (alive()) lastSeasonRetryRef.current = retry;
    });
    setState((prev) => ({
      ...prev,
      seasons: Object.fromEntries(
        followedIds.map((leagueId) => [
          leagueId,
          {
            matches: null,
            fetchedAt: null,
            stale: false,
            ...prev.seasons[leagueId],
            loading: true,
          },
        ]),
      ),
      errors: prev.errors.filter((error) => error.scope !== 'season'),
    }));
    let seasonsRemaining = followedIds.length;
    for (const leagueId of followedIds) {
      void load(`leagues/${leagueId}/matches?status=all`)
        .then((reply) => {
          if (!alive() || !reply) return;
          const matches = parseSeasonMatches(reply.payload);
          if (!matches) throw new Error('Не удалось прочитать матчи турнира.');
          seasonsRemaining = Math.max(0, seasonsRemaining - 1);
          enqueueState(
            alive,
            (prev) => ({
              ...prev,
              seasons: {
                ...prev.seasons,
                [leagueId]: {
                  matches,
                  fetchedAt: reply.fetchedAt,
                  stale: reply.stale,
                  loading: false,
                },
              },
            }),
            seasonsRemaining === 0,
          );
        })
        .catch((error) => {
          if (!alive()) return;
          const message = messageOf(error);
          seasonsRemaining = Math.max(0, seasonsRemaining - 1);
          enqueueState(
            alive,
            (prev) => ({
              ...prev,
              seasons: {
                ...prev.seasons,
                [leagueId]: {
                  ...prev.seasons[leagueId]!,
                  stale: prev.seasons[leagueId]?.fetchedAt != null,
                  loading: false,
                },
              },
              errors: appendError(prev.errors, { scope: 'season', key: leagueId, message }),
            }),
            seasonsRemaining === 0,
          );
        });
    }
    return dispose;
  }, [followedKey, queue, retry, enqueueState]);

  const seasonMatches = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(state.seasons).flatMap(([id, season]) =>
          season.matches ? [[id, season.matches]] : [],
        ),
      ),
    [state.seasons],
  );
  const seasons = Object.values(state.seasons);
  const fetchedAt = seasons.reduce(
    (oldest, season) => (season.fetchedAt ? earlierFetchedAt(oldest, season.fetchedAt) : oldest),
    state.fetchedAt,
  );
  const days = useMemo(
    () => buildWeekDays(window, Object.values(state.matches), timeZone),
    [window, state.matches, timeZone],
  );
  const progress = useMemo(
    () => weekProgress(state.events, state.eventsTotal),
    [state.events, state.eventsTotal],
  );
  const loading =
    state.datesPending > 0 ||
    seasons.some((season) => season.loading) ||
    Object.values(state.events).some((event) => event.status === 'pending');

  return {
    days,
    events: state.events,
    seasonMatches,
    progress,
    errors: state.errors,
    fetchedAt,
    stale: state.stale || seasons.some((season) => season.stale),
    loading,
    timezone: timeZone,
    reload,
  };
}

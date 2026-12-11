import type { JolpicaRace, JolpicaSession } from './types';

export interface WeekendSession {
  id: string;
  label: string;
  date: string | null;
  time: string | null;
  start: Date | null;
}

export type WeekendSessionStatus = 'finished' | 'live' | 'next' | 'upcoming';

export interface ClassifiedWeekendSession extends WeekendSession {
  status: WeekendSessionStatus;
}

const RACE_DURATION_MS = 2 * 60 * 60_000;
const SESSION_DURATION_MS = 75 * 60_000;

function sessionDurationMs(id: string): number {
  return id === 'race' ? RACE_DURATION_MS : SESSION_DURATION_MS;
}

export function weekendSchedule(race: JolpicaRace): WeekendSession[] {
  const out: WeekendSession[] = [];
  const add = (id: string, label: string, value: JolpicaSession | undefined) => {
    if (!value) return;
    const date = value.date ?? null,
      time = value.time ?? null;
    const iso =
      date && time && /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}:\d{2}Z$/.test(time)
        ? `${date}T${time}`
        : null;
    const parsed = iso ? new Date(iso) : null;
    out.push({
      id,
      label,
      date,
      time,
      start:
        parsed &&
        Number.isFinite(parsed.getTime()) &&
        parsed.toISOString().slice(0, 19) === iso?.slice(0, 19)
          ? parsed
          : null,
    });
  };
  add('fp1', 'Практика 1', race.FirstPractice);
  add('fp2', 'Практика 2', race.SecondPractice);
  add('fp3', 'Практика 3', race.ThirdPractice);
  add('sprint-qualifying', 'Спринт-квалификация', race.SprintQualifying ?? race.SprintShootout);
  add('sprint', 'Спринт', race.Sprint);
  add('qualifying', 'Квалификация', race.Qualifying);
  add('race', 'Гонка', { date: race.date, time: race.time });
  return out.sort((a, b) => (a.start?.getTime() ?? Infinity) - (b.start?.getTime() ?? Infinity));
}

export function classifyWeekendSessions(
  sessions: readonly WeekendSession[],
  nowMs: number,
): ClassifiedWeekendSession[] {
  let nextAssigned = false;
  return sessions.map((session) => {
    if (!session.start) {
      if (session.date) {
        const dayEnd = Date.parse(`${session.date}T23:59:59Z`);
        if (Number.isFinite(dayEnd) && nowMs > dayEnd) {
          return { ...session, status: 'finished' };
        }
      }
      return { ...session, status: 'upcoming' };
    }
    const startMs = session.start.getTime();
    const endMs = startMs + sessionDurationMs(session.id);
    if (nowMs >= endMs) {
      return { ...session, status: 'finished' };
    }
    if (nowMs >= startMs) {
      return { ...session, status: 'live' };
    }
    if (!nextAssigned) {
      nextAssigned = true;
      return { ...session, status: 'next' };
    }
    return { ...session, status: 'upcoming' };
  });
}

export function nextUpcomingWeekendSession(
  sessions: readonly WeekendSession[],
  nowMs: number,
): WeekendSession | null {
  for (const session of sessions) {
    if (session.start && session.start.getTime() > nowMs) {
      return session;
    }
  }
  return null;
}

export function sessionStatusMeta(
  status: WeekendSessionStatus,
): { label: string; variant: 'neutral' | 'live' | 'win' } | null {
  if (status === 'finished') return { label: 'Завершена', variant: 'neutral' };
  if (status === 'live') return { label: 'LIVE', variant: 'live' };
  if (status === 'next') return { label: 'Следующая', variant: 'win' };
  return null;
}

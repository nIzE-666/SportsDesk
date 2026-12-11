import { useEffect, useRef, useState } from 'react';
import { cx } from './classes';

export interface CountdownProps {
  /** ISO time of the start. */
  target: string;
  /** Shown when the target time has come. */
  endedLabel: string;
  /** Clock for tests; the app uses the real time. */
  now?: () => number;
  /** `text` reads «через 2 дня · 14:05:32»; `board` shows the same time in scoreboard cells. */
  variant?: 'text' | 'board';
  className?: string;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

const sharedClockListeners = new Set<() => void>();
let sharedClockTimer: number | null = null;
let sharedVisibilityAttached = false;

function emitSharedTick() {
  for (const listener of sharedClockListeners) listener();
}

function stopSharedClock() {
  if (sharedClockTimer !== null) {
    window.clearInterval(sharedClockTimer);
    sharedClockTimer = null;
  }
}

function startSharedClock() {
  if (sharedClockTimer !== null || sharedClockListeners.size === 0) return;
  if (document.visibilityState === 'hidden') return;
  sharedClockTimer = window.setInterval(emitSharedTick, SECOND);
}

function onSharedVisibility() {
  if (document.visibilityState === 'hidden') {
    stopSharedClock();
  } else {
    emitSharedTick();
    startSharedClock();
  }
}

function subscribeSharedSecond(listener: () => void): () => void {
  sharedClockListeners.add(listener);
  if (!sharedVisibilityAttached) {
    document.addEventListener('visibilitychange', onSharedVisibility);
    sharedVisibilityAttached = true;
  }
  startSharedClock();
  return () => {
    sharedClockListeners.delete(listener);
    if (sharedClockListeners.size === 0) {
      stopSharedClock();
      if (sharedVisibilityAttached) {
        document.removeEventListener('visibilitychange', onSharedVisibility);
        sharedVisibilityAttached = false;
      }
    }
  };
}

/** «1 день», «2 дня», «5 дней» — the Russian plural for whole days. */
export function pluralDays(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'день';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'дня';
  return 'дней';
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function clockPart(totalSeconds: number): string {
  const rest = totalSeconds % (DAY / SECOND);
  const hours = Math.floor(rest / 3600);
  const minutes = Math.floor((rest % 3600) / 60);
  const seconds = rest % 60;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

interface ClockParts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

function clockParts(remaining: number): ClockParts {
  const totalSeconds = Math.max(0, Math.ceil(remaining / SECOND));
  const days = Math.floor(totalSeconds / (DAY / SECOND));
  const rest = totalSeconds % (DAY / SECOND);
  return {
    days,
    hours: Math.floor(rest / 3600),
    minutes: Math.floor((rest % 3600) / 60),
    seconds: rest % 60,
  };
}

function BoardCell({ value, unit }: { value: string; unit: string }) {
  return (
    <span className="ui-countdown__cell">
      <span className="ui-countdown__value">{value}</span>
      <span className="ui-countdown__unit">{unit}</span>
    </span>
  );
}

function visibleLabel(remaining: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remaining / SECOND));
  const days = Math.floor(totalSeconds / (DAY / SECOND));
  if (days >= 1) return `через ${days} ${pluralDays(days)} · ${clockPart(totalSeconds)}`;
  return clockPart(totalSeconds);
}

function spokenLabel(remaining: number, endedLabel: string): string {
  if (remaining <= 0) return endedLabel;
  const totalSeconds = Math.max(0, Math.floor(remaining / MINUTE) * 60);
  const days = Math.floor(totalSeconds / (DAY / SECOND));
  const clock = clockPart(totalSeconds).slice(0, 5);
  return days >= 1 ? `через ${days} ${pluralDays(days)} · ${clock}` : clock;
}

/**
 * Time left until a start. The seconds tick only while the component is mounted
 * and the document is visible; the screen-reader label is refreshed once a minute.
 */
export function Countdown({
  target,
  endedLabel,
  now,
  variant = 'text',
  className,
}: CountdownProps) {
  const nowRef = useRef(now);
  nowRef.current = now;
  const [current, setCurrent] = useState(() => (now ?? Date.now)());
  const targetMs = new Date(target).getTime();
  const remaining = targetMs - current;

  useEffect(() => {
    if (!Number.isFinite(targetMs)) return;
    const initial = (nowRef.current ?? Date.now)();
    setCurrent(initial);
    if (targetMs <= initial) return;
    let unsubscribe: (() => void) | null = null;
    const tick = () => {
      const next = (nowRef.current ?? Date.now)();
      setCurrent(next);
      if (targetMs <= next && unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    };
    unsubscribe = subscribeSharedSecond(tick);
    return () => {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    };
  }, [targetMs]);

  if (!Number.isFinite(targetMs)) return null;

  const label = remaining <= 0 ? endedLabel : visibleLabel(remaining);
  const board = variant === 'board' && remaining > 0;
  const parts = clockParts(remaining);

  return (
    <span
      className={cx('ui-countdown', board && 'ui-countdown--board', className)}
      role="timer"
      aria-label={spokenLabel(remaining, endedLabel)}
    >
      {board ? (
        <span className="ui-countdown__cells" aria-hidden="true">
          {parts.days >= 1 && <BoardCell value={String(parts.days)} unit="дн" />}
          <BoardCell value={pad(parts.hours)} unit="ч" />
          <BoardCell value={pad(parts.minutes)} unit="мин" />
          <BoardCell value={pad(parts.seconds)} unit="сек" />
        </span>
      ) : (
        <span className="ui-countdown__digits" aria-hidden="true">
          {label}
        </span>
      )}
    </span>
  );
}

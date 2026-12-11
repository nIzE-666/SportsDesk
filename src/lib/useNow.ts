import { useSyncExternalStore } from 'react';

const TICK_MS = 30_000;
const listeners = new Set<() => void>();
let currentNow = Date.now();
let intervalId: ReturnType<typeof setInterval> | null = null;

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function stopTimer(): void {
  if (intervalId !== null) {
    clearInterval(intervalId);
    intervalId = null;
  }
}

function notifyNow(): void {
  const next = Date.now();
  if (next === currentNow) return;
  currentNow = next;
  for (const listener of listeners) listener();
}

function startTimer(): void {
  if (intervalId !== null || listeners.size === 0 || isDocumentHidden()) return;
  intervalId = setInterval(notifyNow, TICK_MS);
}

function onVisibilityChange(): void {
  if (isDocumentHidden()) {
    stopTimer();
  } else {
    notifyNow();
    startTimer();
  }
}

function onFocus(): void {
  if (!isDocumentHidden()) {
    notifyNow();
    startTimer();
  }
}

function subscribeNow(listener: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  if (wasEmpty) {
    currentNow = Date.now();
  }
  listeners.add(listener);
  if (wasEmpty) {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('focus', onFocus);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    startTimer();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopTimer();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('focus', onFocus);
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    }
  };
}

function getNowSnapshot(): number {
  if (listeners.size === 0) {
    const now = Date.now();
    if (Math.abs(now - currentNow) >= 50) {
      currentNow = now;
    }
  }
  return currentNow;
}

/** Refresh schedule labels without polling upstream or depending on host time zone. */
export function useNow(): number {
  return useSyncExternalStore(subscribeNow, getNowSnapshot, getNowSnapshot);
}

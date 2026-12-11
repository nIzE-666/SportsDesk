// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useNow } from './useNow';

let host: HTMLDivElement;
let root: Root;

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-16T12:00:00Z'));
  setVisibility('visible');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setVisibility('visible');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('shares one 30s interval across consumers, pauses while hidden and refreshes immediately on visibility/focus', async () => {
  const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
  const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

  function Clock({ id }: { id: string }) {
    const now = useNow();
    return <span data-id={id}>{now}</span>;
  }

  await act(async () =>
    root.render(
      <>
        <Clock id="a" />
        <Clock id="b" />
        <Clock id="c" />
      </>,
    ),
  );

  expect(setIntervalSpy).toHaveBeenCalledTimes(1);
  const t0 = Date.now();
  expect(host.querySelector('[data-id="a"]')?.textContent).toBe(String(t0));
  expect(host.querySelector('[data-id="b"]')?.textContent).toBe(String(t0));

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(host.querySelector('[data-id="a"]')?.textContent).toBe(String(t0 + 30_000));
  expect(host.querySelector('[data-id="c"]')?.textContent).toBe(String(t0 + 30_000));

  // Hide document -> shared timer pauses.
  await act(async () => {
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(90_000);
  });
  // No background re-renders while hidden.
  expect(host.querySelector('[data-id="a"]')?.textContent).toBe(String(t0 + 30_000));

  // Return to visible -> immediate timestamp update and timer resumed.
  await act(async () => {
    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(host.querySelector('[data-id="a"]')?.textContent).toBe(String(t0 + 120_000));
  expect(setIntervalSpy).toHaveBeenCalledTimes(2);

  // Window focus also updates immediately.
  vi.setSystemTime(new Date(t0 + 145_000));
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(host.querySelector('[data-id="b"]')?.textContent).toBe(String(t0 + 145_000));

  // Unmounting all consumers clears the shared timer.
  await act(async () => root.render(null));
  expect(clearIntervalSpy).toHaveBeenCalledTimes(2);
});

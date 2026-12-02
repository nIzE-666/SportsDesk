// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConnectivityBanner } from './ConnectivityBanner';
import {
  __resetForTest,
  clearResourceFailure,
  getHealthSnapshot,
  recordFailure,
  recordFreshSuccess,
  retainResource,
} from '../lib/resourceHealth';
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  __resetForTest();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  __resetForTest();
  vi.restoreAllMocks();
});
it('does not carry an old OpenF1 error into football or settings', async () => {
  const release = retainResource('openf1', 'laps');
  recordFailure('openf1', 'laps');
  await act(async () => root.render(<ConnectivityBanner sources={['pitch']} />));
  expect(host.textContent).toBe('');
  await act(async () => root.render(<ConnectivityBanner sources={['openf1']} />));
  expect(host.textContent).toContain('Часть источников недоступна');
  await act(async () => release());
  expect(host.textContent).toBe('');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await act(async () => {
    root.render(<ConnectivityBanner sources={[]} />);
    window.dispatchEvent(new Event('offline'));
  });
  expect(host.textContent).toBe('');
});

it('resets activeSources on unmount so failures are not stuck filtered out on unmounted routes', async () => {
  const release = retainResource('openf1', 'laps');
  recordFailure('openf1', 'laps');
  await act(async () => root.render(<ConnectivityBanner sources={['pitch']} />));
  expect(getHealthSnapshot().failures).toEqual([]);

  await act(async () => root.unmount());
  root = createRoot(host);
  expect(getHealthSnapshot().failures.map((f) => f.key)).toEqual(['openf1:laps']);
  release();
});

it('disappears immediately when primary recovers and fallback failure is cleared', async () => {
  const releaseLive = retainResource('livescore', 'stage/soccer/england/premier-league/0?MD=1');
  const releaseFallback = retainResource(
    'sportscore',
    'standings/?sport=football&slug=english-premier-league',
  );
  recordFailure('livescore', 'stage/soccer/england/premier-league/0?MD=1');
  recordFailure('sportscore', 'standings/?sport=football&slug=english-premier-league');

  await act(async () =>
    root.render(<ConnectivityBanner sources={['pitch', 'sportscore', 'livescore', 'espn']} />),
  );
  expect(host.textContent).toContain('Часть источников недоступна');

  await act(async () => {
    recordFreshSuccess(
      'livescore',
      'stage/soccer/england/premier-league/0?MD=1',
      '2026-11-22T16:00:00Z',
    );
    clearResourceFailure('sportscore', 'standings/?sport=football&slug=english-premier-league');
  });
  expect(host.textContent).toBe('');

  releaseLive();
  releaseFallback();
});

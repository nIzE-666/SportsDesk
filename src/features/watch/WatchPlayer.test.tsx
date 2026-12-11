// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlayerPane } from './WatchPlayer';
import { BUFFER_PRESET_KEY, VOLUME_KEY } from './watchShared';

const hls = vi.hoisted(() => ({
  on: new Map<string, (event: string, data: unknown) => void>(),
  configs: [] as Array<Record<string, unknown>>,
  loadSource: vi.fn(),
  startLoad: vi.fn(),
  recoverMediaError: vi.fn(),
  swapAudioCodec: vi.fn(),
  destroy: vi.fn(),
  liveSyncPosition: null as number | null,
  latency: 0,
  targetLatency: null as number | null,
  currentLevel: -1,
  nextLevel: -1,
}));

vi.mock('hls.js', () => ({
  default: class Hls {
    static isSupported = () => true;
    static Events = {
      MANIFEST_PARSED: 'manifest',
      FRAG_BUFFERED: 'buffered',
      LEVEL_SWITCHED: 'level',
      ERROR: 'error',
    };
    static ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };
    constructor(config: Record<string, unknown> = {}) {
      hls.configs.push(config);
      hls.on.clear();
    }
    on(event: string, callback: (event: string, data: unknown) => void) {
      hls.on.set(event, callback);
    }
    loadSource = hls.loadSource;
    startLoad = hls.startLoad;
    recoverMediaError = hls.recoverMediaError;
    swapAudioCodec = hls.swapAudioCodec;
    destroy = hls.destroy;
    get liveSyncPosition() {
      return hls.liveSyncPosition;
    }
    get latency() {
      return hls.latency;
    }
    get targetLatency() {
      return hls.targetLatency;
    }
    get currentLevel() {
      return hls.currentLevel;
    }
    set currentLevel(value: number) {
      hls.currentLevel = value;
    }
    get nextLevel() {
      return hls.nextLevel;
    }
    set nextLevel(value: number) {
      hls.nextLevel = value;
    }
    attachMedia() {}
  },
}));

function setVideoBuffered(video: HTMLVideoElement, ranges: Array<[number, number]>) {
  const timeRanges: TimeRanges = {
    length: ranges.length,
    start: (index: number) => ranges[index]![0],
    end: (index: number) => ranges[index]![1],
  };
  Object.defineProperty(video, 'buffered', {
    configurable: true,
    get: () => timeRanges,
  });
}

function setVideoPaused(video: HTMLVideoElement, paused: boolean) {
  Object.defineProperty(video, 'paused', {
    configurable: true,
    get: () => paused,
  });
}

beforeEach(() => {
  localStorage.clear();
  hls.on.clear();
  hls.configs.length = 0;
  hls.loadSource.mockReset();
  hls.startLoad.mockReset();
  hls.recoverMediaError.mockReset();
  hls.swapAudioCodec.mockReset();
  hls.destroy.mockReset();
  hls.liveSyncPosition = null;
  hls.latency = 0;
  hls.targetLatency = null;
  hls.currentLevel = -1;
  hls.nextLevel = -1;
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

it('resets both the sound control and actual playback when a stream reloads', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (url: string) => (
    <PlayerPane
      channel={{ id: 1, title: 'Test', url }}
      onOpenSite={() => undefined}
      onOpenSitePage={() => undefined}
    />
  );
  try {
    await act(async () => root.render(render('https://example.test/one.m3u8')));
    const video = host.querySelector('video')!;
    await act(async () => video.dispatchEvent(new Event('canplay')));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Включить звук (M)"]')!.click(),
    );
    expect(video.muted).toBe(false);
    expect(host.querySelector('[aria-label="Выключить звук (M)"]')).not.toBeNull();

    await act(async () => root.render(render('https://example.test/two.m3u8')));
    expect(video.muted).toBe(true);
    expect(host.querySelector('[aria-label="Включить звук (M)"]')).not.toBeNull();
    await act(async () => video.dispatchEvent(new Event('canplay')));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Включить звук (M)"]')!.click(),
    );
    expect(video.muted).toBe(false);

    vi.useFakeTimers();
    for (const delay of [900, 1800, 3000, 4500, 6000]) {
      await act(async () => {
        video.dispatchEvent(new Event('error'));
        await vi.advanceTimersByTimeAsync(delay);
      });
    }
    await act(async () => video.dispatchEvent(new Event('error')));
    const retry = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Повторить'),
    )!;
    await act(async () => retry.click());
    expect(video.muted).toBe(true);
    expect(host.querySelector('[aria-label="Включить звук (M)"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('retries the manifest and recovers media without claiming the stream is ready early', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 1, title: 'Test', url: 'https://example.test/live.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    const error = hls.on.get('error')!;
    const video = host.querySelector('video')!;
    await act(async () => {
      error('error', { fatal: true, type: 'networkError' });
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(hls.loadSource).toHaveBeenCalledTimes(2);
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Подключаем поток…');

    // Manifest parsed moves into prebuffering and does not jump to ready on canplay.
    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));
    expect(host.textContent).toContain('Набираем буфер… 0 / 12 с');
    await act(async () => video.dispatchEvent(new Event('canplay')));
    expect(host.textContent).toContain('Набираем буфер… 0 / 12 с');

    setVideoBuffered(video, [[0, 12.5]]);
    await act(async () => hls.on.get('buffered')!('buffered', { frag: { type: 'main', sn: 1 } }));
    expect(host.textContent).not.toContain('Набираем буфер…');
    expect(play).toHaveBeenCalled();

    await act(async () => {
      error('error', { fatal: true, type: 'mediaError' });
      await vi.advanceTimersByTimeAsync(1800);
    });
    expect(hls.recoverMediaError).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('Подключаем поток…');
    await act(async () => video.dispatchEvent(new Event('playing')));
    expect(host.textContent).not.toContain('Подключаем поток…');

    const toggle = host.querySelector<HTMLButtonElement>('button')!;
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    play.mockClear();
    await act(async () => toggle.dispatchEvent(space));
    expect(space.defaultPrevented).toBe(false);
    expect(play).not.toHaveBeenCalled();

    // Letter shortcuts M, F and ArrowUp/ArrowDown work once the stream is ready.
    expect(video.muted).toBe(true);
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true })),
    );
    expect(video.muted).toBe(false);

    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const shell = host.querySelector<HTMLDivElement>('.watch-player-shell')!;
    shell.requestFullscreen = requestFullscreen;
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true })),
    );
    expect(requestFullscreen).toHaveBeenCalledOnce();

    await act(async () =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })),
    );
    expect(video.volume).toBeCloseTo(0.9, 5);
    expect(localStorage.getItem(VOLUME_KEY)).toBe('0.9');

    await act(async () =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
    );
    expect(video.volume).toBeCloseTo(0.8, 5);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('hides playback controls, removes duplicate footer link, and ignores shortcuts on idle channel', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 2, title: 'Offline Channel' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    expect(host.querySelector('.watch-player-controls')).toBeNull();
    expect(host.querySelector('.watch-player-foot')).toBeNull();
    expect(host.textContent).toContain('Открыть на сайте');

    await act(async () => {
      host.querySelector<HTMLDivElement>('.watch-player-canvas')!.click();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(play).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('passes smooth preset config by default and recreates stream when buffer mode changes', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 10, title: 'Sport HD', url: 'https://example.test/sport.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());

    expect(hls.configs).toHaveLength(1);
    expect(hls.configs[0]).toMatchObject({
      enableWorker: true,
      lowLatencyMode: false,
      liveDurationInfinity: true,
      liveSyncDuration: 18,
      liveMaxLatencyDuration: 90,
      maxLiveSyncPlaybackRate: 1,
      maxBufferLength: 60,
      maxMaxBufferLength: 120,
      backBufferLength: 15,
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Режим буфера"]')!;
    expect(trigger).not.toBeNull();
    expect(trigger.textContent).toContain('Плавный');

    await act(async () => {
      trigger.click();
    });
    const maxItem = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent?.includes('Макс. (~30 с)'),
    )!;
    expect(maxItem).toBeDefined();

    await act(async () => {
      maxItem.click();
      await vi.dynamicImportSettled();
    });

    expect(localStorage.getItem(BUFFER_PRESET_KEY)).toBe('max');
    expect(hls.destroy).toHaveBeenCalled();
    expect(hls.configs).toHaveLength(2);
    expect(hls.configs[1]).toMatchObject({
      lowLatencyMode: false,
      liveSyncDuration: 32,
      liveMaxLatencyDuration: 180,
      maxBufferLength: 120,
      maxMaxBufferLength: 240,
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('handles prebuffering progress, auto-start, manual skip, and safety timeout fallback', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    // 1. Progress + seekIntoBuffered + auto-start at threshold
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 1, title: 'Auto Start', url: 'https://example.test/a.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    const video = host.querySelector('video')!;
    setVideoBuffered(video, [[100, 105.5]]);
    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));

    expect(video.currentTime).toBeCloseTo(100.1, 5);
    expect(host.textContent).toContain('Набираем буфер… 5 / 12 с');
    expect(play).not.toHaveBeenCalled();

    setVideoBuffered(video, [[100, 113]]);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(host.textContent).not.toContain('Набираем буфер…');
    expect(host.textContent).toContain('Буфер 13 с');
    expect(play).toHaveBeenCalledTimes(1);

    // 2. Manual skip via «Смотреть сейчас»
    play.mockClear();
    video.currentTime = 0;
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 1, title: 'Manual Skip', url: 'https://example.test/b.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    setVideoBuffered(video, [[0, 2]]);
    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));
    expect(host.textContent).toContain('Набираем буфер… 2 / 12 с');

    const skipButton = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Смотреть сейчас'),
    )!;
    await act(async () => skipButton.click());
    expect(host.textContent).not.toContain('Набираем буфер…');
    expect(play).toHaveBeenCalledTimes(1);

    // 3. Safety timeout fallback (prebufferMaxWaitMs = 20000 for smooth)
    play.mockClear();
    video.currentTime = 0;
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 1, title: 'Timeout Start', url: 'https://example.test/c.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    setVideoBuffered(video, [[0, 3]]);
    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));
    expect(host.textContent).toContain('Набираем буфер… 3 / 12 с');
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(host.textContent).not.toContain('Набираем буфер…');
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('shows non-blocking rebuffering pill after 400ms on waiting and hides it on progress', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 1, title: 'Live', url: 'https://example.test/live.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    const video = host.querySelector('video')!;
    setVideoBuffered(video, [[0, 14]]);
    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));
    await act(async () => video.dispatchEvent(new Event('playing')));

    await act(async () => video.dispatchEvent(new Event('waiting')));
    await act(async () => vi.advanceTimersByTimeAsync(350));
    expect(host.querySelector('.watch-rebuffering-pill')).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(host.querySelector('.watch-rebuffering-pill')?.textContent).toContain('Буферизация…');
    expect(host.querySelector('.watch-player-overlay')).toBeNull();

    await act(async () => video.dispatchEvent(new Event('timeupdate')));
    expect(host.querySelector('.watch-rebuffering-pill')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('escalates MEDIA_ERROR to swapAudioCodec and then full stream reload', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 1, title: 'Media Err', url: 'https://example.test/media.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    const error = () => hls.on.get('error')!;

    // 1st MEDIA_ERROR -> recoverMediaError only
    await act(async () => {
      error()('error', { fatal: true, type: 'mediaError' });
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(hls.swapAudioCodec).not.toHaveBeenCalled();

    // 2nd MEDIA_ERROR within 20s -> swapAudioCodec + recoverMediaError
    await act(async () => {
      error()('error', { fatal: true, type: 'mediaError' });
      await vi.advanceTimersByTimeAsync(1800);
    });
    expect(hls.swapAudioCodec).toHaveBeenCalledTimes(1);
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(2);

    // 3rd MEDIA_ERROR within 20s -> full stream reload (destroy + new Hls)
    expect(hls.configs).toHaveLength(1);
    await act(async () => {
      error()('error', { fatal: true, type: 'mediaError' });
      await vi.advanceTimersByTimeAsync(3000);
      await vi.dynamicImportSettled();
    });
    expect(hls.destroy).toHaveBeenCalledTimes(1);
    expect(hls.configs).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('silently refreshes stream URL via onRefreshStream on HTTP 403 and repeated network errors', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    // 1. Immediate silent refresh on HTTP 403
    const refresh403 = vi.fn().mockResolvedValue('https://example.test/fresh-403.m3u8');
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 5, title: 'Auth Stream', url: 'https://example.test/old-403.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
          onRefreshStream={refresh403}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());

    await act(async () => {
      hls.on.get('error')!('error', {
        fatal: true,
        type: 'networkError',
        response: { code: 403 },
      });
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(refresh403).toHaveBeenCalledTimes(1);
    expect(hls.loadSource).toHaveBeenLastCalledWith('https://example.test/fresh-403.m3u8');

    // 2. Repeated non-403 network error refreshes on 2nd attempt
    const refreshRepeat = vi.fn().mockResolvedValue('https://example.test/fresh-repeat.m3u8');
    hls.loadSource.mockClear();
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 6, title: 'Retry Stream', url: 'https://example.test/old-repeat.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
          onRefreshStream={refreshRepeat}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());

    await act(async () => {
      hls.on.get('error')!('error', { fatal: true, type: 'networkError', response: { code: 503 } });
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(refreshRepeat).not.toHaveBeenCalled();

    await act(async () => {
      hls.on.get('error')!('error', { fatal: true, type: 'networkError', response: { code: 503 } });
      await vi.advanceTimersByTimeAsync(1800);
    });
    expect(refreshRepeat).toHaveBeenCalledTimes(1);
    expect(hls.loadSource).toHaveBeenLastCalledWith('https://example.test/fresh-repeat.m3u8');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('shows jump-to-live button when behind live edge and seeks to liveSyncPosition', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 7, title: 'Live Match', url: 'https://example.test/match.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    const video = host.querySelector('video')!;
    setVideoBuffered(video, [[0, 20]]);
    hls.latency = 18;
    hls.liveSyncPosition = 182;

    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));
    await act(async () => video.dispatchEvent(new Event('playing')));
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'К эфиру')).toBe(
      false,
    );

    hls.latency = 45;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    const jumpBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'К эфиру')!;
    expect(jumpBtn).toBeDefined();

    play.mockClear();
    await act(async () => jumpBtn.click());
    expect(video.currentTime).toBe(182);
    expect(play).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('runs self-healing watchdog escalation on prolonged playback stall', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 8, title: 'Stall Channel', url: 'https://example.test/stall.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    const video = host.querySelector('video')!;
    setVideoPaused(video, false);
    setVideoBuffered(video, [[0, 14]]);
    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));
    await act(async () => video.dispatchEvent(new Event('playing')));

    // Simulate empty forward buffer at current position -> 5s triggers startLoad()
    video.currentTime = 14;
    await act(async () => video.dispatchEvent(new Event('timeupdate')));
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(hls.startLoad).toHaveBeenCalledTimes(1);

    // 12s total stall escalates once to recoverMediaError()
    await act(async () => vi.advanceTimersByTimeAsync(7000));
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);

    // 20s total stall triggers full stream reload recovery
    expect(hls.configs).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
      await vi.advanceTimersByTimeAsync(900);
      await vi.dynamicImportSettled();
    });
    expect(hls.destroy).toHaveBeenCalledTimes(1);
    expect(hls.configs).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('preserves audio and avoids double teardown when parent updates channel.url during silent refresh', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  let setExternalUrl!: (nextUrl: string) => void;
  function ParentHarness() {
    const [url, setUrl] = useState('https://example.test/old.m3u8');
    setExternalUrl = setUrl;
    return (
      <PlayerPane
        channel={{ id: 11, title: 'Long Match', url }}
        onOpenSite={() => undefined}
        onOpenSitePage={() => undefined}
        onRefreshStream={async () => {
          const fresh = 'https://example.test/fresh.m3u8';
          setUrl(fresh);
          return fresh;
        }}
      />
    );
  }

  try {
    await act(async () => root.render(<ParentHarness />));
    await act(async () => vi.dynamicImportSettled());

    const video = host.querySelector('video')!;
    setVideoBuffered(video, [[0, 14]]);
    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));
    await act(async () => video.dispatchEvent(new Event('playing')));

    // User unmutes playback before token expires.
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Включить звук (M)"]')!.click(),
    );
    expect(video.muted).toBe(false);

    // Silent token refresh updates parent channel.url to fresh.m3u8 without teardown or re-muting.
    await act(async () => {
      hls.on.get('error')!('error', {
        fatal: true,
        type: 'networkError',
        response: { code: 403 },
      });
      await vi.advanceTimersByTimeAsync(900);
    });

    const freshCalls = hls.loadSource.mock.calls.filter(
      ([loadedUrl]) => loadedUrl === 'https://example.test/fresh.m3u8',
    );
    expect(freshCalls).toHaveLength(1);
    expect(hls.destroy).not.toHaveBeenCalled();
    expect(hls.configs).toHaveLength(1);
    expect(video.muted).toBe(false);
    expect(host.querySelector('[aria-label="Выключить звук (M)"]')).not.toBeNull();

    // A genuine external URL change still tears down and resets muted to true.
    await act(async () => {
      setExternalUrl('https://example.test/other.m3u8');
      await vi.dynamicImportSettled();
    });
    expect(hls.destroy).toHaveBeenCalledTimes(1);
    expect(hls.configs).toHaveLength(2);
    expect(video.muted).toBe(true);
    expect(host.querySelector('[aria-label="Включить звук (M)"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('resumes playback on FRAG_BUFFERED after recoverMediaError even without repeated canplay', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 12, title: 'Recovery Resume', url: 'https://example.test/rec.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());

    const video = host.querySelector('video')!;
    setVideoBuffered(video, [[0, 14]]);
    await act(async () => hls.on.get('manifest')!('manifest', { levels: [] }));
    await act(async () => video.dispatchEvent(new Event('playing')));

    await act(async () => {
      hls.on.get('error')!('error', { fatal: true, type: 'mediaError' });
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Подключаем поток…');

    play.mockClear();
    Object.defineProperty(video, 'readyState', {
      configurable: true,
      value: HTMLMediaElement.HAVE_CURRENT_DATA,
    });
    await act(async () => hls.on.get('buffered')!('buffered', { frag: { type: 'main', sn: 42 } }));
    expect(host.textContent).not.toContain('Подключаем поток…');
    expect(play).toHaveBeenCalledTimes(1);

    // Subsequent buffered fragments must not call play() again once recovery resumed.
    await act(async () => hls.on.get('buffered')!('buffered', { frag: { type: 'main', sn: 43 } }));
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

it('switches quality via glass popover, skips telemetry while controls are hidden, ignores paused video in watchdog, and keeps infobar outside fullscreen shell', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <PlayerPane
          channel={{ id: 25, title: 'HD Stream', url: 'https://example.test/hd.m3u8' }}
          onOpenSite={() => undefined}
          onOpenSitePage={() => undefined}
          subbarLeft={<span>Kino</span>}
        />,
      ),
    );
    await act(async () => vi.dynamicImportSettled());

    const shell = host.querySelector<HTMLDivElement>('.watch-player-shell')!;
    const infobar = host.querySelector<HTMLDivElement>('.watch-infobar')!;
    expect(shell.classList.contains('scheme-dark')).toBe(true);
    expect(shell.contains(infobar)).toBe(false);

    const video = host.querySelector('video')!;
    setVideoPaused(video, false);
    setVideoBuffered(video, [[0, 14.2]]);
    await act(async () =>
      hls.on.get('manifest')!('manifest', {
        levels: [
          { height: 720, bitrate: 3_000_000 },
          { height: 1080, bitrate: 6_000_000 },
        ],
      }),
    );
    await act(async () => video.dispatchEvent(new Event('playing')));

    const qualityBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Качество видео"]',
    )!;
    expect(qualityBtn).not.toBeNull();
    expect(qualityBtn.textContent).toContain('Авто');
    await act(async () => qualityBtn.click());
    const fullHd = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent?.includes('1080p'),
    )!;
    await act(async () => fullHd.click());
    expect(hls.currentLevel).toBe(1);
    expect(qualityBtn.textContent).toContain('1080p');

    // Auto-hide controls after 3.2s -> 1 Hz telemetry must stop updating buffer pill until mouse wakes controls.
    await act(async () => vi.advanceTimersByTimeAsync(3300));
    expect(shell.classList.contains('hide-controls')).toBe(true);
    setVideoBuffered(video, [[0, 29.4]]);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(host.textContent).toContain('Буфер 14 с');

    // Waking controls samples telemetry immediately and rounds to integer seconds.
    await act(async () => {
      shell.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(shell.classList.contains('hide-controls')).toBe(false);
    expect(host.textContent).toContain('Буфер 29 с');

    // If video.paused is true, stall watchdog does not escalate even if currentTime does not advance.
    setVideoPaused(video, true);
    video.currentTime = 29.4;
    await act(async () => vi.advanceTimersByTimeAsync(25_000));
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(hls.recoverMediaError).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    canPlay.mockRestore();
    pause.mockRestore();
    load.mockRestore();
    play.mockRestore();
  }
});

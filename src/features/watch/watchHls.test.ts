// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildHlsConfig,
  findNextBufferedRangeStart,
  getForwardBufferSeconds,
  getLiveLagSeconds,
  isAuthOrExpiredHttpStatus,
  seekIntoBuffered,
  type MediaBufferSource,
} from './watchHls';
import {
  BUFFER_PRESETS,
  BUFFER_PRESET_KEY,
  DEFAULT_BUFFER_PRESET,
  VOLUME_KEY,
  readBufferPreset,
  readVolume,
  writeBufferPreset,
  writeVolume,
} from './watchShared';

function mockRanges(ranges: Array<[number, number]>): TimeRanges {
  return {
    length: ranges.length,
    start: (index: number) => {
      const pair = ranges[index];
      if (!pair) throw new RangeError('Invalid TimeRanges index');
      return pair[0];
    },
    end: (index: number) => {
      const pair = ranges[index];
      if (!pair) throw new RangeError('Invalid TimeRanges index');
      return pair[1];
    },
  };
}

function mockVideo(currentTime: number, ranges: Array<[number, number]>): MediaBufferSource {
  return {
    currentTime,
    buffered: mockRanges(ranges),
  };
}

afterEach(() => {
  localStorage.clear();
});

describe('buildHlsConfig', () => {
  it.each(['fast', 'smooth', 'max'] as const)(
    'builds smooth live-streaming config for preset "%s"',
    (presetId) => {
      const preset = BUFFER_PRESETS[presetId];
      const config = buildHlsConfig(presetId);

      expect(config.enableWorker).toBe(true);
      expect(config.lowLatencyMode).toBe(false);
      expect(config.liveDurationInfinity).toBe(true);
      expect(config.liveSyncDuration).toBe(preset.liveSyncDuration);
      expect(config.liveMaxLatencyDuration).toBe(preset.liveMaxLatencyDuration);
      expect(config.maxLiveSyncPlaybackRate).toBe(1);
      expect(config.maxBufferLength).toBe(preset.maxBufferLength);
      expect(config.maxMaxBufferLength).toBe(preset.maxMaxBufferLength);
      expect(config.maxBufferSize).toBe(120 * 1000 * 1000);
      expect(config.backBufferLength).toBe(preset.backBufferLength);
      expect(config.maxBufferHole).toBe(0.5);
      expect(config.highBufferWatchdogPeriod).toBe(2);
      expect(config.nudgeOffset).toBe(0.2);
      expect(config.nudgeMaxRetry).toBe(8);
      expect(config.startFragPrefetch).toBe(true);
      expect(config.abrBandWidthFactor).toBe(0.8);
      expect(config.abrBandWidthUpFactor).toBe(0.65);
      expect(config.abrEwmaDefaultEstimate).toBe(2_500_000);
      expect(config.capLevelOnFPSDrop).toBe(true);

      expect(config.manifestLoadPolicy?.default.maxTimeToFirstByteMs).toBeGreaterThanOrEqual(
        15_000,
      );
      expect(config.manifestLoadPolicy?.default.maxLoadTimeMs).toBeGreaterThanOrEqual(15_000);
      expect(config.manifestLoadPolicy?.default.timeoutRetry?.maxNumRetry).toBe(4);
      expect(config.manifestLoadPolicy?.default.errorRetry?.maxNumRetry).toBe(4);
      expect(config.manifestLoadPolicy?.default.errorRetry?.backoff).toBe('exponential');

      expect(config.playlistLoadPolicy?.default.maxTimeToFirstByteMs).toBeGreaterThanOrEqual(
        15_000,
      );
      expect(config.playlistLoadPolicy?.default.timeoutRetry?.maxNumRetry).toBe(4);
      expect(config.playlistLoadPolicy?.default.errorRetry?.maxNumRetry).toBe(4);

      expect(config.fragLoadPolicy?.default.maxLoadTimeMs).toBeGreaterThanOrEqual(20_000);
      expect(config.fragLoadPolicy?.default.timeoutRetry?.maxNumRetry).toBe(6);
      expect(config.fragLoadPolicy?.default.errorRetry?.maxNumRetry).toBe(6);
    },
  );
});

describe('getForwardBufferSeconds', () => {
  it('returns 0 for empty buffer or position past all ranges', () => {
    expect(getForwardBufferSeconds(mockVideo(0, []))).toBe(0);
    expect(getForwardBufferSeconds(mockVideo(25, [[0, 20]]))).toBe(0);
    expect(getForwardBufferSeconds(mockVideo(20, [[0, 20]]))).toBe(0);
  });

  it('computes forward buffer within the active range', () => {
    expect(getForwardBufferSeconds(mockVideo(4, [[0, 16]]))).toBeCloseTo(12, 5);
    expect(getForwardBufferSeconds(mockVideo(10, [[10, 24.5]]))).toBeCloseTo(14.5, 5);
  });

  it('uses the nearest ahead range within maxBufferHole and ignores distant ranges', () => {
    expect(getForwardBufferSeconds(mockVideo(9.7, [[10, 18]]))).toBeCloseTo(8, 5);
    expect(getForwardBufferSeconds(mockVideo(8, [[10, 18]]))).toBe(0);
  });

  it('bridges small holes up to maxBufferHole and stops before large gaps', () => {
    const video = mockVideo(2, [
      [0, 6],
      [6.3, 12],
      [18, 30],
    ]);
    expect(getForwardBufferSeconds(video)).toBeCloseTo(9.7, 5);
  });
});

describe('seekIntoBuffered', () => {
  it('advances currentTime into the first buffered range when behind start', () => {
    const video = mockVideo(0, [[100, 114]]);
    expect(seekIntoBuffered(video)).toBe(true);
    expect(video.currentTime).toBeCloseTo(100.1, 5);
  });

  it('never seeks backward or when already within 0.05s of start', () => {
    const nearStart = mockVideo(99.96, [[100, 114]]);
    expect(seekIntoBuffered(nearStart)).toBe(false);
    expect(nearStart.currentTime).toBe(99.96);

    const inside = mockVideo(105, [[100, 114]]);
    expect(seekIntoBuffered(inside)).toBe(false);
    expect(inside.currentTime).toBe(105);
  });

  it('returns false on empty buffer and avoids overshooting tiny ranges', () => {
    const empty = mockVideo(0, []);
    expect(seekIntoBuffered(empty)).toBe(false);

    const tiny = mockVideo(0, [[10, 10.04]]);
    expect(seekIntoBuffered(tiny)).toBe(true);
    expect(tiny.currentTime).toBe(10);
  });
});

describe('findNextBufferedRangeStart', () => {
  it('returns the start of the first range strictly ahead of currentTime', () => {
    const video = mockVideo(10, [
      [0, 10],
      [10.4, 18],
      [25, 35],
    ]);
    expect(findNextBufferedRangeStart(video)).toBe(10.4);
  });

  it('returns null when no buffered range lies ahead', () => {
    expect(findNextBufferedRangeStart(mockVideo(0, []))).toBeNull();
    expect(findNextBufferedRangeStart(mockVideo(12, [[0, 15]]))).toBeNull();
  });
});

describe('getLiveLagSeconds', () => {
  it('prefers hls.latency when available, then liveSyncPosition, then buffer end', () => {
    const video = mockVideo(100, [[90, 118]]);
    expect(getLiveLagSeconds({ latency: 22, liveSyncPosition: 105 }, video)).toBe(22);
    expect(getLiveLagSeconds({ latency: 0, liveSyncPosition: 112, targetLatency: 18 }, video)).toBe(
      30,
    );
    expect(getLiveLagSeconds(null, video)).toBe(18);
    expect(getLiveLagSeconds(null, mockVideo(0, []))).toBeNull();
  });
});

describe('isAuthOrExpiredHttpStatus', () => {
  it('identifies 401, 403, and 410 as auth or expired token responses', () => {
    expect(isAuthOrExpiredHttpStatus(401)).toBe(true);
    expect(isAuthOrExpiredHttpStatus(403)).toBe(true);
    expect(isAuthOrExpiredHttpStatus(410)).toBe(true);

    expect(isAuthOrExpiredHttpStatus(undefined)).toBe(false);
    expect(isAuthOrExpiredHttpStatus(0)).toBe(false);
    expect(isAuthOrExpiredHttpStatus(200)).toBe(false);
    expect(isAuthOrExpiredHttpStatus(404)).toBe(false);
    expect(isAuthOrExpiredHttpStatus(500)).toBe(false);
    expect(isAuthOrExpiredHttpStatus(503)).toBe(false);
  });
});

describe('watchShared buffer preset and volume persistence', () => {
  it('reads default buffer preset and persists valid values', () => {
    expect(readBufferPreset()).toBe(DEFAULT_BUFFER_PRESET);
    expect(readBufferPreset()).toBe('smooth');

    writeBufferPreset('max');
    expect(localStorage.getItem(BUFFER_PRESET_KEY)).toBe('max');
    expect(readBufferPreset()).toBe('max');

    writeBufferPreset('fast');
    expect(readBufferPreset()).toBe('fast');

    localStorage.setItem(BUFFER_PRESET_KEY, 'invalid-preset');
    expect(readBufferPreset()).toBe(DEFAULT_BUFFER_PRESET);
  });

  it('reads default volume, clamps stored values, and ignores invalid entries', () => {
    expect(readVolume()).toBe(0.8);

    writeVolume(0.45);
    expect(localStorage.getItem(VOLUME_KEY)).toBe('0.45');
    expect(readVolume()).toBe(0.45);

    writeVolume(1.8);
    expect(readVolume()).toBe(1);

    writeVolume(-0.5);
    expect(readVolume()).toBe(0);

    localStorage.setItem(VOLUME_KEY, 'not-a-number');
    expect(readVolume()).toBe(0.8);

    localStorage.setItem(VOLUME_KEY, '2.5');
    expect(readVolume()).toBe(1);
  });
});

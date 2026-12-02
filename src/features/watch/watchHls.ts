import type { HlsConfig, LoadPolicy } from 'hls.js';
import type { BufferPresetId } from './watchShared';
import { BUFFER_PRESETS, DEFAULT_BUFFER_PRESET } from './watchShared';

export const MAX_BUFFER_HOLE = 0.5;

function createLoadPolicy(
  maxTimeToFirstByteMs: number,
  maxLoadTimeMs: number,
  maxNumRetry: number,
): LoadPolicy {
  const retry = {
    maxNumRetry,
    retryDelayMs: 1_000,
    maxRetryDelayMs: 8_000,
    backoff: 'exponential' as const,
  };
  return {
    default: {
      maxTimeToFirstByteMs,
      maxLoadTimeMs,
      timeoutRetry: { ...retry },
      errorRetry: { ...retry },
    },
  };
}

export function buildHlsConfig(presetId: BufferPresetId): Partial<HlsConfig> {
  const preset = BUFFER_PRESETS[presetId] ?? BUFFER_PRESETS[DEFAULT_BUFFER_PRESET];
  return {
    enableWorker: true,
    lowLatencyMode: false,
    liveDurationInfinity: true,
    liveSyncDuration: preset.liveSyncDuration,
    liveMaxLatencyDuration: preset.liveMaxLatencyDuration,
    maxLiveSyncPlaybackRate: 1,
    maxBufferLength: preset.maxBufferLength,
    maxMaxBufferLength: preset.maxMaxBufferLength,
    maxBufferSize: 120 * 1000 * 1000,
    backBufferLength: preset.backBufferLength,
    maxBufferHole: MAX_BUFFER_HOLE,
    highBufferWatchdogPeriod: 2,
    nudgeOffset: 0.2,
    nudgeMaxRetry: 8,
    startFragPrefetch: true,
    abrBandWidthFactor: 0.8,
    abrBandWidthUpFactor: 0.65,
    abrEwmaDefaultEstimate: 2_500_000,
    capLevelOnFPSDrop: true,
    manifestLoadPolicy: createLoadPolicy(15_000, 20_000, 4),
    playlistLoadPolicy: createLoadPolicy(15_000, 20_000, 4),
    fragLoadPolicy: createLoadPolicy(15_000, 25_000, 6),
  };
}

export type MediaBufferSource = Pick<HTMLMediaElement, 'buffered' | 'currentTime'>;

export function getForwardBufferSeconds(
  video: MediaBufferSource,
  maxBufferHole: number = MAX_BUFFER_HOLE,
): number {
  try {
    const { buffered, currentTime } = video;
    if (!buffered || buffered.length === 0 || !Number.isFinite(currentTime)) return 0;

    let startIndex = -1;
    for (let i = 0; i < buffered.length; i += 1) {
      const start = buffered.start(i);
      const end = buffered.end(i);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      if (currentTime >= start && currentTime <= end) {
        startIndex = i;
        break;
      }
      if (start > currentTime && start - currentTime <= maxBufferHole) {
        startIndex = i;
        break;
      }
    }

    if (startIndex === -1) return 0;

    const firstStart = buffered.start(startIndex);
    let prevEnd = buffered.end(startIndex);
    let total = Math.max(0, prevEnd - Math.max(currentTime, firstStart));

    for (let i = startIndex + 1; i < buffered.length; i += 1) {
      const nextStart = buffered.start(i);
      const nextEnd = buffered.end(i);
      if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextEnd <= nextStart) {
        continue;
      }
      if (nextStart - prevEnd > maxBufferHole) break;
      if (nextEnd > prevEnd) {
        total += nextEnd - Math.max(prevEnd, nextStart);
        prevEnd = nextEnd;
      }
    }

    return Math.max(0, total);
  } catch {
    return 0;
  }
}

export function seekIntoBuffered(video: MediaBufferSource): boolean {
  try {
    const { buffered, currentTime } = video;
    if (!buffered || buffered.length === 0 || !Number.isFinite(currentTime)) return false;
    const start = buffered.start(0);
    const end = buffered.end(0);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;
    if (currentTime >= start - 0.05) return false;
    const target = end - start > 0.1 ? start + 0.1 : start;
    video.currentTime = target;
    return true;
  } catch {
    return false;
  }
}

export function findNextBufferedRangeStart(video: MediaBufferSource): number | null {
  try {
    const { buffered, currentTime } = video;
    if (!buffered || buffered.length === 0 || !Number.isFinite(currentTime)) return null;
    for (let i = 0; i < buffered.length; i += 1) {
      const start = buffered.start(i);
      const end = buffered.end(i);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      if (start > currentTime) return start;
    }
    return null;
  } catch {
    return null;
  }
}

export interface LiveLagHlsLike {
  liveSyncPosition?: number | null;
  latency?: number;
  targetLatency?: number | null;
}

export function getLiveLagSeconds(
  hls: LiveLagHlsLike | null,
  video: MediaBufferSource,
): number | null {
  if (hls) {
    if (typeof hls.latency === 'number' && Number.isFinite(hls.latency) && hls.latency > 0) {
      return hls.latency;
    }
    if (
      typeof hls.liveSyncPosition === 'number' &&
      Number.isFinite(hls.liveSyncPosition) &&
      Number.isFinite(video.currentTime)
    ) {
      const target =
        typeof hls.targetLatency === 'number' && Number.isFinite(hls.targetLatency)
          ? hls.targetLatency
          : 0;
      return Math.max(0, hls.liveSyncPosition + target - video.currentTime);
    }
  }
  try {
    const { buffered, currentTime } = video;
    if (!buffered || buffered.length === 0 || !Number.isFinite(currentTime)) return null;
    const end = buffered.end(buffered.length - 1);
    if (!Number.isFinite(end)) return null;
    return Math.max(0, end - currentTime);
  } catch {
    return null;
  }
}

export function isAuthOrExpiredHttpStatus(code?: number): boolean {
  return code === 401 || code === 403 || code === 410;
}

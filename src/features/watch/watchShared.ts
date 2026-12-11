import { sanitizeDetails } from '../../lib/diagnostics';
import { setString } from '../football/storage';
export interface SecretStatus {
  pitch: boolean;
  kino: boolean;
}

export interface DeviceAuthStart {
  code: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface DeviceAuthPoll {
  pending: boolean;
  authenticated: boolean;
}

export interface KinoChannel {
  id: number;
  title: string;
  logo?: string;
  url?: string;
}

const BASE_SITE = 'https://kino.watch';
export const FALLBACK_SITE = `${BASE_SITE}/`;

const VERIFIED_PATHS: Record<string, string> = {
  okkofootball: '/tv/view/okkofootball',
  okkosport: '/tv/view/okkosport',
  okkoprime: '/tv/view/okkoprime',
  okkochampionat: '/tv/view/okkochampionat',
  skysportsf1: '/tv/view/skysportsf1',
  skysportsf1uhd: '/tv/view/skysportsf1uhd',
  matchtv: '/tv/view/matchtv',
  nashfootball: '/tv/view/nashfootball',
  football1: '/tv/view/football1',
  football2: '/tv/view/football2',
  football3: '/tv/view/football3',
};

export function siteUrlForChannel(channel: KinoChannel | null): string {
  if (!channel) return FALLBACK_SITE;
  const slug = channel.title.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const path = VERIFIED_PATHS[slug];
  return path ? `${BASE_SITE}${path}` : FALLBACK_SITE;
}

// Channel is considered sports-ish by keyword for the "sports" filter. This is
// a search helper only — we never claim a broadcast mapping.
const SPORT_KEYWORDS = [
  'sport',
  'football',
  'soccer',
  'match',
  'f1',
  'formula',
  'sky',
  'okko',
  'nash',
  'футбол',
  'спорт',
  'матч',
  'гонк',
  'арен',
  'barca',
  'real',
];

export function looksLikeSport(title: string): boolean {
  const t = title.toLowerCase();
  return SPORT_KEYWORDS.some((k) => t.includes(k));
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

export const FAV_KEY = 'sportsdesk.watch.favorites';
export const RECENT_KEY = 'sportsdesk.watch.recent';
export const BUFFER_PRESET_KEY = 'sportsdesk.watch.bufferPreset';
export const VOLUME_KEY = 'sportsdesk.watch.volume';
export const THEATER_KEY = 'sportsdesk.watch.theater';

export type BufferPresetId = 'fast' | 'smooth' | 'max';

export interface BufferPresetConfig {
  label: string;
  shortLabel: string;
  prebufferSeconds: number;
  prebufferMaxWaitMs: number;
  liveSyncDuration: number;
  liveMaxLatencyDuration: number;
  maxBufferLength: number;
  maxMaxBufferLength: number;
  backBufferLength: number;
}

export const DEFAULT_BUFFER_PRESET: BufferPresetId = 'smooth';

export const BUFFER_PRESET_ORDER: readonly BufferPresetId[] = ['fast', 'smooth', 'max'];

export const BUFFER_PRESETS: Record<BufferPresetId, BufferPresetConfig> = {
  fast: {
    label: 'Быстрый (~5 с)',
    shortLabel: 'Быстрый',
    prebufferSeconds: 4,
    prebufferMaxWaitMs: 8000,
    liveSyncDuration: 8,
    liveMaxLatencyDuration: 30,
    maxBufferLength: 30,
    maxMaxBufferLength: 60,
    backBufferLength: 15,
  },
  smooth: {
    label: 'Плавный (~15 с)',
    shortLabel: 'Плавный',
    prebufferSeconds: 12,
    prebufferMaxWaitMs: 20000,
    liveSyncDuration: 18,
    liveMaxLatencyDuration: 90,
    maxBufferLength: 60,
    maxMaxBufferLength: 120,
    backBufferLength: 15,
  },
  max: {
    label: 'Макс. (~30 с)',
    shortLabel: 'Макс.',
    prebufferSeconds: 24,
    prebufferMaxWaitMs: 35000,
    liveSyncDuration: 32,
    liveMaxLatencyDuration: 180,
    maxBufferLength: 120,
    maxMaxBufferLength: 240,
    backBufferLength: 15,
  },
};

export function readBufferPreset(): BufferPresetId {
  try {
    const raw = localStorage.getItem(BUFFER_PRESET_KEY);
    if (raw === 'fast' || raw === 'smooth' || raw === 'max') return raw;
    return DEFAULT_BUFFER_PRESET;
  } catch {
    return DEFAULT_BUFFER_PRESET;
  }
}

export function writeBufferPreset(preset: BufferPresetId): void {
  try {
    setString(BUFFER_PRESET_KEY, preset);
  } catch {
    // non-critical
  }
}

export function readVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    if (raw === null || raw.trim() === '') return 0.8;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return 0.8;
    return Math.min(1, Math.max(0, parsed));
  } catch {
    return 0.8;
  }
}

export function writeVolume(volume: number): void {
  if (!Number.isFinite(volume)) return;
  const clamped = Math.min(1, Math.max(0, volume));
  try {
    setString(VOLUME_KEY, String(clamped));
  } catch {
    // non-critical
  }
}

export function readRecent(): number[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      .slice(0, 6);
  } catch {
    return [];
  }
}

export function writeRecent(ids: number[]): void {
  try {
    setString(RECENT_KEY, JSON.stringify(ids));
  } catch {
    // non-critical
  }
}

export function readFavorites(): Set<number> {
  try {
    const raw = localStorage.getItem(FAV_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const ids = parsed.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
    return new Set(ids);
  } catch {
    return new Set();
  }
}

export function writeFavorites(ids: Set<number>): void {
  try {
    setString(FAV_KEY, JSON.stringify([...ids]));
  } catch {
    // Storage full or disabled — favourites are non-critical.
  }
}

export function readTheaterMode(): boolean {
  try {
    return localStorage.getItem(THEATER_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeTheaterMode(enabled: boolean): void {
  try {
    setString(THEATER_KEY, enabled ? '1' : '0');
  } catch {
    // non-critical
  }
}

export function cleanError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // Strip anything that looks like a URL or token before surfacing.
  return sanitizeDetails(msg).slice(0, 240);
}

export function formatRemaining(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Auth state machine panel
// ---------------------------------------------------------------------------

export type AuthPhase =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'waiting'; data: DeviceAuthStart; remaining: number }
  | { kind: 'error'; message: string };

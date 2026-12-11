import type { Source } from './types';
import { ApiError, asApiError, type ApiFailure } from './apiError';
import { registerRetry, requestResource, beginAutomaticRequest } from './resourceHealth';
import { indexSportsPayload } from './searchIndex';

export type { Source };

export interface ApiReply {
  payload: any;
  source: string;
  fetchedAt: string;
  stale: boolean;
  failure?: ApiFailure;
}

export const RESPONSE_CACHE_MAX_ENTRIES = 192;
const RESPONSE_CACHE_TTL_MS = 5_000;
const SETTLED_RESULT_CACHE_TTL_MS = 60_000;
const IMMUTABLE_HISTORY_CACHE_TTL_MS = 5 * 60_000;
const INDEXED_CACHE_MAX_ENTRIES = 256;

type TransportToken = 'tauri' | typeof fetch;

interface CachedReply {
  reply: ApiReply;
  storedAt: number;
  expiresAt: number;
  transport: TransportToken;
}

interface IndexedEntry {
  fetchedAt: string;
  transport: TransportToken;
}

const responseCache = new Map<string, CachedReply>();
const lastIndexedFetchedAt = new Map<string, IndexedEntry>();

function fetchedAtMs(value: string | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isOlderFetchedAt(candidate: string | undefined, existing: string | undefined): boolean {
  const candidateMs = fetchedAtMs(candidate);
  const existingMs = fetchedAtMs(existing);
  return candidateMs !== null && existingMs !== null && candidateMs < existingMs;
}

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function currentTransport(): TransportToken {
  return isTauri() ? 'tauri' : fetch;
}

function cacheKey(source: Source, path: string): string {
  return `${source}:${path}`;
}

function isCacheableRequest(source: Source, path: string): boolean {
  if (
    source === 'livescore' &&
    (path.startsWith('live/') ||
      path.startsWith('scoreboard/') ||
      path.startsWith('incidents/') ||
      path.startsWith('statistics/') ||
      path.startsWith('lineups/'))
  ) {
    return false;
  }
  if (source === 'espn' && (path.includes('scoreboard') || path.includes('/summary'))) {
    return false;
  }
  if (source === 'pitch' && path.startsWith('date/')) {
    return false;
  }
  return true;
}

function responseCacheTtlMs(source: Source, path: string, reply: ApiReply): number {
  if (source === 'openf1') {
    return IMMUTABLE_HISTORY_CACHE_TTL_MS;
  }
  const currentYear = new Date().getUTCFullYear();
  if (source === 'jolpica') {
    const yearPrefix = path.match(/^(\d{4})(?:[/.]|$)/)?.[1];
    if (yearPrefix && Number(yearPrefix) < currentYear) {
      return IMMUTABLE_HISTORY_CACHE_TTL_MS;
    }
    if (
      /(?:results|qualifying|sprint)\.json\b/i.test(path) &&
      Array.isArray(reply.payload?.MRData?.RaceTable?.Races) &&
      reply.payload.MRData.RaceTable.Races.length > 0
    ) {
      return SETTLED_RESULT_CACHE_TTL_MS;
    }
    return RESPONSE_CACHE_TTL_MS;
  }
  if (source === 'pitch') {
    const queryIndex = path.indexOf('?');
    if (queryIndex >= 0) {
      const season = new URLSearchParams(path.slice(queryIndex + 1)).get('season');
      if (season) {
        const years = [...season.matchAll(/\b(19\d{2}|20\d{2})\b/g)].map((m) => Number(m[1]));
        if (years.length > 0 && Math.max(...years) < currentYear) {
          return IMMUTABLE_HISTORY_CACHE_TTL_MS;
        }
      }
    }
    const status = reply.payload?.data?.status ?? reply.payload?.status;
    if (
      path.startsWith('matches/') &&
      typeof status === 'string' &&
      status.toLowerCase() === 'finished'
    ) {
      return SETTLED_RESULT_CACHE_TTL_MS;
    }
  }
  return RESPONSE_CACHE_TTL_MS;
}

function readCachedReply(source: Source, path: string): ApiReply | null {
  const key = cacheKey(source, path);
  const entry = responseCache.get(key);
  if (!entry) return null;
  const now = Date.now();
  if (entry.transport !== currentTransport() || now < entry.storedAt || now >= entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  responseCache.delete(key);
  responseCache.set(key, entry);
  return entry.reply;
}

function writeCachedReply(source: Source, path: string, reply: ApiReply): void {
  if (reply.stale || !isCacheableRequest(source, path)) return;
  const key = cacheKey(source, path);
  const now = Date.now();
  const transport = currentTransport();
  const existing = responseCache.get(key);
  if (
    existing &&
    existing.transport === transport &&
    now >= existing.storedAt &&
    now < existing.expiresAt &&
    isOlderFetchedAt(reply.fetchedAt, existing.reply.fetchedAt)
  ) {
    return;
  }
  responseCache.delete(key);
  while (responseCache.size >= RESPONSE_CACHE_MAX_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest === undefined) break;
    responseCache.delete(oldest);
  }
  const ttl = responseCacheTtlMs(source, path, reply);
  responseCache.set(key, {
    reply,
    storedAt: now,
    expiresAt: now + ttl,
    transport,
  });
}

function maybeIndexSportsPayload(source: Source, path: string, reply: ApiReply): void {
  const key = cacheKey(source, path);
  const transport = currentTransport();
  const existing = lastIndexedFetchedAt.get(key);
  if (
    existing &&
    existing.transport === transport &&
    reply.fetchedAt &&
    (existing.fetchedAt === reply.fetchedAt ||
      isOlderFetchedAt(reply.fetchedAt, existing.fetchedAt))
  ) {
    return;
  }
  try {
    indexSportsPayload(source, path, reply.payload);
    if (reply.fetchedAt) {
      lastIndexedFetchedAt.delete(key);
      while (lastIndexedFetchedAt.size >= INDEXED_CACHE_MAX_ENTRIES) {
        const oldest = lastIndexedFetchedAt.keys().next().value;
        if (oldest === undefined) break;
        lastIndexedFetchedAt.delete(oldest);
      }
      lastIndexedFetchedAt.set(key, { fetchedAt: reply.fetchedAt, transport });
    }
  } catch {
    /* Search cannot block sports data. */
  }
}

/** Test-only helper to clear the in-memory response memo and search-index dedupe state. */
export function __resetBridgeCacheForTest(): void {
  responseCache.clear();
  lastIndexedFetchedAt.clear();
}

/** Public helper for feature code that needs the runtime check. */
export function isTauriRuntime(): boolean {
  return isTauri();
}

async function invokeTauri<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const mod = await import('@tauri-apps/api/core');
  return mod.invoke<T>(command, args);
}

function friendly(message: string): Error {
  return new Error(message);
}

function browserFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init);
}

/** Raw transport for data requests. Never used for rpc. */
async function rawApi(source: Source, path: string, force = false): Promise<ApiReply> {
  if (force) {
    responseCache.delete(cacheKey(source, path));
  } else if (isCacheableRequest(source, path)) {
    const cached = readCachedReply(source, path);
    if (cached) return cached;
  }
  if (isTauri()) {
    try {
      const args = force ? { source, path, force: true } : { source, path };
      const reply = await invokeTauri<ApiReply>('api_request', args);
      maybeIndexSportsPayload(source, path, reply);
      writeCachedReply(source, path, reply);
      return reply;
    } catch (err) {
      throw asApiError(err);
    }
  }
  let res: Response;
  try {
    const q = new URLSearchParams({ source, path });
    if (force) q.set('force', '1');
    res = await browserFetch(`/bridge/api?${q.toString()}`);
  } catch {
    throw new ApiError('Upstream', 'Нет связи с локальным мостом разработки.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok)
    throw body?.error
      ? asApiError(body.error)
      : new ApiError(
          res.status === 401 || res.status === 403
            ? 'Unauthorized'
            : res.status === 404
              ? 'NotFound'
              : res.status === 429
                ? 'RateLimited'
                : 'Upstream',
        );
  if (
    !body ||
    typeof body !== 'object' ||
    !('payload' in body) ||
    typeof body.fetchedAt !== 'string'
  )
    throw new ApiError('BadPayload');
  const reply = body as ApiReply;
  maybeIndexSportsPayload(source, path, reply);
  writeCachedReply(source, path, reply);
  return reply;
}

/**
 * Data request with per-resource health tracking and automatic background retry.
 * rpc() (credentials/Kino/writes) never goes through this path.
 */
export async function api(
  source: Source,
  path: string,
  options: { automatic?: boolean; force?: boolean } = {},
): Promise<ApiReply> {
  if (options.automatic) {
    const failure = beginAutomaticRequest(source, path);
    if (failure) throw asApiError(failure);
  }
  const force = Boolean(options.force);
  const retryCall = () => rawApi(source, path, false);
  registerRetry(source, path, retryCall);
  const call = force ? () => rawApi(source, path, true) : retryCall;
  return requestResource(source, path, call, options.automatic, force);
}

export async function rpc<T = any>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (isTauri()) {
    try {
      return await invokeTauri<T>(command, args);
    } catch (err) {
      throw friendly(typeof err === 'string' ? err : 'Локальная операция не удалась.');
    }
  }
  let res: Response;
  try {
    res = await browserFetch('/bridge/command', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command, args }),
    });
  } catch {
    throw friendly('Нет связи с локальным мостом разработки.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg =
      body && typeof body.error === 'string' ? body.error : 'Локальная операция не удалась.';
    throw friendly(msg);
  }
  return body as T;
}

export async function openExternal(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw friendly('Некорректная ссылка.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw friendly('Разрешены только http/https ссылки.');
  }
  if (isTauri()) {
    await invokeTauri<void>('open_external', { url: parsed.toString() });
    return;
  }
  window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
}

export async function notify(title: string, body: string): Promise<void> {
  if (isTauri()) {
    await invokeTauri<void>('send_notification', { title, body });
    return;
  }
  if (typeof Notification === 'undefined') return;
  if (Notification.permission === 'default') {
    await Notification.requestPermission();
  }
  if (Notification.permission === 'granted') {
    new Notification(title, { body });
  }
}

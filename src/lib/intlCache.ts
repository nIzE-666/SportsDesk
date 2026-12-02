const MAX_CACHE_ENTRIES = 256;
const cache = new Map<string, Intl.DateTimeFormat>();

function cacheKey(
  locale: string | readonly string[] | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  const loc = Array.isArray(locale) ? locale.join(',') : (locale ?? '');
  if (!options) return `${loc}|`;
  const keys = Object.keys(options).sort() as Array<keyof Intl.DateTimeFormatOptions>;
  let key = `${loc}|`;
  for (const name of keys) {
    const value = options[name];
    if (value !== undefined) key += `${name}=${String(value)};`;
  }
  return key;
}

/**
 * Shared LRU-bounded cache of `Intl.DateTimeFormat` instances.
 * Throws the same RangeError as `new Intl.DateTimeFormat` on invalid locale/options
 * (such as an unknown `timeZone`), without polluting the cache.
 */
export function getDateTimeFormatter(
  locale?: string | readonly string[],
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = cacheKey(locale, options);
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }
  const formatter = new Intl.DateTimeFormat(
    Array.isArray(locale) ? [...locale] : (locale as string | undefined),
    options,
  );
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, formatter);
  return formatter;
}

/** Safe wrapper that returns `null` instead of throwing on invalid options/timeZone. */
export function tryGetDateTimeFormatter(
  locale?: string | readonly string[],
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
  try {
    return getDateTimeFormatter(locale, options);
  } catch {
    return null;
  }
}

/** Test-only helper to clear the shared formatter cache. */
export function __resetIntlCacheForTest(): void {
  cache.clear();
}

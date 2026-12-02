import { useEffect } from 'react';
import { isTauriRuntime, rpc } from '../../lib/bridge';

/**
 * Setting names (after `sportsdesk.`) that belong to the profile. The native
 * side checks every key again (`EXACT_KEYS` and `KEY_PREFIXES` in
 * `src-tauri/src/profile.rs`) and rejects the whole export if one is unknown,
 * so both lists must stay identical; `profileKeys.test.ts` compares them.
 */
export const PROFILE_EXACT_KEYS = [
  'scheme',
  'design',
  'sport',
  'league',
  'density',
  'timezone',
  'start.section',
  'sidebar.collapsed',
  'sidebar.competitionsOpen',
  'sidebar.teamsOpen',
  'tray.mode',
  'whatsnew.seen',
  'onboarding',
  'planner.priorities',
  'hero.compact',
  'notifications',
  'modules',
] as const;

export const PROFILE_KEY_PREFIXES = [
  'football.',
  'f1.',
  'view.',
  'cup.',
  'ucl.',
  'notifications.',
  'watch.favorites',
  'watch.recent',
  'watch.view',
  'watch.preferred',
] as const;

export function allowedProfileKey(key: string) {
  if (!key.startsWith('sportsdesk.')) return false;
  const name = key.slice('sportsdesk.'.length);
  if (/token|secret|apikey|api_key|password|credential/i.test(name)) return false;
  return (
    (PROFILE_EXACT_KEYS as readonly string[]).includes(name) ||
    PROFILE_KEY_PREFIXES.some((p) => name.startsWith(p))
  );
}

export function profileEntries(): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && allowedProfileKey(k)) {
      const v = localStorage.getItem(k);
      if (v !== null) entries.push([k, v]);
    }
  }
  return entries;
}

let mirrorPauses = 0;
const mirrorWrites = new Set<Promise<unknown>>();
let previousProfileAction: Promise<void> = Promise.resolve();

/** Drain earlier writes so an old mirror cannot overwrite a new backup or restore. */
export async function withProfileMirrorPaused<T>(action: () => Promise<T>): Promise<T> {
  mirrorPauses++;
  const previous = previousProfileAction;
  let release!: () => void;
  previousProfileAction = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await previous;
    await Promise.allSettled([...mirrorWrites]);
    return await action();
  } finally {
    release();
    mirrorPauses--;
    if (mirrorPauses === 0) window.dispatchEvent(new Event('sportsdesk-storage-changed'));
  }
}

/**
 * Lightweight boot hook that mirrors profile keys to native storage and answers
 * backup requests. Heavy profile validators in `profileBackup.ts` are loaded
 * lazily only when a crash-interrupted restore actually needs replay.
 */
export function useProfileMirror() {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let timer: ReturnType<typeof setTimeout> | undefined,
      active = true,
      running = false,
      queued = false,
      unlisten: (() => void) | undefined;
    const save = async () => {
      queued = true;
      if (running || mirrorPauses > 0) return;
      running = true;
      try {
        while (queued && active && mirrorPauses === 0) {
          queued = false;
          const write = rpc('sync_profile', { settings: profileEntries() });
          mirrorWrites.add(write);
          try {
            await write;
          } finally {
            mirrorWrites.delete(write);
          }
        }
      } catch {
        /* the backup panel exposes write errors */
      } finally {
        running = false;
      }
    };
    const changed = (event: Event) => {
      const key =
        event instanceof StorageEvent
          ? event.key
          : (event as CustomEvent<{ key?: string }>).detail?.key;
      if (key && !allowedProfileKey(key)) return;
      clearTimeout(timer);
      timer = setTimeout(() => void save(), 1500);
    };
    // Apply a crash-interrupted restore before the first mirror write.
    void withProfileMirrorPaused(async () => {
      const recovered = await rpc<{
        id: number;
        profile: { settings: Record<string, string> };
        completed: boolean;
      } | null>('backup_recovery');
      if (!recovered) return false;
      const { replaceProfile } = await import('./profileBackup');
      replaceProfile(recovered.profile.settings);
      await rpc('finish_backup_restore', { id: recovered.id });
      window.location.reload();
      return true;
    })
      .then((reloading) => {
        if (active && !reloading) void save();
      })
      .catch(() => {
        if (active) void save();
      });
    void import('@tauri-apps/api/event')
      .then(async ({ listen }) => {
        const stop = await listen<number>('sportsdesk://backup-profile-request', (event) => {
          void (async () => {
            // A new profile operation may be queued while an earlier one is
            // finishing. Wait for the entire queue before reading storage.
            while (active) {
              const waiting = previousProfileAction;
              await waiting;
              if (waiting === previousProfileAction && mirrorPauses === 0) break;
            }
            if (active)
              await rpc('provide_backup_profile', {
                id: event.payload,
                settings: profileEntries(),
              });
          })().catch(() => undefined);
        });
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => undefined);
    window.addEventListener('sportsdesk-storage-changed', changed);
    window.addEventListener('storage', changed);
    return () => {
      active = false;
      unlisten?.();
      clearTimeout(timer);
      window.removeEventListener('sportsdesk-storage-changed', changed);
      window.removeEventListener('storage', changed);
    };
  }, []);
}

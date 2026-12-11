import { useEffect, useState } from 'react';
import { isTauriRuntime, rpc } from '../../lib/bridge';
import { formatHumanDateTime } from '../../lib/humanDate';
import { Button, Panel, PanelHeader, Switch } from '../../kit';
import { useUserTimezone } from '../football/storage';
import { profileEntries, restoreFullBackup, withProfileMirrorPaused } from './profileBackup';
interface Settings {
  enabled: boolean;
  folder: string | null;
  lastAt: number | null;
  lastFile: string | null;
  error: string | null;
}
export function BackupPanel() {
  const timezone = useUserTimezone();
  const [settings, setSettings] = useState<Settings | null>(null),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const load = async () => {
    const latest = await rpc<Settings>('backup_settings');
    setSettings(latest);
    return latest;
  };
  useEffect(() => {
    if (isTauriRuntime()) void load().catch((e) => setMessage(String(e)));
  }, []);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (!isTauriRuntime())
    return (
      <Panel className="settings-section">
        <PanelHeader title="Автоматические резервные копии" />
        <p className="muted">Доступно в приложении Windows.</p>
      </Panel>
    );
  return (
    <Panel className="settings-section">
      <PanelHeader title="Резервные копии с историей" />
      <p className="muted small">Профиль и история без ключей.</p>
      <p className="backup-folder">{settings?.folder ?? 'Папка ещё не выбрана'}</p>
      <div className="settings-actions">
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const dlg = await import('@tauri-apps/plugin-dialog');
              const folder = await dlg.open({
                directory: true,
                multiple: false,
                title: 'Папка копий SportsDesk (можно OneDrive)',
              });
              if (typeof folder !== 'string') return;
              setSettings(
                await rpc<Settings>('configure_backup', {
                  folder,
                  enabled: settings?.enabled ?? false,
                }),
              );
            })
          }
        >
          Выбрать папку
        </Button>
        <Button
          disabled={busy || !settings?.folder}
          onClick={() =>
            void run(async () => {
              const path = await withProfileMirrorPaused(async () => {
                await rpc('sync_profile', { settings: profileEntries() });
                return rpc<string>('create_backup');
              });
              const latest = await load();
              setMessage(`Копия сохранена: ${path}${latest.error ? ` ${latest.error}` : ''}`);
            })
          }
        >
          Создать сейчас
        </Button>
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (!settings?.folder) {
                throw new Error(
                  'Сначала выберите папку, чтобы сохранить текущие данные перед восстановлением.',
                );
              }
              const dlg = await import('@tauri-apps/plugin-dialog');
              const path = await dlg.open({
                multiple: false,
                title: 'Восстановить профиль и историю',
                filters: [{ name: 'Копия SportsDesk', extensions: ['json'] }],
              });
              if (typeof path !== 'string') return;
              const yes = await dlg.confirm(
                'Заменить текущий профиль и историю данными из выбранной копии? Перед восстановлением будет сохранена копия текущих данных в вашей папке.',
                { title: 'Восстановление SportsDesk', kind: 'warning' },
              );
              if (!yes) return;
              await restoreFullBackup(path);
            })
          }
        >
          Восстановить копию
        </Button>
      </div>
      <Switch
        label="Сохранять автоматически каждый день"
        checked={settings?.enabled ?? false}
        disabled={busy || !settings?.folder}
        onChange={(enabled) => {
          void run(async () =>
            setSettings(
              await rpc<Settings>('configure_backup', {
                enabled,
                folder: settings?.folder ?? null,
              }),
            ),
          );
        }}
      />
      <p className="muted small">
        Последняя копия:{' '}
        {settings?.lastAt ? formatHumanDateTime(settings.lastAt, timezone) : 'ещё не создана'}
      </p>
      {(message || settings?.error) && (
        <p role="status" className="settings-note">
          {message || settings?.error}
        </p>
      )}
    </Panel>
  );
}

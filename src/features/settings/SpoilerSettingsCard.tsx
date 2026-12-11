import { Eye, EyeOff, Trash2 } from 'lucide-react';
import { Badge, Button, Panel, PanelHeader } from '../../kit';
import {
  clearAllSpoilers,
  revealResult,
  useSpoilerEntries,
  type SpoilerEntry,
} from '../spoilers/spoilerStore';

function formatSpoilerLabel(entry: SpoilerEntry): string {
  if (entry.label && entry.label.trim()) return entry.label.trim();
  if (entry.kind === 'f1' && entry.id.includes('|')) {
    const [season, round] = entry.id.split('|');
    return `Формула 1 · Сезон ${season}, этап ${round}`;
  }
  return entry.kind === 'f1' ? `Этап F1 · ${entry.id}` : `Матч · ${entry.id}`;
}

export function SpoilerSettingsCard() {
  const entries = useSpoilerEntries();

  return (
    <Panel className="settings-section" aria-label="Защита от спойлеров">
      <PanelHeader
        title={
          <>
            <EyeOff size={16} aria-hidden="true" /> Защита от спойлеров
          </>
        }
        action={
          entries.length > 0 ? (
            <Badge variant="warning">Скрыто: {entries.length}</Badge>
          ) : (
            <Badge>Нет скрытых</Badge>
          )
        }
      />
      <p className="muted small">
        Скрытые матчи и этапы Формулы 1 не показывают счёт и итоги до явного раскрытия.
      </p>
      {entries.length === 0 ? (
        <p className="settings-note">Сейчас скрытых результатов нет.</p>
      ) : (
        <>
          <ul className="settings-spoilers-list" aria-label="Скрытые события">
            {entries.map((entry) => {
              const title = formatSpoilerLabel(entry);
              return (
                <li key={`${entry.kind}:${entry.id}`} className="settings-spoilers-item">
                  <Badge>{entry.kind === 'f1' ? 'Формула 1' : 'Футбол'}</Badge>
                  <span className="settings-spoilers-label" title={title}>
                    {title}
                  </span>
                  <Button
                    small
                    variant="quiet"
                    icon={<Eye size={13} aria-hidden="true" />}
                    aria-label={`Показать результат: ${title}`}
                    onClick={() => revealResult(entry.kind, entry.id)}
                  >
                    Показать
                  </Button>
                </li>
              );
            })}
          </ul>
          <div className="settings-actions">
            <Button
              small
              icon={<Trash2 size={14} aria-hidden="true" />}
              onClick={() => clearAllSpoilers()}
            >
              Очистить все
            </Button>
          </div>
        </>
      )}
    </Panel>
  );
}

import { Info, Keyboard } from 'lucide-react';
import packageInfo from '../../../../package.json';
import { Badge, Panel, PanelHeader } from '../../../kit';
import { UpdatePanel } from '../Updates';

const SHORTCUT_HINTS = [
  { keys: 'Ctrl+Shift+L', description: 'Показать или скрыть компактное окно Live-мини' },
  { keys: '← / →', description: 'Переключение вкладок и навигация по графикам темпа/давления' },
  { keys: 'Enter / Пробел', description: 'Выбор удара на карте поля или игрока в расстановке' },
  { keys: 'Стрелки (+ Shift)', description: 'Точное перемещение игрока на тактической доске' },
  { keys: 'Esc', description: 'Закрытие диалогов, выпадающих списков и отмена режима стрелок' },
] as const;

export function AboutSettings() {
  return (
    <>
      <Panel className="settings-section" aria-label="О приложении SportsDesk">
        <PanelHeader
          title={
            <>
              <Info size={16} aria-hidden="true" /> SportsDesk
            </>
          }
          action={<Badge>v{packageInfo.version}</Badge>}
        />
        <p className="muted small">
          Персональный настольный центр футбола, Еврокубков, Формулы 1 и прямых трансляций с защитой
          от спойлеров и локальным хранением дневника и тактических схем.
        </p>
        <div className="settings-group">
          <h3 className="fav-editor-title">
            <Keyboard size={14} aria-hidden="true" /> Горячие клавиши и управление
          </h3>
          <ul className="settings-shortcuts-list" aria-label="Горячие клавиши">
            {SHORTCUT_HINTS.map((item) => (
              <li key={item.keys} className="settings-shortcuts-item">
                <span>{item.description}</span>
                <kbd className="settings-kbd">{item.keys}</kbd>
              </li>
            ))}
          </ul>
        </div>
      </Panel>
      <UpdatePanel />
    </>
  );
}

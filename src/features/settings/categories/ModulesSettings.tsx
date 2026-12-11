import { LayoutGrid, Sparkles } from 'lucide-react';
import { Disclosure, Panel, PanelHeader, Switch } from '../../../kit';
import {
  CORE_MODULES,
  LEAGUE_MODULES,
  setModule,
  useModules,
  type ModuleId,
} from '../../../lib/modules';
import { AtmosphereSettings } from '../../atmosphere/AtmosphereSettings';

export function ModulesSettings() {
  const modules = useModules();
  return (
    <div className="settings-group" aria-label="Модули">
      <Panel className="settings-section">
        <PanelHeader
          title={
            <>
              <LayoutGrid size={16} aria-hidden="true" /> Разделы и инструменты
            </>
          }
        />
        <p className="settings-note settings-category-hint">Данные при выключении сохраняются.</p>
        <div className="module-switches">
          {CORE_MODULES.map((module) => (
            <ModuleSwitch
              key={module.id}
              id={module.id}
              label={module.label}
              description={module.description}
              checked={modules[module.id]}
            />
          ))}
        </div>
      </Panel>

      <Panel className="settings-section" role="group" aria-label="Лиги">
        <h3 className="module-group-title">Лиги</h3>
        <div className="module-switches">
          {LEAGUE_MODULES.map((module) => (
            <ModuleSwitch
              key={module.id}
              id={module.id}
              label={module.label}
              checked={modules[module.id]}
            />
          ))}
        </div>
      </Panel>

      {modules.atmosphere && (
        <Panel className="settings-section">
          <PanelHeader
            title={
              <>
                <Sparkles size={16} aria-hidden="true" /> Атмосфера эфира
              </>
            }
          />
          <Disclosure label="Эффекты и звуки">
            <AtmosphereSettings />
          </Disclosure>
        </Panel>
      )}
    </div>
  );
}

function ModuleSwitch({
  id,
  label,
  description,
  checked,
}: {
  id: ModuleId;
  label: string;
  description?: string;
  checked: boolean;
}) {
  return (
    <Switch
      className="module-switch"
      label={label}
      description={description || undefined}
      checked={checked}
      onChange={(enabled) => setModule(id, enabled)}
    />
  );
}

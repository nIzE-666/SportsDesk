import { useMemo, useState } from 'react';
import { Flag, Plus, Star, Trash2 } from 'lucide-react';
import { Badge, Button, Disclosure, Field, IconButton } from '../../kit';
import { F1_CATALOG_DRIVERS, F1_CATALOG_TEAMS, f1DriverName, f1TeamName } from '../f1/f1Catalog';
import { TeamDot } from '../f1/shared';
import { teamColor } from '../f1/teamColors';
import { useFavoriteDrivers, useFavoriteTeams } from '../f1/useFavorites';
import { normalizeName } from '../football/storage';
import './favoritesEditor.css';

export function FavoriteF1Editor() {
  const [favoriteTeams, toggleTeam] = useFavoriteTeams();
  const [favoriteDrivers, toggleDriver] = useFavoriteDrivers();
  const [driverQuery, setDriverQuery] = useState('');

  const availableDrivers = useMemo(() => {
    const q = normalizeName(driverQuery.trim());
    return F1_CATALOG_DRIVERS.filter((driver) => !favoriteDrivers.includes(driver.id)).filter(
      (driver) => {
        if (!q) return true;
        return (
          normalizeName(driver.nameRu).includes(q) ||
          normalizeName(driver.nameEn).includes(q) ||
          normalizeName(f1TeamName(driver.teamId)).includes(q)
        );
      },
    );
  }, [driverQuery, favoriteDrivers]);

  return (
    <div className="fav-editor" aria-label="Избранное Формулы 1">
      <h3 className="fav-editor-title">
        <Flag size={14} aria-hidden="true" /> Команды Формулы 1 · {favoriteTeams.length}
      </h3>
      <div className="fav-f1-chip-grid" role="group" aria-label="Команды Формулы 1">
        {F1_CATALOG_TEAMS.map((team) => {
          const active = favoriteTeams.includes(team.id);
          return (
            <Button
              key={team.id}
              small
              variant="quiet"
              aria-pressed={active}
              className={`fav-f1-chip${active ? ' is-active' : ''}`}
              onClick={() => toggleTeam(team.id)}
            >
              <TeamDot color={teamColor(team.id)} />
              <span>{team.name}</span>
              {active && <Star size={12} fill="currentColor" aria-hidden="true" />}
            </Button>
          );
        })}
      </div>

      <h3 className="fav-editor-title">
        <Star size={14} aria-hidden="true" /> Избранные пилоты Формулы 1 · {favoriteDrivers.length}
      </h3>
      {favoriteDrivers.length === 0 ? (
        <p className="muted small">Пока ни один пилот не отмечен.</p>
      ) : (
        <ul className="fav-editor-list" aria-label="Избранные пилоты Формулы 1">
          {favoriteDrivers.map((id) => {
            const known = F1_CATALOG_DRIVERS.find((d) => d.id === id);
            const name = f1DriverName(id);
            return (
              <li key={id}>
                {known ? <TeamDot color={teamColor(known.teamId)} /> : null}
                <span className="fav-editor-name">{name}</span>
                {known ? <Badge>{f1TeamName(known.teamId)}</Badge> : null}
                <IconButton
                  icon={<Trash2 size={13} />}
                  aria-label={`Убрать ${name}`}
                  onClick={() => toggleDriver(id)}
                />
              </li>
            );
          })}
        </ul>
      )}

      <Field label="Добавить пилота Формулы 1" htmlFor="favorite-f1-driver-search">
        <input
          id="favorite-f1-driver-search"
          type="search"
          value={driverQuery}
          placeholder="Имя пилота или команда"
          onChange={(e) => setDriverQuery(e.target.value)}
        />
      </Field>
      {availableDrivers.length === 0 ? (
        <p className="muted small">Все подходящие пилоты уже в избранном.</p>
      ) : driverQuery.trim() !== '' ? (
        <div className="fav-f1-chip-grid" role="group" aria-label="Доступные пилоты Формулы 1">
          {availableDrivers.map((driver) => (
            <Button
              key={driver.id}
              small
              variant="quiet"
              className="fav-f1-chip"
              aria-label={`Добавить ${driver.nameRu}`}
              onClick={() => toggleDriver(driver.id)}
            >
              <TeamDot color={teamColor(driver.teamId)} />
              <span>{driver.nameRu}</span>
              <Plus size={12} aria-hidden="true" />
            </Button>
          ))}
        </div>
      ) : (
        <Disclosure label="Все пилоты сезона">
          <div className="fav-f1-chip-grid" role="group" aria-label="Доступные пилоты Формулы 1">
            {availableDrivers.map((driver) => (
              <Button
                key={driver.id}
                small
                variant="quiet"
                className="fav-f1-chip"
                aria-label={`Добавить ${driver.nameRu}`}
                onClick={() => toggleDriver(driver.id)}
              >
                <TeamDot color={teamColor(driver.teamId)} />
                <span>{driver.nameRu}</span>
                <Plus size={12} aria-hidden="true" />
              </Button>
            ))}
          </div>
        </Disclosure>
      )}
    </div>
  );
}

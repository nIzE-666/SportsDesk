import { ChevronDown, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import { getDateTimeFormatter } from '../../lib/intlCache';
import { useViewState } from '../../lib/useViewState';
import { Badge, Button, IconButton, Panel, PanelHeader, Tabs } from '../../kit';
import { useApiResource } from './api';
import { F1SeasonSpoilerGate, hiddenRoundsInSeason, parseRoundNumber } from './f1Spoilers';
import { parseConstructorStandings, parseDriverStandings } from './parsing';
import { useSeason } from './SeasonContext';
import { DriverName, RetryButton, SourceBar, State, TeamDot } from './shared';
import { teamColor } from './teamColors';
import type { JolpicaConstructorStanding, JolpicaDriverStanding } from './types';
import { useFavoriteDrivers, useFavoriteTeams } from './useFavorites';
import { useSpoilerSet } from '../spoilers/spoilerStore';

const NATIONALITIES_RU: Record<string, string> = {
  american: 'США',
  argentine: 'Аргентина',
  argentinian: 'Аргентина',
  australian: 'Австралия',
  austrian: 'Австрия',
  barbadian: 'Барбадос',
  belgian: 'Бельгия',
  brazilian: 'Бразилия',
  british: 'Великобритания',
  canadian: 'Канада',
  chinese: 'Китай',
  colombian: 'Колумбия',
  danish: 'Дания',
  dutch: 'Нидерланды',
  estonian: 'Эстония',
  finnish: 'Финляндия',
  french: 'Франция',
  german: 'Германия',
  indian: 'Индия',
  indonesian: 'Индонезия',
  irish: 'Ирландия',
  israeli: 'Израиль',
  italian: 'Италия',
  japanese: 'Япония',
  mexican: 'Мексика',
  monegasque: 'Монако',
  monégasque: 'Монако',
  'new zealander': 'Новая Зеландия',
  polish: 'Польша',
  portuguese: 'Португалия',
  russian: 'Россия',
  'south african': 'ЮАР',
  spanish: 'Испания',
  swedish: 'Швеция',
  swiss: 'Швейцария',
  thai: 'Таиланд',
  venezuelan: 'Венесуэла',
};

function nationalityLabel(value: string | null | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return '—';
  return NATIONALITIES_RU[trimmed.toLowerCase()] ?? trimmed;
}

function formatBirthDate(iso: string | null | undefined): string {
  const trimmed = iso?.trim();
  if (!trimmed) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(trimmed);
  if (!match) return trimmed;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return '—';
  }
  return getDateTimeFormatter('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(utc);
}

function FavoriteToggle({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <IconButton
      small
      aria-pressed={active}
      aria-label={label}
      className={active ? 'f1-favorite is-active' : 'f1-favorite'}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      icon={<Star size={16} fill={active ? 'currentColor' : 'none'} />}
    />
  );
}

function parseRank(value: string | null | undefined): number {
  if (!value || !value.trim()) return 999;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 999;
}

function DriverRow({ s }: { s: JolpicaDriverStanding }) {
  const [open, setOpen] = useState(false);
  const [favs, toggleFav] = useFavoriteDrivers();
  const fav = favs.includes(s.Driver.driverId);
  const fullName = `${s.Driver.givenName} ${s.Driver.familyName}`;
  return (
    <>
      <tr
        className={`f1-clickable${fav ? ' ui-table__favorite' : ''}`}
        onClick={() => setOpen((v) => !v)}
      >
        <td className="f1-col-toggle">
          <IconButton
            small
            aria-expanded={open}
            aria-label={`${open ? 'Скрыть' : 'Показать'} подробности: ${fullName}`}
            icon={
              <ChevronDown
                size={14}
                className={open ? 'f1-chevron is-open' : 'f1-chevron'}
                aria-hidden="true"
              />
            }
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
          />
        </td>
        <td className="f1-cell-position">{s.position ?? '—'}</td>
        <td>
          <Button
            variant="quiet"
            small
            className="f1-row-trigger"
            aria-expanded={open}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
          >
            <DriverName givenName={s.Driver.givenName} familyName={s.Driver.familyName} />
          </Button>
        </td>
        <td>
          {(s.Constructors ?? []).map((c) => (
            <span key={c.constructorId} className="f1-team-inline">
              <TeamDot color={teamColor(c.constructorId)} />
              {c.name}
            </span>
          ))}
          {(s.Constructors ?? []).length === 0 ? <span className="f1-muted">—</span> : null}
        </td>
        <td className="f1-cell-points">{s.points ?? '—'}</td>
        <td className="f1-cell-num">{s.wins ?? '—'}</td>
        <td className="f1-col-toggle">
          <FavoriteToggle
            active={fav}
            onClick={() => toggleFav(s.Driver.driverId)}
            label={fav ? 'Убрать из избранных' : 'В избранные'}
          />
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={7} className="f1-expand-cell">
            <div className="f1-expand">
              <div className="f1-kv">
                <span>
                  Код: <b>{s.Driver.code ?? '—'}</b>
                </span>
                <span>
                  Номер: <b>{s.Driver.permanentNumber ?? '—'}</b>
                </span>
                <span>
                  Страна: <b>{nationalityLabel(s.Driver.nationality)}</b>
                </span>
                <span>
                  Дата рождения: <b>{formatBirthDate(s.Driver.dateOfBirth)}</b>
                </span>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

function ConstructorRow({ s }: { s: JolpicaConstructorStanding }) {
  const [open, setOpen] = useState(false);
  const [favs, toggleFav] = useFavoriteTeams();
  const fav = favs.includes(s.Constructor.constructorId);
  return (
    <>
      <tr
        className={`f1-clickable${fav ? ' ui-table__favorite' : ''}`}
        onClick={() => setOpen((v) => !v)}
      >
        <td className="f1-col-toggle">
          <IconButton
            small
            aria-expanded={open}
            aria-label={`${open ? 'Скрыть' : 'Показать'} подробности: ${s.Constructor.name}`}
            icon={
              <ChevronDown
                size={14}
                className={open ? 'f1-chevron is-open' : 'f1-chevron'}
                aria-hidden="true"
              />
            }
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
          />
        </td>
        <td className="f1-cell-position">{s.position ?? '—'}</td>
        <td>
          <Button
            variant="quiet"
            small
            className="f1-row-trigger"
            aria-expanded={open}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
          >
            <span className="f1-team-inline">
              <TeamDot color={teamColor(s.Constructor.constructorId)} />
              <b className="f1-strong">{s.Constructor.name}</b>
            </span>
          </Button>
        </td>
        <td className="f1-cell-points">{s.points ?? '—'}</td>
        <td className="f1-cell-num">{s.wins ?? '—'}</td>
        <td className="f1-col-toggle">
          <FavoriteToggle
            active={fav}
            onClick={() => toggleFav(s.Constructor.constructorId)}
            label={fav ? 'Убрать из избранных' : 'В избранные'}
          />
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={6} className="f1-expand-cell">
            <div className="f1-expand">
              <div className="f1-kv">
                <span>
                  Страна: <b>{nationalityLabel(s.Constructor.nationality)}</b>
                </span>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

type StandingsTab = 'drivers' | 'constructors';

const STANDINGS_TABS = [
  { id: 'drivers', label: 'Пилоты' },
  { id: 'constructors', label: 'Команды' },
] as const;

export function Standings() {
  const { year } = useSeason();
  const [tab, setTab] = useViewState<StandingsTab>(
    `f1.${year}.standings.tab`,
    'drivers',
    (v) => v === 'drivers' || v === 'constructors',
  );
  const d = useApiResource(
    `${year}-standings-d`,
    `${year}/driverStandings.json`,
    parseDriverStandings,
  );
  const c = useApiResource(
    `${year}-standings-c`,
    `${year}/constructorStandings.json`,
    parseConstructorStandings,
  );
  const [favDrivers] = useFavoriteDrivers();
  const [favTeams] = useFavoriteTeams();

  const drivers = d.data?.standings ?? [];
  const teams = c.data?.standings ?? [];

  const sortedDrivers = useMemo(
    () =>
      [...drivers].sort((a, b) => {
        const fa = favDrivers.includes(a.Driver.driverId) ? 0 : 1;
        const fb = favDrivers.includes(b.Driver.driverId) ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return parseRank(a.position) - parseRank(b.position);
      }),
    [drivers, favDrivers],
  );

  const sortedTeams = useMemo(
    () =>
      [...teams].sort((a, b) => {
        const fa = favTeams.includes(a.Constructor.constructorId) ? 0 : 1;
        const fb = favTeams.includes(b.Constructor.constructorId) ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return parseRank(a.position) - parseRank(b.position);
      }),
    [teams, favTeams],
  );

  const active = tab === 'drivers' ? d : c;
  const rows = tab === 'drivers' ? sortedDrivers : sortedTeams;
  const hiddenSpoilers = useSpoilerSet();
  const hiddenRounds = useMemo(
    () =>
      hiddenRoundsInSeason(hiddenSpoilers, year, {
        maxCoveredRound: parseRoundNumber(active.data?.round),
      }),
    [hiddenSpoilers, year, active.data?.round],
  );

  return (
    <Panel className="f1-standings" aria-label="Зачёты сезона">
      <PanelHeader
        title="Зачёты сезона"
        action={active.data?.round ? <Badge>После этапа {active.data.round}</Badge> : undefined}
      />
      <Tabs
        ariaLabel="Зачёты сезона"
        active={tab}
        onChange={(id) => setTab(id as StandingsTab)}
        items={STANDINGS_TABS}
        className="f1-standings-tabs"
      />
      {active.loading && !active.data ? <State kind="loading" title="Загрузка таблицы…" /> : null}
      {active.error && !active.data ? (
        <State
          kind="error"
          title="Таблица недоступна"
          action={<RetryButton onClick={active.reload} details={active.error} />}
        />
      ) : null}
      {active.data && rows.length === 0 ? (
        <State kind="empty" title="Нет данных для этого сезона" />
      ) : null}
      {rows.length > 0 ? (
        <F1SeasonSpoilerGate year={year} hiddenRounds={hiddenRounds}>
          <div className="ui-table-scroll">
            {tab === 'drivers' ? (
              <table className="ui-table">
                <thead>
                  <tr>
                    <th></th>
                    <th className="ui-table__num">Поз.</th>
                    <th>Пилот</th>
                    <th>Команда</th>
                    <th className="ui-table__num">Очки</th>
                    <th className="ui-table__num">Победы</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {sortedDrivers.map((s) => (
                    <DriverRow key={s.Driver.driverId} s={s} />
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="ui-table">
                <thead>
                  <tr>
                    <th></th>
                    <th className="ui-table__num">Поз.</th>
                    <th>Команда</th>
                    <th className="ui-table__num">Очки</th>
                    <th className="ui-table__num">Победы</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {sortedTeams.map((s) => (
                    <ConstructorRow key={s.Constructor.constructorId} s={s} />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </F1SeasonSpoilerGate>
      ) : null}
      <SourceBar
        source={active.source}
        fetchedAt={active.fetchedAt}
        stale={active.stale}
        onRefresh={active.reload}
        refreshing={active.loading}
      />
    </Panel>
  );
}

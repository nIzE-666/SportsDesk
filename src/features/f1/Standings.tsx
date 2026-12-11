import { ChevronDown, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import { getDateTimeFormatter } from '../../lib/intlCache';
import { useViewState } from '../../lib/useViewState';
import { Badge, Button, IconButton, Panel, PanelHeader, SegmentedControl, Tabs } from '../../kit';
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

function pointsNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function gapToLeader(
  points: string | null | undefined,
  leaderPoints: string | null | undefined,
): string {
  const own = pointsNumber(points);
  const leader = pointsNumber(leaderPoints);
  if (own === null || leader === null) return '—';
  const gap = leader - own;
  if (!Number.isFinite(gap) || gap <= 0) return '0';
  return `−${gap.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}`;
}

function DriverRow({
  s,
  leaderPoints,
}: {
  s: JolpicaDriverStanding;
  leaderPoints: string | undefined;
}) {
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
        <td className="f1-cell-num">{gapToLeader(s.points, leaderPoints)}</td>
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
          <td colSpan={8} className="f1-expand-cell">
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

function ConstructorRow({
  s,
  leaderPoints,
  teamDrivers,
}: {
  s: JolpicaConstructorStanding;
  leaderPoints: string | undefined;
  teamDrivers: readonly JolpicaDriverStanding[];
}) {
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
        <td className="f1-cell-num">{gapToLeader(s.points, leaderPoints)}</td>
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
          <td colSpan={7} className="f1-expand-cell">
            <div className="f1-expand">
              <div className="f1-kv f1-kv--column">
                <span>
                  Страна: <b>{nationalityLabel(s.Constructor.nationality)}</b>
                </span>
                {teamDrivers.length > 0 ? (
                  <div className="f1-team-drivers">
                    <span className="f1-muted">Боевые пилоты:</span>
                    {teamDrivers.map((driver) => (
                      <span key={driver.Driver.driverId} className="f1-team-driver-chip">
                        <DriverName
                          givenName={driver.Driver.givenName}
                          familyName={driver.Driver.familyName}
                          size={22}
                        />
                        <Badge>{driver.points ?? '0'} очк.</Badge>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

type StandingsTab = 'drivers' | 'constructors';
type StandingsFilter = 'all' | 'favorites';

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
  const [filter, setFilter] = useViewState<StandingsFilter>(
    `f1.${year}.standings.filter`,
    'all',
    (v) => v === 'all' || v === 'favorites',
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

  const drivers = useMemo(() => d.data?.standings ?? [], [d.data]);
  const teams = useMemo(() => c.data?.standings ?? [], [c.data]);

  // Preserve authentic championship order 1...20 (favorites get soft row highlight, never jumped above P1).
  const sortedDrivers = useMemo(
    () => [...drivers].sort((a, b) => parseRank(a.position) - parseRank(b.position)),
    [drivers],
  );

  const sortedTeams = useMemo(
    () => [...teams].sort((a, b) => parseRank(a.position) - parseRank(b.position)),
    [teams],
  );

  const driverLeaderPoints = sortedDrivers[0]?.points;
  const teamLeaderPoints = sortedTeams[0]?.points;

  const driversByTeam = useMemo(() => {
    const map = new Map<string, JolpicaDriverStanding[]>();
    for (const row of sortedDrivers) {
      const currentTeamId =
        row.Constructors?.at(-1)?.constructorId ?? row.Constructors?.[0]?.constructorId;
      if (!currentTeamId) continue;
      const list = map.get(currentTeamId);
      if (list) list.push(row);
      else map.set(currentTeamId, [row]);
    }
    return map;
  }, [sortedDrivers]);

  const visibleDrivers = useMemo(
    () =>
      filter === 'favorites'
        ? sortedDrivers.filter((s) => favDrivers.includes(s.Driver.driverId))
        : sortedDrivers,
    [filter, sortedDrivers, favDrivers],
  );

  const visibleTeams = useMemo(
    () =>
      filter === 'favorites'
        ? sortedTeams.filter((s) => favTeams.includes(s.Constructor.constructorId))
        : sortedTeams,
    [filter, sortedTeams, favTeams],
  );

  const active = tab === 'drivers' ? d : c;
  const allRows = tab === 'drivers' ? sortedDrivers : sortedTeams;
  const visibleRows = tab === 'drivers' ? visibleDrivers : visibleTeams;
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
      <div className="f1-standings-toolbar">
        <Tabs
          ariaLabel="Зачёты сезона"
          active={tab}
          onChange={(id) => setTab(id as StandingsTab)}
          items={STANDINGS_TABS}
          className="f1-standings-tabs"
        />
        <SegmentedControl
          ariaLabel="Фильтр зачёта"
          value={filter}
          onChange={(id) => setFilter(id as StandingsFilter)}
          items={[
            { id: 'all', label: 'Все' },
            { id: 'favorites', label: 'Избранные' },
          ]}
        />
      </div>
      {active.loading && !active.data ? <State kind="loading" title="Загрузка таблицы…" /> : null}
      {active.error && !active.data ? (
        <State
          kind="error"
          title="Таблица недоступна"
          action={<RetryButton onClick={active.reload} details={active.error} />}
        />
      ) : null}
      {active.data && allRows.length === 0 ? (
        <State kind="empty" title="Нет данных для этого сезона" />
      ) : null}
      {allRows.length > 0 ? (
        <F1SeasonSpoilerGate year={year} hiddenRounds={hiddenRounds}>
          {visibleRows.length === 0 ? (
            <State
              kind="empty"
              title="Нет избранных в зачёте"
              action={
                <Button small onClick={() => setFilter('all')}>
                  Показать всех
                </Button>
              }
            />
          ) : (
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
                      <th className="ui-table__num">Отставание</th>
                      <th className="ui-table__num">Победы</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDrivers.map((s) => (
                      <DriverRow key={s.Driver.driverId} s={s} leaderPoints={driverLeaderPoints} />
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
                      <th className="ui-table__num">Отставание</th>
                      <th className="ui-table__num">Победы</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTeams.map((s) => (
                      <ConstructorRow
                        key={s.Constructor.constructorId}
                        s={s}
                        leaderPoints={teamLeaderPoints}
                        teamDrivers={driversByTeam.get(s.Constructor.constructorId) ?? []}
                      />
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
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

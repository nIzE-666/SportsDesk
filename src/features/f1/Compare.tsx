import { DriverPortrait } from './DriverPortraits';
import { ArrowLeftRight, Shield, Trophy } from 'lucide-react';
import { Suspense, lazy, useEffect, useMemo } from 'react';
import { useViewState } from '../../lib/useViewState';
import {
  Badge,
  IconButton,
  Panel,
  PanelHeader,
  SearchSelect,
  SegmentedControl,
  Tooltip,
} from '../../kit';
import { useApiResource } from './api';
import { grandPrixTitle } from './calendarModel';
import { parseConstructorStandings, parseDriverStandings } from './parsing';
import { useSeason } from './SeasonContext';
import { RetryButton, SourceBar, State, TeamDot, type F1Style } from './shared';
import { teamAccentColor, teamColor } from './teamColors';
import { useWeekendSeason } from './useWeekendSeason';
import type { WeekendSeason } from './weekendData';
import { buildConstructorWeekendComparison, buildWeekendComparison } from './weekendData';
import { F1SeasonSpoilerGate, hiddenRoundsInSeason, parseRoundNumber } from './f1Spoilers';
import { useSpoilerSet } from '../spoilers/spoilerStore';

const ComparisonChart = lazy(() =>
  import('./ComparisonChart').then((m) => ({ default: m.ComparisonChart })),
);

type CompareEntityMode = 'drivers' | 'constructors';

const EMPTY: WeekendSeason = {
  races: [],
  sprints: [],
  qualifying: [],
  issues: [],
  stale: false,
  fetchedAt: '',
};

const number = (value: number | null | undefined) =>
  value === null || value === undefined
    ? '—'
    : value.toLocaleString('ru-RU', { maximumFractionDigits: 3 });

function computeDuelShares(
  valA: number | null | undefined,
  valB: number | null | undefined,
  lowerIsBetter = false,
): { shareA: number; shareB: number; leader: 'a' | 'b' | 'tie' } {
  const a = valA !== null && valA !== undefined && Number.isFinite(valA) ? Math.max(0, valA) : null;
  const b = valB !== null && valB !== undefined && Number.isFinite(valB) ? Math.max(0, valB) : null;
  if (a === null || b === null) {
    return { shareA: 50, shareB: 50, leader: 'tie' };
  }
  const leader: 'a' | 'b' | 'tie' =
    a === b ? 'tie' : lowerIsBetter ? (a < b ? 'a' : 'b') : a > b ? 'a' : 'b';
  const sum = a + b;
  if (sum <= 0) {
    return { shareA: 50, shareB: 50, leader };
  }
  const shareA = Math.min(94, Math.max(6, Math.round((a / sum) * 100)));
  return { shareA, shareB: 100 - shareA, leader };
}

function DuelMetricRow({
  label,
  sublabel,
  valA,
  valB,
  lowerIsBetter = false,
  sameTeam = false,
}: {
  label: string;
  sublabel?: string;
  valA: number | null | undefined;
  valB: number | null | undefined;
  lowerIsBetter?: boolean;
  sameTeam?: boolean;
}) {
  const { shareA, shareB, leader } = computeDuelShares(valA, valB, lowerIsBetter);
  return (
    <div className={`f1-duel-row${leader !== 'tie' ? ` leads-${leader}` : ''}`}>
      <div className="f1-duel-head">
        <strong className={`f1-duel-val a${leader === 'a' ? ' is-leader' : ''}`}>
          {number(valA)}
        </strong>
        <span className="f1-duel-title">
          <span>{label}</span>
          {sublabel ? <span className="f1-duel-sub">{sublabel}</span> : null}
        </span>
        <strong className={`f1-duel-val b${leader === 'b' ? ' is-leader' : ''}`}>
          {number(valB)}
        </strong>
      </div>
      <div className="f1-duel-track" aria-hidden="true">
        <span
          className={`f1-duel-fill a${leader === 'a' ? ' is-leader' : ''}`}
          style={{ '--duel-share': `${shareA}%` } as F1Style}
        />
        <span
          className={`f1-duel-fill b${leader === 'b' ? ' is-leader' : ''}${sameTeam ? ' is-teammate' : ''}`}
          style={{ '--duel-share': `${shareB}%` } as F1Style}
        />
      </div>
    </div>
  );
}

export function Compare({ round = 'season' }: { round?: 'season' | number }) {
  const { year } = useSeason();
  const { data, busy, error, reload } = useWeekendSeason(year);
  const [entityMode, setEntityMode] = useViewState<CompareEntityMode>(
    `f1.${year}.compare.mode`,
    'drivers',
    (v) => v === 'drivers' || v === 'constructors',
  );
  const [a, setA] = useViewState(`f1.${year}.compare.a`, 'max_verstappen');
  const [b, setB] = useViewState(`f1.${year}.compare.b`, '');
  const [teamAId, setTeamAId] = useViewState(`f1.${year}.compare.teamA`, 'red_bull');
  const [teamBId, setTeamBId] = useViewState(`f1.${year}.compare.teamB`, '');

  const standing = useApiResource(
    `${year}-comparison-standing`,
    `${year}/driverStandings.json`,
    parseDriverStandings,
  );
  const constructorStanding = useApiResource(
    `${year}-comparison-cstanding`,
    entityMode === 'constructors' ? `${year}/constructorStandings.json` : null,
    parseConstructorStandings,
  );

  const drivers = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; code: string; team: string; teamId: string }
    >();
    for (const race of [...(data?.races ?? []), ...(data?.sprints ?? [])])
      for (const row of race.Results)
        map.set(row.Driver.driverId, {
          id: row.Driver.driverId,
          name: `${row.Driver.givenName} ${row.Driver.familyName}`,
          code: row.Driver.code ?? row.Driver.familyName.slice(0, 3).toUpperCase(),
          team: row.Constructor.name,
          teamId: row.Constructor.constructorId,
        });
    for (const race of data?.qualifying ?? [])
      for (const row of race.QualifyingResults)
        if (!map.has(row.Driver.driverId))
          map.set(row.Driver.driverId, {
            id: row.Driver.driverId,
            name: `${row.Driver.givenName} ${row.Driver.familyName}`,
            code: row.Driver.code ?? row.Driver.familyName.slice(0, 3).toUpperCase(),
            team: row.Constructor.name,
            teamId: row.Constructor.constructorId,
          });
    return [...map.values()].sort((x, y) => x.name.localeCompare(y.name));
  }, [data]);

  const constructors = useMemo(() => {
    const map = new Map<string, { id: string; name: string; code: string; drivers: string[] }>();
    const addEntry = (constructorId: string, name: string, driverFamilyName: string) => {
      const existing = map.get(constructorId);
      if (!existing) {
        map.set(constructorId, {
          id: constructorId,
          name,
          code: name
            .replace(/[^A-Za-zА-Яа-я0-9]/g, '')
            .slice(0, 3)
            .toUpperCase(),
          drivers: [driverFamilyName],
        });
      } else if (!existing.drivers.includes(driverFamilyName)) {
        existing.drivers.push(driverFamilyName);
      }
    };
    for (const race of [...(data?.races ?? []), ...(data?.sprints ?? [])]) {
      for (const row of race.Results) {
        addEntry(row.Constructor.constructorId, row.Constructor.name, row.Driver.familyName);
      }
    }
    for (const race of data?.qualifying ?? []) {
      for (const row of race.QualifyingResults) {
        addEntry(row.Constructor.constructorId, row.Constructor.name, row.Driver.familyName);
      }
    }
    return [...map.values()].sort((x, y) => x.name.localeCompare(y.name));
  }, [data]);

  useEffect(() => {
    if (!drivers.length) return;
    if (!drivers.some((driver) => driver.id === a))
      setA(drivers.find((driver) => driver.teamId === 'red_bull')?.id ?? drivers[0]!.id);
    if (!drivers.some((driver) => driver.id === b))
      setB(
        drivers.find((driver) => driver.teamId === 'mercedes' && driver.id !== a)?.id ??
          drivers.find((driver) => driver.id !== a)?.id ??
          '',
      );
  }, [drivers, a, b, setA, setB]);

  useEffect(() => {
    if (!constructors.length) return;
    if (!constructors.some((team) => team.id === teamAId)) {
      setTeamAId(constructors.find((t) => t.id === 'red_bull')?.id ?? constructors[0]!.id);
    }
    if (!constructors.some((team) => team.id === teamBId)) {
      setTeamBId(
        constructors.find((t) => t.id === 'ferrari' && t.id !== teamAId)?.id ??
          constructors.find((t) => t.id !== teamAId)?.id ??
          '',
      );
    }
  }, [constructors, teamAId, teamBId, setTeamAId, setTeamBId]);

  const activeA = entityMode === 'drivers' ? a : teamAId;
  const activeB = entityMode === 'drivers' ? b : teamBId;

  const all = useMemo(
    () =>
      entityMode === 'drivers'
        ? buildWeekendComparison(data ?? EMPTY, activeA, activeB)
        : buildConstructorWeekendComparison(data ?? EMPTY, activeA, activeB),
    [data, entityMode, activeA, activeB],
  );
  const requestedRound = round === 'season' ? 'season' : String(round);
  const selectedRound =
    requestedRound === 'season' || all.series.some((row) => String(row.round) === requestedRound)
      ? requestedRound
      : 'season';
  const roundUnavailable = requestedRound !== 'season' && selectedRound === 'season';
  const comparison = useMemo(
    () =>
      entityMode === 'drivers'
        ? buildWeekendComparison(data ?? EMPTY, activeA, activeB, selectedRound)
        : buildConstructorWeekendComparison(data ?? EMPTY, activeA, activeB, selectedRound),
    [data, entityMode, activeA, activeB, selectedRound],
  );
  const hiddenSpoilers = useSpoilerSet();
  const hiddenRounds = useMemo(() => {
    if (selectedRound !== 'season') {
      return hiddenRoundsInSeason(hiddenSpoilers, year, {
        coveredRounds: new Set([selectedRound]),
      });
    }
    const coveredRounds = new Set(all.series.map((row) => String(row.round)));
    return hiddenRoundsInSeason(hiddenSpoilers, year, {
      coveredRounds: coveredRounds.size > 0 ? coveredRounds : undefined,
      maxCoveredRound: parseRoundNumber(standing.data?.round),
    });
  }, [hiddenSpoilers, year, selectedRound, all.series, standing.data?.round]);

  const driverOptions = useMemo(
    () =>
      drivers.map((driver) => ({
        value: driver.id,
        label: `${driver.name} (${driver.code})`,
        group: driver.team,
      })),
    [drivers],
  );
  const constructorOptions = useMemo(
    () =>
      constructors.map((team) => ({
        value: team.id,
        label: team.name,
      })),
    [constructors],
  );

  const driverA = drivers.find((driver) => driver.id === a);
  const driverB = drivers.find((driver) => driver.id === b);
  const constructorA = constructors.find((team) => team.id === teamAId);
  const constructorB = constructors.find((team) => team.id === teamBId);

  const colorA =
    entityMode === 'drivers'
      ? teamAccentColor(driverA?.teamId, 'var(--color-chart-7)')
      : teamAccentColor(constructorA?.id, 'var(--color-chart-7)');
  const colorB =
    entityMode === 'drivers'
      ? teamAccentColor(driverB?.teamId, 'var(--color-chart-1)')
      : teamAccentColor(constructorB?.id, 'var(--color-chart-1)');
  const sameTeam =
    entityMode === 'drivers' && Boolean(driverA?.teamId && driverA.teamId === driverB?.teamId);

  if (busy && !data) return <State kind="loading" title="Собираем уикенды сезона…" />;
  if (error && !data)
    return (
      <State
        kind="error"
        title="Сравнение недоступно"
        action={<RetryButton onClick={reload} details={error} />}
      />
    );
  if (!drivers.length) return <State kind="empty" title="Результаты ещё не опубликованы" />;

  const metrics = [
    { key: 'points', label: 'Всего очков', lowerIsBetter: false },
    { key: 'racePoints', label: 'Очки в гонках', lowerIsBetter: false },
    { key: 'sprintPoints', label: 'Очки в спринтах', lowerIsBetter: false },
    { key: 'wins', label: 'Побед в гонках', lowerIsBetter: false },
    { key: 'podiums', label: 'Подиумов в гонках', lowerIsBetter: false },
    { key: 'starts', label: 'Стартов в гонках', lowerIsBetter: false },
    { key: 'sprintWins', label: 'Побед в спринтах', lowerIsBetter: false },
    { key: 'dnf', label: 'Сходов в гонках', lowerIsBetter: true },
  ] as const;

  const codeA = entityMode === 'drivers' ? driverA?.code || '1' : constructorA?.code || '1';
  const codeB = entityMode === 'drivers' ? driverB?.code || '2' : constructorB?.code || '2';
  const chartNameA =
    entityMode === 'drivers' ? (driverA?.name ?? 'Пилот 1') : (constructorA?.name ?? 'Команда 1');
  const chartNameB =
    entityMode === 'drivers' ? (driverB?.name ?? 'Пилот 2') : (constructorB?.name ?? 'Команда 2');

  return (
    <div
      className="season-comparison"
      style={{ '--side-a-color': colorA, '--side-b-color': colorB } as F1Style}
    >
      <Panel
        className="comparison-picker"
        aria-label={entityMode === 'drivers' ? 'Пилоты сравнения' : 'Команды сравнения'}
      >
        <SegmentedControl
          ariaLabel="Объект сравнения"
          value={entityMode}
          onChange={(id) => setEntityMode(id as CompareEntityMode)}
          items={[
            { id: 'drivers', label: 'Пилоты' },
            { id: 'constructors', label: 'Команды' },
          ]}
        />
        {entityMode === 'drivers' ? (
          <>
            <SearchSelect
              ariaLabel="Первый пилот"
              value={a}
              options={driverOptions}
              clearable={false}
              className="comparison-search-select"
              onChange={(next) => {
                if (!next) return;
                if (next === b) setB(a);
                setA(next);
              }}
            />
            <IconButton
              icon={<ArrowLeftRight size={17} />}
              aria-label="Поменять пилотов местами"
              onClick={() => {
                setA(b);
                setB(a);
              }}
            />
            <SearchSelect
              ariaLabel="Второй пилот"
              value={b}
              options={driverOptions}
              clearable={false}
              className="comparison-search-select"
              onChange={(next) => {
                if (!next) return;
                if (next === a) setA(b);
                setB(next);
              }}
            />
          </>
        ) : (
          <>
            <SearchSelect
              ariaLabel="Первая команда"
              value={teamAId}
              options={constructorOptions}
              clearable={false}
              className="comparison-search-select"
              onChange={(next) => {
                if (!next) return;
                if (next === teamBId) setTeamBId(teamAId);
                setTeamAId(next);
              }}
            />
            <IconButton
              icon={<ArrowLeftRight size={17} />}
              aria-label="Поменять команды местами"
              onClick={() => {
                setTeamAId(teamBId);
                setTeamBId(teamAId);
              }}
            />
            <SearchSelect
              ariaLabel="Вторая команда"
              value={teamBId}
              options={constructorOptions}
              clearable={false}
              className="comparison-search-select"
              onChange={(next) => {
                if (!next) return;
                if (next === teamAId) setTeamAId(teamBId);
                setTeamBId(next);
              }}
            />
          </>
        )}
      </Panel>
      {roundUnavailable && all.series.length > 0 ? (
        <p className="f1-analysis-note" title="Для этого этапа нет данных сессий.">
          Показан весь сезон.
        </p>
      ) : null}
      <F1SeasonSpoilerGate year={year} hiddenRounds={hiddenRounds}>
        {error && (
          <p className="f1-analysis-note" role="alert" title={error}>
            Показана прошлая загрузка. <RetryButton onClick={reload} />
          </p>
        )}
        {data?.issues.length ? (
          <div role="status" className="f1-analysis-issues">
            <Tooltip label={data.issues.join(' ')}>
              <span tabIndex={0}>
                <Badge variant="warning">неполные данные</Badge>
              </span>
            </Tooltip>
            <RetryButton onClick={reload} />
          </div>
        ) : null}
        <div className="versus-grid">
          {entityMode === 'drivers'
            ? [
                { driver: driverA, total: comparison.a },
                { driver: driverB, total: comparison.b },
              ].map(({ driver, total }, index) => {
                const side = index === 0 ? 'a' : 'b';
                const official = standing.data?.standings.find(
                  (row) => row.Driver.driverId === driver?.id,
                )?.points;
                const officialPoints =
                  official !== undefined && Number.isFinite(Number(official))
                    ? Number(official)
                    : null;
                return (
                  <Panel
                    key={side}
                    className={`versus-driver ${side}${side === 'b' && sameTeam ? ' is-teammate' : ''}`}
                  >
                    <DriverPortrait name={driver?.name ?? 'Пилот'} size={64} />
                    <div className="versus-identity">
                      <span className="eyebrow">ПИЛОТ {index + 1}</span>
                      <h2>{driver?.name ?? '—'}</h2>
                      <p>
                        <TeamDot color={teamColor(driver?.teamId ?? '')} />
                        {driver?.team ?? '—'}
                      </p>
                      {selectedRound === 'season' && (
                        <p
                          className="muted small"
                          title="В опубликованном зачёте очки могут отличаться."
                        >
                          Зачёт: {number(officialPoints)}
                          {officialPoints !== null &&
                          total.points !== null &&
                          Math.abs(officialPoints - total.points) > 0.001 ? (
                            <span className="points-difference">
                              {' '}
                              · Δ {number(officialPoints - total.points)}
                            </span>
                          ) : null}
                        </p>
                      )}
                    </div>
                    <div className="versus-points">
                      <strong className={`versus-points-value ${side}`}>
                        {number(total.points)}
                      </strong>
                      <small>гонки + спринты</small>
                    </div>
                  </Panel>
                );
              })
            : [
                { team: constructorA, total: comparison.a },
                { team: constructorB, total: comparison.b },
              ].map(({ team, total }, index) => {
                const side = index === 0 ? 'a' : 'b';
                const official = constructorStanding.data?.standings.find(
                  (row) => row.Constructor.constructorId === team?.id,
                )?.points;
                const officialPoints =
                  official !== undefined && Number.isFinite(Number(official))
                    ? Number(official)
                    : null;
                return (
                  <Panel key={side} className={`versus-driver ${side}`}>
                    <span className={`versus-team-emblem ${side}`} aria-hidden="true">
                      <Shield size={26} />
                    </span>
                    <div className="versus-identity">
                      <span className="eyebrow">КОМАНДА {index + 1}</span>
                      <h2>{team?.name ?? '—'}</h2>
                      <span className="versus-team-drivers">
                        {team?.drivers.slice(0, 3).join(' · ') || '—'}
                      </span>
                      {selectedRound === 'season' && officialPoints !== null && (
                        <p className="muted small">Зачёт: {number(officialPoints)}</p>
                      )}
                    </div>
                    <div className="versus-points">
                      <strong className={`versus-points-value ${side}`}>
                        {number(total.points)}
                      </strong>
                      <small>гонки + спринты</small>
                    </div>
                  </Panel>
                );
              })}
        </div>
        <Panel className="comparison-numbers" aria-label="Уикенды в цифрах">
          <PanelHeader
            title={
              <>
                <Trophy size={16} /> Уикенды в цифрах
              </>
            }
            action={
              <span className="muted small">
                {selectedRound === 'season'
                  ? `Сезон ${year}`
                  : grandPrixTitle(comparison.series[0]?.name ?? '').title}
              </span>
            }
          />
          <div className="f1-duel-grid">
            {metrics.map((metric) => (
              <DuelMetricRow
                key={metric.key}
                label={metric.label}
                valA={comparison.a[metric.key]}
                valB={comparison.b[metric.key]}
                lowerIsBetter={metric.lowerIsBetter}
                sameTeam={sameTeam}
              />
            ))}
            <DuelMetricRow
              label="Выше на финише"
              sublabel={`этапов: ${comparison.headToHead.compared}`}
              valA={comparison.headToHead.a}
              valB={comparison.headToHead.b}
              sameTeam={sameTeam}
            />
            {data?.qualifying === null ? (
              <p className="muted small">Квалификации недоступны.</p>
            ) : (
              <DuelMetricRow
                label="Выше в квалификации"
                sublabel={`этапов: ${comparison.qualifyingHeadToHead.compared}`}
                valA={comparison.qualifyingHeadToHead.a}
                valB={comparison.qualifyingHeadToHead.b}
                sameTeam={sameTeam}
              />
            )}
          </div>
        </Panel>
        <Suspense
          fallback={
            <Panel aria-label="Каждый этап сезона">
              <div className="season-chart" />
            </Panel>
          }
        >
          <ComparisonChart
            series={comparison.series}
            a={chartNameA}
            b={chartNameB}
            colorA={colorA}
            colorB={colorB}
            sameTeam={sameTeam}
          />
        </Suspense>
        <Panel className="comparison-races" aria-label="Каждый этап">
          <PanelHeader title="Каждый этап крупным планом" />
          <div className="ui-table-scroll comparison-races-scroll">
            <table className="ui-table">
              <thead>
                <tr>
                  <th>Этап</th>
                  <th className="ui-table__num">
                    {codeA} · <abbr title="Квалификация">К</abbr>
                  </th>
                  <th className="ui-table__num">
                    <abbr title="Финиш гонки">Г</abbr>
                  </th>
                  <th className="ui-table__num">Гонка / спринт</th>
                  <th className="ui-table__num">Всего</th>
                  <th className="ui-table__num">
                    {codeB} · <abbr title="Квалификация">К</abbr>
                  </th>
                  <th className="ui-table__num">
                    <abbr title="Финиш гонки">Г</abbr>
                  </th>
                  <th className="ui-table__num">Гонка / спринт</th>
                  <th className="ui-table__num">Всего</th>
                </tr>
              </thead>
              <tbody>
                {comparison.series.map((row) => (
                  <tr key={row.round}>
                    <td>
                      {row.round}. {grandPrixTitle(row.name).title}
                    </td>
                    <td className="ui-table__num">{row.aQualifying ?? '—'}</td>
                    <td className="ui-table__num">{row.aPosition ?? '—'}</td>
                    <td className="ui-table__num">
                      {number(row.aRacePoints)} / {number(row.aSprintPoints)}
                    </td>
                    <td className="ui-table__num">{number(row.aPoints)}</td>
                    <td className="ui-table__num">{row.bQualifying ?? '—'}</td>
                    <td className="ui-table__num">{row.bPosition ?? '—'}</td>
                    <td className="ui-table__num">
                      {number(row.bRacePoints)} / {number(row.bSprintPoints)}
                    </td>
                    <td className="ui-table__num">{number(row.bPoints)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </F1SeasonSpoilerGate>
      <SourceBar
        source="Jolpica"
        fetchedAt={data?.fetchedAt ?? null}
        stale={data?.stale ?? false}
        onRefresh={() => {
          reload();
          standing.reload();
          if (entityMode === 'constructors') constructorStanding.reload();
        }}
        refreshing={busy}
      />
    </div>
  );
}

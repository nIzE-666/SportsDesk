import { DriverPortrait } from './DriverPortraits';
import { ArrowLeftRight, Trophy } from 'lucide-react';
import { Suspense, lazy, useEffect, useMemo } from 'react';
import { useViewState } from '../../lib/useViewState';
import { Badge, IconButton, Panel, PanelHeader, StatTile, Tooltip } from '../../kit';
import { useApiResource } from './api';
import { grandPrixTitle } from './calendarModel';
import { parseDriverStandings } from './parsing';
import { useSeason } from './SeasonContext';
import { RetryButton, SourceBar, State, TeamDot } from './shared';
import { teamColor } from './teamColors';
import { useWeekendSeason } from './useWeekendSeason';
import type { WeekendSeason } from './weekendData';
import { buildWeekendComparison } from './weekendData';
import { F1SeasonSpoilerGate, hiddenRoundsInSeason, parseRoundNumber } from './f1Spoilers';
import { useSpoilerSet } from '../spoilers/spoilerStore';

const ComparisonChart = lazy(() =>
  import('./ComparisonChart').then((m) => ({ default: m.ComparisonChart })),
);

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
export function Compare({ round = 'season' }: { round?: 'season' | number }) {
  const { year } = useSeason();
  const { data, busy, error, reload } = useWeekendSeason(year);
  const [a, setA] = useViewState(`f1.${year}.compare.a`, 'max_verstappen');
  const [b, setB] = useViewState(`f1.${year}.compare.b`, '');
  const standing = useApiResource(
    `${year}-comparison-standing`,
    `${year}/driverStandings.json`,
    parseDriverStandings,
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
  }, [drivers, a, b]);
  const all = useMemo(() => buildWeekendComparison(data ?? EMPTY, a, b), [data, a, b]);
  const requestedRound = round === 'season' ? 'season' : String(round);
  const selectedRound =
    requestedRound === 'season' || all.series.some((row) => String(row.round) === requestedRound)
      ? requestedRound
      : 'season';
  const roundUnavailable = requestedRound !== 'season' && selectedRound === 'season';
  const comparison = useMemo(
    () => buildWeekendComparison(data ?? EMPTY, a, b, selectedRound),
    [data, a, b, selectedRound],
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
  const driverA = drivers.find((driver) => driver.id === a),
    driverB = drivers.find((driver) => driver.id === b);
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
    { key: 'racePoints', label: 'Очки в гонках' },
    { key: 'sprintPoints', label: 'Очки в спринтах' },
    { key: 'points', label: 'Всего очков' },
    { key: 'starts', label: 'Стартов в гонках' },
    { key: 'wins', label: 'Побед в гонках' },
    { key: 'podiums', label: 'Подиумов в гонках' },
    { key: 'sprintStarts', label: 'Стартов в спринтах' },
    { key: 'sprintWins', label: 'Побед в спринтах' },
    { key: 'dnf', label: 'Сходов в гонках' },
  ] as const;
  return (
    <div className="season-comparison">
      <Panel className="comparison-picker" aria-label="Пилоты сравнения">
        <select aria-label="Первый пилот" value={a} onChange={(event) => setA(event.target.value)}>
          {drivers.map((driver) => (
            <option key={driver.id} value={driver.id}>
              {driver.name}
            </option>
          ))}
        </select>
        <IconButton
          icon={<ArrowLeftRight size={17} />}
          aria-label="Поменять пилотов местами"
          onClick={() => {
            setA(b);
            setB(a);
          }}
        />
        <select aria-label="Второй пилот" value={b} onChange={(event) => setB(event.target.value)}>
          {drivers.map((driver) => (
            <option key={driver.id} value={driver.id}>
              {driver.name}
            </option>
          ))}
        </select>
      </Panel>
      {roundUnavailable && all.series.length > 0 ? (
        <p className="f1-analysis-note" title="Для этого этапа нет данных сессий.">
          Показан весь сезон.
        </p>
      ) : null}
      <F1SeasonSpoilerGate year={year} hiddenRounds={hiddenRounds}>
        {error && (
          <p className="f1-analysis-note" role="alert" title={error}>
            Показана предыдущая загрузка. <RetryButton onClick={reload} />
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
          {[
            { driver: driverA, total: comparison.a },
            { driver: driverB, total: comparison.b },
          ].map(({ driver, total }, index) => {
            const side = index === 0 ? 'a' : 'b';
            const official = standing.data?.standings.find(
              (row) => row.Driver.driverId === driver?.id,
            )?.points;
            const officialPoints =
              official !== undefined && Number.isFinite(Number(official)) ? Number(official) : null;
            return (
              <Panel key={side} className={`versus-driver ${side}`}>
                <DriverPortrait name={driver?.name ?? 'Пилот'} size={76} />
                <div>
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
                          · разница {number(officialPoints - total.points)}
                        </span>
                      ) : null}
                    </p>
                  )}
                </div>
                <div className="versus-points">
                  <strong className={`versus-points-value ${side}`}>{number(total.points)}</strong>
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
          <div className="f1-comparison-metrics">
            {metrics.map((metric) => (
              <StatTile
                key={metric.key}
                label={metric.label}
                value={
                  <span className="f1-comparison-pair">
                    <span>{number(comparison.a[metric.key])}</span>
                    <span className="f1-comparison-sep">:</span>
                    <span>{number(comparison.b[metric.key])}</span>
                  </span>
                }
                note={`${driverA?.code || '1'} : ${driverB?.code || '2'}`}
              />
            ))}
          </div>
          <div className="h2h-line">
            <span>{comparison.headToHead.a}</span>
            <div className="f1-h2h-text">
              <span>Выше на финише</span>
              <small>Оба финишировали: {comparison.headToHead.compared}</small>
            </div>
            <span>{comparison.headToHead.b}</span>
          </div>
          {data?.qualifying === null ? (
            <p className="muted small">Сравнение квалификаций недоступно.</p>
          ) : (
            <div className="h2h-line">
              <span>{comparison.qualifyingHeadToHead.a}</span>
              <div className="f1-h2h-text">
                <span>Выше в квалификации</span>
                <small title="Штрафы на стартовой решётке сюда не входят.">
                  Парных результатов: {comparison.qualifyingHeadToHead.compared}
                </small>
              </div>
              <span>{comparison.qualifyingHeadToHead.b}</span>
            </div>
          )}
          <p className="muted small" title="В опубликованном зачёте очки могут отличаться.">
            Гонки и спринты.
          </p>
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
            a={driverA?.name ?? 'Пилот 1'}
            b={driverB?.name ?? 'Пилот 2'}
          />
        </Suspense>
        <Panel className="comparison-races" aria-label="Каждый этап">
          <PanelHeader title="Каждый этап крупным планом" />
          <div className="ui-table-scroll">
            <table className="ui-table">
              <thead>
                <tr>
                  <th>Этап</th>
                  <th className="ui-table__num">
                    {driverA?.code || '—'} · <abbr title="Квалификация">К</abbr>
                  </th>
                  <th className="ui-table__num">
                    <abbr title="Финиш гонки">Г</abbr>
                  </th>
                  <th className="ui-table__num">Гонка / спринт</th>
                  <th className="ui-table__num">Всего</th>
                  <th className="ui-table__num">
                    {driverB?.code || '—'} · <abbr title="Квалификация">К</abbr>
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
        }}
        refreshing={busy}
      />
    </div>
  );
}

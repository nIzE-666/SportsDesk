import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { api } from '../../lib/bridge';
import { retainResource } from '../../lib/resourceHealth';
import { LoadingBlock } from '../../components/StateViews';
import { SourceLine } from '../../components/SourceLine';
import { Button, Panel, SegmentedControl } from '../../kit';
import { pluralRu } from '../../lib/plural';
import { useViewState } from '../../lib/useViewState';
import {
  buildXg,
  parsePressure,
  parseShots,
  periodLabel,
  selectShots,
  shotClock,
  shotMinute,
  shotOutcome,
  SHOT_PERIODS,
  type AnalysisShot,
  type PressureData,
  type ShotData,
  type ShotPeriod,
  type XgSeries,
} from './matchAnalysisModel';
import type { MatchDetail } from './types';
import './matchAnalysis.css';

interface Resource<T> {
  data: T | null;
  loading: boolean;
  error?: string;
  stale?: boolean;
  fetchedAt?: string | null;
}
const empty = <T,>(): Resource<T> => ({ data: null, loading: true });
/** «1 точка», «2 точки», «5 точек». */
const pointsWord = (count: number) => {
  const tail = count % 100;
  if (tail >= 11 && tail <= 14) return 'точек';
  return count % 10 === 1 ? 'точка' : count % 10 >= 2 && count % 10 <= 4 ? 'точки' : 'точек';
};
const decimal = (value: number | null) =>
  value === null
    ? '—'
    : value.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function useAnalysis(matchId: string, liveTick: number, refreshToken: number) {
  const [shots, setShots] = useState<Resource<ShotData>>(empty);
  const [pressure, setPressure] = useState<Resource<PressureData>>(empty);
  const [retry, setRetry] = useState(0);
  const lastRetry = useRef(0);
  const lastTick = useRef(liveTick);
  const lastRefreshToken = useRef(refreshToken);
  useEffect(() => {
    const release = ['shots', 'momentum'].map((suffix) =>
      retainResource('pitch', `matches/${matchId}/${suffix}`),
    );
    return () => release.forEach((stop) => stop());
  }, [matchId]);
  useEffect(() => {
    let active = true;
    const manualRefresh = retry !== lastRetry.current || refreshToken !== lastRefreshToken.current;
    const automatic = liveTick !== lastTick.current && !manualRefresh;
    queueMicrotask(() => {
      if (!active) return;
      lastRetry.current = retry;
      lastTick.current = liveTick;
      lastRefreshToken.current = refreshToken;
    });
    async function load<T>(
      suffix: string,
      parse: (v: unknown, id: string) => T,
      set: Dispatch<SetStateAction<Resource<T>>>,
    ) {
      set((prev) => ({ ...prev, loading: true }));
      try {
        const reply = manualRefresh
          ? await api('pitch', `matches/${matchId}/${suffix}`, { automatic, force: true })
          : await api('pitch', `matches/${matchId}/${suffix}`, { automatic });
        const data = parse(reply.payload, matchId);
        if (active)
          set({
            data,
            loading: false,
            stale: reply.stale,
            fetchedAt: reply.fetchedAt ?? null,
            error: reply.failure?.message,
          });
      } catch (e) {
        if (active)
          set((prev) => ({
            ...prev,
            loading: false,
            error: e instanceof Error ? e.message : 'Данные временно недоступны.',
          }));
      }
    }
    void Promise.allSettled([
      load('shots', parseShots, setShots),
      load('momentum', parsePressure, setPressure),
    ]);
    return () => {
      active = false;
    };
  }, [matchId, liveTick, retry, refreshToken]);
  return { shots, pressure, reload: () => setRetry((n) => n + 1) };
}

function ResourceNotice({ resource }: { resource: Resource<unknown> }) {
  return (
    <>
      {resource.loading && resource.data !== null && (
        <p className="muted small" role="status">
          Обновляем данные…
        </p>
      )}
      {resource.error && (
        <p className="analysis-notice" role="status">
          {resource.data !== null ? 'Показаны прежние данные. ' : ''}
          {resource.error}
        </p>
      )}
    </>
  );
}

export function MatchAnalysis({
  detail,
  liveTick = 0,
  refreshToken = 0,
  onSourceStatus,
}: {
  detail: MatchDetail;
  liveTick?: number;
  refreshToken?: number;
  onSourceStatus?: (status: { fetchedAt: string | null; stale: boolean }) => void;
}) {
  const { shots, pressure, reload } = useAnalysis(detail.id, liveTick, refreshToken);
  const validTimestamps = [shots.fetchedAt, pressure.fetchedAt]
    .filter((value): value is string => !!value && Number.isFinite(Date.parse(value)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const oldest = validTimestamps[0] ?? null;
  const stale = !!shots.stale || !!pressure.stale || !!shots.error || !!pressure.error;
  useEffect(() => {
    onSourceStatus?.({ fetchedAt: oldest, stale });
  }, [onSourceStatus, oldest, stale]);
  const [team, setTeam] = useViewState(
    `analysis.${detail.id}.team`,
    'All',
    (v) => v === 'All' || v === detail.home_team.id || v === detail.away_team.id,
  );
  const [period, setPeriod] = useViewState<ShotPeriod | 'All'>(
    `analysis.${detail.id}.period`,
    'All',
    (v) =>
      v === 'All' || v === 'Unknown' || SHOT_PERIODS.includes(v as (typeof SHOT_PERIODS)[number]),
  );
  const [selected, setSelected] = useState<string | null>(null);
  const knownShots = useMemo(
    () =>
      (shots.data?.shots ?? []).filter(
        (s) => s.teamId === detail.home_team.id || s.teamId === detail.away_team.id,
      ),
    [shots.data, detail],
  );
  const filtered = useMemo(() => selectShots(knownShots, team, period), [knownShots, team, period]);
  const availablePeriods = useMemo(
    () =>
      [...SHOT_PERIODS, 'Unknown' as const].filter((p) => knownShots.some((s) => s.period === p)),
    [knownShots],
  );
  const activePeriod = period === 'All' || availablePeriods.includes(period) ? period : 'All';
  const visible = useMemo(
    () => (activePeriod === period ? filtered : selectShots(knownShots, team, activePeriod)),
    [activePeriod, period, filtered, knownShots, team],
  );
  const homeShots = useMemo(
    () => visible.filter((s) => s.teamId === detail.home_team.id),
    [visible, detail.home_team.id],
  );
  const awayShots = useMemo(
    () => visible.filter((s) => s.teamId === detail.away_team.id),
    [visible, detail.away_team.id],
  );
  const homeXg = useMemo(() => buildXg(homeShots), [homeShots]);
  const awayXg = useMemo(() => buildXg(awayShots), [awayShots]);
  const goalShots = useMemo(
    () => knownShots.filter((s) => s.outcome.toLowerCase() === 'goal' && s.minute !== null),
    [knownShots],
  );
  const omitted = (shots.data?.rejected ?? 0) + (shots.data?.shots.length ?? 0) - knownShots.length;
  const missingCoordinates = visible.filter((s) => s.x === null).length;
  const clock = useMemo(() => shotClock(knownShots), [knownShots]);
  return (
    <div className="match-analysis" aria-label="Разбор матча">
      <header className="analysis-heading">
        <div>
          <h2>Разбор матча</h2>
          <p className="muted small">Качество моментов и ход игры</p>
        </div>
        {!onSourceStatus && (
          <Button onClick={reload} disabled={shots.loading || pressure.loading}>
            Обновить разбор
          </Button>
        )}
      </header>
      <Panel className="analysis-pressure">
        <h3 title="Индекс давления по ходу матча, а не вероятность гола">Давление по ходу матча</h3>
        <p className="muted small">
          Выше нуля — давление {detail.home_team.name}, ниже — {detail.away_team.name}.
        </p>
        <ResourceNotice resource={pressure} />
        {pressure.loading && !pressure.data ? (
          <LoadingBlock label="Загружаем давление…" rows={2} />
        ) : pressure.data?.points.length ? (
          <PressureChart data={pressure.data} detail={detail} goals={goalShots} />
        ) : pressure.data ? (
          <p className="muted">Данных о давлении для этого матча нет.</p>
        ) : null}
        {!!pressure.data?.rejected && (
          <p className="analysis-notice">
            Пропущено некорректных точек давления: {pressure.data.rejected}.
          </p>
        )}
      </Panel>
      <Panel className="analysis-shots">
        <h3>Удары и ожидаемые голы</h3>
        <ResourceNotice resource={shots} />
        {shots.loading && !shots.data ? (
          <LoadingBlock label="Загружаем удары…" rows={3} />
        ) : !shots.data ? (
          <p className="muted">Данные об ударах недоступны.</p>
        ) : !knownShots.length ? (
          <p className="muted">Данных об ударах для этого матча нет.</p>
        ) : (
          <>
            <div className="analysis-filters">
              <div className="analysis-filter-group">
                <span className="analysis-filter-label">Команда</span>
                <SegmentedControl
                  ariaLabel="Команда"
                  value={team}
                  onChange={setTeam}
                  items={[
                    { id: 'All', label: 'Обе команды' },
                    { id: detail.home_team.id, label: detail.home_team.name },
                    { id: detail.away_team.id, label: detail.away_team.name },
                  ]}
                />
              </div>
              <div className="analysis-filter-group">
                <span className="analysis-filter-label">Период</span>
                <SegmentedControl
                  ariaLabel="Период"
                  value={activePeriod}
                  onChange={(id) => setPeriod(id as ShotPeriod | 'All')}
                  items={[
                    { id: 'All', label: 'Весь матч' },
                    ...availablePeriods.map((p) => ({ id: p, label: periodLabel(p) })),
                  ]}
                />
              </div>
            </div>
            <div className="analysis-totals">
              {[
                { side: 'home', ref: detail.home_team, list: homeShots, xg: homeXg },
                { side: 'away', ref: detail.away_team, list: awayShots, xg: awayXg },
              ]
                .filter(({ ref }) => team === 'All' || team === ref.id)
                .map(({ side, ref, list, xg }) => (
                  <div key={side} className={`analysis-total ${side}`}>
                    <strong>{ref.name}</strong>
                    <span>
                      Удары: {list.length} · xG по ударам {decimal(xg.total)}
                    </span>
                    <small className="muted">
                      {xg.known} из {xg.count} {pluralRu(xg.count, ['удара', 'ударов', 'ударов'])} с
                      xG
                      {xg.incomplete ? ' · неполные данные' : ''}
                    </small>
                  </div>
                ))}
            </div>
            {(homeXg.incomplete || awayXg.incomplete) && (
              <p className="analysis-notice">
                Неполная кривая xG: суммируются только известные значения.
              </p>
            )}
            <div className="analysis-visuals">
              <div>
                <h4>Карта ударов</h4>
                <ShotMap
                  shots={visible}
                  homeId={detail.home_team.id}
                  homeName={detail.home_team.name}
                  awayName={detail.away_team.name}
                  selected={selected}
                  onSelect={setSelected}
                />
                <p className="muted small">
                  {detail.home_team.name} атакует вправо (→), {detail.away_team.name} — влево (←);
                  круг — xG, квадрат — xG неизвестен, кольцо — гол.
                </p>
                {missingCoordinates > 0 && (
                  <p className="analysis-notice">
                    Без координат: {missingCoordinates} (есть в списке).
                  </p>
                )}
              </div>
              <div>
                <h4>Накопленный xG · {periodLabel(activePeriod)}</h4>
                {homeXg.points.length || awayXg.points.length ? (
                  <XgChart home={homeXg} away={awayXg} clock={clock} detail={detail} />
                ) : (
                  <p className="muted">Для кривой нужны xG, минута и период удара.</p>
                )}
                <p
                  className="muted small"
                  title="Сумма может отличаться от командной статистики из-за округления отдельных ударов."
                >
                  Сумма xG выбранных ударов; автоголы и серия пенальти не входят.
                </p>
              </div>
            </div>
            <div className="ui-table-scroll analysis-table-scroll">
              <table className="ui-table">
                <caption>
                  Список ударов · {periodLabel(activePeriod)} · {visible.length}
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className="ui-table__num">
                      Минута
                    </th>
                    <th scope="col">Команда и игрок</th>
                    <th scope="col">Исход</th>
                    <th scope="col" className="ui-table__num">
                      xG
                    </th>
                    <th scope="col">Карта</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((s) => (
                    <tr key={s.id} className={selected === s.id ? 'selected' : ''}>
                      <td className="ui-table__num">
                        {shotMinute(s)}
                        <small>{periodLabel(s.period)}</small>
                      </td>
                      <td>
                        <span
                          className={`analysis-team ${s.teamId === detail.home_team.id ? 'home' : 'away'}`}
                        >
                          {s.teamId === detail.home_team.id
                            ? detail.home_team.name
                            : detail.away_team.name}
                        </span>
                        <br />
                        {s.player}
                      </td>
                      <td>{shotOutcome(s)}</td>
                      <td className="ui-table__num">{decimal(s.xg)}</td>
                      <td>
                        {s.x !== null ? (
                          <Button
                            variant="quiet"
                            small
                            aria-pressed={selected === s.id}
                            aria-label={`Показать удар: ${s.player}, ${shotMinute(s)}`}
                            onClick={() => setSelected(selected === s.id ? null : s.id)}
                          >
                            Показать
                          </Button>
                        ) : (
                          <span className="muted">Нет координат</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!visible.length && <p className="muted">Нет ударов для этого выбора.</p>}
          </>
        )}
        {omitted > 0 && (
          <p className="analysis-notice">Неполные данные: пропущено записей — {omitted}.</p>
        )}
      </Panel>
      {!onSourceStatus && (
        <SourceLine sources={['pitch']} fetchedAt={oldest} oldest stale={stale} />
      )}
    </div>
  );
}

function ShotMap({
  shots,
  homeId,
  homeName,
  awayName,
  selected,
  onSelect,
}: {
  shots: AnalysisShot[];
  homeId: string;
  homeName: string;
  awayName: string;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  return (
    <svg
      className="analysis-pitch"
      viewBox="-4 -3 113 74"
      role="img"
      aria-label={`Карта ударов: ${homeName} атакует вправо, ${awayName} — влево; подробности в списке ударов`}
    >
      <g className="analysis-pitch-lines" fill="none">
        <rect width="105" height="68" />
        <path d="M52.5 0V68M0 13.84H16.5V54.16H0M105 13.84H88.5V54.16H105M0 24.84H5.5V43.16H0M105 24.84H99.5V43.16H105" />
        <circle cx="52.5" cy="34" r="9.15" />
        <path d="M0 30.34h-2v7.32h2M105 30.34h2v7.32h-2" />
      </g>
      {shots
        .filter((s) => s.x !== null && s.y !== null)
        .map((s) => {
          const isHome = s.teamId === homeId;
          const plotX = isHome ? s.x! : 105 - s.x!;
          const plotY = isHome ? s.y! : 68 - s.y!;
          const radius = s.xg === null ? 1.4 : 1.2 + Math.sqrt(s.xg) * 2.8;
          const isSelected = selected === s.id;
          const toggle = () => onSelect(isSelected ? null : s.id);
          return (
            <g
              key={s.id}
              className={`analysis-shot ${isHome ? 'home' : 'away'} ${isSelected ? 'selected' : ''}`}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={`Удар на карте: ${s.player}, ${shotMinute(s)}`}
              onClick={toggle}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggle();
                }
              }}
            >
              <title>{`${shotMinute(s)} · ${s.player} · ${shotOutcome(s)} · xG ${decimal(s.xg)}`}</title>
              {s.xg === null ? (
                <rect
                  x={plotX - radius}
                  y={plotY - radius}
                  width={radius * 2}
                  height={radius * 2}
                />
              ) : (
                <circle cx={plotX} cy={plotY} r={radius} />
              )}
              {s.outcome.toLowerCase() === 'goal' && (
                <circle className="analysis-goal-ring" cx={plotX} cy={plotY} r={radius + 1.2} />
              )}
              {isSelected && (
                <circle className="analysis-selection-ring" cx={plotX} cy={plotY} r={radius + 3} />
              )}
            </g>
          );
        })}
    </svg>
  );
}
function XgChart({
  home,
  away,
  clock,
  detail,
}: {
  home: XgSeries;
  away: XgSeries;
  clock: ReturnType<typeof shotClock>;
  detail: MatchDetail;
}) {
  const max = Math.max(1, home.total ?? 0, away.total ?? 0);
  const x = (time: number) => 40 + (time / clock.end) * 520;
  const y = (v: number) => 168 - (v / max) * 136;
  const path = (series: XgSeries) => {
    let p = `M${x(0)},${y(0)}`;
    for (const point of series.points) p += `H${x(clock.time(point.shot)!)}V${y(point.total)}`;
    // Do not extend the line through an unobserved interval to the final whistle.
    return p;
  };
  return (
    <svg
      className="analysis-chart"
      viewBox="0 0 600 205"
      role="img"
      aria-label={`Накопленный xG: ${detail.home_team.name} ${decimal(home.total)}, ${detail.away_team.name} ${decimal(away.total)}. Значения каждого удара приведены в списке.`}
    >
      {[0, max / 2, max].map((v) => (
        <g key={v}>
          <path className="analysis-grid" d={`M40 ${y(v)}H560`} />
          <text x="32" y={y(v) + 4} textAnchor="end">
            {formatAxisScale(v)}
          </text>
        </g>
      ))}
      {clock.ticks.map((t) => (
        <text key={t.value} x={x(t.value)} y="192" textAnchor="middle">
          {t.label}
        </text>
      ))}
      {[
        { series: home, side: 'home' },
        { series: away, side: 'away' },
      ].map(
        ({ series, side }) =>
          series.points.length > 0 && (
            <path
              key={side}
              className={`analysis-xg ${side}`}
              strokeDasharray={series.incomplete ? '5 4' : undefined}
              d={path(series)}
            />
          ),
      )}
    </svg>
  );
}
function formatAxisScale(value: number): string {
  return Number.isInteger(value) ? String(value) : decimal(value);
}

function formatPressureMinute(minute: number): string {
  const rounded = Math.round(minute);
  if (rounded > 90 && rounded < 105) return `90+${rounded - 90}′`;
  return `${rounded}′`;
}

function PressureChart({
  data,
  detail,
  goals = [],
}: {
  data: PressureData;
  detail: MatchDetail;
  goals?: AnalysisShot[];
}) {
  const [tableOpen, setTableOpen] = useState(false);
  const goalMarkers = useMemo(
    () =>
      goals
        .filter((g) => typeof g.minute === 'number' && Number.isFinite(g.minute))
        .map((g) => ({
          id: g.id,
          minute: g.minute! + (g.added && g.added > 0 ? Math.min(0.9, g.added * 0.1) : 0),
          label: shotMinute(g),
          player: g.player,
          isHome: g.teamId === detail.home_team.id,
        })),
    [goals, detail.home_team.id],
  );
  const end = Math.max(
    90,
    ...data.points.map((p) => p.minute),
    ...goalMarkers.map((g) => Math.ceil(g.minute)),
  );
  const endRounded = Math.round(end);
  const ticks =
    endRounded >= 100
      ? [0, 45, 90, endRounded]
      : endRounded > 90
        ? [0, 45, endRounded]
        : [0, 45, 90];
  // Use the published scale unchanged; no invented normalisation or interpolated gaps.
  const scale = Math.max(1, ...data.points.map((p) => Math.abs(p.value)));
  const left = 56;
  const plotWidth = 872;
  const midY = 76;
  const maxH = 58;
  const topY = midY - maxH;
  const bottomY = midY + maxH;
  const xAt = (minute: number) => left + (minute / end) * plotWidth;
  return (
    <>
      <svg
        className="analysis-chart analysis-pressure-chart"
        viewBox="0 0 960 180"
        role="img"
        aria-label={`Давление: ${detail.home_team.name} выше нуля, ${detail.away_team.name} ниже нуля; численные значения в раскрываемой таблице`}
      >
        <path className="analysis-grid" d={`M${left} ${topY}H${left + plotWidth}`} />
        <path className="analysis-grid" d={`M${left} ${midY}H${left + plotWidth}`} />
        <path className="analysis-grid" d={`M${left} ${bottomY}H${left + plotWidth}`} />
        <text x={left - 8} y={topY} dominantBaseline="central" textAnchor="end">
          {formatAxisScale(scale)}
        </text>
        <text x={left - 8} y={midY} dominantBaseline="central" textAnchor="end">
          0
        </text>
        <text x={left - 8} y={bottomY} dominantBaseline="central" textAnchor="end">
          {formatAxisScale(-scale)}
        </text>
        {data.points.map((p) => (
          <line
            key={p.minute}
            className={`analysis-pressure-bar ${p.value >= 0 ? 'home' : 'away'}`}
            strokeLinecap="round"
            x1={xAt(p.minute)}
            x2={xAt(p.minute)}
            y1={midY}
            y2={midY - (p.value / scale) * maxH}
          >
            <title>{`${formatPressureMinute(p.minute)} · ${p.value}`}</title>
          </line>
        ))}
        {goalMarkers.map((goal) => {
          const gx = xAt(Math.min(goal.minute, end));
          const gy = goal.isHome ? topY - 4 : bottomY + 4;
          return (
            <g key={goal.id} className="analysis-pressure-goal">
              <line className="analysis-pressure-goal-line" x1={gx} x2={gx} y1={midY} y2={gy} />
              <circle
                className={`analysis-pressure-goal-dot ${goal.isHome ? 'home' : 'away'}`}
                cx={gx}
                cy={gy}
                r={4.5}
              />
              <title>{`Гол · ${goal.label} · ${goal.player}`}</title>
            </g>
          );
        })}
        {ticks.map((v, idx) => (
          <text
            key={v}
            x={xAt(Math.min(v, end))}
            y="164"
            textAnchor={idx === ticks.length - 1 ? 'end' : 'middle'}
          >
            {formatPressureMinute(v)}
          </text>
        ))}
      </svg>
      <details
        onToggle={(e) => {
          setTableOpen(e.currentTarget.open);
        }}
      >
        <summary>
          Давление в числах · {data.points.length} {pointsWord(data.points.length)}
        </summary>
        {tableOpen && (
          <div className="ui-table-scroll analysis-table-scroll">
            <table className="ui-table">
              <caption>Исходные значения давления</caption>
              <thead>
                <tr>
                  <th scope="col" className="ui-table__num">
                    Минута
                  </th>
                  <th scope="col" className="ui-table__num">
                    Индекс давления
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.points.map((p) => (
                  <tr key={p.minute}>
                    <td className="ui-table__num">{p.minute}′</td>
                    <td className="ui-table__num">{p.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </>
  );
}

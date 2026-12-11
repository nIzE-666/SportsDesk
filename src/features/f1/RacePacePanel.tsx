import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Gauge, RefreshCw } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PersonAvatar } from '../../components/PersonAvatar';
import { useViewState } from '../../lib/useViewState';
import { useNow } from '../../lib/useNow';
import { countRu, LAP_PAIRS, LAPS, pluralRu } from '../../lib/plural';
import { Badge, Button, Panel, PanelHeader, Switch } from '../../kit';
import { circuitPlaceLabel, sessionNameLabel } from './analysisLabels';
import { RetryButton, SourceBar, tyreClass, type F1Style } from './shared';
import { resolveOpenF1TeamColor } from './teamColors';
import { useSourceSummaryAvailable } from './SourceSummary';
import {
  buildRacePaceComparison,
  isRacePaceSessionAvailable,
  loadRacePace,
  type RacePaceComparison,
  type RacePaceData,
} from './racePace';
import type { OpenF1Driver, OpenF1Session } from './types';
import './racePace.css';

const driverName = (d: OpenF1Driver | undefined) =>
  d?.full_name || [d?.first_name, d?.last_name].filter(Boolean).join(' ') || 'Пилот';
const duration = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n) || n < 0) return '—';
  const totalMs = Math.round(n * 1000);
  const mins = Math.floor(totalMs / 60_000);
  const secs = ((totalMs % 60_000) / 1000).toFixed(3).padStart(6, '0');
  return `${mins}:${secs}`;
};
const PIT_LAPS_GENITIVE = ['пит-круга', 'пит-кругов', 'пит-кругов'] as const;
const seconds = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return '—';
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `${sign}${Math.abs(n).toLocaleString('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} с`;
};
const pitDuration = (n: number) =>
  `${n.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} с`;
const compoundName = (compound: string | null | undefined) => {
  const value = (compound ?? '').toLowerCase();
  if (value === 'soft') return 'Мягкие';
  if (value === 'medium') return 'Средние';
  if (value === 'hard') return 'Жёсткие';
  if (value === 'intermediate') return 'Промежуточные';
  if (value === 'wet') return 'Дождевые';
  return 'Состав неизвестен';
};
function segments(comparison: RacePaceComparison, side: 'a' | 'b') {
  const out: { start: number; end: number; compound: string; stint: number | null }[] = [];
  for (const row of comparison.rows) {
    const point = row[side];
    if (!point.compound) continue;
    const previous = out.at(-1);
    if (
      previous &&
      previous.compound === point.compound &&
      previous.stint === point.stintNumber &&
      previous.end === row.lapNumber - 1
    )
      previous.end = row.lapNumber;
    else
      out.push({
        start: row.lapNumber,
        end: row.lapNumber,
        compound: point.compound,
        stint: point.stintNumber,
      });
  }
  return out;
}

export function RacePacePanel({
  session,
  drivers,
  initialDriver,
}: {
  session: OpenF1Session;
  drivers: OpenF1Driver[];
  initialDriver?: number | null;
}) {
  const aggregated = useSourceSummaryAvailable();
  const now = useNow();
  const [aId, setAId] = useViewState<number | null>(
    `pace.${session.session_key}.a`,
    null,
    (v) => v === null || typeof v === 'number',
  );
  const [bId, setBId] = useViewState<number | null>(
    `pace.${session.session_key}.b`,
    null,
    (v) => v === null || typeof v === 'number',
  );
  const [excludePits, setExcludePits] = useViewState<boolean>(
    'pace.exclude-pit-laps',
    true,
    (v) => typeof v === 'boolean',
  );
  const a =
    drivers.find((d) => d.driver_number === aId) ??
    drivers.find((d) => d.driver_number === initialDriver) ??
    drivers[0];
  const b =
    drivers.find((d) => d.driver_number === bId && d.driver_number !== a?.driver_number) ??
    drivers.find((d) => d.name_acronym === 'RUS' && d.driver_number !== a?.driver_number) ??
    drivers.find((d) => d.driver_number !== a?.driver_number);
  const identity = `${session.session_key}:${a?.driver_number}:${b?.driver_number}`;
  const [loaded, setLoaded] = useState<{ key: string; value: RacePaceData } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lapTableOpen, setLapTableOpen] = useState(false);
  const revision = useRef(0);
  const available = isRacePaceSessionAvailable(session, now);
  const canCompare = Boolean(
    available && a && b && drivers.length >= 2 && a.driver_number !== b.driver_number,
  );

  const load = useCallback(
    async (refresh = false) => {
      if (!a || !b || a.driver_number === b.driver_number) return;
      const id = ++revision.current;
      setBusy(true);
      setError(null);
      try {
        const value = await loadRacePace(session, a.driver_number, b.driver_number, { refresh });
        if (revision.current === id) setLoaded({ key: identity, value });
      } catch (e) {
        if (revision.current === id)
          setError(e instanceof Error ? e.message : 'Сравнение темпа недоступно.');
      } finally {
        if (revision.current === id) setBusy(false);
      }
    },
    [a, b, identity, session],
  );

  useEffect(() => {
    revision.current++;
    setLoaded(null);
    setError(null);
    setBusy(false);
    setLapTableOpen(false);
    if (canCompare) {
      void load(false);
    }
    return () => {
      revision.current++;
    };
  }, [identity, canCompare, load]);

  const raw = loaded?.key === identity ? loaded.value : null;
  const comparison = useMemo(
    () => (raw ? buildRacePaceComparison(raw, { excludePitLaps: excludePits }) : null),
    [raw, excludePits],
  );
  const nameA = driverName(a),
    nameB = driverName(b);
  const colorA = resolveOpenF1TeamColor(a, 'var(--color-chart-7)');
  const colorB = resolveOpenF1TeamColor(b, 'var(--color-chart-1)');
  const sameTeam = Boolean(
    a?.team_name &&
    b?.team_name &&
    a.team_name.trim().toLowerCase() === b.team_name.trim().toLowerCase(),
  );
  const sessionName = sessionNameLabel(session.session_name) ?? 'Сессия';
  const sessionPlace = circuitPlaceLabel(session.circuit_short_name || session.location);
  const pits =
    comparison?.rows.filter((r) => r.a.pitIn || r.a.pitOut || r.b.pitIn || r.b.pitOut) ?? [];
  return (
    <Panel
      className="race-pace-panel"
      aria-label="Сравнение гоночного темпа"
      style={{ '--side-a-color': colorA, '--side-b-color': colorB } as F1Style}
    >
      <PanelHeader
        title={
          <>
            <Gauge size={19} /> Сравнение темпа по кругам
          </>
        }
        action={
          available ? (
            <Badge>Исторические данные</Badge>
          ) : (
            <Badge variant="warning">Данные ещё недоступны</Badge>
          )
        }
      />
      <div className="f1-meta-row">
        <span className="f1-analysis-current">
          {sessionPlace ? `${sessionName} · ${sessionPlace}` : sessionName}
        </span>
        <span className="f1-muted">Круги, шины и пит-стопы.</span>
      </div>
      <div className="pace-driver-selectors">
        {(
          [
            { driver: a, side: 'a', label: 'Первый пилот' },
            { driver: b, side: 'b', label: 'Второй пилот' },
          ] as const
        ).map(({ driver, side, label }) => (
          <div
            className={`pace-driver-selector ${side}${side === 'b' && sameTeam ? ' is-teammate' : ''}`}
            key={side}
          >
            <PersonAvatar name={driverName(driver)} src={driver?.headshot_url} size={50} />
            <div className="pace-driver-field">
              <span>{label}</span>
              <select
                aria-label={`${label} для темпа`}
                value={driver?.driver_number ?? ''}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (side === 'a') {
                    if (value === b?.driver_number) setBId(a?.driver_number ?? null);
                    setAId(value);
                  } else {
                    if (value === a?.driver_number) setAId(b?.driver_number ?? null);
                    setBId(value);
                  }
                }}
              >
                {drivers.map((d) => (
                  <option value={d.driver_number} key={d.driver_number}>
                    {driverName(d)} · {d.team_name || `№ ${d.driver_number}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))}
      </div>
      <div className="pace-controls">
        <Switch checked={excludePits} onChange={setExcludePits} label="Без кругов пит-лейна" />
        <Button
          variant="primary"
          disabled={busy || !canCompare}
          onClick={() => void load(!!raw || !!error)}
          icon={<ArrowLeftRight size={15} />}
        >
          {busy ? 'Загружаем круги…' : raw ? 'Обновить сравнение' : 'Сравнить темп'}
        </Button>
      </div>
      {!available && (
        <p className="muted small" title="Круги появляются через 30 минут после сессии.">
          Круги появляются через 30 минут.
        </p>
      )}
      {drivers.length < 2 && <p className="muted small">Нужны данные двух пилотов.</p>}
      {busy && (
        <p role="status" className="muted small">
          Загружаем круги…
        </p>
      )}
      {error && (
        <div className="pace-error-row" role="alert">
          <p className="season-error" title={error}>
            Сравнение недоступно.
          </p>
          <RetryButton onClick={() => void load(true)} details={error} busy={busy} />
        </div>
      )}
      {comparison && (
        <>
          {!!comparison.warnings.length && (
            <div className="pace-warnings" role="status">
              {comparison.warnings.map((warning, index) => (
                <Badge key={index} variant="warning">
                  {warning}
                </Badge>
              ))}
            </div>
          )}
          <div className="pace-summary">
            {[
              { value: comparison.a, name: nameA, side: 'a' },
              { value: comparison.b, name: nameB, side: 'b' },
            ].map(({ value, name, side }) => (
              <div
                key={side}
                className={`ui-stat pace-summary__tile pace-summary__tile--${side}${side === 'b' && sameTeam ? ' is-teammate' : ''}`}
              >
                <span className="ui-stat__label">{name}</span>
                <strong className="ui-stat__value">{duration(value.medianSeconds)}</strong>
                <span className="pace-summary__meta">
                  Медиана · {countRu(value.validLapCount, LAPS)}
                  <br />
                  Среднее {duration(value.meanSeconds)} · без {value.excludedPitLapCount}{' '}
                  {pluralRu(value.excludedPitLapCount, PIT_LAPS_GENITIVE)}
                </span>
              </div>
            ))}
            <div className="ui-stat pace-summary__tile pace-summary__tile--delta">
              <span className="ui-stat__label">Разница на общих кругах</span>
              <strong className="ui-stat__value">
                {seconds(comparison.paired.meanDeltaSeconds)}
              </strong>
              <span className="pace-summary__meta">
                Среднее A − B · {comparison.paired.lapCount}{' '}
                {pluralRu(comparison.paired.lapCount, LAP_PAIRS)} кругов
              </span>
            </div>
          </div>
          <div className="pace-chart" role="img" aria-label={`Время кругов: ${nameA} и ${nameB}`}>
            <ResponsiveContainer width="100%" height={320}>
              <LineChart
                data={comparison.rows}
                margin={{ top: 18, right: 18, bottom: 10, left: 6 }}
              >
                <CartesianGrid stroke="var(--color-border)" vertical={false} />
                <XAxis
                  dataKey="lapNumber"
                  tick={{ fill: 'var(--color-text-secondary)', fontSize: 'var(--text-12)' }}
                />
                <YAxis
                  domain={['auto', 'auto']}
                  width={68}
                  tickFormatter={duration}
                  tick={{ fill: 'var(--color-text-secondary)', fontSize: 'var(--text-12)' }}
                />
                <Tooltip
                  labelFormatter={(v) => `Круг ${v}`}
                  formatter={(v, name) => [duration(Number(v)), name]}
                  contentStyle={{
                    background: 'var(--color-surface-1)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    color: 'var(--color-text)',
                  }}
                />
                <Legend />
                {pits.map((r) => (
                  <ReferenceLine
                    key={r.lapNumber}
                    x={r.lapNumber}
                    stroke="var(--color-text-secondary)"
                    strokeDasharray="3 6"
                    strokeOpacity={0.35}
                  />
                ))}
                <Line
                  dataKey="a.paceSeconds"
                  name={nameA}
                  stroke={colorA}
                  strokeWidth={2.5}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
                <Line
                  dataKey="b.paceSeconds"
                  name={nameB}
                  stroke={colorB}
                  strokeWidth={2.5}
                  strokeDasharray={sameTeam ? '6 4' : undefined}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          {!comparison.a.validLapCount && !comparison.b.validLapCount && (
            <p className="muted">Нет кругов с временем.</p>
          )}
          <div className="pace-tyres">
            {(['a', 'b'] as const).map((side) => {
              const sideSegments = segments(comparison, side);
              const lapCount = Math.max(
                comparison.rows.length,
                ...comparison.rows.map((r) => r.lapNumber),
                ...sideSegments.map((s) => s.end),
                1,
              );
              return (
                <div key={side}>
                  <strong>{side === 'a' ? nameA : nameB}</strong>
                  <div
                    className="pace-tyre-track"
                    style={{ '--lap-count': lapCount } as F1Style}
                    aria-label={`Шины: ${side === 'a' ? nameA : nameB}`}
                  >
                    {sideSegments.map((s, i) => (
                      <span
                        key={i}
                        className={`f1-tyre f1-tyre--${tyreClass(s.compound)}`}
                        title={`${compoundName(s.compound)} · круги ${s.start}–${s.end}`}
                        style={
                          {
                            '--stint-grid': `${s.start} / span ${s.end - s.start + 1}`,
                          } as F1Style
                        }
                      >
                        {s.compound.slice(0, 1)}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <span className="muted small">Пунктир — пит-лейн.</span>
          <details
            className="pace-lap-details"
            open={lapTableOpen}
            onToggle={(e) => setLapTableOpen(e.currentTarget.open)}
          >
            <summary>Покруговые данные, шины и пит-стопы</summary>
            {lapTableOpen ? (
              <div className="ui-table-scroll">
                <table className="ui-table">
                  <thead>
                    <tr>
                      <th className="f1-col-lap">Круг</th>
                      <th className="ui-table__num">{nameA}</th>
                      <th>Шины / боксы</th>
                      <th className="ui-table__num">{nameB}</th>
                      <th>Шины / боксы</th>
                      <th className="ui-table__num">A − B</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparison.rows.map((r) => (
                      <tr key={r.lapNumber}>
                        <td className="f1-col-lap">{r.lapNumber}</td>
                        <td className="ui-table__num">{duration(r.a.durationSeconds)}</td>
                        <td>
                          {r.a.compound ? compoundName(r.a.compound) : '—'}
                          {r.a.pitIn ? ' · заезд' : ''}
                          {r.a.pitOut ? ' · выезд' : ''}
                          {r.a.pitLaneSeconds !== null
                            ? ` · пит-лейн ${pitDuration(r.a.pitLaneSeconds)}`
                            : ''}
                        </td>
                        <td className="ui-table__num">{duration(r.b.durationSeconds)}</td>
                        <td>
                          {r.b.compound ? compoundName(r.b.compound) : '—'}
                          {r.b.pitIn ? ' · заезд' : ''}
                          {r.b.pitOut ? ' · выезд' : ''}
                          {r.b.pitLaneSeconds !== null
                            ? ` · пит-лейн ${pitDuration(r.b.pitLaneSeconds)}`
                            : ''}
                        </td>
                        <td className="ui-table__num">{seconds(r.deltaSeconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </details>
          <div className="analysis-footer">
            <span title="Темп не скорректирован на трафик, SC/VSC, топливо и возраст шин.">
              Без поправок на трафик и шины.
            </span>
            {!aggregated && (
              <Button small busy={busy} onClick={() => void load(true)}>
                <RefreshCw size={13} /> Перезагрузить данные
              </Button>
            )}
          </div>
          <SourceBar
            source="OpenF1"
            fetchedAt={raw?.fetchedAt ?? null}
            stale={raw?.stale ?? false}
            onRefresh={() => void load(true)}
            refreshing={busy}
          />
        </>
      )}
    </Panel>
  );
}

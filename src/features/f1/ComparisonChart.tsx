import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Panel, PanelHeader } from '../../kit';
import type { WeekendPoint } from './weekendData';

export function ComparisonChart({
  series,
  a,
  b,
  colorA = 'var(--color-chart-7)',
  colorB = 'var(--color-chart-1)',
  sameTeam = false,
}: {
  series: WeekendPoint[];
  a: string;
  b: string;
  colorA?: string;
  colorB?: string;
  sameTeam?: boolean;
}) {
  return (
    <Panel aria-label="Каждый этап сезона">
      <PanelHeader
        title="Каждый этап сезона"
        action={
          <span className="muted small" title="Позиции в гонках: меньше — выше">
            Меньше — выше.
          </span>
        }
      />
      <div className="season-chart">
        <ResponsiveContainer width="100%" height={240}>
          <LineChart data={series} margin={{ top: 15, right: 20, bottom: 10, left: -20 }}>
            <CartesianGrid stroke="var(--color-border)" vertical={false} />
            <XAxis
              dataKey="round"
              tick={{ fill: 'var(--color-text-secondary)', fontSize: 'var(--text-12)' }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              reversed
              domain={[1, 'dataMax']}
              allowDecimals={false}
              tick={{ fill: 'var(--color-text-secondary)', fontSize: 'var(--text-12)' }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              labelFormatter={(value) => `Этап ${value}`}
              contentStyle={{
                background: 'var(--color-surface-1)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                color: 'var(--color-text)',
                fontSize: 'var(--text-12)',
              }}
            />
            <Legend wrapperStyle={{ fontSize: 'var(--text-12)', paddingTop: 12 }} />
            <Line
              name={a}
              dataKey="aPosition"
              stroke={colorA}
              strokeWidth={2.5}
              connectNulls={false}
              isAnimationActive={false}
              dot={{ r: 3 }}
            />
            <Line
              name={b}
              dataKey="bPosition"
              stroke={colorB}
              strokeWidth={2.5}
              strokeDasharray={sameTeam ? '6 4' : undefined}
              connectNulls={false}
              isAnimationActive={false}
              dot={{ r: 3 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="muted small">Разрыв линии — нет результата.</p>
    </Panel>
  );
}

import type { CSSProperties } from 'react';
import { EmptyBlock } from '../../components/StateViews';
import TeamBadge from '../../components/TeamBadge';
import { Panel, SegmentedControl } from '../../kit';
import { useViewState } from '../../lib/useViewState';
import { formatTeamStat, statGroupLabel, statLabel, statsPeriodLabel } from './statLabels';
import type { MatchDetail, StatGroup, StatsPayload } from './types';

const LOWER_IS_BETTER_KEYS = new Set([
  'fouls',
  'yellow_cards',
  'yellowcards',
  'red_cards',
  'redcards',
  'offsides',
  'dispossessed',
  'big_chances_missed',
  'errors_leading_to_goal',
  'errors_led_to_shot',
]);

export function parseStatDuelNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '—' || trimmed === '-') return null;
  // Prefer explicit percentage inside "312/380 (82%)" when comparing accuracy/fractions.
  const parenPct = /\((\d+(?:[.,]\d+)?)\s*%\)/.exec(trimmed);
  if (parenPct) {
    const pct = Number(parenPct[1]!.replace(',', '.'));
    return Number.isFinite(pct) ? pct : null;
  }
  const lead = /^([+-]?\d+(?:[.,]\d+)?)/.exec(trimmed);
  if (!lead) return null;
  const parsed = Number(lead[1]!.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function computeDuelShares(
  homeRaw: string,
  awayRaw: string,
  key: string,
): {
  homePct: number;
  awayPct: number;
  leader: 'home' | 'away' | 'tie' | null;
} {
  const homeVal = parseStatDuelNumber(homeRaw);
  const awayVal = parseStatDuelNumber(awayRaw);
  if (homeVal === null || awayVal === null) {
    return { homePct: 50, awayPct: 50, leader: null };
  }
  const h = Math.max(0, homeVal);
  const a = Math.max(0, awayVal);
  const sum = h + a;
  const homePct = sum > 0 ? Math.round((h / sum) * 100) : 50;
  const awayPct = sum > 0 ? 100 - homePct : 50;
  if (homeVal === awayVal) return { homePct, awayPct, leader: 'tie' };
  const inverse = LOWER_IS_BETTER_KEYS.has(key.toLowerCase());
  const homeLeads = inverse ? homeVal < awayVal : homeVal > awayVal;
  return { homePct, awayPct, leader: homeLeads ? 'home' : 'away' };
}

export function MatchStatsTab({
  payload,
  error,
  detail,
}: {
  payload: StatsPayload | null;
  error?: string;
  detail: MatchDetail;
}) {
  const [selectedPeriod, setSelectedPeriod] = useViewState(`match.${detail.id}.period`, 'All');
  if (error) return <EmptyBlock title="Статистика недоступна" message={error} />;
  if (!payload || !Array.isArray(payload.periods) || payload.periods.length === 0) {
    const upcoming = ['not_started', 'scheduled', 'upcoming'].includes(detail.status.toLowerCase());
    return (
      <EmptyBlock
        title={upcoming ? 'Матч ещё не начался' : 'Статистика не загружена'}
        message={
          upcoming
            ? 'Показатели появятся после начала матча; составы — во вкладке «Составы».'
            : 'Статистика матча пока недоступна.'
        }
      />
    );
  }
  const period = payload.periods.find((p) => p.period === selectedPeriod) ?? payload.periods[0];
  const periodOrder = [
    'All',
    'FirstHalf',
    'SecondHalf',
    'FirstExtraHalf',
    'ExtraFirstHalf',
    'SecondExtraHalf',
    'ExtraSecondHalf',
    'ExtraTime',
    'PenaltyShootout',
  ];
  const periodRank = (name: string) => {
    const idx = periodOrder.indexOf(name);
    return idx < 0 ? 99 : idx;
  };
  const periods = payload.periods
    .slice()
    .sort((a, b) => periodRank(a.period) - periodRank(b.period));
  const home = detail.home_team,
    away = detail.away_team;
  const groups = [...(period?.groups ?? [])].sort((a, b) => {
    const priority = (g: StatGroup) => {
      const label = statGroupLabel(g.group_name);
      return [
        'Основные показатели',
        'Ожидаемые голы (xG)',
        'Удары',
        'Передачи',
        'Атака',
        'Оборона',
        'Единоборства',
        'Дисциплина',
      ].indexOf(label);
    };
    const x = priority(a),
      y = priority(b);
    return (x < 0 ? 99 : x) - (y < 0 ? 99 : y);
  });
  return (
    <Panel
      className="match-statistics"
      aria-label={`Сравнение статистики: ${home.name} и ${away.name}`}
    >
      <h2 className="visually-hidden">Статистика матча</h2>
      <div className="stats-context">
        <SegmentedControl
          ariaLabel="Период статистики"
          className="stats-period-nav"
          value={period?.period ?? selectedPeriod}
          onChange={setSelectedPeriod}
          items={periods.map((p) => ({ id: p.period, label: statsPeriodLabel(p.period) }))}
        />
        <div className="stats-column-head stat-grid">
          <div className="stats-team stats-home-team">
            <TeamBadge name={home.name} imageUrl={home.image_url} size={34} side="home" />
            <span>
              <small>СЛЕВА · ХОЗЯЕВА</small>
              <strong>{home.name}</strong>
            </span>
          </div>
          <div className="stats-center-heading">
            <strong>Показатели команд</strong>
            <span>{statsPeriodLabel(period?.period ?? 'All')}</span>
          </div>
          <div className="stats-team stats-away-team">
            <span>
              <small>СПРАВА · ГОСТИ</small>
              <strong>{away.name}</strong>
            </span>
            <TeamBadge name={away.name} imageUrl={away.image_url} size={34} side="away" />
          </div>
        </div>
      </div>
      <div className="stats-groups">
        {groups.map((g) => (
          <StatGroupBlock key={g.group_name} group={g} homeName={home.name} awayName={away.name} />
        ))}
      </div>
    </Panel>
  );
}

function StatGroupBlock({
  group,
  homeName,
  awayName,
}: {
  group: StatGroup;
  homeName: string;
  awayName: string;
}) {
  return (
    <div className="stat-group">
      <h3>{statGroupLabel(group.group_name)}</h3>
      {group.items.map((item) => {
        const label = statLabel(item.key, item.title);
        const { homePct, awayPct, leader } = computeDuelShares(item.home, item.away, item.key);
        return (
          <div
            key={item.key}
            className="match-stat-row"
            aria-label={`${label}: ${homeName} ${item.home || 'нет данных'}, ${awayName} ${item.away || 'нет данных'}`}
          >
            <div className="match-stat-row__top stat-grid">
              <span
                className={`stat-value stat-home${leader === 'home' ? ' is-leading' : ''}`}
                title={homeName}
              >
                {formatTeamStat(item.home, item.format_type, item.key)}
              </span>
              <span className="stat-label">{label}</span>
              <span
                className={`stat-value stat-away${leader === 'away' ? ' is-leading' : ''}`}
                title={awayName}
              >
                {formatTeamStat(item.away, item.format_type, item.key)}
              </span>
            </div>
            {leader !== null && (
              <div className="match-stat-bars" aria-hidden="true">
                <div className="match-stat-track match-stat-track--home">
                  <span
                    className={`match-stat-fill match-stat-fill--home${leader === 'home' ? ' is-leading' : ''}`}
                    style={{ '--stat-bar-pct': `${homePct}%` } as CSSProperties}
                  />
                </div>
                <div className="match-stat-track match-stat-track--away">
                  <span
                    className={`match-stat-fill match-stat-fill--away${leader === 'away' ? ' is-leading' : ''}`}
                    style={{ '--stat-bar-pct': `${awayPct}%` } as CSSProperties}
                  />
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

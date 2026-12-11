import { useEffect, useMemo, type CSSProperties } from 'react';
import {
  CalendarClock,
  Check,
  ChevronRight,
  Clock3,
  Flag,
  Goal,
  Star,
  TriangleAlert,
} from 'lucide-react';
import { useNow } from '../../lib/useNow';
import { pluralRu } from '../../lib/plural';
import { formatHumanDate } from '../../lib/humanDate';
import { getDateTimeFormatter, tryGetDateTimeFormatter } from '../../lib/intlCache';
import { WatchEventButton } from '../../lib/watchIntent';
import { useViewState } from '../../lib/useViewState';
import { EmptyBlock, ErrorBlock, LoadingBlock } from '../../components/StateViews';
import { SourceLine } from '../../components/SourceLine';
import { Badge, Button, SegmentedControl, StatTile, Switch } from '../../kit';
import TeamBadge from '../../components/TeamBadge';
import { SpoilerToggle } from '../spoilers/SpoilerToggle';
import { f1SpoilerId } from '../spoilers/spoilerStore';
import { FavoritesProvider, useFavorites } from '../football/FavoritesProvider';
import { useUserTimezone } from '../football/storage';
import { isCompetitionVisible, useModules } from '../../lib/modules';
import { archivedPlannedFixtures } from '../home/weekArchive';
import { usePlannerPriorities } from '../today/todayData';
import { useFootballData } from '../football/useFootballData';
import { useApiResource } from '../f1/api';
import { parseSchedule } from '../f1/parsing';
import { racePresentation } from '../f1/calendarModel';
import type { JolpicaRace } from '../f1/types';
import {
  buildViewingEvents,
  calendarDaysBetween,
  filterViewingEventsByDay,
  findViewingConflicts,
  footballPlannerId,
  groupViewingEventsByDay,
  inDaysLabel,
  periodChoiceUseful,
  planFilterUseful,
  plannerTiles,
  viewingDayKey,
  type PlannerTileId,
  type ViewingEvent,
} from './plannerData';
import './planner.css';

function time(timestamp: number, tz: string) {
  const fmt =
    tryGetDateTimeFormatter('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: tz }) ??
    getDateTimeFormatter('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return fmt.format(timestamp);
}
/** «сегодня», «завтра», «сб, 14 нояб.». */
function dayLabel(date: string, tz: string, now: number) {
  return formatHumanDate(date, tz, now);
}
function overlap(a: ViewingEvent, b: ViewingEvent) {
  return a.id !== b.id && a.start < b.end && b.start < a.end;
}
function title(event: ViewingEvent) {
  return event.kind === 'f1'
    ? `${racePresentation(event.race).title} · ${event.sessionLabel}`
    : event.title;
}
function tileLabel(id: PlannerTileId, value: number) {
  if (id === 'events')
    return pluralRu(value, ['событие в периоде', 'события в периоде', 'событий в периоде']);
  if (id === 'chosen') return 'выбрано смотреть';
  return pluralRu(value, ['группа пересечений', 'группы пересечений', 'групп пересечений']);
}
const eventsCount = (count: number) =>
  `${count} ${pluralRu(count, ['событие', 'события', 'событий'])}`;
interface Props {
  onOpenMatch: (id: string, leagueId?: string) => void;
  onOpenWeekend: (race: JolpicaRace) => void;
}

function PlannerBody({ onOpenMatch, onOpenWeekend }: Props) {
  const now = useNow(),
    tz = useUserTimezone(),
    today = viewingDayKey(now, tz);
  const year = Number(today.slice(0, 4));
  const football = useFootballData();
  const { teamIds, favoriteTeamNames, seedFromCatalogue } = useFavorites();
  useEffect(() => seedFromCatalogue(football.teams), [football.teams, seedFromCatalogue]);
  const schedule = useApiResource(`planner.${year}`, `${year}.json?limit=100`, parseSchedule);
  const needsNextYear = today.slice(5, 7) >= '11';
  const nextSchedule = useApiResource(
    `planner.${year + 1}`,
    needsNextYear ? `${year + 1}.json?limit=100` : null,
    parseSchedule,
  );
  const races = useMemo(
    () => [...(schedule.data?.races ?? []), ...(nextSchedule.data?.races ?? [])],
    [schedule.data, nextSchedule.data],
  );
  const [priorities, togglePriority] = usePlannerPriorities();
  const modules = useModules();
  const picked = useMemo(() => {
    const keys = new Set(priorities);
    return archivedPlannedFixtures(today, (id) => keys.has(footballPlannerId(id)));
  }, [priorities, today]);
  const plan = useMemo(() => {
    const saved = [...picked.values()].filter(
      (match) => match.league?.id && isCompetitionVisible(match.league.id),
    );
    return buildViewingEvents(
      [...saved, ...football.allMatches],
      races,
      teamIds,
      favoriteTeamNames,
      now,
      priorities,
    );
  }, [picked, modules, football.allMatches, races, teamIds, favoriteTeamNames, now, priorities]);
  const [range, setRange] = useViewState<'week' | 'day'>(
    'planner.range',
    'week',
    (v) => v === 'week' || v === 'day',
  );
  const [day, setDay] = useViewState<string>(
    'planner.day',
    today,
    (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v),
  );
  const [onlyPlan, setOnlyPlan] = useViewState<boolean>(
    'planner.only-plan',
    false,
    (v) => typeof v === 'boolean',
  );
  const weekEnd = new Date(`${today}T00:00:00Z`);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const weekEndDay = weekEnd.toISOString().slice(0, 10);
  const periodEvents =
    range === 'day'
      ? filterViewingEventsByDay(plan.events, day, tz)
      : plan.events.filter((e) => viewingDayKey(e.start, tz) < weekEndDay);
  const nextDay =
    range === 'week' && !onlyPlan && !periodEvents.length
      ? groupViewingEventsByDay(
          plan.events.filter((event) => event.start >= now),
          tz,
        )[0]
      : undefined;
  const inRange = nextDay?.events ?? periodEvents;
  const shown = onlyPlan ? inRange.filter((e) => priorities.includes(e.id)) : inRange;
  const groups = groupViewingEventsByDay(shown, tz);
  const conflicts = findViewingConflicts(inRange);
  const selected = inRange.filter((e) => priorities.includes(e.id));
  const selectedConflicts = findViewingConflicts(selected);
  const tiles = plannerTiles(inRange.length, selected.length, conflicts.length, !!nextDay);
  const toggle = (event: ViewingEvent) => togglePriority(event.id);
  const open = (event: ViewingEvent) => {
    if (event.kind === 'f1') onOpenWeekend(event.race);
    else {
      const league = football.leagues.find((l) =>
        football.matchesForLeague(l.id).some((m) => m.id === event.match.id),
      );
      onOpenMatch(event.match.id, league?.id ?? picked.get(event.match.id)?.league?.id);
    }
  };
  const requiredTimes = [football.fetchedAt, schedule.fetchedAt];
  const validTimes = [
    ...requiredTimes,
    ...(needsNextYear && nextSchedule.fetchedAt ? [nextSchedule.fetchedAt] : []),
  ].filter((value): value is string => !!value && Number.isFinite(Date.parse(value)));
  const refreshed =
    requiredTimes.every((value) => value && Number.isFinite(Date.parse(value))) &&
    validTimes.length > 0
      ? validTimes.sort((a, b) => Date.parse(a) - Date.parse(b))[0]
      : (validTimes.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null);
  const noEvents =
    !plan.events.length &&
    !onlyPlan &&
    !football.matchesLoading &&
    !schedule.loading &&
    (!needsNextYear || !nextSchedule.loading) &&
    !football.matchesError &&
    !schedule.error &&
    (!needsNextYear || !nextSchedule.error);
  return (
    <div className="viewing-planner">
      <section className="planner-hero">
        <div>
          <span className="eyebrow">ФУТБОЛ + ФОРМУЛА 1 · {tz}</span>
          <h2 className="screen-title">Мой спортивный вечер</h2>
          <p>Отметьте, что хотите смотреть, — пересечения подсветятся.</p>
        </div>
        <CalendarClock size={32} aria-hidden="true" />
      </section>
      {tiles.length > 0 && (
        <div className="planner-insights">
          {tiles.map((tile) => (
            <StatTile key={tile.id} label={tileLabel(tile.id, tile.value)} value={tile.value} />
          ))}
        </div>
      )}
      <section className="panel planner-toolbar">
        {!noEvents && (periodChoiceUseful(plan.events, tz) || range === 'day') && (
          <div className="planner-period">
            <SegmentedControl
              ariaLabel="Период плана"
              value={range === 'week' ? 'week' : day === today ? 'day' : 'custom'}
              onChange={(value) => {
                if (value === 'day') setDay(today);
                setRange(value as 'week' | 'day');
              }}
              items={[
                { id: 'week', label: 'Ближайшие 7 дней' },
                { id: 'day', label: 'Сегодня' },
              ]}
            />
            {range === 'day' && day !== today && (
              <Badge className="planner-custom-date-chip">{dayLabel(day, tz, now)}</Badge>
            )}
            <label>
              <span>Выбрать день</span>
              <input
                type="date"
                aria-label="День спортивного плана"
                value={day}
                onChange={(e) => {
                  if (e.target.value) {
                    setDay(e.target.value);
                    setRange('day');
                  }
                }}
              />
            </label>
          </div>
        )}
        {!noEvents && (planFilterUseful(inRange, priorities) || onlyPlan) && (
          <Switch
            className="planner-filter"
            label="Только мой план"
            checked={onlyPlan}
            onChange={setOnlyPlan}
          />
        )}
        <Button
          small
          disabled={football.matchesLoading || schedule.loading}
          onClick={() => {
            football.reload();
            schedule.reload();
            if (needsNextYear) nextSchedule.reload();
          }}
        >
          Обновить расписание
        </Button>
      </section>
      {inRange.length > 0 && (
        <p className="planner-estimate">
          <Clock3 size={15} /> Окончание приблизительное: матч и гонка — около двух часов.
        </p>
      )}
      {!!selectedConflicts.length && (
        <div className="planner-conflict-banner" role="status">
          <TriangleAlert size={19} />
          <div>
            <strong>В вашем плане есть пересечения</strong>
            <p>
              Выбранные события накладываются по времени. Можно оставить оба или снять отметку у
              одного.
            </p>
          </div>
        </div>
      )}
      {football.matchesLoading && !football.allMatches.length && (
        <LoadingBlock label="Загружаем футбольное расписание…" rows={2} />
      )}
      {schedule.loading && !schedule.data && (
        <LoadingBlock label="Загружаем сессии Формулы 1…" rows={2} />
      )}
      {football.matchesError && (
        <ErrorBlock
          title="Часть футбольного расписания недоступна"
          message={football.matchesError}
          onRetry={football.reload}
        />
      )}
      {schedule.error && !schedule.data && (
        <ErrorBlock
          title="Расписание Формулы 1 недоступно"
          message={schedule.error}
          onRetry={schedule.reload}
        />
      )}
      {nextSchedule.error && needsNextYear && (
        <p className="muted small">
          Расписание Формулы 1 следующего года пока недоступно; показаны загруженные события.
        </p>
      )}
      {nextDay && (
        <p className="muted small">
          Ближайшие события — {inDaysLabel(calendarDaysBetween(today, nextDay.date))}.
        </p>
      )}
      {!shown.length && !football.matchesLoading && !schedule.loading && (
        <>
          {noEvents && (
            <EmptyBlock
              title="Событий пока нет"
              message="Когда расписание появится, события будут показаны здесь."
            />
          )}
          {!noEvents && onlyPlan && (
            <EmptyBlock title="В плане пока ничего нет">
              <Button small onClick={() => setOnlyPlan(false)}>
                Показать все события
              </Button>
            </EmptyBlock>
          )}
          {!noEvents && !onlyPlan && range === 'day' && (
            <EmptyBlock title="В этот день событий нет">
              <Button small onClick={() => setRange('week')}>
                Показать ближайшие 7 дней
              </Button>
            </EmptyBlock>
          )}
        </>
      )}
      {groups.map((group) => (
        <section className="planner-day" key={group.date}>
          <div className="planner-day-heading">
            <h2>
              {range === 'day' && group.date < day
                ? 'Переходит с предыдущего дня'
                : dayLabel(group.date, tz, now)}
            </h2>
            <span>{eventsCount(group.events.length)}</span>
          </div>
          <div className="planner-events">
            {group.events.map((event) => {
              const overlaps = inRange.filter((other) => overlap(event, other));
              const watching = priorities.includes(event.id);
              return (
                <article
                  className={`panel planner-event ${event.kind} ${watching ? 'chosen' : ''}`}
                  key={event.id}
                >
                  <div className="planner-time">
                    <strong>{time(event.start, tz)}</strong>
                    <span>до ≈ {time(event.end, tz)}</span>
                    {viewingDayKey(event.start, tz) !== viewingDayKey(event.end, tz) && (
                      <small>окончание на следующий день</small>
                    )}
                  </div>
                  <div className="planner-event-content">
                    <div className="planner-event-badges">
                      <Badge>
                        {event.kind === 'football' ? <Goal size={12} /> : <Flag size={12} />}{' '}
                        {event.kind === 'football' ? 'Футбол' : 'Формула 1'}
                      </Badge>
                      {event.state === 'underway' && (
                        <Badge>{event.isLive ? 'Матч идёт' : 'Идёт по расписанию'}</Badge>
                      )}
                      {watching && (
                        <Badge variant="win">
                          <Check size={12} /> Мой план
                        </Badge>
                      )}
                    </div>
                    <Button variant="quiet" className="planner-title" onClick={() => open(event)}>
                      {event.kind === 'football' && (
                        <span className="planner-crests" aria-hidden="true">
                          <TeamBadge
                            name={event.match.home_team.name}
                            imageUrl={event.match.home_team.image_url}
                            size={22}
                          />
                          <TeamBadge
                            name={event.match.away_team.name}
                            imageUrl={event.match.away_team.image_url}
                            size={22}
                          />
                        </span>
                      )}
                      {title(event)}
                      <ChevronRight size={15} />
                    </Button>
                    <p>
                      {event.kind === 'f1'
                        ? event.race.Circuit.circuitName
                        : 'Матч отслеживаемого клуба'}
                      {event.liveExtended ? ' · матч продолжается, окончание уточняется' : ''}
                    </p>
                    {!!overlaps.length &&
                      (() => {
                        const eventDuration = Math.max(1, event.end - event.start);
                        const overlapStart = Math.max(
                          event.start,
                          Math.min(...overlaps.map((other) => Math.max(event.start, other.start))),
                        );
                        const overlapEnd = Math.min(
                          event.end,
                          Math.max(...overlaps.map((other) => Math.min(event.end, other.end))),
                        );
                        const startPct = Math.max(
                          0,
                          Math.min(
                            100,
                            Math.round(((overlapStart - event.start) / eventDuration) * 100),
                          ),
                        );
                        const widthPct = Math.max(
                          10,
                          Math.min(
                            100 - startPct,
                            Math.round(((overlapEnd - overlapStart) / eventDuration) * 100),
                          ),
                        );
                        const overlapMins = Math.max(
                          1,
                          Math.round((overlapEnd - overlapStart) / 60_000),
                        );
                        return (
                          <div className="planner-overlaps">
                            <div className="planner-overlaps-head">
                              <TriangleAlert size={13} />
                              <span>
                                Пересекается: {overlaps.slice(0, 2).map(title).join('; ')}
                                {overlaps.length > 2 ? ` и ещё ${overlaps.length - 2}` : ''}
                              </span>
                            </div>
                            <div
                              className="planner-overlap-track"
                              title={`Пересечение ${time(overlapStart, tz)}–${time(overlapEnd, tz)} (≈ ${overlapMins} мин)`}
                              style={
                                {
                                  '--overlap-start': `${startPct}%`,
                                  '--overlap-width': `${widthPct}%`,
                                } as CSSProperties
                              }
                            >
                              <span className="planner-overlap-fill" />
                            </div>
                            <span className="planner-overlap-meta">
                              Окно наложения: {time(overlapStart, tz)}–{time(overlapEnd, tz)} (≈{' '}
                              {overlapMins} мин)
                            </span>
                          </div>
                        );
                      })()}
                  </div>
                  <div className="planner-event-actions">
                    {!!overlaps.length && (
                      <SpoilerToggle
                        kind={event.kind}
                        id={
                          event.kind === 'football'
                            ? event.match.id
                            : f1SpoilerId(event.race.season, event.race.round)
                        }
                        label={title(event)}
                        eventTime={new Date(event.start).toISOString()}
                        scheduled={event.state === 'upcoming'}
                        idleLabel="Скрыть спойлеры"
                        compact
                      />
                    )}
                    <Button
                      small
                      variant="quiet"
                      aria-pressed={watching}
                      aria-label={`${watching ? 'Убрать из плана' : 'Буду смотреть'}: ${title(event)}`}
                      icon={<Star size={15} fill={watching ? 'currentColor' : 'none'} />}
                      onClick={() => toggle(event)}
                    >
                      {watching ? 'В плане' : 'Буду смотреть'}
                    </Button>
                    <WatchEventButton
                      intent={{ sport: event.kind, key: event.id, title: title(event) }}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ))}
      {!!plan.unscheduled.length && (
        <details className="panel planner-unknown">
          <summary>
            Время уточняется · {eventsCount(plan.unscheduled.length)} вне точной шкалы
          </summary>
          {plan.unscheduled.slice(0, 30).map((event) => (
            <p key={event.id}>
              {event.date ?? 'Дата уточняется'} · {event.title}
            </p>
          ))}
          <p>
            Для этих событий источник не указал точное время. Они не участвуют в расчёте
            пересечений.
          </p>
        </details>
      )}
      <SourceLine
        sources={['pitch', 'jolpica']}
        fetchedAt={refreshed}
        oldest
        stale={football.stale || schedule.stale || (needsNextYear && nextSchedule.stale)}
        timezone={tz}
      />
    </div>
  );
}
export function ViewingPlanner(props: Props) {
  return (
    <FavoritesProvider>
      <PlannerBody {...props} />
    </FavoritesProvider>
  );
}

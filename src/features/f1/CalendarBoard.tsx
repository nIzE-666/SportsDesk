import { CalendarClock, ChevronRight, Clock3, Flag, Zap } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { useViewState } from '../../lib/useViewState';
import { useNow } from '../../lib/useNow';
import {
  calendarMonth,
  calendarPhase,
  countryLabel,
  orderedCalendar,
  racePresentation,
  raceStart,
} from './calendarModel';
import { RaceWeekend } from './RaceWeekend';
import { formatHumanDate } from '../../lib/humanDate';
import { countRu, STAGES } from '../../lib/plural';
import { useUserTimezone } from '../football/storage';
import { formatDateTime } from './time';
import {
  classifyWeekendSessions,
  nextUpcomingWeekendSession,
  sessionStatusMeta,
  weekendSchedule,
} from './weekendSchedule';
import type { JolpicaRace } from './types';
import {
  Badge,
  Button,
  Countdown,
  EmptyState,
  Panel,
  PanelHeader,
  SegmentedControl,
} from '../../kit';
import './calendar.css';

type Filter = 'upcoming' | 'past' | 'all';
export function CalendarBoard({ races, year }: { races: JolpicaRace[]; year: number }) {
  const now = useNow(),
    timezone = useUserTimezone();
  const ordered = useMemo(() => orderedCalendar(races), [races]);
  const next = ordered.find((r) => calendarPhase(r, now) === 'upcoming') ?? null;
  const [filter, setFilter] = useViewState<Filter>(
    `f1.${year}.calendar.filter`,
    year < new Date(now).getUTCFullYear() ? 'past' : 'upcoming',
    (v) => ['upcoming', 'past', 'all'].includes(String(v)),
  );
  const [selected, setSelected] = useViewState<number | null>(
    `f1.${year}.calendar.round`,
    null,
    (v) => v === null || (typeof v === 'number' && v > 0),
  );
  const visible = ordered.filter((r) => filter === 'all' || calendarPhase(r, now) === filter);
  const selectedRace =
    visible.find((r) => Number(r.round) === selected) ??
    (filter === 'past' ? visible.at(-1) : visible[0]) ??
    null;
  const list = useRef<HTMLDivElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const container = list.current,
      button = activeButton.current;
    if (!container || !button) return;
    const a = button.getBoundingClientRect(),
      b = container.getBoundingClientRect();
    if (a.top < b.top || a.bottom > b.bottom) container.scrollTop += a.top - b.top - 12;
  }, [selectedRace?.round, filter, year]);
  const nextSessions = useMemo(
    () => (next ? classifyWeekendSessions(weekendSchedule(next), now) : []),
    [next, now],
  );
  const nextUpcomingSession = useMemo(
    () => nextUpcomingWeekendSession(nextSessions, now),
    [nextSessions, now],
  );
  const showNextBanner = Boolean(next && selectedRace?.round !== next.round);
  const jumpToNext = () => {
    if (next) {
      setFilter('upcoming');
      setSelected(Number(next.round));
    }
  };
  return (
    <div className="calendar-board">
      {showNextBanner && next && (
        <Panel className="calendar-next" aria-label="Ближайший Гран-при">
          <PanelHeader
            title="Ближайший Гран-при"
            action={
              <div className="f1-inline">
                {nextUpcomingSession?.start ? (
                  <span className="f1-session-countdown">
                    <span className="f1-session-countdown__label">
                      {nextUpcomingSession.label}:
                    </span>
                    <Countdown
                      target={nextUpcomingSession.start.toISOString()}
                      endedLabel="В эфире"
                      now={() => now}
                    />
                  </span>
                ) : null}
                <Badge>Этап {next.round}</Badge>
              </div>
            }
          />
          <div className="calendar-next-body">
            <div className="calendar-next-title">
              <span
                className="calendar-country"
                title={countryLabel(next.Circuit.Location?.country)}
                aria-hidden="true"
              >
                {racePresentation(next).country || 'F1'}
              </span>
              <div>
                <strong className="ui-section-title">{racePresentation(next).title}</strong>
                <p>{next.Circuit.circuitName}</p>
              </div>
            </div>
            <div className="calendar-next-sessions">
              {nextSessions.map((s) => {
                const statusMeta = sessionStatusMeta(s.status);
                return (
                  <div key={s.id} className="calendar-next-session">
                    <span className="calendar-next-session__head">
                      <span>{s.label}</span>
                      {statusMeta ? (
                        <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                      ) : null}
                    </span>
                    <strong>
                      {s.start
                        ? formatDateTime(s.start, timezone)
                        : s.date
                          ? formatHumanDate(s.date, timezone)
                          : '—'}
                    </strong>
                  </div>
                );
              })}
              {!nextSessions.length && <p>Расписание · {formatHumanDate(next.date, timezone)}</p>}
            </div>
            <Button variant="primary" onClick={jumpToNext}>
              Открыть уикенд <ChevronRight size={16} />
            </Button>
          </div>
        </Panel>
      )}
      <div className="calendar-heading">
        <div>
          <h2>
            <CalendarClock size={23} /> Календарь сезона {year}
          </h2>
          <p>Время: {timezone}.</p>
        </div>
        <Badge>{countRu(ordered.length, STAGES)}</Badge>
      </div>
      <SegmentedControl
        ariaLabel="Фильтр этапов"
        value={filter}
        onChange={(id) => setFilter(id as Filter)}
        className="f1-calendar-filters"
        items={[
          {
            id: 'upcoming',
            label: (
              <>
                Предстоящие
                <span className="calendar-filter-count">
                  {ordered.filter((r) => calendarPhase(r, now) === 'upcoming').length}
                </span>
              </>
            ),
          },
          {
            id: 'past',
            label: (
              <>
                Прошедшие
                <span className="calendar-filter-count">
                  {ordered.filter((r) => calendarPhase(r, now) === 'past').length}
                </span>
              </>
            ),
          },
          {
            id: 'all',
            label: (
              <>
                Все этапы
                <span className="calendar-filter-count">{ordered.length}</span>
              </>
            ),
          },
        ]}
      />
      <div className="calendar-layout">
        <Panel className="calendar-stage-panel" aria-label="Этапы сезона">
          <div className="calendar-stage-list" ref={list}>
            {!visible.length && (
              <EmptyState
                icon={<Flag size={20} aria-hidden="true" />}
                message="Этапов по этому фильтру нет"
                action={<Button onClick={() => setFilter('all')}>Показать весь сезон</Button>}
              />
            )}
            {visible.map((race, i) => {
              const presentation = racePresentation(race),
                month = calendarMonth(race, timezone);
              const chosen = selectedRace?.round === race.round;
              return (
                <div key={race.round}>
                  {(i === 0 || calendarMonth(visible[i - 1]!, timezone) !== month) && (
                    <h3 className="calendar-month">{month}</h3>
                  )}
                  <Button
                    ref={chosen ? activeButton : undefined}
                    variant="quiet"
                    className={`calendar-stage${chosen ? ' selected' : ''}`}
                    aria-pressed={chosen}
                    aria-label={`Открыть ${presentation.title}, этап ${race.round}`}
                    onClick={() => setSelected(Number(race.round))}
                  >
                    <span className="calendar-stage-number">{race.round}</span>
                    <span className="calendar-stage-info">
                      <span className="calendar-stage-name">
                        {presentation.country ? (
                          <span className="calendar-country-code" aria-hidden="true">
                            {presentation.country}
                          </span>
                        ) : null}
                        <strong>{presentation.title}</strong>
                      </span>
                      <span className="calendar-stage-track">{race.Circuit.circuitName}</span>
                      <span className="calendar-stage-date">
                        <Clock3 size={12} aria-hidden="true" />
                        {raceStart(race)
                          ? formatDateTime(raceStart(race), timezone)
                          : `${formatHumanDate(race.date, timezone)} · время уточняется`}
                      </span>
                      <span className="calendar-stage-tags">
                        {next?.round === race.round && <Badge>Ближайший</Badge>}
                        {race.Sprint && (
                          <Badge>
                            <Zap size={11} aria-hidden="true" /> Спринт
                          </Badge>
                        )}
                      </span>
                    </span>
                    <ChevronRight size={15} className="calendar-stage-chevron" aria-hidden="true" />
                  </Button>
                </div>
              );
            })}
          </div>
        </Panel>
        <div className="calendar-detail" aria-live="polite">
          {selectedRace ? (
            <RaceWeekend key={`${year}.${selectedRace.round}`} race={selectedRace} />
          ) : (
            <Panel className="calendar-empty-detail">
              <EmptyState
                icon={<CalendarClock size={20} aria-hidden="true" />}
                message="Выберите этап."
              />
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

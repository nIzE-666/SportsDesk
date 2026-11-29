import { useEffect, useId, useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import { isTauriRuntime, rpc } from '../../lib/bridge';
import { Badge, Button, Panel } from '../../kit';
import { formatHumanDateTime } from '../../lib/humanDate';
import { useUserTimezone } from '../football/storage';
import type { SportsEvent } from './EventCenter';
import { spoilerSafeBody, spoilerSafeTitle, useSpoilerSet } from '../spoilers/spoilerStore';
import './catchup.css';

export interface CatchUpSummary {
  from: number;
  to: number;
  truncated: boolean;
  footballIncomplete: boolean;
  f1Incomplete: boolean;
  items: SportsEvent[];
}

const validTime = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 8.64e15;

/** Проверяет ответ catchup_summary. Некорректная сводка не показывается. */
export function parseCatchUpSummary(value: unknown): CatchUpSummary | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Record<string, unknown>;
  if (
    !validTime(s.from) ||
    !validTime(s.to) ||
    typeof s.truncated !== 'boolean' ||
    typeof s.footballIncomplete !== 'boolean' ||
    typeof s.f1Incomplete !== 'boolean' ||
    !Array.isArray(s.items)
  )
    return null;
  const items = s.items.filter(
    (e): e is SportsEvent =>
      !!e &&
      typeof e === 'object' &&
      typeof (e as SportsEvent).id === 'string' &&
      ['football', 'f1'].includes((e as SportsEvent).sport) &&
      typeof (e as SportsEvent).title === 'string' &&
      typeof (e as SportsEvent).body === 'string' &&
      validTime((e as SportsEvent).occurredAt),
  );
  if (items.length !== s.items.length) return null;
  return {
    from: s.from,
    to: s.to,
    truncated: s.truncated,
    footballIncomplete: s.footballIncomplete,
    f1Incomplete: s.f1Incomplete,
    items,
  };
}

const PREVIEW_SIZE = 3;
const CATCHUP_WINDOW_MS = 72 * 3_600_000;

export function CatchUpPanel({
  refreshKey = 0,
  onOpen,
  block = false,
  onVisibilityChange,
}: {
  refreshKey?: number;
  onOpen?: (event: SportsEvent) => void;
  /** Помечает панель блоком «Сегодня» для настройки порядка. */
  block?: boolean;
  onVisibilityChange?: (visible: boolean) => void;
}) {
  const timezone = useUserTimezone();
  const when = (ms: number) => formatHumanDateTime(ms, timezone);
  const [summary, setSummary] = useState<CatchUpSummary | null>(null),
    [tick, setTick] = useState(0),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  useEffect(() => {
    let active = true;
    void rpc<unknown>('catchup_summary')
      .then((data) => {
        if (active) setSummary(parseCatchUpSummary(data));
      })
      .catch(() => {
        if (active) setSummary(null);
      });
    return () => {
      active = false;
    };
  }, [refreshKey, tick]);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true,
      stop: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(async ({ listen }) => {
        const off = await listen('sportsdesk://catchup-changed', () => setTick((n) => n + 1));
        if (active) stop = off;
        else off();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      stop?.();
    };
  }, []);
  const spoilers = useSpoilerSet();
  const visible = Boolean(
    summary && (summary.items.length || summary.footballIncomplete || summary.f1Incomplete),
  );
  useEffect(() => {
    onVisibilityChange?.(visible);
  }, [onVisibilityChange, visible]);
  if (!visible || !summary) return null;
  const hasPreview = block && summary.items.length > PREVIEW_SIZE;
  const items = hasPreview && !expanded ? summary.items.slice(0, PREVIEW_SIZE) : summary.items;
  const dismiss = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await rpc('catchup_dismiss');
      setSummary(null);
      setExpanded(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось скрыть сводку.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      className={block ? 'catchup-panel today-block' : 'catchup-panel'}
      data-block={block ? 'catchup' : undefined}
      aria-label="Пока вас не было"
    >
      <div className="catchup-heading">
        <div>
          <h2>
            <History size={16} aria-hidden="true" /> Пока вас не было
            {block ? ` · ${summary.items.length}` : ''}
          </h2>
          <p className="catchup-period muted small">
            {when(summary.from)} — {when(summary.to)}
          </p>
        </div>
        <div className="catchup-actions">
          {hasPreview && (
            <Button
              small
              variant="quiet"
              aria-expanded={expanded}
              aria-controls={listId}
              icon={<ChevronDown size={14} aria-hidden="true" />}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? 'Свернуть список' : 'Показать все'}
            </Button>
          )}
          <Button small variant="quiet" disabled={busy} onClick={() => void dismiss()}>
            Скрыть
          </Button>
        </div>
      </div>
      {summary.truncated && (
        <p className="muted small">
          {summary.to - summary.from > CATCHUP_WINDOW_MS
            ? 'Часть перерыва старше 72 часов не восстановлена.'
            : 'Показаны последние 72 часа.'}
        </p>
      )}
      {summary.footballIncomplete && (
        <p className="muted small">Футбол: неполные данные, догрузим при следующей проверке.</p>
      )}
      {summary.f1Incomplete && (
        <p className="muted small">Формула 1: итоги некоторых сессий ещё недоступны.</p>
      )}
      {error && (
        <p role="alert" className="muted small">
          {error}
        </p>
      )}
      {items.length > 0 && (
        <ul id={listId} className="catchup-list">
          {items.map((e) => (
            <li key={e.id}>
              <div className="catchup-event-meta">
                <Badge>{e.sport === 'f1' ? 'Формула 1' : 'Футбол'}</Badge>
                <time dateTime={new Date(e.occurredAt).toISOString()}>{when(e.occurredAt)}</time>
              </div>
              <div className="catchup-event-text">
                <b>{spoilerSafeTitle(spoilers, e)}</b> · {spoilerSafeBody(spoilers, e)}
              </div>
              {onOpen && (e.matchId || (e.season && e.round)) && (
                <Button
                  small
                  variant="quiet"
                  className="catchup-event-action"
                  onClick={() => onOpen(e)}
                >
                  {e.sport === 'f1' ? 'Открыть уикенд' : 'Открыть матч'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

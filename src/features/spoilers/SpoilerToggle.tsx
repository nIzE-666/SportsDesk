import { Eye, EyeOff } from 'lucide-react';
import { Button } from '../../kit';
import { hideResult, revealResult, useResultHidden, type SpoilerKind } from './spoilerStore';

/** Кнопка «Без спойлеров» / «Показать результат» для конкретного события. */
export function SpoilerToggle({
  kind,
  id,
  label,
  eventTime,
  compact = false,
  scheduled = false,
  idleLabel = 'Без спойлеров',
}: {
  kind: SpoilerKind;
  id: string;
  label?: string;
  eventTime?: string;
  compact?: boolean;
  /** Событие ещё не началось: скрытие можно заранее включить и отменить без «Показать результат». */
  scheduled?: boolean;
  idleLabel?: string;
}) {
  const hidden = useResultHidden(kind, id);
  const preArmed = hidden && scheduled;
  const text = preArmed ? 'Отменить скрытие' : hidden ? 'Показать результат' : idleLabel;
  const title = preArmed
    ? 'Результат скроется после начала · нажмите, чтобы отменить'
    : hidden
      ? 'Результат скрыт до явного показа'
      : 'Скрыть результат этого события';
  return (
    <Button
      small
      variant="quiet"
      className={`spoiler-toggle${compact ? ' spoiler-toggle--compact' : ''}`}
      aria-pressed={hidden}
      title={title}
      icon={hidden && !scheduled ? <Eye size={14} /> : <EyeOff size={14} />}
      onClick={(e) => {
        e.stopPropagation();
        if (hidden) revealResult(kind, id);
        else hideResult({ kind, id, label, eventTime });
      }}
    >
      {text}
    </Button>
  );
}

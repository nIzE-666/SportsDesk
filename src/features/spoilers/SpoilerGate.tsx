import type { ReactNode } from 'react';
import { EyeOff } from 'lucide-react';
import { Button, EmptyState } from '../../kit';
import { SPOILER_MASK, revealResult, useResultHidden, type SpoilerKind } from './spoilerStore';

/** Показывает маску вместо счёта, пока результат события скрыт. */
export function HiddenScore({
  kind,
  id,
  mask = SPOILER_MASK,
  children,
}: {
  kind: SpoilerKind;
  id: string | null | undefined;
  mask?: ReactNode;
  children: ReactNode;
}) {
  const hidden = useResultHidden(kind, id);
  return <>{hidden ? mask : children}</>;
}

const DEFAULT_MESSAGES: Record<SpoilerKind, string> = {
  football: 'События, статистика и оценки скрыты.',
  f1: 'Подиум, позиции и результаты сессий скрыты.',
};

/**
 * Закрывает раскрывающее результат содержимое (события, статистику, оценки),
 * пока событие отмечено «без спойлеров». bypass — для ещё не начавшихся событий.
 */
export function SpoilerGate({
  kind,
  id,
  bypass = false,
  title = 'Результат скрыт',
  message,
  children,
}: {
  kind: SpoilerKind;
  id: string | null | undefined;
  bypass?: boolean;
  title?: string;
  message?: string;
  children: ReactNode;
}) {
  const hidden = useResultHidden(kind, id);
  if (!hidden || bypass || !id) return <>{children}</>;
  return (
    <EmptyState
      className="spoiler-gate"
      icon={<EyeOff size={20} />}
      title={title}
      message={message ?? DEFAULT_MESSAGES[kind]}
      action={
        <Button small onClick={() => revealResult(kind, id)}>
          Показать результат
        </Button>
      }
    />
  );
}

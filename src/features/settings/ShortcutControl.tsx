import { useEffect, useState, type KeyboardEvent } from 'react';
import { Keyboard } from 'lucide-react';
import { Button, Field } from '../../kit';
import { isTauriRuntime, rpc } from '../../lib/bridge';

interface Shortcut {
  shortcut: string;
  registered: boolean;
  error: string | null;
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

function normalizeCapturedKey(event: KeyboardEvent<HTMLElement>): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');

  let main = event.key;
  if (event.code.startsWith('Key') && event.code.length === 4) {
    main = event.code.slice(3).toUpperCase();
  } else if (event.code.startsWith('Digit') && event.code.length === 6) {
    main = event.code.slice(5);
  } else if (main === ' ') {
    main = 'Space';
  } else if (main.length === 1) {
    main = main.toUpperCase();
  }
  if (!parts.length && !/^F\d{1,2}$/i.test(main)) {
    return null;
  }
  return [...parts, main].join('+');
}

export function ShortcutControl() {
  const [key, setKey] = useState('Ctrl+Shift+L');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    if (isTauriRuntime())
      void rpc<Shortcut>('shortcut_settings')
        .then((v) => {
          setKey(v.shortcut);
          setStatus(
            v.error ??
              (v.registered ? 'Сочетание зарегистрировано.' : 'Горячая клавиша выключена.'),
          );
        })
        .catch(() => setStatus('Не удалось прочитать состояние сочетания.'));
  }, []);

  const handleCaptureKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!capturing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      setCapturing(false);
      setStatus('Запись сочетания отменена.');
      return;
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      setKey('');
      setCapturing(false);
      setStatus('Сочетание очищено — нажмите «Применить».');
      return;
    }
    const combo = normalizeCapturedKey(event);
    if (!combo) return;
    setKey(combo);
    setCapturing(false);
    setStatus(`Выбрано сочетание ${combo}. Нажмите «Применить».`);
  };

  return (
    <div className="shortcut-control">
      <Field
        label="Глобальная клавиша Live-мини"
        htmlFor="mini-shortcut"
        hint={
          capturing
            ? 'Нажмите сочетание с Ctrl/Alt/Shift (Esc — отмена, Backspace — очистить).'
            : 'Пустое поле выключает клавишу.'
        }
      >
        <div className="settings-actions">
          <input
            id="mini-shortcut"
            value={key}
            readOnly={capturing}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={handleCaptureKeyDown}
            onBlur={() => {
              if (capturing) setCapturing(false);
            }}
            placeholder={capturing ? 'Нажмите клавиши…' : 'Ctrl+Shift+L'}
          />
          <Button
            variant={capturing ? 'primary' : 'default'}
            aria-pressed={capturing}
            icon={<Keyboard size={14} aria-hidden="true" />}
            onClick={() => {
              setCapturing((current) => !current);
              if (!capturing) {
                document.getElementById('mini-shortcut')?.focus();
              }
            }}
          >
            {capturing ? 'Ждём нажатия…' : 'Записать клавиши'}
          </Button>
          <Button
            disabled={busy || !isTauriRuntime()}
            onClick={async () => {
              setBusy(true);
              setCapturing(false);
              try {
                const v = await rpc<Shortcut>('set_shortcut', { shortcut: key });
                setStatus(
                  v.registered ? 'Сочетание зарегистрировано.' : 'Горячая клавиша выключена.',
                );
              } catch (e) {
                setStatus(String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Применить
          </Button>
        </div>
      </Field>
      <p role="status" className="settings-note shortcut-status">
        {status}
      </p>
    </div>
  );
}

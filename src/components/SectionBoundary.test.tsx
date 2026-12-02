// @vitest-environment jsdom
import { Suspense, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SectionBoundary, retryableLazy } from './SectionBoundary';
let root: ReturnType<typeof createRoot>, host: HTMLDivElement;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
it('contains a failed screen while navigation remains usable, then retries locally', async () => {
  let fail = true;
  function Screen() {
    if (fail) throw new Error('private diagnostic');
    return <p>Данные восстановлены</p>;
  }
  await act(async () =>
    root.render(
      <>
        <nav>Футбол · Формула 1</nav>
        <SectionBoundary resetKey="match">
          <Screen />
        </SectionBoundary>
      </>,
    ),
  );
  expect(host.textContent).toContain('Футбол · Формула 1');
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.textContent).not.toContain('private diagnostic');
  fail = false;
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click());
  expect(host.textContent).toContain('Данные восстановлены');
});
it('clears the failed state when the user opens a different section', async () => {
  function Broken() {
    throw new Error('failed');
    return null;
  }
  await act(async () =>
    root.render(
      <SectionBoundary resetKey="football">
        <Broken />
      </SectionBoundary>,
    ),
  );
  await act(async () =>
    root.render(
      <SectionBoundary resetKey="f1">
        <p>Календарь F1</p>
      </SectionBoundary>,
    ),
  );
  expect(host.textContent).toContain('Календарь F1');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('retries a failed retryableLazy module import when clicking Повторить', async () => {
  let attempt = 0;
  const LazyPanel = retryableLazy(async () => {
    attempt += 1;
    if (attempt === 1) throw new Error('chunk load failed');
    return {
      default: function RecoveredPanel() {
        return <p>Чанк загружен</p>;
      },
    };
  });

  await act(async () =>
    root.render(
      <SectionBoundary resetKey="lazy-test" name="Тест">
        <Suspense fallback={<p>Загрузка…</p>}>
          <LazyPanel />
        </Suspense>
      </SectionBoundary>,
    ),
  );
  expect(attempt).toBe(1);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();

  const retryButton = [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Повторить'),
  )!;
  await act(async () => retryButton.click());
  expect(attempt).toBe(2);
  expect(host.textContent).toContain('Чанк загружен');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('renders a silent fallback when fallback={null} is provided for optional overlays', async () => {
  function BrokenOverlay() {
    throw new Error('overlay crash');
    return null;
  }
  await act(async () =>
    root.render(
      <>
        <main>Основной экран</main>
        <SectionBoundary resetKey="overlay" name="Оверлей" fallback={null}>
          <BrokenOverlay />
        </SectionBoundary>
      </>,
    ),
  );
  expect(host.textContent).toBe('Основной экран');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

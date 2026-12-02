// @vitest-environment jsdom
import { StrictMode, act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { GlobalSearch } from './GlobalSearch';
import { writeModules } from '../lib/modules';
import { rememberSearchItems } from '../lib/searchIndex';
import { useModalFocus } from '../lib/useModalFocus';
it('opens by Ctrl+K, activates the exact result by Enter and restores focus with Escape', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  const host = document.createElement('div');
  host.className = 'app-root';
  document.body.append(host);
  const root = createRoot(host),
    navigate = vi.fn();
  try {
    rememberSearchItems([
      {
        key: 'channel:7',
        title: 'Sky Sports F1',
        subtitle: 'Канал',
        target: { kind: 'channel', id: 7 },
      },
    ]);
    await act(async () => root.render(<GlobalSearch onNavigate={navigate} />));
    const trigger = host.querySelector('button')!;
    trigger.focus();
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }),
      ),
    );
    const input = host.querySelector('input')!;
    expect(document.activeElement).toBe(input);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Sky');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelectorAll('[role=option]').length).toBe(1);
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(navigate).toHaveBeenCalledWith({ kind: 'channel', id: 7 });
    expect(host.querySelector('[role=dialog]')).toBeNull();
    await act(async () => trigger.click());
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(document.activeElement).toBe(trigger);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});
it('hides channels and results of competitions whose module is off', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  const host = document.createElement('div');
  host.className = 'app-root';
  document.body.append(host);
  const root = createRoot(host);
  try {
    rememberSearchItems([
      {
        key: 'channel:7',
        title: 'Sky Sports F1',
        subtitle: 'Канал',
        target: { kind: 'channel', id: 7 },
      },
      {
        key: 'team:arsenal',
        title: 'Arsenal',
        subtitle: 'Premier League',
        target: { kind: 'team', id: 'arsenal', leagueId: 'l_4WFCIZ' },
      },
      {
        key: 'match:ucl',
        title: 'Real Madrid — Bayern',
        subtitle: 'Лига чемпионов',
        target: { kind: 'match', id: 'ucl', leagueId: 'l_0bfbkO' },
      },
    ]);
    await act(async () => root.render(<GlobalSearch onNavigate={() => {}} />));
    await act(async () => host.querySelector('button')?.click());
    const input = host.querySelector('input')!;
    const search = async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          text,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    await search('Sky');
    expect(host.querySelectorAll('[role=option]')).toHaveLength(1);
    await act(async () => writeModules({ watch: false }));
    expect(host.querySelectorAll('[role=option]')).toHaveLength(0);

    await search('Arsenal');
    expect(host.querySelectorAll('[role=option]')).toHaveLength(1);
    await act(async () => writeModules({ watch: true, 'league.l_4WFCIZ': false }));
    expect(host.querySelectorAll('[role=option]')).toHaveLength(0);

    await search('Real Madrid');
    expect(host.querySelectorAll('[role=option]')).toHaveLength(1);
    await act(async () => writeModules({ 'league.l_4WFCIZ': true, europe: false }));
    expect(host.querySelectorAll('[role=option]')).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});

it('does not open over another modal dialog', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  host.className = 'app-root';
  document.body.append(host);
  const root = createRoot(host);
  function ExistingModal() {
    const ref = useRef<HTMLDivElement>(null);
    useModalFocus(ref, true, () => {});
    return (
      <div role="dialog" aria-modal="true" ref={ref}>
        <button>Что нового</button>
      </div>
    );
  }
  try {
    await act(async () =>
      root.render(
        <>
          <GlobalSearch onNavigate={() => {}} />
          <ExistingModal />
        </>,
      ),
    );
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }),
      ),
    );
    expect(host.querySelectorAll('[role=dialog]')).toHaveLength(1);
    expect(document.activeElement?.textContent).toBe('Что нового');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('toggles closed on a second Ctrl+K and scrolls the active result into view on ArrowDown/ArrowUp', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  const scrollSpy = vi.fn();
  Element.prototype.scrollIntoView = scrollSpy;
  const host = document.createElement('div');
  host.className = 'app-root';
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GlobalSearch onNavigate={() => {}} />));
    const trigger = host.querySelector('button')!;
    trigger.focus();

    // First Ctrl+K opens dialog
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }),
      ),
    );
    expect(host.querySelector('[role=dialog]')).not.toBeNull();
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(document.activeElement).toBe(input);

    // ArrowDown and ArrowUp scroll active option into view
    scrollSpy.mockClear();
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
    );
    expect(input.getAttribute('aria-activedescendant')).toBe('search-result-1');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

    scrollSpy.mockClear();
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })),
    );
    expect(input.getAttribute('aria-activedescendant')).toBe('search-result-0');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

    // Second Ctrl+K closes dialog and restores focus to trigger
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }),
      ),
    );
    expect(host.querySelector('[role=dialog]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});

it('keeps focus on the search input rather than the close button on first Ctrl+K when .app-root mounts inside React and under StrictMode', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    // Render .app-root inside React so document.querySelector('.app-root') is null on the first render pass,
    // matching the real AppShell boot sequence under React.StrictMode.
    await act(async () =>
      root.render(
        <StrictMode>
          <div className="app-root">
            <GlobalSearch onNavigate={() => {}} />
          </div>
        </StrictMode>,
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Поиск · Ctrl+K"]')!;
    trigger.focus();

    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }),
      ),
    );

    const dialog = host.querySelector('.app-root [role="dialog"]');
    expect(dialog).not.toBeNull();
    const input = dialog!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const closeBtn = dialog!.querySelector<HTMLButtonElement>(
      'button[aria-label="Закрыть поиск"]',
    )!;
    expect(document.activeElement).toBe(input);
    expect(document.activeElement).not.toBe(closeBtn);

    // Focus escaping outside the dialog is pulled back to the input, not the close button.
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      await act(async () => outside.focus());
      expect(document.activeElement).toBe(input);
    } finally {
      outside.remove();
    }

    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});

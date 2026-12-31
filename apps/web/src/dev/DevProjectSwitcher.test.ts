// @vitest-environment happy-dom
// Меню «…» избранного проекта в переключателе проектов (#662):
// перенос в папку, извлечение из папки и перенос в архив доступны так же, как у обычных проектов.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { Board } from '../api';
import type { BoardGroup } from './board-groups';

vi.hoisted(() => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    },
  });
});

const mocks = vi.hoisted(() => ({
  openPromptDialog: vi.fn(),
  saveUiPrefs: vi.fn(),
}));
vi.mock('@/lib/confirm-dialog', () => ({ openPromptDialog: mocks.openPromptDialog }));
vi.mock('../ui-prefs', () => ({ saveUiPrefs: mocks.saveUiPrefs }));

import { favProjects, projectFolders, setFavProjects, setProjectFolders } from './board-prefs-store';
import DevProjectSwitcher from './DevProjectSwitcher.vue';

function mkBoard(id: number, projectId: number, closedAt: string | null = null): Board {
  return {
    id,
    projectId,
    projectName: `Проект ${projectId}`,
    name: `Доска ${id}`,
    kind: 'standard',
    startsOn: null,
    endsOn: null,
    goal: null,
    position: id,
    closedAt,
    moveOnStatus: false,
    cardCount: 0,
    totalCount: 0,
    columns: [],
  } as Board;
}

function mkGroup(projectId: number, name: string, closedAt: string | null = null): BoardGroup {
  return {
    name,
    title: name,
    projectId,
    boards: [{ ...mkBoard(projectId * 10, projectId, closedAt), short: `Доска ${projectId}` }],
  };
}

let app: App | null = null;
let host: HTMLDivElement;
const onArchive = vi.fn();

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

function openMenuButton(btn: HTMLElement): void {
  btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }));
  btn.click();
}

function menuItems(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

function mount(opts: {
  groups?: BoardGroup[];
  canManageGroup?: (name: string) => boolean;
} = {}): void {
  const groups = opts.groups ?? [mkGroup(1, 'Альфа'), mkGroup(2, 'Бета')];
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({
    render: () => h(DevProjectSwitcher, {
      title: 'Альфа',
      projectId: 1,
      looseOpen: false,
      archiveOpen: false,
      groups,
      visibleGroups: groups,
      archivedCount: 0,
      strip: null,
      scope: 'all',
      scopeIds: null,
      canManageGroup: opts.canManageGroup ?? (() => true),
      canSetVisibility: () => true,
      onArchive,
    }),
  });
  app.mount(host);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  favProjects.value = [];
  projectFolders.value = {};
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
});

describe('DevProjectSwitcher (#662): меню «…» избранного проекта', () => {
  it('содержит перенос в папку, извлечение из папки и перенос в архив', async () => {
    setFavProjects(['p1']);
    mocks.openPromptDialog.mockResolvedValue('Клиенты');
    mount();

    host.querySelector<HTMLButtonElement>('[data-test="project-switcher"]')!.click();
    await flush();

    const favMenuBtn = document.querySelector<HTMLButtonElement>('[data-test="fav-project-menu"]')!;
    expect(favMenuBtn).not.toBeNull();
    openMenuButton(favMenuBtn);
    await flush();

    const labels = menuItems().map((el) => el.textContent?.trim());
    expect(labels).toContain('В папку…');
    expect(labels).toContain('Перенести в архив');

    // Перенос в папку через меню избранного проекта.
    menuItems().find((el) => el.textContent?.trim() === 'В папку…')!.click();
    await flush();
    expect(mocks.openPromptDialog).toHaveBeenCalledTimes(1);
    expect(projectFolders.value).toEqual({ p1: 'Клиенты' });

    // Повторно открываем меню: теперь видны «Переложить в папку» и «Вынуть из папки», и работает архивирование.
    host.querySelector<HTMLButtonElement>('[data-test="project-switcher"]')!.click();
    await flush();
    openMenuButton(document.querySelector<HTMLButtonElement>('[data-test="fav-project-menu"]')!);
    await flush();
    const updatedLabels = menuItems().map((el) => el.textContent?.trim());
    expect(updatedLabels).toContain('Переложить в папку');
    expect(updatedLabels).toContain('Вынуть из папки');
    expect(updatedLabels).toContain('Перенести в архив');

    menuItems().find((el) => el.textContent?.trim() === 'Вынуть из папки')!.click();
    await flush();
    expect(projectFolders.value).toEqual({});

    // Архивирование избранного проекта.
    openMenuButton(document.querySelector<HTMLButtonElement>('[data-test="fav-project-menu"]')!);
    await flush();
    menuItems().find((el) => el.textContent?.trim() === 'Перенести в архив')!.click();
    await flush();
    expect(onArchive).toHaveBeenCalledWith('Альфа');
  });

  it('скрывает «Перенести в архив» у уже архивированного избранного проекта и при отсутствии прав управления', async () => {
    setFavProjects(['p1']);
    setProjectFolders({ p1: 'Архивные' });
    mount({
      groups: [mkGroup(1, 'Альфа', '2026-12-01T00:00:00.000Z')],
      canManageGroup: () => true,
    });

    host.querySelector<HTMLButtonElement>('[data-test="project-switcher"]')!.click();
    await flush();
    openMenuButton(document.querySelector<HTMLButtonElement>('[data-test="fav-project-menu"]')!);
    await flush();
    const archivedLabels = menuItems().map((el) => el.textContent?.trim());
    expect(archivedLabels).toContain('Переложить в папку');
    expect(archivedLabels).toContain('Вынуть из папки');
    expect(archivedLabels).not.toContain('Перенести в архив');

    app!.unmount();
    app = null;
    host.remove();

    mount({
      groups: [mkGroup(1, 'Альфа')],
      canManageGroup: () => false,
    });
    host.querySelector<HTMLButtonElement>('[data-test="project-switcher"]')!.click();
    await flush();
    openMenuButton(document.querySelector<HTMLButtonElement>('[data-test="fav-project-menu"]')!);
    await flush();
    const noPermLabels = menuItems().map((el) => el.textContent?.trim());
    expect(noPermLabels).toContain('Переложить в папку');
    expect(noPermLabels).not.toContain('Перенести в архив');
  });
});

// @vitest-environment happy-dom
// Легенда под доской (GitLab #338): состав по настройкам вида и сворачивание.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

import DevBoardLegend from './DevBoardLegend.vue';
import { legendGroups, type LegendOptions } from './board-legend';
import { severityBadgeClass } from './board-cards';
import { tagStyle } from '../tags';
import { priorityFill } from './board-colors';
import { gitBadges, toneClass } from './board-git';

const ALL: LegendOptions = {
  hasGit: true, priority: true, overdue: true, date: true, ttype: true, subtasks: true,
  assignee: true, estimate: true, tags: true,
};
const NONE: LegendOptions = {
  hasGit: false, priority: false, overdue: false, date: false, ttype: false, subtasks: false,
  assignee: false, estimate: false, tags: false,
};
const SEVERITY_KEYS = ['severity-p0', 'severity-p1', 'severity-p2', 'severity-p3', 'component', 'environment', 'discipline'];
const keys = (o: LegendOptions): string[] => legendGroups(o).flatMap((g) => g.items.map((i) => i.key));

describe('legendGroups', () => {
  it('всё включено: цвет, значки и код задачи', () => {
    expect(legendGroups(ALL).map((g) => g.key)).toEqual(['severity', 'color', 'marks', 'code']);
    expect(keys(ALL)).toEqual([
      ...SEVERITY_KEYS,
      'priority-high', 'priority-mid', 'priority-low', 'frozen',
      'blocked', 'blocking', 'overdue', 'due-red', 'done', 'todo', 'status', 'call', 'meet', 'subtasks',
      'assignee', 'no-estimate', 'tag',
      'mr-draft', 'mr-opened', 'mr-merged', 'mr-closed',
      'pipeline-success', 'pipeline-failed', 'pipeline-running', 'pipeline-other',
      'stage-test', 'stage-prod', 'stage-other', 'deploy-failed',
    ]);
  });

  it('образцы берутся из функций карточки, а не рисуются заново', () => {
    const g = legendGroups(ALL);
    const item = (k: string) => g.flatMap((x) => x.items).find((i) => i.key === k)!;
    expect(item('severity-p0').sample).toEqual({ kind: 'badge', label: 'P0', class: `border ${severityBadgeClass('P0')}` });
    expect(item('severity-p2').text).toContain('без цвета');
    expect(item('priority-high').sample).toEqual({ kind: 'fill', style: priorityFill(1), priority: 1 });
    expect(item('frozen').sample).toEqual({ kind: 'fill', style: priorityFill(null, true), priority: null });
    expect(item('blocked').sample).toEqual({ kind: 'tag', label: 'Ждёт AVA-… +1', tone: 'danger' });
    expect(item('assignee').sample).toEqual({ kind: 'avatar', name: 'Имя Фамилия' });
    expect(item('tag').sample).toMatchObject({ kind: 'badge', label: 'тег', style: tagStyle('тег') });
    const failed = gitBadges({ mr: null, pipeline: 'failed', stages: [], deployFailed: false })[0]!;
    expect(item('pipeline-failed').sample).toEqual({ kind: 'badge', label: failed.label, class: toneClass(failed.tone) });
  });

  it('скрытое в меню «Вид» и код на доске без кода легенда не объясняет', () => {
    expect(keys(NONE)).toEqual([...SEVERITY_KEYS, 'blocked', 'blocking', 'done', 'todo', 'status']);
    // Каждый тумблер «Вида» возвращает ровно свои строки.
    expect(keys({ ...NONE, assignee: true })).toContain('assignee');
    expect(keys({ ...NONE, estimate: true })).toContain('no-estimate');
    expect(keys({ ...NONE, tags: true })).toContain('tag');
  });
});

describe('DevBoardLegend', () => {
  let app: App | null = null;
  let host: HTMLElement;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
  });
  afterEach(() => {
    app?.unmount();
    app = null;
    host.remove();
  });

  function mount(o: LegendOptions = ALL): void {
    app = createApp({ render: () => h(DevBoardLegend, o) });
    app.mount(host);
  }
  const body = (): Element | null => host.querySelector('[data-test="board-legend-body"]');
  const toggle = (): HTMLButtonElement => host.querySelector('[data-test="board-legend-toggle"]')!;
  const detailsToggle = (): HTMLButtonElement | null => host.querySelector('[data-test="board-legend-details-toggle"]');

  it('по умолчанию легенда скрыта за компактной кнопкой «?», раскрытие и подробности запоминаются', async () => {
    mount();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-test="board-legend"]')).toBeNull();
    expect(host.querySelector('[data-test="legend-severity"]')).toBeNull();
    expect(body()).toBeNull();

    // Клик по «?» открывает краткую строку легенды
    toggle().click();
    await nextTick();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(localStorage.getItem('avateam.dev.legend-collapsed')).toBe('0');
    expect(host.querySelector('[data-test="legend-severity"]')).not.toBeNull();
    expect(body()).toBeNull();

    detailsToggle()!.click();
    await nextTick();
    expect(body()).not.toBeNull();
    expect(host.querySelectorAll('[data-legend-item]').length).toBe(keys(ALL).length);
    // Раскрытые подробности не вытесняют колонки: высота ограничена, дальше прокрутка.
    expect([...body()!.classList]).toEqual(expect.arrayContaining(['max-h-[30vh]', 'overflow-y-auto']));
    expect(localStorage.getItem('avateam.dev.legend-details')).toBe('1');
    toggle().click();
    await nextTick();
    expect(body()).toBeNull();
    expect(detailsToggle()).toBeNull();
    expect(host.querySelector('[data-test="legend-severity"]')).toBeNull();
    expect(localStorage.getItem('avateam.dev.legend-collapsed')).toBe('1');
  });

  it('запомненное раскрытое состояние восстанавливается; без кода на доске раздела «Код задачи» нет', () => {
    localStorage.setItem('avateam.dev.legend-collapsed', '0');
    localStorage.setItem('avateam.dev.legend-details', '1');
    mount({ ...ALL, hasGit: false });
    expect(body()).not.toBeNull();
    expect(host.querySelector('[data-legend-group="code"]')).toBeNull();
    expect(host.querySelector('[data-legend-item="blocked"]')?.textContent).toContain('Ждёт AVA-… +1');
  });

  it('свёрнутая в прошлый раз легенда остаётся свёрнутой', () => {
    localStorage.setItem('avateam.dev.legend-collapsed', '1');
    localStorage.setItem('avateam.dev.legend-details', '1');
    mount();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(body()).toBeNull();
  });
});

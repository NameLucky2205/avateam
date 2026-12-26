// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const saveUiPrefs = vi.fn();
vi.mock('./ui-prefs', () => ({ saveUiPrefs }));

const CATALOG = [
  { key: 'overview', label: 'Обзор' },
  { key: 'type:task', label: 'Задача', base: 'task' },
  { key: 'type:deal', label: 'Сделка', base: 'task' },
  { key: 'type:lead', label: 'Лид', base: 'task' },
  { key: 'mail', label: 'Почта' },
  { key: 'reports', label: 'Отчёты' },
];

async function load() {
  vi.resetModules();
  const m = await import('./nav-prefs');
  m.navCatalog.value = CATALOG;
  return m;
}

beforeEach(() => {
  localStorage.clear();
  saveUiPrefs.mockClear();
});

describe('личный порядок групп шапки', () => {
  it('без настроек — порядок групп по умолчанию', async () => {
    const m = await load();

    expect(m.catalogGroups().map((g) => g.key)).toEqual(['overview', 'work', 'sales', 'mail', 'analytics']);
  });

  it('сдвиг группы сохраняется в браузере и на сервере', async () => {
    const m = await load();

    m.moveGroup('mail', -1);

    expect(m.catalogGroups().map((g) => g.key)).toEqual(['overview', 'work', 'mail', 'sales', 'analytics']);
    const saved = JSON.parse(localStorage.getItem('avateam.nav-order') ?? '[]') as string[];
    expect(saved).toContain('group:mail');
    expect(saveUiPrefs).toHaveBeenCalledWith({ navOrder: saved });
  });

  it('сдвиг не стирает место раздела, которого нет в каталоге этого устройства', async () => {
    localStorage.setItem('avateam.nav-order', JSON.stringify(['finance', 'type:lead']));
    const m = await load();

    m.moveGroup('mail', -1);

    expect(m.navOrder.value).toContain('finance');
  });

  it('сдвиг вкладки — только внутри её группы', async () => {
    const m = await load();

    m.moveItem('type:deal', 1);

    expect(m.catalogGroups().find((g) => g.key === 'sales')?.items.map((t) => t.key)).toEqual(['type:lead', 'type:deal']);
  });

  it('перетаскивание группы в конец', async () => {
    const m = await load();

    m.dropGroup('overview', null);

    expect(m.catalogGroups().map((g) => g.key).at(-1)).toBe('overview');
  });

  it('скрытая вкладка остаётся в настройке, чтобы её можно было вернуть', async () => {
    const m = await load();

    m.toggleHidden('reports');

    expect(m.catalogGroups().find((g) => g.key === 'analytics')?.items.map((t) => t.key)).toEqual(['reports']);
    expect(m.isHidden('reports')).toBe(true);
  });
});

describe('последний раздел в группе', () => {
  it('переживает перезагрузку страницы', async () => {
    const first = await load();
    first.rememberNavLast('sales', 'type:deal');

    const again = await load();

    expect(again.navLast.value).toEqual({ sales: 'type:deal' });
  });

  it('мусор в браузере не ломает шапку', async () => {
    localStorage.setItem('avateam.nav-last', '{"sales": 5, "work": "type:task", "x": null}');

    const m = await load();

    expect(m.navLast.value).toEqual({ work: 'type:task' });
  });

  it('повторная запись того же раздела в хранилище не пишет', async () => {
    const m = await load();
    m.rememberNavLast('sales', 'type:deal');
    const spy = vi.spyOn(Storage.prototype, 'setItem');

    m.rememberNavLast('sales', 'type:deal');

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

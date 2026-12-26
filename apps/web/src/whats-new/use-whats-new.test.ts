import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsNewState } from '../api';

const { unseen, markSeen } = vi.hoisted(() => ({ unseen: vi.fn(), markSeen: vi.fn() }));
vi.mock('../api', () => ({ api: { changelog: { unseen, markSeen } } }));

const release = { version: '0.0.5', releasedAt: '2026-11-22T10:00:00Z' };
const state = (over: Partial<WhatsNewState> = {}): WhatsNewState => ({
  asOf: '2026-11-22T12:00:00.123456Z', current: release, newReleases: [release],
  entries: [{ slug: 'a', section: 'Почта', kind: 'new', text: 'Новое', deployedAt: release.releasedAt, version: '0.0.5' }],
  autoOpen: true, ...over,
});

async function fresh(): Promise<typeof import('./use-whats-new')> {
  vi.resetModules();
  return import('./use-whats-new');
}

beforeEach(() => {
  unseen.mockReset();
  markSeen.mockReset().mockResolvedValue({ ok: true });
});

describe('окно «Что нового»: когда показывать и что отмечать', () => {
  it('сервер сказал «пора» — окно открывается само; закрыли — отмечено «видел, показано»', async () => {
    unseen.mockResolvedValue(state());
    const { useWhatsNew } = await fresh();
    const wn = useWhatsNew();
    await wn.check();
    expect(wn.open.value).toBe(true);
    await wn.close();
    // asOf уходит как пришёл — с микросекундами, не через Date.
    expect(markSeen).toHaveBeenCalledWith('2026-11-22T12:00:00.123456Z', true);
    expect(wn.open.value).toBe(false);
    expect(wn.hasUnseen.value).toBe(false);
  });

  it('одни исправления — окно само не открывается, у пункта меню отметка', async () => {
    unseen.mockResolvedValue(state({
      autoOpen: false, newReleases: [],
      entries: [{ slug: 'f', section: 'Почта', kind: 'fix', text: 'Исправлено', deployedAt: release.releasedAt, version: null }],
    }));
    const { useWhatsNew } = await fresh();
    const wn = useWhatsNew();
    await wn.check();
    expect(wn.open.value).toBe(false);
    expect(wn.hasUnseen.value).toBe(true);
    // Открыл сам из меню — видит невиденное; суточный отсчёт окна не сбрасывается.
    wn.openFromMenu();
    expect(wn.open.value).toBe(true);
    await wn.close();
    expect(markSeen).toHaveBeenCalledWith('2026-11-22T12:00:00.123456Z', false);
  });

  it('нечего показывать — меню окно не открывает (оно ведёт на «О программе»)', async () => {
    unseen.mockResolvedValue(state({ autoOpen: false, newReleases: [], entries: [] }));
    const { useWhatsNew } = await fresh();
    const wn = useWhatsNew();
    await wn.check();
    wn.openFromMenu();
    expect(wn.open.value).toBe(false);
    await wn.close();
    expect(markSeen).not.toHaveBeenCalled();
  });

  it('открылось само, потом открыли из меню — всё равно «показано»', async () => {
    unseen.mockResolvedValue(state());
    const { useWhatsNew } = await fresh();
    const wn = useWhatsNew();
    await wn.check();
    wn.openFromMenu();
    await wn.close();
    expect(markSeen).toHaveBeenCalledWith('2026-11-22T12:00:00.123456Z', true);
  });

  it('другой пользователь в той же вкладке не видит чужого: отметка сброшена', async () => {
    unseen.mockResolvedValueOnce(state({ autoOpen: false }));
    const { useWhatsNew } = await fresh();
    const wn = useWhatsNew();
    await wn.check();
    expect(wn.hasUnseen.value).toBe(true);
    wn.reset();
    unseen.mockRejectedValueOnce(new Error('Failed to fetch'));
    await wn.check();
    expect(wn.state.value).toBeNull();
    expect(wn.hasUnseen.value).toBe(false);
  });

  it('сбой сети — работе не мешает: окна нет, ошибки нет', async () => {
    unseen.mockRejectedValue(new Error('Failed to fetch'));
    const { useWhatsNew } = await fresh();
    const wn = useWhatsNew();
    await expect(wn.check()).resolves.toBeUndefined();
    expect(wn.open.value).toBe(false);
  });

  it('отметка не прошла — окно всё равно закрывается, при следующем входе покажется снова', async () => {
    unseen.mockResolvedValue(state());
    markSeen.mockRejectedValue(new Error('Failed to fetch'));
    const { useWhatsNew } = await fresh();
    const wn = useWhatsNew();
    await wn.check();
    await wn.close();
    expect(wn.open.value).toBe(false);
  });
});

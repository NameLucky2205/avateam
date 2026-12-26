// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import type { HolidayState } from '@avateam/shared';
import { req } from '../http';
import { createTheme, overlap, presets } from './calendar';
import { authorBadge, decorations, holidayBadge, holidayState, refreshHolidays, savePersonal, useHolidayCalendar } from './state';

vi.mock('../http', () => ({ req: vi.fn() }));

const active = { ...createTheme(presets[0], '2026-12-30'), enabled: true };
const calendar: HolidayState = {
  today: '2026-12-30', timeZone: 'Asia/Yakutsk', canManage: true, themes: [active],
  revision: 1, active, preferences: null, welcomeSeen: false, badges: { 3: '🎅' },
};
let app: App | undefined;
afterEach(() => {
  app?.unmount();
  app = undefined;
  holidayState.value = null;
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('Календарь праздников', () => {
  it('сразу предлагает включить Новый год по расписанию, остальные праздники остаются черновиками', () => {
    expect(createTheme(presets[0], '2027-01-05')).toMatchObject({
      startDate: '2026-12-10', endDate: '2027-01-10', enabled: true,
    });
    const theme = createTheme(presets[3], '2027-01-10');
    expect(overlap(theme, [active])).toBe('');
    expect(overlap({ ...theme, enabled: true }, [active])).toContain('Новый год');
    expect(overlap(active, [active])).toBe('');
  });

  it('не украшает импортированную переписку и входящие сообщения значком владельца', () => {
    holidayState.value = calendar;
    const message = { authorId: 3, direction: null, payload: null };
    expect(authorBadge(message)).toBe('🎅');
    expect(authorBadge({ ...message, payload: { _planfix: true } })).toBe('');
    expect(authorBadge({ ...message, direction: 'in' })).toBe('');
    holidayState.value = { ...calendar, preferences: { ...active.defaults, mode: 'off' } };
    expect(holidayBadge(3)).toBe('');
    expect(decorations.value).toBeNull();
  });

  it('ответ старого запроса не затирает личный выбор', async () => {
    let finish!: (data: HolidayState) => void;
    vi.mocked(req).mockReturnValueOnce(new Promise<HolidayState>(resolve => { finish = resolve; }));
    const first = refreshHolidays();
    const preferences = { ...active.defaults, mode: 'quiet' as const };
    vi.mocked(req).mockResolvedValueOnce({ ...calendar, preferences });
    await savePersonal(active.id, preferences);
    finish(calendar);
    await first;
    expect(decorations.value?.preferences.mode).toBe('quiet');
    expect(req).toHaveBeenLastCalledWith('/api/holidays/me', {
      method: 'PUT', body: JSON.stringify({ themeId: active.id, preferences }),
    });
  });

  it('обновляет тему в полночь организации, не теряет календарь без сети, очищает его при выходе', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-10T14:59:30Z'));
    const id = ref<number | null>(3);
    vi.mocked(req).mockResolvedValueOnce({ ...calendar, today: '2027-01-10' }).mockRejectedValueOnce(new Error('Нет сети'));
    app = createApp({ setup() { useHolidayCalendar(id); return () => h('div'); } });
    app.mount(document.createElement('div'));
    await nextTick();
    expect(decorations.value?.theme.title).toBe('Новый год');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(decorations.value).toBeNull();
    expect(holidayState.value?.themes).toEqual(calendar.themes);
    id.value = null;
    await nextTick();
    expect(holidayState.value).toBeNull();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(req).toHaveBeenCalledTimes(2);
  });
});

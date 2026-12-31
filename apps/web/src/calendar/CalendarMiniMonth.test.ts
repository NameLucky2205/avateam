// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import CalendarMiniMonth from './CalendarMiniMonth.vue';
import { setLocale } from '@/i18n';

let app: App | null = null;
let host: HTMLDivElement | null = null;

function mountMiniMonth(): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(CalendarMiniMonth, {
      date: new Date(2026, 0, 15, 12),
      timeZone: 'Asia/Yakutsk',
    }),
  });
  app.mount(host);
}

function weekdayHeaders(): string[] {
  const grid = host!.querySelector('[data-calendar-mini-month] .grid.grid-cols-7')!;
  return [...grid.querySelectorAll(':scope > span')].map((el) => el.textContent?.trim() ?? '');
}

afterEach(async () => {
  app?.unmount();
  host?.remove();
  app = null;
  host = null;
  await setLocale('ru', { persistRemote: false });
});

describe('CalendarMiniMonth — подписи дней недели в локалях ru и en (GitLab #641)', () => {
  it('отображает П В С Ч П С В в ru и M T W T F S S в en без коллизии однобуквенных ключей', async () => {
    await setLocale('ru', { persistRemote: false });
    mountMiniMonth();
    await nextTick();
    expect(weekdayHeaders()).toEqual(['П', 'В', 'С', 'Ч', 'П', 'С', 'В']);

    await setLocale('en', { persistRemote: false });
    await nextTick();
    expect(weekdayHeaders()).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);
  });
});

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import type { HolidayTheme } from '@avateam/shared';
import HolidayEffects from './HolidayEffects.vue';
import HolidayLoader from './HolidayLoader.vue';
import HolidayProgress from './HolidayProgress.vue';
import { particleStyles } from './effects';

const theme: HolidayTheme = {
  title: 'Праздник', icon: '🎁', color: '#146abc', id: 'a', effect: 'snow',
  enabled: true, startDate: '2026-12-10', endDate: '2027-01-10',
  defaults: {
    mode: 'festive', density: 1, wind: 0, drifts: true, shake: true,
    badge: '', loader: 'orange', progress: 'candy',
  },
};
let app: App | undefined;
const host = document.createElement('div');
afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  vi.restoreAllMocks();
});

describe('Оформление праздника', () => {
  it('масштабирует густоту и ограничивает количество частиц на больших экранах', () => {
    const styles = particleStyles(360, 800, 'snow', theme.defaults);
    const storm = particleStyles(360, 800, 'snow', { ...theme.defaults, density: 4, wind: -2 });
    expect(storm.length).toBe(4 * styles.length);
    expect(parseFloat(storm[0]!['--wind'])).toBeCloseTo(-172.8);
    expect(styles[0]?.['--wind']).toBe('0px');
    expect(particleStyles(7680, 4320, 'stars', { ...theme.defaults, density: 4 })).toHaveLength(112);
    expect(particleStyles(360, 800, 'none', theme.defaults)).toEqual([]);
  });

  it('не выводит украшения за границы предпросмотра, учитывает спокойный режим и отключение', async () => {
    const preferences = reactive({ ...theme.defaults });
    app = createApp(() => [
      h(HolidayEffects, { theme, preferences, preview: true }),
      h(HolidayLoader, { theme, preferences }),
      h(HolidayProgress, { theme, preferences, percent: 60 }),
    ]);
    document.body.append(host);
    app.mount(host);
    expect(host.querySelector('.holiday-drifts[aria-hidden="true"]')).toBeTruthy();
    expect(host.querySelectorAll('.slice')).toHaveLength(8);
    expect(host.querySelector('[role="progressbar"].candy')?.getAttribute('aria-valuenow')).toBe('60');
    preferences.mode = 'quiet';
    await nextTick();
    expect(host.querySelector('.holiday-scene, .moving')).toBeNull();
    expect(host.querySelector('.candy')).toBeTruthy();
    preferences.mode = 'off';
    await nextTick();
    expect(host.querySelector('.candy, .slice')).toBeNull();
    expect(host.querySelector('[role="progressbar"].plain')).toBeTruthy();
  });

  it('реагирует на системное уменьшение движения без перезагрузки', async () => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const matches = vi.spyOn(media, 'matches', 'get').mockReturnValue(true);
    app = createApp(HolidayEffects, { theme, preferences: theme.defaults });
    app.mount(host);
    await nextTick();
    expect(document.querySelector('.holiday-scene')).toBeNull();
    matches.mockReturnValue(false);
    media.dispatchEvent(new Event('change'));
    await nextTick();
    expect(document.querySelector('.holiday-scene')).toBeTruthy();
  });

  it('сбрасывает снег при сдвиге окна и убирает слой после закрытия', async () => {
    document.body.append(host);
    app = createApp(() => [h('div', { role: 'dialog' }), h(HolidayEffects, { theme, preferences: theme.defaults })]);
    app.mount(host);
    const dialog = host.querySelector('[role="dialog"]')!;
    const scene = document.querySelector('body > .holiday-scene')!;
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, buttons: 1 }));
    const drag = () => dialog.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1 }));
    drag();
    await nextTick();
    expect(scene.classList.contains('holiday-shake')).toBe(false);
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 30, 300, 150));
    drag();
    await nextTick();
    expect(scene.classList.contains('holiday-shake')).toBe(true);
    app.unmount();
    app = undefined;
    expect(document.querySelector('.holiday-scene')).toBeNull();
  });
});

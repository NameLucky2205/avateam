// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import BotRoutingFields from './BotRoutingFields.vue';
import type { BotRouting } from './channel-bots';

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

async function pickSelect(ariaLabel: string, optionText: string): Promise<void> {
  const trigger = host!.querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="${ariaLabel}"]`)!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await flush();
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent?.includes(optionText));
  expect(option, `Опция «${optionText}» должна присутствовать`).toBeTruthy();
  option!.focus();
  option!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await flush();
}

afterEach(() => { app?.unmount(); host?.remove(); app = undefined; host = undefined; });

describe('BotRoutingFields', () => {
  it('использует UI Kit Select для команды и проекта без нативных <select>', async () => {
    const routing = ref<BotRouting>({ teamId: null, projectId: null, assigneeIds: [] });
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      setup: () => () => h(BotRoutingFields, {
        modelValue: routing.value,
        'onUpdate:modelValue': (v: BotRouting) => { routing.value = v; },
        teams: [{ id: 10, name: 'Поддержка', isDefault: false, memberCount: 2 }],
        projects: [{ id: 77, title: 'Линия 1' }],
        people: [{ id: 5, name: 'Иван', login: 'ivan', role: 'member', kind: 'staff', status: 'active', type: 'user' }],
      }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('select')).toBeNull();
    await pickSelect('Команда для новых обращений', 'Команда «Поддержка»');
    expect(routing.value.teamId).toBe(10);
    await pickSelect('Проект новых обращений', 'Проект «Линия 1»');
    expect(routing.value.projectId).toBe(77);

    // Сброс обратно к значению по умолчанию
    await pickSelect('Команда для новых обращений', 'Команда по умолчанию');
    await pickSelect('Проект новых обращений', 'Без проекта');
    expect(routing.value.teamId).toBeNull();
    expect(routing.value.projectId).toBeNull();

    const opBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Иван')!;
    expect(opBtn.className).toContain('min-h-6');
    opBtn.click();
    await nextTick();
    expect(routing.value.assigneeIds).toEqual([5]);
  });
});

// Работа с DevSelect в тестах: список открывается с клавиатуры, пункты лежат в
// портале на document.body, поэтому искать их внутри экрана бесполезно.
import { nextTick } from 'vue';
import { t } from '@/i18n';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

const press = (el: Element, key: string): boolean =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));

const label = (el: Element): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

export type SelectTarget = string | HTMLButtonElement;

export function selectTrigger(target: SelectTarget): HTMLButtonElement {
  if (typeof target !== 'string') return target;
  const el = document.querySelector<HTMLButtonElement>(`[data-test="${target}"]`);
  if (!el) throw new Error(t('Нет списка {v0}', { v0: target }));
  return el;
}

/** Что сейчас выбрано — подпись на закрытом списке. */
export const selectText = (target: SelectTarget): string => label(selectTrigger(target));

export async function openSelect(target: SelectTarget): Promise<HTMLElement[]> {
  const trigger = selectTrigger(target);
  trigger.focus();
  press(trigger, 'Enter');
  await settle();
  const items = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
  if (items.length === 0) throw new Error(t('Список {v0} не открылся', { v0: typeof target === 'string' ? target : target.getAttribute('data-test') ?? 'select' }));
  return items;
}

export async function closeSelect(): Promise<void> {
  const list = document.querySelector('[role="listbox"]');
  if (list) press(list, 'Escape');
  await settle();
}

export const optionLabels = async (target: SelectTarget): Promise<string[]> => {
  const labels = (await openSelect(target)).map(label);
  await closeSelect();
  return labels;
};

export async function chooseOption(target: SelectTarget, text: string): Promise<void> {
  const items = await openSelect(target);
  const item = items.find((el) => label(el) === text);
  if (!item) throw new Error(t('Нет пункта «{v0}» среди: {v1}', { v0: text, v1: items.map(label).join(', ') }));
  item.focus();
  press(item, 'Enter');
  await settle();
}

// Быстрое оформление контакта из обращения: правила без сети.
import { requisiteError } from '@avateam/shared';
import { t } from '@/i18n';
//
// Звонок или сообщение с незнакомого номера заводит контакт, названный номером,
// и без организации. Форма просит только то, чего не хватает.

/** Название контакта — это номер телефона, а не имя: его стоит заменить. */
export function looksLikePhone(title: string | null | undefined): boolean {
  const text = String(title ?? '').trim();
  return text.length > 0 && /^\+?[\d\s().-]{5,}$/.test(text);
}

export interface QuickContactInput { currentTitle: string | null; name: string; counterpartyId: number | null }
export interface QuickContactPatch { title?: string; counterpartyId?: number }

/** Что отправить на сервер; null — менять нечего. Пустое имя прежнее название не стирает. */
export function quickContactPatch(input: QuickContactInput): QuickContactPatch | null {
  const name = input.name.trim();
  const patch: QuickContactPatch = {
    ...(name && name !== String(input.currentTitle ?? '').trim() ? { title: name } : {}),
    ...(input.counterpartyId != null ? { counterpartyId: input.counterpartyId } : {}),
  };
  return Object.keys(patch).length ? patch : null;
}

export interface NewOrganization { title: string; inn: string }

/** Что мешает создать организацию из быстрой формы; null — можно создавать. */
export function newOrganizationError(org: NewOrganization): string | null {
  if (org.title.trim().length < 2) return t('Укажите название организации');
  return org.inn.trim() ? requisiteError('inn', org.inn.trim()) : null;
}

/** Вид по умолчанию — как в основной форме «Создать контрагента»; ИП правится потом в карточке. */
// i18n-ignore — enum-значение поля `data.kind` для API
const DEFAULT_KIND = 'Компания';

/** Тело запроса на создание контрагента: пустой ИНН не отправляется. */
export function newOrganizationBody(org: NewOrganization): { objectTypeKey: 'counterparty'; title: string; data: Record<string, string> } {
  const inn = org.inn.trim();
  return { objectTypeKey: 'counterparty', title: org.title.trim(), data: { kind: DEFAULT_KIND, ...(inn ? { inn } : {}) } };
}

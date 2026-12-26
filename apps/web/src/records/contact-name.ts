import { t } from '@/i18n';
// Имя контакта-заглушка из ника мессенджера: «🧟», «.», «~», «...» (жучки №84,
// №138, №199). Импорт Planfix взял ник за имя у 71 контакта; новые такие имена
// больше не заводятся (ab125ee), а старые карточка и список показывали как имя —
// человека не узнать. Заглушкой считаем название, в котором нет двух букв или
// цифр подряд; вместо него показываем телефон или почту.

const REAL_NAME = /[\p{L}\p{N}]{2,}/u;

export function isPlaceholderName(title: string | null | undefined): boolean {
  return !REAL_NAME.test(title ?? '');
}

interface ContactLike {
  objectTypeKey: string;
  title: string | null;
  data?: Record<string, unknown> | null;
}

/** Чем узнать контакта без имени: телефон, почта, telegram — первое заполненное. */
export function contactReach(data: Record<string, unknown> | null | undefined): string {
  const d = data ?? {};
  const pick = (k: string): string => (typeof d[k] === 'string' ? (d[k] as string).trim() : '');
  return pick('phone') || pick('email') || pick('telegram');
}

/** Название для показа: у контакта с именем-заглушкой — «Без имени · телефон». */
export function contactDisplayName(rec: ContactLike): string {
  const title = rec.title ?? '';
  if (rec.objectTypeKey !== 'contact' || !isPlaceholderName(title)) return title;
  const reach = contactReach(rec.data);
  return reach ? t('Без имени · {v0}', { v0: reach }) : t('Без имени');
}

// Проверка формы «Создать контрагента» / «Изменить реквизиты» до отправки.
//
// Было (жучок №118): ИНН «12345», КПП «1» и телефон «abc» уходили на сервер и
// сохранялись, а ошибку почты показывал браузер — по-английски («Please include
// an '@'…»). Правила те же, что у сервера (shared/requisites.ts): сервер —
// защита, здесь — подсказка у поля, пока человек ещё в форме.

import { isEmail, phoneError, requisiteError } from '@avateam/shared';
import { t } from '@/i18n';

/** Ошибка значения поля формы контрагента или null. */
export function partyFieldError(key: string, raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (key === 'phone') return phoneError(value);
  if (key === 'email') return isEmail(value) ? null : t('Email: укажите адрес вида name@example.ru');
  return requisiteError(key, value);
}

/**
 * Ошибки по полям формы. При правке проверяются только изменённые поля:
 * перенесённая карточка с битым ИНН не должна мешать поправить ей телефон.
 */
export function partyFormErrors(
  draft: Readonly<Record<string, string>>,
  original: Readonly<Record<string, string>> | null,
  keys: readonly string[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const key of keys) {
    const value = draft[key] ?? '';
    if (original && value.trim() === (original[key] ?? '').trim()) continue;
    const message = partyFieldError(key, value);
    if (message) errors[key] = message;
  }
  return errors;
}

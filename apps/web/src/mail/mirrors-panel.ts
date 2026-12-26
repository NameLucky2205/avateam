/**
 * Свёрнут ли блок «Просмотр ящиков» в левой колонке почты.
 *
 * Блок нужен администратору изредка, а стоял над папками всегда развёрнутым:
 * подсказка, список ящиков и кнопка занимали пол-экрана. Теперь по умолчанию
 * свёрнут, выбор помнится в браузере — это удобство, а не данные, поэтому
 * недоступное хранилище (приватное окно) просто даёт «свёрнут».
 */
export const MIRRORS_OPEN_KEY = 'avateam.mail.mirrors-open';

export function readMirrorsOpen(storage: Pick<Storage, 'getItem'>): boolean {
  try {
    return storage.getItem(MIRRORS_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeMirrorsOpen(storage: Pick<Storage, 'setItem'>, open: boolean): void {
  try {
    storage.setItem(MIRRORS_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Не запомнили — блок просто откроется свёрнутым в следующий раз.
  }
}

// Доступность звонка одна на сотрудника: спрашиваем сервер один раз, а не из
// каждой кнопки «Позвонить» в списке. Ответ привязан к сессии входа: после
// выхода и входа другим человеком в той же вкладке он спрашивается заново.
// «Сейчас нельзя» (АТС недоступна, добавочный ещё не заведён) живёт минуту —
// иначе кнопка не появилась бы до перезагрузки страницы.
import { ref } from 'vue';
import { api } from '../api';
import type { CallAvailability } from './call-tools';

const UNAVAILABLE_TTL_MS = 60_000;
const availability = ref<CallAvailability | null>(null);
let loading: Promise<void> | null = null;
let owner: string | null = null;
let expiresAt = Infinity;

const session = (): string => { try { return localStorage.getItem('avateam.token') ?? ''; } catch { return ''; } };

export function useCallBack() {
  const current = session();
  if (owner !== current || Date.now() >= expiresAt) { resetCallBack(); owner = current; }
  if (!loading) {
    loading = Promise.resolve().then(() => api.callAvailability()).then((value) => {
      if (owner !== current) return;
      availability.value = value;
      expiresAt = value.available ? Infinity : Date.now() + UNAVAILABLE_TTL_MS;
    })
      // Не узнали — кнопки нет; следующий показ спросит снова.
      .catch(() => { if (owner === current) loading = null; });
  }
  return { availability };
}

/** Сброс: смена пользователя, истёкший ответ, тесты. */
export function resetCallBack(): void { availability.value = null; loading = null; owner = null; expiresAt = Infinity; }

/**
 * Счётчик непрочитанных писем для шапки.
 *
 * Жучок №67: «в хедере на почте нужен стикер с количеством непрочтенных
 * сообщений (как на iOS)». До этого узнать о новом письме можно было, только
 * зайдя в раздел: почта — единственное место, куда приходят снаружи, и не
 * заметить письмо здесь дороже, чем пропустить уведомление.
 *
 * Отдельный маленький стор, а не поле use-mail: тот поднимается вместе со всем
 * разделом почты (ящики, письма, фильтры), а шапке нужно одно число, и нужно
 * оно всегда — даже когда почту в этой сессии не открывали.
 */
import { ref, watch } from 'vue';
import { api } from '../api';
import { currentUser, token } from '../auth';

/** Непрочитанных во всех ящиках. 0 — либо всё прочитано, либо счёт неизвестен. */
export const mailUnread = ref(0);

/**
 * Как часто спрашиваем сервер. Минута — компромисс: письмо замечают почти
 * сразу, а лишний запрос раз в минуту на фоне остальной работы незаметен.
 */
const POLL_MS = 60_000;

let timer: ReturnType<typeof setInterval> | null = null;
// Номер сессии/запуска опроса: ответы accountStats() от прошлой сессии или
// после stopMailUnread() отбрасываются (#503).
let sessionEpoch = 0;

watch([token, () => currentUser?.value?.id], () => {
  sessionEpoch += 1;
  mailUnread.value = 0;
}, { flush: 'sync' });

/** Подставить уже посчитанное — раздел почты знает число раньше опроса. */
export function setMailUnread(n: number): void {
  mailUnread.value = Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

async function refresh(): Promise<void> {
  const reqToken = token.value;
  if (!reqToken) return;
  const reqEpoch = sessionEpoch;
  const reqUserId = currentUser?.value?.id;
  try {
    const stats = await api.mail.accountStats();
    if (
      reqEpoch !== sessionEpoch
      || token.value !== reqToken
      || currentUser?.value?.id !== reqUserId
    ) return;
    setMailUnread(stats.all.unread);
  } catch {
    /*
     * Молчим намеренно: счётчик в шапке — не то место, где показывают ошибку
     * сети. Прежнее число остаётся на экране до следующего удачного опроса —
     * и это честнее, чем нарисовать ноль, которого никто не проверял.
     */
  }
}

/** Начать следить. Повторный вызов не плодит таймеров. */
export function startMailUnread(): void {
  /*
   * Уже следим — ничего не делаем, и сервер не дёргаем. Раньше повторный вызов
   * сразу обновлял счётчик: при открытии приложения его зовут onMounted и
   * watch(currentUser) после refreshMe, и /api/mail/account-stats уходил
   * дважды на каждую загрузку страницы (прод, 07.11.2026).
   */
  if (timer) return;
  void refresh();
  timer = setInterval(() => void refresh(), POLL_MS);
}

/** Перестать следить (выход из системы). */
export function stopMailUnread(): void {
  sessionEpoch += 1;
  if (timer) clearInterval(timer);
  timer = null;
  mailUnread.value = 0;
}

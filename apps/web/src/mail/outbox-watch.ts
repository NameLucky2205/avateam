// Слежение за «Исходящими»: перечитывать, пока там есть письма.
//
// Жалоба 10.11.2026 «опять не уходит письмо»: письмо ушло через 17 секунд после
// «Отправить», но открытые «Исходящие» никто не перечитывал — оно висело на
// экране, и счётчик «Исходящие 1» тоже. Единственное повторное чтение через
// 15 секунд жило в окне отмены и при выключенной задержке не делалось вовсе.
//
// Стало: после отправки, «Остановить» и при входе в «Исходящие» папка
// перечитывается раз в OUTBOX_POLL_MS, пока письма не уйдут. Письмо, которое
// не уходит (ошибка отправки), опрос вечно не держит — OUTBOX_WATCH_MS.

/** Как часто перечитывать: воркер сервера разбирает очередь раз в 5 секунд. */
export const OUTBOX_POLL_MS = 5_000;
/** Сколько следить после последнего повода: задержка до 60 с плюс запас на отправку. */
export const OUTBOX_WATCH_MS = 3 * 60_000;

export interface OutboxWatch {
  /** Повод следить: отправили письмо, остановили его, открыли «Исходящие». */
  touch: () => void;
  /** Перестать следить (уход из почты). */
  stop: () => void;
}

/**
 * refresh перечитывает то, что видно, и отвечает, сколько писем ещё в
 * «Исходящих». Ошибка (сеть моргнула) опрос не обрывает — следующий шаг по
 * расписанию; ошибку показывать не нам, а ей самой незачем повторяться тостом
 * каждые 5 секунд.
 */
export function createOutboxWatch(refresh: () => Promise<number>, now: () => number = Date.now): OutboxWatch {
  let deadline = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = (): void => {
    timer = setTimeout(() => { void step(); }, OUTBOX_POLL_MS);
  };

  async function step(): Promise<void> {
    timer = null;
    let left = 1;
    try {
      left = await refresh();
    } catch {
      // Письмо могло и уйти — узнаем на следующем шаге.
    }
    // Пока шёл запрос, touch мог уже поставить следующий шаг — второй не нужен.
    if (left > 0 && now() < deadline && timer == null) schedule();
  }

  return {
    touch: () => {
      deadline = now() + OUTBOX_WATCH_MS;
      if (timer == null) schedule();
    },
    stop: () => {
      deadline = 0;
      if (timer != null) clearTimeout(timer);
      timer = null;
    },
  };
}

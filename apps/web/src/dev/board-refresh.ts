/*
 * Доска сама догоняет изменения из других вкладок и от коллег.
 *
 * Было (GitLab #108, QA 19.10.2026): «Тест доска» открыта в двух вкладках; во
 * вкладке A карточку перенесли «В работе» → «На проверке» → «Готово», а во
 * вкладке B она так и висела «На проверке» — открытая панель карточки уже
 * говорила «Выполнена». Карточки грузились только по действию человека.
 *
 * Стало: доска перечитывает карточки тихо — раз в 20 секунд на видимой
 * вкладке, сразу при возврате на неё и при фокусе окна (useVisiblePolling).
 *
 * Тихая перечитка не должна ломать то, что человек делает сейчас. Свой перенос
 * доска показывает сразу, не дожидаясь сервера; ответ фоновой перечитки,
 * начатой до этого переноса, вернул бы карточку на старое место, пока сервер
 * не ответил. Сторож ниже отбрасывает такие ответы: пока идёт своя правка, и
 * если она началась после того, как фоновая перечитка ушла в сеть.
 */

export interface RefreshGuard {
  /** Своя правка пошла: ответы фоновых перечиток, начатых раньше, устарели. */
  begin(): void;
  /** Своя правка закончилась (успешно или нет). */
  end(): void;
  /** Можно ли сейчас начинать фоновую перечитку. */
  idle(): boolean;
  /** Отметка на момент начала фоновой перечитки. */
  mark(): number;
  /** Ответ фоновой перечитки, начатой с отметкой mark, ещё годится. */
  fresh(mark: number): boolean;
}

export function createRefreshGuard(): RefreshGuard {
  let epoch = 0;
  let inFlight = 0;
  return {
    begin() { epoch += 1; inFlight += 1; },
    end() { inFlight = Math.max(0, inFlight - 1); epoch += 1; },
    idle() { return inFlight === 0; },
    mark() { return epoch; },
    fresh(mark) { return inFlight === 0 && mark === epoch; },
  };
}

/**
 * Как часто видимая доска перечитывает карточки.
 *
 * Было 20 секунд, и каждый раз — карточки вместе со сводкой, которая
 * заново собирала те же карточки на сервере; на доске в 504 карточки это
 * кончалось 504 Gateway Timeout (аудит 22.10.2026). Чужая правка за полминуты
 * доезжает так же — а при возврате на вкладку доска перечитывается сразу.
 */
export const BOARD_REFRESH_MS = 30_000;

/** Возврат на вкладку и фокус окна приходят парой — перечитываем один раз. */
export const BOARD_REFRESH_MIN_GAP_MS = 15_000;

interface BoardShape { kind: string; closedAt: string | null }

/**
 * Нужна ли доске сводка: она показывается у спринта (очки, burndown, окно
 * «Закрыть спринт») и у закрытой доски (итог закрытия, GitLab #139). Обычной
 * открытой доске её не показывают — и не запрашивают.
 */
export function boardNeedsSummary(board: BoardShape | null | undefined): boolean {
  return board != null && (board.kind === 'sprint' || board.closedAt != null);
}

/** Закрытая доска только для чтения: опрашивать её незачем. */
export function boardPolls(board: BoardShape | null | undefined): boolean {
  return board != null && board.closedAt == null;
}

/**
 * Не чаще раза в minGap и не внахлёст: пока предыдущая перечитка в сети,
 * новая не уходит (медленная доска иначе копила бы запросы в очереди).
 */
export function createRefreshThrottle(minGapMs: number, now: () => number = Date.now) {
  let last = -Infinity;
  let inFlight = false;
  return {
    /** Можно ли начинать перечитку; true — отметка поставлена. */
    take(): boolean {
      if (inFlight || now() - last < minGapMs) return false;
      inFlight = true;
      last = now();
      return true;
    },
    done(): void { inFlight = false; },
  };
}

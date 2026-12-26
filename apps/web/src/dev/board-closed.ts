import { t } from '@/i18n';
/*
 * Закрытая задача на доске: колонка и статус — две правды, и видны обе.
 *
 * Жучок №134: карточки закрытых задач стояли в «Бэклоге» и «В работе» — их так
 * разложил импорт, а автоперенос по статусу у досок выключен по решению
 * владельца (жучок №75: закрытие задачи не должно само двигать
 * карточку). Закрытость проверяли только по колонке «Готово» и ключу 'done',
 * поэтому отменённая задача в «Бэклоге» выглядела рабочей: просрочка
 * «2481 день», кружок «Выполнить задачу» и ни слова о том, что её отменили.
 *
 * Колонку за человека не двигаем — это решение владельца. Но статус на карточке
 * показываем честно, а «ложную загрузку» колонки — числом рядом со счётчиком.
 *
 * Чистые функции без Vue: проверяются тестами (board-closed.test.ts).
 */

/** Минимум для признаков закрытости: статус задачи. */
export interface ClosableCard {
  statusKey: string | null;
  statusName?: string | null;
  /** false — статус конечный (выполнена, отменена); null — статуса нет. */
  statusActive: boolean | null;
}

/** Минимум колонки: что она значит и в какой статус переводит. */
export interface StageColumn {
  stage: string;
  statusKey: string | null;
}

/** Стадии, в которых карточке и положено быть закрытой. */
const CLOSED_STAGES: ReadonlySet<string> = new Set(['done', 'cancelled']);

/**
 * Задача закрыта: лежит в «Готово»/«Отменено» или её статус конечный — где бы
 * ни стояла карточка.
 *
 * Ключ 'done' проверяем отдельно от признака активности: старый ответ сервера
 * мог прийти без statusActive, а выполненную задачу рабочей считать нельзя.
 */
export function isClosedCard(card: ClosableCard, column: StageColumn | null | undefined): boolean {
  if (column && CLOSED_STAGES.has(column.stage)) return true;
  return card.statusActive === false || card.statusKey === 'done';
}

/**
 * Подпись конечного статуса на карточке — когда колонка о нём молчит или спорит
 * с ним. null — подпись не нужна.
 *
 * В «Готово» у выполненной подписи нет: колонка уже сказала то же самое.
 * Отменённая в «Готово» подписывается — «сделали» и «отменили» разные исходы.
 */
export function closedStatusBadge(card: ClosableCard, column: StageColumn | null | undefined): string | null {
  if (card.statusActive !== false) return null;
  if (column) {
    if (column.statusKey != null && column.statusKey === card.statusKey) return null;
    if (CLOSED_STAGES.has(column.stage) && column.stage === card.statusKey) return null;
  }
  return card.statusName?.trim() || t('Закрыта');
}

/**
 * Сколько закрытых задач лежит в колонке, которая обещает работу.
 *
 * Это и есть «ложная загрузка» из жучка №134: «Бэклог» со 117 карточками, из
 * которых в работе две. В «Готово» и «Отменено» закрытые на своём месте — там
 * ноль.
 */
export function closedInOpenColumn(
  cards: ReadonlyArray<ClosableCard & { columnId: number }>,
  column: StageColumn & { id: number },
): number {
  if (CLOSED_STAGES.has(column.stage)) return 0;
  return cards.filter((c) => c.columnId === column.id && c.statusActive === false).length;
}

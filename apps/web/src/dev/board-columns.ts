import { i18n, t } from '@/i18n';
/**
 * Колонка доски: что она значит и какой у неё предел. Одни правила для меню
 * колонки на доске и для «Настроек проекта» (GitLab #397).
 */

/**
 * Стадии колонки. Названия человеческие: в базе это ключи backlog/active/…,
 * но человек выбирает не ключ, а смысл — что колонка значит на доске.
 */
export const COLUMN_STAGES = [
  { value: 'backlog', label: i18n('Бэклог — ещё не взяли') },
  { value: 'active', label: i18n('В работе') },
  { value: 'waiting', label: i18n('Ожидание — ждём ответа') },
  { value: 'review', label: i18n('На проверке') },
  { value: 'done', label: i18n('Готово') },
  { value: 'cancelled', label: i18n('Отменено') },
] as const;

export type ColumnStage = (typeof COLUMN_STAGES)[number]['value'];

const STAGE_SHORT_LABELS: Record<ColumnStage, string> = {
  backlog: i18n('Бэклог'),
  active: i18n('В работе'),
  waiting: i18n('Ожидание'),
  review: i18n('На проверке'),
  done: i18n('Готово'),
  cancelled: i18n('Отменено'),
};

export interface ColumnStageMismatch {
  expected: ColumnStage;
  expectedLabel: string;
  actualLabel: string;
  message: string;
}

/**
 * Соответствие названия колонки её ожидаемому значению (GitLab #408).
 * Порядок важен: сначала проверяем составные и более узкие формулировки
 * («Готово к проверке» → review, «Готово к работе» → backlog), чтобы не ловить
 * ложных совпадений с общим словом «Готово» или «Работа».
 */
const STAGE_PATTERNS: ReadonlyArray<{ stage: ColumnStage; re: RegExp }> = [
  {
    stage: 'cancelled',
    re: /(?:^| )(?:отмен\p{L}*|отклон\p{L}*|не будем|не делать|архив\p{L}*|дубл\p{L}*|cancel\p{L}*|reject\p{L}*|wontfix|won t do|wont do|dropped|archive\p{L}*)(?: |$)/u,
  },
  {
    stage: 'review',
    re: /(?:^| )(?:проверк\p{L}*|ревью|ретест\p{L}*|тестирован\p{L}*|на тесте|в тесте|приемк\p{L}*|qa|review|retest|testing|verify|verification)(?: |$)/u,
  },
  {
    stage: 'waiting',
    re: /(?:^| )(?:ожидан\p{L}*|ждем|ждет|на пауз\p{L}*|пауза|отложен\p{L}*|заблокирован\p{L}*|в блоке|блокер\p{L}*|на удержан\p{L}*|wait\p{L}*|blocked|on hold|paused)(?: |$)/u,
  },
  {
    stage: 'backlog',
    re: /(?:^| )(?:бэклог\p{L}*|беклог\p{L}*|очеред\p{L}*|новые|новая|входящ\p{L}*|к работе|к разработке|готово к работе|готово к спринту|готово в работу|запланирован\p{L}*|в планах|идеи|на разбор\p{L}*|триаж\p{L}*|backlog|todo|to do|inbox|triage|planned|new|ready for dev|ready for work|ready for sprint|ready to start|ready(?! (?:for|to)(?: |$)))(?: |$)/u,
  },
  {
    stage: 'active',
    re: /(?:^| )(?:в работе|в процессе|делаем|делается|разработка|в разработке|исполнение|в исполнении|in progress|doing|active|wip|development|in dev)(?: |$)/u,
  },
  {
    stage: 'done',
    re: /(?:^| )(?:готово(?! (?:к|в|на|для)(?: |$))|выполнен\p{L}*|завершен\p{L}*|закрыт\p{L}*|сделан\p{L}*|в проде|в продакш\p{L}*|done|completed|closed|finished|shipped)(?: |$)/u,
  },
];

function normalizeColumnName(name: string): string {
  return name.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Определить очевидную стадию по названию колонки; null — название нейтральное или двусмысленное. */
export function inferColumnStage(name: string): ColumnStage | null {
  const normalized = normalizeColumnName(name);
  if (!normalized) return null;
  for (const { stage, re } of STAGE_PATTERNS) {
    if (re.test(normalized)) return stage;
  }
  return null;
}

/** Проверить, спорит ли название колонки с её выбранным значением (стадией). */
export function columnStageMismatch(name: string, stage: string): ColumnStageMismatch | null {
  const expected = inferColumnStage(name);
  if (!expected || expected === stage) return null;
  const expectedLabel = t(STAGE_SHORT_LABELS[expected]);
  const actualRaw = (STAGE_SHORT_LABELS as Record<string, string>)[stage];
  const actualLabel = actualRaw ? t(actualRaw) : stage;
  return {
    expected,
    expectedLabel,
    actualLabel,
    message: t('Название похоже на «{v0}», а значение колонки — «{v1}»', { v0: expectedLabel, v1: actualLabel }),
  };
}

/** Предел задач из поля ввода: пусто — предела нет (null), негодное — undefined. */
export function parseWipLimit(raw: string): number | null | undefined {
  if (raw.trim() === '') return null;
  const limit = Number(raw);
  return Number.isInteger(limit) && limit >= 1 ? limit : undefined;
}

/** Порядок после сдвига колонки на шаг влево (-1) или вправо (1); null — двигать некуда. */
export function shiftColumn(order: readonly number[], id: number, step: -1 | 1): number[] | null {
  const from = order.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= order.length) return null;
  const next = [...order];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

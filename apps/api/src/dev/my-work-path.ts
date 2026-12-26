// Шаг пути задачи для экрана «Моя работа» (GitLab #388): чистые правила без базы.
//
// Путь = три шага работы + этапы выкладки. Статус ставит человек (GitLab #384),
// поэтому выкладка двигает точку только у задачи, которая уже на проверке или
// закрыта: вернули на доработку — путь показывает «В работе», где бы ни был код.

/** Что известно о коде задачи. */
export interface PathCode {
  /** Этапы схемы выкладки проекта по порядку; null — схемы нет. */
  stages: readonly string[] | null;
  /** Докуда дошёл код по схеме: имя этапа. */
  reached: string | null;
  /** Весь код на последнем этапе. */
  live: boolean;
  /** Последний этап схемы — прод: у проекта с одним тестовым стендом «доехало» ещё не значит «на проде». */
  endsOnProd: boolean;
  /** Виды стендов, куда код выкладывали, когда схемы нет: prod, test… */
  delivered: readonly string[];
}

export interface PathInput {
  open: boolean;
  statusKey: string | null;
  columnStage: string | null;
  code: PathCode;
}

export interface WorkPath {
  steps: string[];
  /** Номер текущего шага с нуля. */
  current: number;
}

const WORK_STEPS = ['К работе', 'В работе', 'На проверке'] as const;
const REVIEW = 2;

/** Шаг до выкладки: статус и колонка говорят об одном, но колонка бывает без статуса — берём дальний. */
function workStep(input: PathInput): number {
  if (!input.open || input.statusKey === 'review' || input.columnStage === 'review') return REVIEW;
  return input.statusKey === 'in_progress' || input.columnStage === 'active' || input.columnStage === 'waiting' ? 1 : 0;
}

/** Работа сдана: задача на проверке или закрыта. До этого выкладка — не повод считать её доехавшей. */
export function isHandedOver(input: PathInput): boolean {
  return workStep(input) === REVIEW;
}

/** Код на проде: по схеме — весь, без схемы — была удачная выкладка на прод. */
export function isOnProd(code: PathCode): boolean {
  return code.stages ? code.live && code.endsOnProd : code.delivered.includes('prod');
}

export function workPath(input: PathInput): WorkPath {
  const { code } = input;
  const step = workStep(input);
  let tail: string[];
  let reached = -1;
  if (code.stages?.length) {
    tail = [...code.stages];
    reached = code.live ? tail.length - 1 : code.reached ? tail.indexOf(code.reached) : -1;
  } else if (code.delivered.length) {
    // Схемы нет: показываем только то, что GitLab и правда сообщил о выкладках.
    tail = code.delivered.includes('test') ? ['На тесте', 'На проде'] : ['На проде'];
    reached = code.delivered.includes('prod') ? tail.length - 1 : code.delivered.includes('test') ? 0 : -1;
  } else {
    tail = ['Готово'];
  }
  // Закрыта, а выкладок нет: закрытие — решение человека, путь кончается на «Готово».
  if (!input.open && reached < 0) {
    tail = ['Готово'];
    reached = 0;
  }
  return {
    steps: [...WORK_STEPS, ...tail],
    current: step < REVIEW ? step : REVIEW + 1 + reached,
  };
}

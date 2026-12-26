// Словарь раздела «Разработка» (GitLab #420): единый источник определений
// для встроенной статьи («Словарь») и контекстных подсказок ⓘ на экранах.
// Определения сверены с docs/modules/dev/target-architecture.md (§§2–3) и glossary.md.
import { ref } from 'vue';

export type DevGlossaryKey =
  | 'product'
  | 'project'
  | 'release'
  | 'milestone'
  | 'sprint'
  | 'flow'
  | 'epic'
  | 'idea'
  | 'intake'
  | 'backlog'
  | 'task'
  | 'board'
  | 'environment'
  | 'status'
  | 'unplanned';

export interface DevGlossaryTerm {
  key: DevGlossaryKey;
  term: string;
  short: string;
  rule: string;
  screens: string;
}

export const DEV_GLOSSARY: readonly DevGlossaryTerm[] = [
  {
    key: 'product',
    term: 'Продукт',
    short: 'То, что выпускаем: Team ERP, веб-сервисы и другие системы.',
    rule: 'Продукт владеет релизами, версиями и схемой выкладки; может состоять из одного проекта («Сам продукт») или нескольких.',
    screens: 'Проекты, Релизы',
  },
  {
    key: 'project',
    term: 'Проект',
    short: 'Часть продукта со своим кодом, бэклогом, досками и командой.',
    rule: 'Проект разработки — обычный проект ERP с включённым разделом «Код».',
    screens: 'Проекты, Обзор, Настройки',
  },
  {
    key: 'release',
    term: 'Релиз',
    short: 'Версия продукта с бизнес-задачей, номером версии и сроком.',
    rule: 'Принадлежит продукту и может объединять задачи нескольких проектов. В GitLab ему соответствует Milestone.',
    screens: 'Релизы, Моя работа',
  },
  {
    key: 'milestone',
    term: 'Веха',
    short: 'Контрольная точка с датой и критерием достижения внутри релиза.',
    rule: 'Слово «милстоун» в интерфейсе не используем.',
    screens: 'Релизы, Бэклог',
  },
  {
    key: 'sprint',
    term: 'Спринт',
    short: 'Отрезок работы команды с датами, целью и ёмкостью.',
    rule: 'Отвечает на «когда делаем», а релиз — на «что выпускаем». На доске одновременно идёт не более одного спринта.',
    screens: 'Спринт, Бэклог, Моя работа',
  },
  {
    key: 'flow',
    term: 'Поток',
    short: 'Доска команды без спринтов с ограничением одновременной работы (WIP).',
    rule: 'Используется командами с непрерывной очередью: DevOps, дизайн, поддержка.',
    screens: 'Поток',
  },
  {
    key: 'epic',
    term: 'Эпик',
    short: 'Крупная работа внутри релиза на несколько спринтов.',
    rule: 'Делится на обычные задачи и существует только в «Разработке».',
    screens: 'Релизы, Бэклог',
  },
  {
    key: 'idea',
    term: 'Замысел',
    short: 'Идея или продуктовая гипотеза до постановки задач.',
    rule: 'После решения «делаем» превращается в эпик и задачи в релизе.',
    screens: 'Замыслы',
  },
  {
    key: 'intake',
    term: 'Разбор',
    short: 'Входящие находки из GitLab, почты, обращений и от агентов, ещё не принятые в работу.',
    rule: 'Всегда с дежурным. Отсюда задача уходит в бэклог, склеивается с дублем или отклоняется с причиной.',
    screens: 'Разбор',
  },
  {
    key: 'backlog',
    term: 'Бэклог',
    short: 'Упорядоченная очередь принятых задач проекта.',
    rule: 'Один на проект; здесь задача получает оценку, веху/релиз и переходит в спринт.',
    screens: 'Бэклог',
  },
  {
    key: 'task',
    term: 'Задача',
    short: 'Единица работы одного человека в одном проекте.',
    rule: 'Одна сущность на всю ERP: в «Задачах» и в «Разработке» открывается одна и та же запись.',
    screens: 'Все экраны',
  },
  {
    key: 'board',
    term: 'Доска',
    short: 'Вид на задачи по колонкам, а не место хранения.',
    rule: 'У каждой колонки есть смысл (шаг пути) — от него зависят завершение задачи, аналитика и отчёты.',
    screens: 'Спринт / Поток, Настройки',
  },
  {
    key: 'environment',
    term: 'Окружение',
    short: 'Место, где крутится код: тест, предпрод, прод.',
    rule: 'Задаётся схемой выкладки; факт выкладки из GitLab сам двигает шаг пути задачи.',
    screens: 'Код и выкладка, Настройки',
  },
  {
    key: 'status',
    term: 'Статус и итог',
    short: 'Статус показывает, где задача сейчас; итог — чем закончилась.',
    rule: 'Слово «этап» в «Разработке» не используем: у задачи — статус, у релиза — состояние.',
    screens: 'Карточка задачи, Доска',
  },
  {
    key: 'unplanned',
    term: 'Вне плана',
    short: 'Задача, добавленная в спринт после его запуска.',
    rule: 'Фиксируется, кто принял решение, причина и какие задачи она вытеснила из спринта.',
    screens: 'Спринт, Карточка задачи',
  },
] as const;

const BY_KEY = new Map<DevGlossaryKey, DevGlossaryTerm>(DEV_GLOSSARY.map((item) => [item.key, item]));

export function glossaryTerm(key: DevGlossaryKey): DevGlossaryTerm {
  return BY_KEY.get(key)!;
}

export function filterGlossary(query: string): DevGlossaryTerm[] {
  const q = query.trim().toLowerCase().replace(/ё/g, 'е');
  if (!q) return [...DEV_GLOSSARY];
  return DEV_GLOSSARY.filter((item) =>
    `${item.term} ${item.short} ${item.rule} ${item.screens}`.toLowerCase().replace(/ё/g, 'е').includes(q),
  );
}

/** Состояние общего окна словаря: открыть его может кнопка в шапке или любая подсказка ⓘ. */
export const glossaryOpen = ref(false);
export const glossaryActiveKey = ref<DevGlossaryKey | null>(null);

export function openGlossary(term?: DevGlossaryKey): void {
  glossaryActiveKey.value = term ?? null;
  glossaryOpen.value = true;
}

export function closeGlossary(): void {
  glossaryOpen.value = false;
}

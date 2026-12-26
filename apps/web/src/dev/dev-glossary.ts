// Словарь раздела «Разработка» (GitLab #420): единый источник определений
// для встроенной статьи («Словарь») и контекстных подсказок ⓘ на экранах.
// Определения сверены с docs/modules/dev/target-architecture.md (§§2–3) и glossary.md.
import { ref } from 'vue';
import { i18n, t } from '@/i18n';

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
    term: i18n('Продукт'),
    short: i18n('То, что выпускаем: Team ERP, веб-сервисы и другие системы.'),
    rule: i18n('Продукт владеет релизами, версиями и схемой выкладки; может состоять из одного проекта («Сам продукт») или нескольких.'),
    screens: i18n('Проекты, Релизы'),
  },
  {
    key: 'project',
    term: i18n('Проект'),
    short: i18n('Часть продукта со своим кодом, бэклогом, досками и командой.'),
    rule: i18n('Проект разработки — обычный проект ERP с включённым разделом «Код».'),
    screens: i18n('Проекты, Обзор, Настройки'),
  },
  {
    key: 'release',
    term: i18n('Релиз'),
    short: i18n('Версия продукта с бизнес-задачей, номером версии и сроком.'),
    rule: i18n('Принадлежит продукту и может объединять задачи нескольких проектов. В GitLab ему соответствует Milestone.'),
    screens: i18n('Релизы, Моя работа'),
  },
  {
    key: 'milestone',
    term: i18n('Веха'),
    short: i18n('Контрольная точка с датой и критерием достижения внутри релиза.'),
    rule: i18n('Слово «милстоун» в интерфейсе не используем.'),
    screens: i18n('Релизы, Бэклог'),
  },
  {
    key: 'sprint',
    term: i18n('Спринт'),
    short: i18n('Отрезок работы команды с датами, целью и ёмкостью.'),
    rule: i18n('Отвечает на «когда делаем», а релиз — на «что выпускаем». На доске одновременно идёт не более одного спринта.'),
    screens: i18n('Спринт, Бэклог, Моя работа'),
  },
  {
    key: 'flow',
    term: i18n('Поток'),
    short: i18n('Доска команды без спринтов с ограничением одновременной работы (WIP).'),
    rule: i18n('Используется командами с непрерывной очередью: DevOps, дизайн, поддержка.'),
    screens: i18n('Поток'),
  },
  {
    key: 'epic',
    term: i18n('Эпик'),
    short: i18n('Крупная работа внутри релиза на несколько спринтов.'),
    rule: i18n('Делится на обычные задачи и существует только в «Разработке».'),
    screens: i18n('Релизы, Бэклог'),
  },
  {
    key: 'idea',
    term: i18n('Замысел'),
    short: i18n('Идея или продуктовая гипотеза до постановки задач.'),
    rule: i18n('После решения «делаем» превращается в эпик и задачи в релизе.'),
    screens: i18n('Замыслы'),
  },
  {
    key: 'intake',
    term: i18n('Разбор'),
    short: i18n('Входящие находки из GitLab, почты, обращений и от агентов, ещё не принятые в работу.'),
    rule: i18n('Всегда с дежурным. Отсюда задача уходит в бэклог, склеивается с дублем или отклоняется с причиной.'),
    screens: i18n('Разбор'),
  },
  {
    key: 'backlog',
    term: i18n('Бэклог'),
    short: i18n('Упорядоченная очередь принятых задач проекта.'),
    rule: i18n('Один на проект; здесь задача получает оценку, веху/релиз и переходит в спринт.'),
    screens: i18n('Бэклог'),
  },
  {
    key: 'task',
    term: i18n('Задача'),
    short: i18n('Единица работы одного человека в одном проекте.'),
    rule: i18n('Одна сущность на всю ERP: в «Задачах» и в «Разработке» открывается одна и та же запись.'),
    screens: i18n('Все экраны'),
  },
  {
    key: 'board',
    term: i18n('Доска'),
    short: i18n('Вид на задачи по колонкам, а не место хранения.'),
    rule: i18n('У каждой колонки есть смысл (шаг пути) — от него зависят завершение задачи, аналитика и отчёты.'),
    screens: i18n('Спринт / Поток, Настройки'),
  },
  {
    key: 'environment',
    term: i18n('Окружение'),
    short: i18n('Место, где крутится код: тест, предпрод, прод.'),
    rule: i18n('Задаётся схемой выкладки; факт выкладки из GitLab сам двигает шаг пути задачи.'),
    screens: i18n('Код и выкладка, Настройки'),
  },
  {
    key: 'status',
    term: i18n('Статус и итог'),
    short: i18n('Статус показывает, где задача сейчас; итог — чем закончилась.'),
    rule: i18n('Слово «этап» в «Разработке» не используем: у задачи — статус, у релиза — состояние.'),
    screens: i18n('Карточка задачи, Доска'),
  },
  {
    key: 'unplanned',
    term: i18n('Вне плана'),
    short: i18n('Задача, добавленная в спринт после его запуска.'),
    rule: i18n('Фиксируется, кто принял решение, причина и какие задачи она вытеснила из спринта.'),
    screens: i18n('Спринт, Карточка задачи'),
  },
] as const;

const BY_KEY = new Map<DevGlossaryKey, DevGlossaryTerm>(DEV_GLOSSARY.map((item) => [item.key, item]));

function translateTerm(item: DevGlossaryTerm): DevGlossaryTerm {
  return {
    key: item.key,
    term: t(item.term),
    short: t(item.short),
    rule: t(item.rule),
    screens: t(item.screens),
  };
}

export function glossaryTerm(key: DevGlossaryKey): DevGlossaryTerm {
  return translateTerm(BY_KEY.get(key)!);
}

export function filterGlossary(query: string): DevGlossaryTerm[] {
  const translated = DEV_GLOSSARY.map(translateTerm);
  const q = query.trim().toLowerCase().replace(/ё/g, 'е');
  if (!q) return translated;
  return translated.filter((item) =>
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

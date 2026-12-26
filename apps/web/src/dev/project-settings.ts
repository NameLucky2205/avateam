/**
 * Разделы экрана «Настройки проекта» (GitLab #397). Чистые правила без Vue.
 *
 * Раздел есть, только если за ним стоит работающая настройка. «Готовность к
 * спринту», «Поля, метки, компоненты» и «Уведомления» из макета появятся вместе
 * со своими настройками: сейчас их в проекте нет, а пустой пункт — обещание.
 */
import type { ProjectVisibilityInfo } from '@avateam/shared';
import type { ProjectCodeMode, ProjectMember } from '../api/boards';

export const SETTINGS_SECTIONS = [
  { key: 'about', label: 'Основное', hint: 'Название, описание, тип, ключ задач и кто видит проект' },
  { key: 'team', label: 'Команда и роли', hint: 'Кто работает над проектом и чем занят. Роль доступа и прав не меняет' },
  { key: 'board', label: 'Доска и колонки', hint: 'Колонки создаёте вы. У каждой указано, какой шаг пути она значит' },
  { key: 'automation', label: 'Автоматизация', hint: 'Правила, по которым карточки двигаются и закрываются сами' },
  { key: 'intake', label: 'Разбор', hint: 'Кому по очереди достаются новые задачи из GitLab' },
  { key: 'code', label: 'Код и репозиторий', hint: 'Где лежит код и какие репозитории относятся к проекту' },
  { key: 'deploy', label: 'Окружения и выкладка', hint: 'Этапы до прода, ветки, окружения и когда задача «На проверке»' },
  { key: 'history', label: 'История изменений', hint: 'Сдвиги сроков, вехи, состав и снимки плана' },
  { key: 'archive', label: 'Архив проекта', hint: 'Убрать проект или доски в архив и вернуть обратно' },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['key'];

/** Ключ раздела настроек в адресе: ссылкой на «Команду и роли» можно поделиться. */
export const SETTINGS_SECTION_KEY = 'settings';

/** Разделы проекта. У проекта «без кода» выкладывать нечего — схемы у него нет и в карточке. */
export function settingsSections(codeMode: ProjectCodeMode | null | undefined): Array<(typeof SETTINGS_SECTIONS)[number]> {
  return SETTINGS_SECTIONS.filter((section) => section.key !== 'deploy' || codeMode !== 'none');
}

/** Раздел из адреса; незнакомый — «Основное», а не ошибка: адрес правят руками. */
export function parseSettingsSection(raw: string | null | undefined): SettingsSection {
  return SETTINGS_SECTIONS.find((section) => section.key === raw)?.key ?? 'about';
}

/**
 * Кто из команды не увидит проект при нынешней видимости. Участие доступа к
 * закрытому проекту не даёт, и без подсказки человека добавляли «впустую».
 * Агенты не в счёт: доступ выдают только сотрудникам.
 */
export function membersWithoutAccess(
  members: readonly Pick<ProjectMember, 'userId' | 'isAgent'>[], visibility: ProjectVisibilityInfo | null | undefined,
): Set<number> {
  if (!visibility || visibility.mode === 'all') return new Set();
  return new Set(members
    .filter((m) => !m.isAgent && m.userId !== visibility.ownerId
      && !(visibility.mode === 'selected' && visibility.userIds.includes(m.userId)))
    .map((m) => m.userId));
}

export const MEMBERSHIP_OPTIONS = [
  { value: 'assignee', label: 'Ответственный' },
  { value: 'participant', label: 'Участник' },
  { value: 'auditor', label: 'Наблюдатель' },
] as const;
export type Membership = (typeof MEMBERSHIP_OPTIONS)[number]['value'];

/** Главное отношение человека к проекту: отметок бывает несколько, показываем старшую. */
export function mainMembership(list: readonly Membership[]): Membership {
  return MEMBERSHIP_OPTIONS.find((o) => list.includes(o.value))?.value ?? 'participant';
}

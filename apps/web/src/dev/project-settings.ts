/**
 * Разделы экрана «Настройки проекта» (GitLab #397). Чистые правила без Vue.
 *
 * Раздел есть, только если за ним стоит работающая настройка. «Готовность к
 * спринту», «Поля, метки, компоненты» и «Уведомления» из макета появятся вместе
 * со своими настройками: сейчас их в проекте нет, а пустой пункт — обещание.
 */
import type { ProjectVisibilityInfo } from '@avateam/shared';
import type { ProjectCodeMode, ProjectMember } from '../api/boards';
import { i18n, t } from '@/i18n';

export const SETTINGS_SECTIONS = [
  { key: 'about', label: i18n('Основное'), hint: i18n('Название, описание, тип, ключ задач и кто видит проект') },
  { key: 'team', label: i18n('Команда и роли'), hint: i18n('Кто работает над проектом и чем занят. Роль доступа и прав не меняет') },
  { key: 'board', label: i18n('Доска и колонки'), hint: i18n('Колонки создаёте вы. У каждой указано, какой шаг пути она значит') },
  { key: 'automation', label: i18n('Автоматизация'), hint: i18n('Правила, по которым карточки двигаются и закрываются сами') },
  { key: 'intake', label: i18n('Разбор'), hint: i18n('Кому по очереди достаются новые задачи из GitLab') },
  { key: 'code', label: i18n('Код и репозиторий'), hint: i18n('Где лежит код и какие репозитории относятся к проекту') },
  { key: 'deploy', label: i18n('Окружения и выкладка'), hint: i18n('Этапы до прода, ветки, окружения и когда задача «На проверке»') },
  { key: 'history', label: i18n('История изменений'), hint: i18n('Сдвиги сроков, вехи, состав и снимки плана') },
  { key: 'archive', label: i18n('Архив проекта'), hint: i18n('Убрать проект или доски в архив и вернуть обратно') },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['key'];

/** Ключ раздела настроек в адресе: ссылкой на «Команду и роли» можно поделиться. */
export const SETTINGS_SECTION_KEY = 'settings';

/** Разделы проекта. У проекта «без кода» выкладывать нечего — схемы у него нет и в карточке. */
export function settingsSections(codeMode: ProjectCodeMode | null | undefined): Array<{ key: SettingsSection; label: string; hint: string }> {
  return SETTINGS_SECTIONS
    .filter((section) => section.key !== 'deploy' || codeMode !== 'none')
    .map((section) => ({ key: section.key, label: t(section.label), hint: t(section.hint) }));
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
  { value: 'assignee', label: i18n('Ответственный') },
  { value: 'participant', label: i18n('Участник') },
  { value: 'auditor', label: i18n('Наблюдатель') },
] as const;
export type Membership = (typeof MEMBERSHIP_OPTIONS)[number]['value'];

/** Главное отношение человека к проекту: отметок бывает несколько, показываем старшую. */
export function mainMembership(list: readonly Membership[]): Membership {
  return MEMBERSHIP_OPTIONS.find((o) => list.includes(o.value))?.value ?? 'participant';
}

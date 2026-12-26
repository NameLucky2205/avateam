/**
 * Люди и агенты в выпадающих списках.
 *
 * Раньше выбор исполнителя был плоским списком, отсортированным по id: агенты
 * оказывались в самом низу за всеми сотрудниками и ничем от них не отличались,
 * хотя задачи в «Разработке» решают именно они. Здесь список делится на группы
 * (агенты → сотрудники → клиенты), сортируется по имени и очищается от
 * заблокированных учёток — назначить на них задачу всё равно нельзя.
 *
 * Чистые функции без Vue: их проверяют тестами (people.test.ts).
 */

import { i18n, intlLocale, t } from '@/i18n';

/** Пользователь в том виде, в каком его отдаёт GET /api/users. */
export interface Person {
  id: number;
  login: string;
  name: string;
  role: string;
  kind: string;
  status: string;
  /** Сервер запрещает только новые назначения. В старых ответах флага нет. */
  canBeAssignee?: boolean;
  /** 'user' или 'group': учётка-группа (отдел) — не человек, но исполнителем быть может. */
  type: string;
  /** Среда и модель агента («Claude Code, Opus»); у человека пусто. */
  agentModel?: string;
}

export type PersonGroupKey = 'agent' | 'staff' | 'client';

export interface PersonGroup {
  key: PersonGroupKey;
  /** Заголовок группы в списке. */
  label: string;
  people: Person[];
}

export interface PickerOptions {
  /** Для фильтров, наблюдателей и других списков, где не назначают исполнителя. */
  includeNonAssignable?: boolean;
  /** Уже назначенных показываем, чтобы их можно было снять. */
  selected?: readonly number[];
  /** id, которых в списке быть не должно: уже назначенные, текущий постановщик. */
  exclude?: readonly number[];
  /**
   * Сотрудники выше агентов.
   *
   * Агенты первыми — порядок «Разработки», где задачи решают они. В карточке
   * обычной задачи исполнитель почти всегда человек, а список начинался с
   * ИИ-агентов: нужного сотрудника приходилось искать прокруткой (жучок №181).
   */
  peopleFirst?: boolean;
  /** Подстрока имени или логина: «Петр» находит «Иван Петров». */
  query?: string;
}

/** Порядок групп — он же приоритет показа: сначала те, кто чаще нужен. */
const GROUPS: ReadonlyArray<{ key: PersonGroupKey; label: string }> = [
  { key: 'agent', label: i18n('Агенты') },
  { key: 'staff', label: i18n('Сотрудники') },
  { key: 'client', label: i18n('Клиенты') },
];

/** Тот же набор групп, когда исполнитель обычно человек. */
const GROUPS_PEOPLE_FIRST: ReadonlyArray<{ key: PersonGroupKey; label: string }> = [
  { key: 'staff', label: i18n('Сотрудники') },
  { key: 'agent', label: i18n('Агенты') },
  { key: 'client', label: i18n('Клиенты') },
];

const ACTIVE = 'active';

export function canBeAssigned(person: Pick<Person, 'canBeAssignee'>): boolean {
  return person.canBeAssignee !== false;
}

/** Агент ли это — одна проверка на всё приложение. */
export function isAgent(person: Pick<Person, 'kind'>): boolean {
  return person.kind === 'agent';
}

/**
 * Подпись человека в списке.
 *
 * Сервер склеивает имя с фамилией (`name||' '||surname`), и у агентов без
 * фамилии остаётся хвостовой пробел. Пустое имя заменяем логином: строка без
 * подписи в выпадающем списке неотличима от разделителя.
 */
export function personLabel(person: Pick<Person, 'name' | 'login'>): string {
  const name = (person.name ?? '').trim();
  return name || person.login;
}

/**
 * Группы для выпадающего списка: агенты, сотрудники, клиенты.
 * Пустые группы не возвращаются — заголовок без содержимого только мешает.
 */
export function pickerGroups(people: readonly Person[], opts: PickerOptions = {}): PersonGroup[] {
  const excluded = new Set(opts.exclude ?? []);
  const query = opts.query ?? '';
  const candidates = people.filter((p) => p.status === ACTIVE && !excluded.has(p.id)
    && (opts.includeNonAssignable || canBeAssigned(p) || opts.selected?.includes(p.id))
    && matchesPerson(p, query));

  return (opts.peopleFirst ? GROUPS_PEOPLE_FIRST : GROUPS)
    .map(({ key, label }) => ({
      key,
      label: t(label),
      people: candidates.filter((p) => groupOf(p) === key).sort(byLabel),
    }))
    .filter((group) => group.people.length > 0);
}

/**
 * Подходит ли человек под набранное в поиске: по имени, фамилии или логину,
 * без учёта регистра и «ё». Пустой запрос подходит всем.
 */
export function matchesPerson(person: Pick<Person, 'name' | 'login'>, query: string): boolean {
  const q = normalize(query);
  if (!q) return true;
  return normalize(personLabel(person)).includes(q) || normalize(person.login ?? '').includes(q);
}

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/ё/g, 'е');
}

/** Плоский список в том же порядке — там, где группы негде показать. */
export function pickerPeople(people: readonly Person[], opts: PickerOptions = {}): Person[] {
  return pickerGroups(people, opts).flatMap((g) => g.people);
}

function groupOf(person: Person): PersonGroupKey {
  if (person.kind === 'agent') return 'agent';
  if (person.kind === 'client') return 'client';
  return 'staff';
}

function byLabel(a: Person, b: Person): number {
  return personLabel(a).localeCompare(personLabel(b), intlLocale());
}

/**
 * Фильтр «Все исполнители» на доске: сотрудники, потом агенты — с заголовками.
 *
 * GitLab #142: в фильтре стояли агенты вперемешку с людьми, и боты читались
 * как сотрудники. Здесь те же правила, что в выборе исполнителя карточки
 * (только действующие учётки, подпись — имя, иначе логин), но список не
 * плоский: группа говорит, кто есть кто.
 */
export function assigneeFilterGroups(people: readonly Person[]): PersonGroup[] {
  return pickerGroups(people, { peopleFirst: true, includeNonAssignable: true });
}

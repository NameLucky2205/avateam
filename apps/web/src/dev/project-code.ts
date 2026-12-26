// Продукт и код проекта (GitLab #358): подписи и чистые правила формы.
import type { ProjectCode, ProjectCodeInput, ProjectCodeMode, ProjectKind } from '../api/boards';
import { i18n, intlLocale, t } from '@/i18n';

export const CODE_MODE_OPTIONS: ReadonlyArray<{ value: ProjectCodeMode | ''; label: string }> = [
  { value: '', label: i18n('Не указано') },
  { value: 'gitlab', label: i18n('В нашем GitLab') },
  { value: 'external', label: i18n('Во внешнем репозитории') },
  { value: 'none', label: i18n('Кода нет') },
];

/** Короткая подпись для списка проектов; «не указано» не показываем. */
export function codeModeBadge(mode: ProjectCodeMode | null | undefined): string | null {
  if (mode === 'gitlab') return t('код в GitLab');
  if (mode === 'external') return t('код снаружи');
  if (mode === 'none') return t('без кода');
  return null;
}

/** Что показать на вкладке кода, когда репозиториев нет. */
export function emptyCodeText(mode: ProjectCodeMode | null | undefined): string {
  if (mode === 'none') return t('У проекта нет кода: задачи ведутся без репозитория.');
  if (mode === 'external') return t('Код проекта ведётся во внешнем репозитории.');
  return t('Нет доступных репозиториев.');
}

export function toInput(code: ProjectCode): ProjectCodeInput {
  return {
    // Старый сервер знает только галочку «Продукт»: она означала «внутренний».
    kind: code.kind ?? (code.isProduct ? 'internal' : null),
    isProduct: code.isProduct,
    taskKey: code.taskKey ?? null,
    parentId: code.parentId ?? null,
    ...(code.isProductRoot === undefined ? {} : { isProductRoot: code.isProductRoot }),
    codeMode: code.codeMode,
    externalUrl: code.externalUrl,
    repoIds: code.repos.map((r) => r.id),
  };
}

/**
 * То, что уйдёт на сервер: поля, не относящиеся к выбранному режиму, не
 * отправляются — сервер отклонил бы «кода нет» с репозиториями.
 */
export function payloadOf(raw: ProjectCodeInput): ProjectCodeInput {
  const form = { ...raw, taskKey: normalizeTaskKey(raw.taskKey) };
  const externalUrl = form.externalUrl.trim();
  if (form.codeMode === 'none') return { ...form, externalUrl: '', repoIds: [] };
  if (form.codeMode === 'gitlab') return { ...form, externalUrl: '' };
  if (form.codeMode === 'external') return { ...form, externalUrl, repoIds: [] };
  return { ...form, externalUrl };
}

/** Почему форму нельзя сохранить; null — можно. */
export function formProblem(form: ProjectCodeInput): string | null {
  const keyProblem = taskKeyProblem(form.taskKey);
  if (keyProblem) return keyProblem;
  if (form.isProductRoot && form.parentId !== null) return t('Продукт не входит в другой проект: выберите верхний уровень или снимите отметку');
  const url = form.externalUrl.trim();
  if (form.codeMode === 'external' && !url) return t('Укажите ссылку на внешний репозиторий');
  if (url && form.codeMode !== 'gitlab' && form.codeMode !== 'none' && !/^https?:\/\/[^/?#@\s]+/i.test(url)) {
    return t('Ссылка должна начинаться с http:// или https://');
  }
  return null;
}

export function sameInput(a: ProjectCodeInput, b: ProjectCodeInput): boolean {
  return a.kind === b.kind && (a.taskKey ?? null) === (b.taskKey ?? null) && (a.parentId ?? null) === (b.parentId ?? null)
    && (a.isProductRoot ?? false) === (b.isProductRoot ?? false) && a.codeMode === b.codeMode && a.externalUrl.trim() === b.externalUrl.trim()
    && a.repoIds.length === b.repoIds.length && [...a.repoIds].sort().join() === [...b.repoIds].sort().join();
}

/** Тип проекта в выборе и в пометках. */
export const PROJECT_KIND_OPTIONS: ReadonlyArray<{ value: ProjectKind; label: string; hint: string }> = [
  { value: 'internal', label: i18n('Внутренний'), hint: i18n('Делаем для себя: свой продукт или своя внутренняя работа') },
  { value: 'external', label: i18n('Внешний'), hint: i18n('Делаем для заказчика: пилот нашего продукта или чужой продукт на заказ') },
];
export function projectKindLabel(kind: ProjectKind | null | undefined): string | null {
  const raw = PROJECT_KIND_OPTIONS.find((o) => o.value === kind)?.label;
  return raw ? t(raw) : null;
}

/** Ключ задач как его хранит сервер: заглавными, без пробелов; пусто — null. */
export function normalizeTaskKey(value: string | null | undefined): string | null {
  const key = String(value ?? '').trim().toUpperCase();
  return key === '' ? null : key;
}
/** Почему ключ не подойдёт; null — годится (занятость другим проектом проверяет сервер). */
export function taskKeyProblem(value: string | null | undefined): string | null {
  const key = normalizeTaskKey(value);
  if (key === null) return null;
  if (!/^[A-Z][A-Z0-9]{1,5}$/.test(key)) return t('Ключ — от 2 до 6 латинских букв и цифр, первая — буква');
  if (key === 'AVA' || key === 'TASK') return t('Ключ {v0} занят системой', { v0: key });
  return null;
}

/** Проект в дереве: кто он и в какой проект входит. */
export interface ProjectNode { projectId: number; name: string; parentId?: number | null }

/** Все вложенные проекты, на любую глубину. Круг в данных не зацикливает обход. */
export function descendantIds(projectId: number, all: readonly ProjectNode[]): Set<number> {
  const out = new Set<number>();
  const queue = [projectId];
  while (queue.length) {
    const id = queue.pop()!;
    for (const p of all) {
      if (p.parentId === id && p.projectId !== projectId && !out.has(p.projectId)) {
        out.add(p.projectId);
        queue.push(p.projectId);
      }
    }
  }
  return out;
}

/** Куда проект можно вложить: любой, кроме него самого и его вложенных. */
export function parentOptions(projectId: number, all: readonly ProjectNode[]): ProjectNode[] {
  const banned = descendantIds(projectId, all);
  return all.filter((p) => p.projectId !== projectId && !banned.has(p.projectId))
    .sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
}

/** Проекты, вложенные прямо в этот. */
export function childProjects(projectId: number, all: readonly ProjectNode[]): ProjectNode[] {
  return all.filter((p) => p.parentId === projectId).sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
const KEY_VOWELS = new Set(['A', 'E', 'I', 'O', 'U', 'Y']);

/**
 * Ключ задач из названия — то же правило, что на сервере
 * (`apps/api/src/dev/project-key.ts`): несколько слов — первые буквы, одно —
 * первая буква и согласные; занятый ключ получает цифру. Окну создания проекта
 * ключ нужен до того, как проект появился, поэтому подбор повторён здесь.
 */
export function suggestTaskKey(name: string, taken: Iterable<string> = []): string | null {
  const words = String(name ?? '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => [...word].map((ch) => {
      const lower = ch.toLowerCase();
      const latin = lower in TRANSLIT ? TRANSLIT[lower]! : ch;
      return ch === lower ? latin : latin.charAt(0).toUpperCase() + latin.slice(1);
    }).join('').replace(/[^A-Za-z0-9]/g, ''))
    .filter((w) => /^[A-Za-z]/.test(w));
  if (!words.length) return null;
  let base: string;
  if (words.length >= 2) {
    base = words.slice(0, 4).map((w) => w.charAt(0)).join('').toUpperCase();
  } else {
    const word = words[0]!.toUpperCase();
    const consonants = [...word.slice(1)].filter((ch) => /[A-Z]/.test(ch) && !KEY_VOWELS.has(ch));
    base = (word.charAt(0) + consonants.join('')).slice(0, 3);
    if (base.length < 3) base = word.replace(/[^A-Z0-9]/g, '').slice(0, 3);
    if (base.length < 2) base = `${base}X`;
  }
  const busy = new Set([...taken].map((k) => k.toUpperCase()).concat(['AVA', 'TASK']));
  if (!busy.has(base)) return base;
  for (let n = 2; n <= 99; n++) {
    const candidate = `${base.slice(0, 6 - String(n).length)}${n}`;
    if (!busy.has(candidate)) return candidate;
  }
  return null;
}

interface FamilyTasks { open: number; closed: number; overdue: number }
export interface ProjectFamily {
  members: Array<ProjectNode & { depth: number; tasks: FamilyTasks }>;
  total: FamilyTasks;
}

/**
 * Проект вместе со всеми вложенными, в порядке дерева, и общий итог по задачам.
 * null — у проекта нет вложенных среди видимых: сводка повторяла бы шапку.
 * Каждый проект входит в итог один раз, даже если в данных круг.
 */
export function projectFamily(
  projectId: number, all: ReadonlyArray<ProjectNode & { tasks?: Partial<FamilyTasks> }>,
): ProjectFamily | null {
  const self = all.find((p) => p.projectId === projectId);
  if (!self) return null;
  const members: ProjectFamily['members'] = [];
  const seen = new Set<number>();
  const walk = (node: typeof self, depth: number): void => {
    if (seen.has(node.projectId)) return;
    seen.add(node.projectId);
    members.push({
      projectId: node.projectId, name: node.name, parentId: node.parentId, depth,
      tasks: { open: node.tasks?.open ?? 0, closed: node.tasks?.closed ?? 0, overdue: node.tasks?.overdue ?? 0 },
    });
    for (const child of all.filter((p) => p.parentId === node.projectId)
      .sort((a, b) => a.name.localeCompare(b.name, intlLocale()))) walk(child, depth + 1);
  };
  walk(self, 0);
  if (members.length < 2) return null;
  const total = members.reduce((sum, m) => ({
    open: sum.open + m.tasks.open, closed: sum.closed + m.tasks.closed, overdue: sum.overdue + m.tasks.overdue,
  }), { open: 0, closed: 0, overdue: 0 });
  return { members, total };
}

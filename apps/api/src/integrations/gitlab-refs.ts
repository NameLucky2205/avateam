// Ссылки на задачи в сообщениях коммитов и заголовках merge request.
//
// Чистый разбор без базы: по нему легко понять, что именно система считает
// упоминанием задачи, и так же легко это проверить тестом.
//
// Понимаем три записи ссылки:
//   AVA-59671   — ключ задачи (GitLab #164): номер записи ERP с префиксом. Не
//                 путается с issue GitLab: «fixes #134» закрыл бы и issue #134;
//                 годится и в имя ветки — feature/AVA-59671-описание;
//   #59671      — идентификатор записи в ERP (как в адресной строке карточки),
//                 для совместимости; считается ссылкой только после слова
//                 намерения («fixes #59671», «см. #59671») — голый номер с
//                 решёткой в этом репозитории означает задачу GitLab (#357);
//   TASK-190    — идентификатор задачи со старой доски Backlog (data._backlogId).
//
// Перед ссылкой может стоять глагол намерения: «closes #12», «чинит TASK-190».
// Он и решает, как двигать задачу: закрывающее слово ведёт её в «На проверке»,
// ссылочное только связывает, упоминание ключа без слова связывает коммит и
// берёт новую задачу в работу (в MR — только связывает).

/** Глаголы, после которых ссылка означает «работа по задаче сделана». */
const RESOLVING = new Set([
  'close', 'closes', 'closed', 'fix', 'fixes', 'fixed', 'resolve', 'resolves', 'resolved',
  'закрывает', 'закрыл', 'закрыла', 'закрыли', 'закрыть',
  'чинит', 'починил', 'починила', 'починили',
  'исправляет', 'исправил', 'исправила', 'исправили', 'исправить',
  'решает', 'решил', 'решила', 'решили', 'решить',
]);

/** Допустимое уточняющее слово между закрывающим глаголом и ключом («закрывает задачу AVA-1»). */
const RESOLVING_FILLERS = new Set(['задачу', 'issue', 'task']);

/** Явные ссылочные слова: MR/коммит привязывается к задаче, но статус НЕ двигает (GitLab #355). */
const REFERENCE_WORDS = new Set([
  'ref', 'refs', 'reference', 'references', 'see', 'related', 'relates', 'mentions', 'mention',
  'см', 'ссылка', 'связано', 'связан', 'упоминает',
]);

const REFERENCE_PHRASES = new Set([
  'см также', 'see also', 'related to', 'relates to',
  'ссылка на', 'связано с', 'связан с', 'ref to', 'refs to',
]);

export interface TaskRef {
  /** Как ссылка записана в тексте — для комментария и отладки. */
  raw: string;
  /** Идентификатор записи ERP, если ссылка вида #123 или AVA-123. */
  recordId: number | null;
  /** Идентификатор задачи со старой доски, если ссылка вида TASK-190. */
  backlogId: string | null;
  /** Перед ссылкой стоял закрывающий глагол «закрывает/fixes» (или ключ из ветки MR) — задачу можно двигать. */
  resolving: boolean;
  /** Перед ссылкой стояло явное ссылочное слово («ref/refs/см./ссылка/related/see») — статус не трогать. */
  referenceOnly?: boolean;
}

// Ссылка начинается на границе слова. Проверяем ретроспективно и по Unicode:
// \w не знает кириллицы, из-за чего «Иван#12» сходило за ссылку на задачу.
// У AVA-ключа после номера разрешены «-» и «_»: так пишут описание в имени ветки.
const REF_SOURCE = (keys: string) =>
  `(?<![\\p{L}\\p{N}#-])(?:(#)(\\d{1,9})(?![\\p{L}\\p{N}-])|(TASK-\\d{1,9})(?![\\p{L}\\p{N}-])|(${keys})-(\\d{1,9})(?![\\p{L}\\p{N}]))`;
const REF_RE = new RegExp(REF_SOURCE('AVA'), 'giu');
const SAFE_KEY_RE = /^[A-Z][A-Z0-9]{1,5}$/;

/**
 * Выражение для ссылок с учётом ключей проектов (GitLab #372): «KZ-60408» —
 * та же запись 60408, что и «AVA-60408». Чужие сочетания вроде UTF-8 или
 * ISO-9001 ссылками не становятся: принимаются только выданные ключи.
 */
function refRe(keys: readonly string[] | undefined): RegExp {
  const extra = [...new Set((keys ?? []).map((k) => String(k).toUpperCase()))]
    .filter((k) => SAFE_KEY_RE.test(k) && k !== 'AVA' && k !== 'TASK');
  if (!extra.length) return new RegExp(REF_RE.source, 'giu');
  // Длинные ключи раньше коротких: «KZ2» не должен читаться как «KZ».
  extra.sort((a, b) => b.length - a.length || a.localeCompare(b));
  return new RegExp(REF_SOURCE(['AVA', ...extra].join('|')), 'giu');
}

/** Префикс ключа задачи: AVA-<номер записи>. */
export const TASK_KEY_PREFIX = 'AVA';

/** Ключ задачи для ветки и коммита — «AVA-60408». */
export function taskKey(recordId: number): string {
  return `${TASK_KEY_PREFIX}-${recordId}`;
}
const WORD_RE = /[\p{L}\p{N}]+/gu;

type RefIntent = 'resolving' | 'reference' | 'mention';

/** Намерение по словам непосредственно перед ссылкой на той же строке. */
function intentBefore(text: string, at: number): RefIntent {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const head = text.slice(Math.max(lineStart, at - 60), at);
  const trimmed = head.replace(/[\s:.,(\-[/]+$/u, '');
  const words = trimmed.match(WORD_RE);
  if (!words || !words.length) return 'mention';
  const last = words[words.length - 1]!.toLowerCase();
  const prev = words.length >= 2 ? words[words.length - 2]!.toLowerCase() : '';
  const pair = prev ? `${prev} ${last}` : '';

  if (RESOLVING.has(last)) return 'resolving';
  if (RESOLVING_FILLERS.has(last) && RESOLVING.has(prev)) return 'resolving';
  if (REFERENCE_PHRASES.has(pair) || REFERENCE_WORDS.has(last)) return 'reference';
  return 'mention';
}

function refKey(ref: TaskRef): string {
  return ref.recordId != null ? `#${ref.recordId}` : ref.raw.toUpperCase();
}

/**
 * Все ссылки на задачи в тексте. Дубли схлопываются, причём «закрывающая»
 * ссылка сильнее простого упоминания и ссылки: «см. #12 … fixes #12» → resolving.
 */
export function parseTaskRefs(text: string, projectKeys?: readonly string[]): TaskRef[] {
  const found = new Map<string, TaskRef>();
  const src = String(text ?? '');
  for (const m of src.matchAll(refRe(projectKeys))) {
    const raw = m[1] ? `#${m[2]}` : m[3] ? m[3] : `${m[4]}-${m[5]}`;
    const recordId = m[1] ? Number(m[2]) : m[4] ? Number(m[5]) : null;
    const at = m.index!;
    const intent = intentBefore(src, at);
    // Номер с решёткой без слова перед ним — почти всегда задача или MR GitLab
    // («… (#334)» в заголовке), а не запись ERP: 11.12.2026 такие коммиты
    // привязались к чужим задачам и увели их в «В работе» (GitLab #357).
    // Осознанная запись — «fixes #12», «см. #12» — и ключи AVA-/TASK- работают как прежде.
    if (m[1] && intent === 'mention') continue;
    const ref: TaskRef = {
      raw,
      recordId,
      backlogId: m[3] ? m[3].toUpperCase() : null,
      resolving: intent === 'resolving',
      referenceOnly: intent === 'reference',
    };
    const key = refKey(ref);
    const prev = found.get(key);
    if (!prev) {
      found.set(key, ref);
    } else if (ref.resolving && !prev.resolving) {
      found.set(key, ref);
    } else if (!prev.resolving && ref.referenceOnly && !prev.referenceOnly) {
      found.set(key, { ...prev, referenceOnly: true });
    }
  }
  return [...found.values()];
}

/**
 * Ссылки на задачи из Merge Request (GitLab #355):
 *   1. Закрывающее слово в заголовке/описании (Fixes/Closes/Закрывает…) → resolving = true.
 *   2. Явное ссылочное слово в заголовке/описании (ref/refs/см./ссылка…) → resolving = false
 *      (сильнее ключа в ветке: MR явно помечен как ссылочный).
 *   3. Ключ в имени ветки (feature/AVA-123-desc) → resolving = true (рабочая ветка задачи).
 *   4. Простое упоминание в заголовке/описании без закрывающего слова и не в ветке → resolving = false.
 */
export function parseMrRefs(
  mr: { title?: string; description?: string; source_branch?: string }, projectKeys?: readonly string[],
): TaskRef[] {
  const found = new Map<string, TaskRef>();
  for (const ref of parseTaskRefs(`${mr.title ?? ''}\n${mr.description ?? ''}`, projectKeys)) {
    found.set(refKey(ref), ref);
  }
  for (const bRef of parseTaskRefs(mr.source_branch ?? '', projectKeys)) {
    const key = refKey(bRef);
    const branchResolving = !bRef.referenceOnly;
    const existing = found.get(key);
    if (!existing) {
      found.set(key, { ...bRef, resolving: branchResolving });
    } else if (!existing.resolving && !existing.referenceOnly && branchResolving) {
      found.set(key, { ...existing, resolving: true });
    }
  }
  return [...found.values()];
}

/** Ссылки из коммита: заголовок и тело одинаково значимы. */
export function refsOfCommit(commit: { title?: string; message?: string }, projectKeys?: readonly string[]): TaskRef[] {
  return parseTaskRefs(`${commit.title ?? ''}\n${commit.message ?? ''}`, projectKeys);
}

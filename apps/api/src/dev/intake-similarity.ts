// Чистый алгоритм поиска возможных дублей во входящих разработки (GitLab #354, #157).
//
// Без расширений PostgreSQL (pg_trgm): быстрый, детерминированный, одинаково
// работает на кириллице и латинице. Сочетает коэффициент Жаккара по токенам
// и коэффициент Сёренсена–Дайса по символьным биграммам (устойчив к падежам
// и опечаткам в русском языке).

export const DEFAULT_MIN_SIMILARITY_PCT = 35;

/**
 * С какой похожести «Разбор» сам помечает строку. На 400 задачах GitLab 35% давали
 * 172 пары, и почти все — соседние задачи одной серии («Разработка: …», «[QA] …»).
 * В окне «Склеить» остаётся нижний порог: там человек ищет дубль сам.
 */
export const LIST_MIN_SIMILARITY_PCT = 50;

const STOP_WORDS = new Set([
  // Русские предлоги и союзы
  'в', 'во', 'на', 'по', 'с', 'со', 'к', 'ко', 'и', 'или', 'не', 'ни',
  'из', 'за', 'от', 'до', 'для', 'при', 'о', 'об', 'у', 'а', 'но', 'да',
  'то', 'же', 'ли', 'бы', 'как', 'что', 'это', 'все', 'его', 'ее', 'их',
  // Английские артикли/предлоги
  'the', 'a', 'an', 'in', 'on', 'of', 'to', 'for', 'and', 'or', 'is', 'at', 'by', 'be', 'it', 'as',
]);

/** Нормализовать текст: нижний регистр, ё→е, только буквы/цифры, единичные пробелы. */
export function normalizeIntakeText(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Разбить нормализованный текст на уникальные значимые токены. */
export function tokenizeIntakeText(normalized: string): Set<string> {
  if (!normalized) return new Set();
  const all = normalized.split(' ').filter(Boolean);
  const meaningful = all.filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return new Set(meaningful.length > 0 ? meaningful : all);
}

/** Коэффициент Жаккара по множествам токенов [0..1]. */
export function tokenJaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Мультимножество символьных биграмм (внутри слов, чтобы склейка через пробел не шумела). */
function charBigrams(normalized: string): Map<string, number> {
  const counts = new Map<string, number>();
  const compact = normalized.replace(/\s+/g, ' ');
  if (compact.length < 2) {
    if (compact.length === 1) counts.set(compact, 1);
    return counts;
  }
  for (let i = 0; i < compact.length - 1; i += 1) {
    const bg = compact.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  return counts;
}

/** Коэффициент Сёренсена–Дайса по символьным биграммам [0..1]. */
export function bigramDice(normA: string, normB: string): number {
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const bgB = charBigrams(normB);
  let overlap = 0;
  for (const [bg, countA] of charBigrams(normA)) overlap += Math.min(countA, bgB.get(bg) ?? 0);
  return (2 * overlap) / (bigramTotal(normA) + bigramTotal(normB));
}

/** Сколько всего биграмм в нормализованном тексте (один знак считается за одну). */
function bigramTotal(normalized: string): number {
  return normalized.length < 2 ? normalized.length : normalized.length - 1;
}

/**
 * Оценка похожести двух заголовков в процентах (0..100).
 * 45% токенный Жаккар + 55% биграммный Дайс: точно отличает несвязанные
 * задачи и хорошо ловит кириллические падежи/словоформы.
 */
export function computeSimilarityPct(a: string, b: string): number {
  const normA = normalizeIntakeText(a);
  const normB = normalizeIntakeText(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 100;
  const jaccard = tokenJaccard(tokenizeIntakeText(normA), tokenizeIntakeText(normB));
  const dice = bigramDice(normA, normB);
  const score = 0.45 * jaccard + 0.55 * dice;
  return Math.max(0, Math.min(100, Math.round(score * 100)));
}

export interface DuplicateCandidateInput {
  id: number;
  title: string;
}

export interface DuplicateHint<T extends DuplicateCandidateInput = DuplicateCandidateInput> {
  item: T;
  similarityPct: number;
}

/** Где встречается токен или биграмма: номера кандидатов и сколько раз в каждом. */
interface Posting {
  at: number[];
  count: number[];
}

function addPosting(index: Map<string, Posting>, key: string, at: number, count: number): void {
  const posting = index.get(key);
  if (posting) {
    posting.at.push(at);
    posting.count.push(count);
  } else {
    index.set(key, { at: [at], count: [count] });
  }
}

/**
 * Поиск дублей по одному набору кандидатов для многих задач. Список «Разбора»
 * сравнивает до 200 задач с 400 открытыми; разбор заголовков на каждую пару
 * занимал основной поток сервера на секунды. Здесь кандидаты разбираются один
 * раз, а пересечения копятся по обратному индексу — оценка та же, что у
 * computeSimilarityPct.
 */
export function createDuplicateFinder<T extends DuplicateCandidateInput>(
  candidates: readonly T[],
): (source: DuplicateCandidateInput, opts?: { minPct?: number; limit?: number }) => Array<DuplicateHint<T>> {
  const prepared = candidates
    .map((item) => ({ item, norm: normalizeIntakeText(item.title) }))
    .filter((c) => c.norm !== '');
  const byToken = new Map<string, Posting>();
  const byBigram = new Map<string, Posting>();
  const tokenCount = new Int32Array(prepared.length);
  const bigramCount = new Int32Array(prepared.length);
  prepared.forEach(({ norm }, at) => {
    const tokens = tokenizeIntakeText(norm);
    tokenCount[at] = tokens.size;
    for (const token of tokens) addPosting(byToken, token, at, 1);
    bigramCount[at] = bigramTotal(norm);
    for (const [bigram, count] of charBigrams(norm)) addPosting(byBigram, bigram, at, count);
  });

  return (source, opts = {}) => {
    const minPct = opts.minPct ?? DEFAULT_MIN_SIMILARITY_PCT;
    const limit = opts.limit ?? 3;
    const norm = normalizeIntakeText(source.title);
    if (limit <= 0 || !norm) return [];

    const tokens = tokenizeIntakeText(norm);
    const sharedTokens = new Int32Array(prepared.length);
    for (const token of tokens) {
      for (const at of byToken.get(token)?.at ?? []) sharedTokens[at]! += 1;
    }
    const sharedBigrams = new Int32Array(prepared.length);
    for (const [bigram, own] of charBigrams(norm)) {
      const posting = byBigram.get(bigram);
      if (!posting) continue;
      for (let k = 0; k < posting.at.length; k += 1) {
        sharedBigrams[posting.at[k]!]! += Math.min(own, posting.count[k]!);
      }
    }

    const total = bigramTotal(norm);
    const scored: Array<DuplicateHint<T>> = [];
    prepared.forEach((cand, at) => {
      if (cand.item.id === source.id) return;
      const jaccard = sharedTokens[at]! / (tokens.size + tokenCount[at]! - sharedTokens[at]!);
      const dice = (2 * sharedBigrams[at]!) / (total + bigramCount[at]!);
      const pct = cand.norm === norm ? 100 : Math.max(0, Math.min(100, Math.round((0.45 * jaccard + 0.55 * dice) * 100)));
      if (pct >= minPct) scored.push({ item: cand.item, similarityPct: pct });
    });
    scored.sort((x, y) => y.similarityPct - x.similarityPct || y.item.id - x.item.id);
    return scored.slice(0, limit);
  };
}

/** Подобрать топ похожих задач с порогом (по умолчанию >= 35%) для одной задачи. */
export function findDuplicateCandidates<T extends DuplicateCandidateInput>(
  source: DuplicateCandidateInput,
  candidates: readonly T[],
  opts: { minPct?: number; limit?: number } = {},
): Array<DuplicateHint<T>> {
  return createDuplicateFinder(candidates)(source, opts);
}

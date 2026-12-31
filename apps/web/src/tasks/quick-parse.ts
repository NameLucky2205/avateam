/**
 * Natural-language parser for the AVATEAM "quick add task" input.
 *
 * Pure, deterministic function. Recognizes Russian date/time/priority/tag
 * tokens inside free text, strips them from the title, and returns a
 * structured result for the UI to consume (and to highlight the recognized
 * substrings).
 *
 * Design notes / documented decisions:
 * - `now` is injected so the function is fully testable.
 * - Time-only input (no date): the date is "today". If that moment has already
 *   passed relative to `now`, it rolls forward to tomorrow. This matches the
 *   common quick-add expectation ("в 9" at 10:00 means tomorrow at 09:00).
 * - Part-of-day words set the time but never the date on their own; if no date
 *   token is present they behave like time-only input (today, rolled forward
 *   if already passed).
 * - Parse priority when tokens overlap: standalone `#tags` first (so `#завтра`
 *   / `#вечером` are tags rather than dates/times), then full numeric date
 *   (DD.MM.YYYY) > relative days (сегодня/завтра/...) > short numeric date
 *   (DD.MM) > weekdays. Time is handled independently and combined with
 *   whatever date was found. Then priority.
 * - Priority: `!срочно` / `!важно` / `!!!` => 1 (high). `!!` => 2 (medium).
 *   A lone `!` => 1 (high). Default => null.
 */

export interface ParsedQuickAdd {
  title: string;
  dueAt: string | null;
  priority: 1 | 2 | 3 | null;
  tags: string[];
  tokens: QuickAddToken[];
}

export interface QuickAddToken {
  text: string;
  kind: 'date' | 'time' | 'priority' | 'tag';
}

interface MatchRange {
  start: number;
  end: number;
}

interface DateResult {
  /** Whole-day components in local time. */
  year: number;
  month: number; // 1-12
  day: number;
}

interface TimeResult {
  hour: number;
  minute: number;
}

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const DAYS_PER_WEEK = 7;

/**
 * Unicode-aware word boundaries.
 *
 * JavaScript's `\b` only treats ASCII `[A-Za-z0-9_]` as word characters, so it
 * fails for Cyrillic (e.g. `\bзавтра\b` never matches inside Russian text).
 * These lookaround snippets treat Latin, Cyrillic, digits and `_` as word
 * characters and assert a boundary against anything else (or string edges).
 */
const WORD_CHAR = 'A-Za-z0-9_\\u0400-\\u04FF\\u0500-\\u052F';
// Exclude `#` before date/time tokens so URL anchors like `#завтра` or `#вечером`
// are never misparsed as deadlines or parts of day (#698).
const WB_BEFORE = `(?<![${WORD_CHAR}#])`;
const WB_AFTER = `(?![${WORD_CHAR}])`;

const PART_OF_DAY_TIME: Readonly<Record<string, TimeResult>> = {
  утром: { hour: 9, minute: 0 },
  'в обед': { hour: 13, minute: 0 },
  днём: { hour: 14, minute: 0 },
  днем: { hour: 14, minute: 0 },
  вечером: { hour: 18, minute: 0 },
  ночью: { hour: 23, minute: 0 }
};

// Order matters: "в обед" (multi-word) before single words so the longer
// phrase wins, and "днём"/"днем" both covered.
const PART_OF_DAY_WORDS: readonly string[] = [
  'в обед', // i18n-ignore: Russian NLP parser token
  'утром', // i18n-ignore: Russian NLP parser token
  'днём', // i18n-ignore: Russian NLP parser token
  'днем', // i18n-ignore: Russian NLP parser token
  'вечером', // i18n-ignore: Russian NLP parser token
  'ночью', // i18n-ignore: Russian NLP parser token
];

const WEEKDAY_NAMES: readonly string[] = [
  'воскресенье', // i18n-ignore: Russian NLP parser token
  'понедельник', // i18n-ignore: Russian NLP parser token
  'вторник', // i18n-ignore: Russian NLP parser token
  'среда', // i18n-ignore: Russian NLP parser token
  'четверг', // i18n-ignore: Russian NLP parser token
  'пятница', // i18n-ignore: Russian NLP parser token
  'суббота', // i18n-ignore: Russian NLP parser token
];

// Accusative forms used after "в" / "в следующий".
const WEEKDAY_ACCUSATIVE: Readonly<Record<string, number>> = {
  понедельник: 1,
  вторник: 2,
  среду: 3,
  среда: 3,
  четверг: 4,
  пятницу: 5,
  пятница: 5,
  субботу: 6,
  суббота: 6,
  воскресенье: 0
};

/** Escape literal text for safe use inside a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Build a local Date from explicit components (avoids UTC drift). */
function makeLocalDate(date: DateResult, time: TimeResult): Date {
  return new Date(date.year, date.month - 1, date.day, time.hour, time.minute, 0, 0);
}

/** Date components for a given local Date. */
function dateComponents(d: Date): DateResult {
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

/** Add whole days to date-only components, normalizing via Date math. */
function addDays(date: DateResult, days: number): DateResult {
  const d = new Date(date.year, date.month - 1, date.day + days);
  return dateComponents(d);
}

/** Format date-only components as plain `YYYY-MM-DD` (backend normalizes to 23:59 in org/user TZ; GitLab #328). */
function toDateOnly(date: DateResult): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.year}-${pad(date.month)}-${pad(date.day)}`;
}

/** True if (year, month, day) is a real calendar date (e.g. rejects 31.02 or 15.13). */
function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

/**
 * Format a local moment as an ISO-like string that preserves the local
 * wall-clock time (with timezone offset suffix), so the UI shows what the user
 * meant regardless of the runtime timezone.
 */
function toLocalIso(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const offsetMinutes = -d.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const offset = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:00${offset}`
  );
}

/**
 * Tracks which character ranges of the original string were consumed by a
 * token, so the title can be reconstructed cleanly.
 */
class Consumed {
  private readonly ranges: MatchRange[] = [];

  add(start: number, end: number): void {
    this.ranges.push({ start, end });
  }

  /** True if [start, end) overlaps an already-consumed range. */
  overlaps(start: number, end: number): boolean {
    return this.ranges.some((r) => start < r.end && end > r.start);
  }

  /** Build the residual title by removing consumed ranges and collapsing gaps. */
  residual(source: string): string {
    if (this.ranges.length === 0) {
      return source.trim();
    }
    const sorted = [...this.ranges].sort((a, b) => a.start - b.start);
    let result = '';
    let cursor = 0;
    for (const r of sorted) {
      if (r.start > cursor) {
        result += source.slice(cursor, r.start);
      }
      cursor = Math.max(cursor, r.end);
    }
    if (cursor < source.length) {
      result += source.slice(cursor);
    }
    return result.replace(/\s{2,}/g, ' ').trim();
  }
}

/** Find the first regex match whose range is not already consumed. */
function findFreeMatch(
  source: string,
  regex: RegExp,
  consumed: Consumed
): RegExpExecArray | null {
  // Ensure global so we can iterate; callers pass global regexes.
  regex.lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(source);
  while (match !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (!consumed.overlaps(start, end)) {
      return match;
    }
    match = regex.exec(source);
  }
  return null;
}

interface ParseContext {
  readonly source: string;
  readonly now: Date;
  readonly consumed: Consumed;
  readonly tokens: QuickAddToken[];
  date: DateResult | null;
  time: TimeResult | null;
}

function recordToken(
  ctx: ParseContext,
  match: RegExpExecArray,
  kind: QuickAddToken['kind']
): void {
  const start = match.index;
  const end = start + match[0].length;
  ctx.consumed.add(start, end);
  ctx.tokens.push({ text: match[0].trim(), kind });
}

function matchNumericDatePattern(ctx: ParseContext, regex: RegExp): void {
  if (ctx.date !== null) {
    return;
  }
  regex.lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(ctx.source);
  while (match !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (!ctx.consumed.overlaps(start, end)) {
      const day = Number(match[1]);
      const month = Number(match[2]);
      const year = match[3] ? Number(match[3]) : ctx.now.getFullYear();
      if (isValidCalendarDate(year, month, day)) {
        ctx.date = { year, month, day };
        if (match[4] !== undefined && match[5] !== undefined) {
          const hour = Number(match[4]);
          const minute = Number(match[5]);
          if (hour <= 23 && minute <= 59) {
            ctx.time = { hour, minute };
            recordToken(ctx, match, 'date');
            return;
          }
          // Date is valid, trailing HH:MM is out of range — consume only the date token.
          const dateLen = match[0].indexOf(' ');
          const dateText = dateLen > 0 ? match[0].slice(0, dateLen) : match[0];
          ctx.consumed.add(start, start + dateText.length);
          ctx.tokens.push({ text: dateText.trim(), kind: 'date' });
          return;
        }
        recordToken(ctx, match, 'date');
        return;
      }
    }
    match = regex.exec(ctx.source);
  }
}

/** 1a. Full numeric date DD.MM.YYYY, optionally followed by HH:MM. */
function parseFullNumericDate(ctx: ParseContext): void {
  const regex = new RegExp(
    `(?<![${WORD_CHAR}.#])(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})(?![${WORD_CHAR}.])(?:\\s+(\\d{1,2}):(\\d{2})(?![${WORD_CHAR}.:]))?`,
    'g'
  );
  matchNumericDatePattern(ctx, regex);
}

/**
 * 1b. Short numeric date DD.MM (without year), optionally followed by HH:MM.
 * Runs AFTER relative days ("сегодня", "завтра", ...), so a title prefix like
 * "QA-TEST 11.12 без времени завтра" keeps "11.12" in the title and resolves
 * the explicit "завтра" as the due date (GitLab #328).
 */
function parseShortNumericDate(ctx: ParseContext): void {
  const regex = new RegExp(
    `(?<![${WORD_CHAR}.#])(\\d{1,2})\\.(\\d{1,2})()(?!\\.|[${WORD_CHAR}])(?:\\s+(\\d{1,2}):(\\d{2})(?![${WORD_CHAR}.:]))?`,
    'g'
  );
  matchNumericDatePattern(ctx, regex);
}

/** 2. Relative days: сегодня / завтра / послезавтра / вчера. */
function parseRelativeDay(ctx: ParseContext): void {
  if (ctx.date !== null) {
    return;
  }
  const map: Readonly<Record<string, number>> = {
    позавчера: -2,
    вчера: -1,
    сегодня: 0,
    завтра: 1,
    послезавтра: 2
  };
  const regex = new RegExp(
    `${WB_BEFORE}(позавчера|вчера|сегодня|завтра|послезавтра)${WB_AFTER}`,
    'gi'
  );
  const match = findFreeMatch(ctx.source, regex, ctx.consumed);
  if (match === null) {
    return;
  }
  const word = match[1];
  if (word === undefined) {
    return;
  }
  const offset = map[word.toLowerCase()];
  if (offset === undefined) {
    return;
  }
  ctx.date = addDays(dateComponents(ctx.now), offset);
  recordToken(ctx, match, 'date');
}

/** 3. Weekdays: "в понедельник", "во вторник", "в следующую пятницу", "след среду". */
function parseWeekday(ctx: ParseContext): void {
  if (ctx.date !== null) {
    return;
  }
  const names = Object.keys(WEEKDAY_ACCUSATIVE).map(escapeRegExp).join('|');
  const regex = new RegExp(
    `${WB_BEFORE}(?:во?\\s+)?(?:(следующ(?:ий|ую|ее)|след)\\s+)?(?:во?\\s+)?(${names})${WB_AFTER}`,
    'gi'
  );
  const match = findFreeMatch(ctx.source, regex, ctx.consumed);
  if (match === null) {
    return;
  }
  const nextModifier = match[1];
  const dayWord = match[2];
  if (dayWord === undefined) {
    return;
  }
  const targetDow = WEEKDAY_ACCUSATIVE[dayWord.toLowerCase()];
  if (targetDow === undefined) {
    return;
  }
  // Require a leading "в"/"во" or a "следующий"-style modifier so a bare noun in the
  // title (e.g. "среда" as a name) is not over-eagerly consumed.
  const hasLeadingV = /^во?\s/i.test(match[0]);
  if (nextModifier === undefined && !hasLeadingV) {
    return;
  }

  const todayDow = ctx.now.getDay();
  let delta = (targetDow - todayDow + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  if (delta === 0) {
    delta = DAYS_PER_WEEK; // nearest future, never "today"
  }
  if (nextModifier !== undefined) {
    delta += DAYS_PER_WEEK; // "следующий" = a week beyond the nearest
  }
  ctx.date = addDays(dateComponents(ctx.now), delta);
  recordToken(ctx, match, 'date');
}

/** 4. Relative offsets: "через N минут/час/дней/недель". */
function parseRelativeOffset(ctx: ParseContext): void {
  if (ctx.date !== null || ctx.time !== null) {
    return;
  }
  // The numeric amount is optional: "через неделю" / "через час" mean "in 1 ...".
  const regex = new RegExp(
    `${WB_BEFORE}через\\s+(?:(\\d+)\\s+)?(минут[уы]?|мин|час(?:а|ов)?|день|дн[яей]|недел[юия]|недель)${WB_AFTER}`,
    'gi'
  );
  const match = findFreeMatch(ctx.source, regex, ctx.consumed);
  if (match === null) {
    return;
  }
  const amountRaw = match[1];
  const unitRaw = match[2];
  if (unitRaw === undefined) {
    return;
  }
  const amount = amountRaw === undefined ? 1 : Number(amountRaw);
  const unit = unitRaw.toLowerCase();
  let ms = 0;
  if (unit.startsWith('мин')) {
    ms = amount * MS_PER_MINUTE;
  } else if (unit.startsWith('час')) {
    ms = amount * MS_PER_HOUR;
  } else if (unit.startsWith('недел')) {
    ms = amount * DAYS_PER_WEEK * MS_PER_DAY;
  } else {
    // день / дня / дней / дни
    ms = amount * MS_PER_DAY;
  }
  const target = new Date(ctx.now.getTime() + ms);
  ctx.date = dateComponents(target);
  ctx.time = { hour: target.getHours(), minute: target.getMinutes() };
  recordToken(ctx, match, 'date');
}

/** 5. Part of day: утром/днём/вечером/ночью/в обед -> a time. */
function parsePartOfDay(ctx: ParseContext): void {
  if (ctx.time !== null) {
    return;
  }
  const alternation = PART_OF_DAY_WORDS.map(escapeRegExp).join('|');
  const regex = new RegExp(`${WB_BEFORE}(${alternation})${WB_AFTER}`, 'gi');
  const match = findFreeMatch(ctx.source, regex, ctx.consumed);
  if (match === null) {
    return;
  }
  const word = match[1];
  if (word === undefined) {
    return;
  }
  const time = PART_OF_DAY_TIME[word.toLowerCase()];
  if (time === undefined) {
    return;
  }
  ctx.time = time;
  recordToken(ctx, match, 'time');
}

/** 6. Explicit time: "в 18:00", "18:00", "в 9". Requires ":" (never ".", which belongs to dates). */
function parseExplicitTime(ctx: ParseContext): void {
  if (ctx.time !== null) {
    return;
  }
  // HH:MM with optional leading "в". Never match "." so DD.MM / DD.MM.YYYY dates cannot be misparsed as time.
  const regexHm = new RegExp(
    `(?:${WB_BEFORE}в\\s+)?(?<![${WORD_CHAR}.:#])(\\d{1,2}):(\\d{2})(?![${WORD_CHAR}.:])`,
    'gi'
  );
  regexHm.lastIndex = 0;
  let matchHm: RegExpExecArray | null = regexHm.exec(ctx.source);
  while (matchHm !== null) {
    const start = matchHm.index;
    const end = start + matchHm[0].length;
    if (!ctx.consumed.overlaps(start, end)) {
      const hour = Number(matchHm[1]);
      const minute = Number(matchHm[2]);
      if (hour <= 23 && minute <= 59) {
        ctx.time = { hour, minute };
        recordToken(ctx, matchHm, 'time');
        return;
      }
    }
    matchHm = regexHm.exec(ctx.source);
  }
  // "в 9" -> 09:00. Requires the leading "в" to avoid eating arbitrary numbers or dates ("в 11.12").
  const regexBare = new RegExp(`${WB_BEFORE}в\\s+(\\d{1,2})(?![:.\\d])${WB_AFTER}`, 'gi');
  regexBare.lastIndex = 0;
  let matchBare: RegExpExecArray | null = regexBare.exec(ctx.source);
  while (matchBare !== null) {
    const start = matchBare.index;
    const end = start + matchBare[0].length;
    if (!ctx.consumed.overlaps(start, end)) {
      const hour = Number(matchBare[1]);
      if (hour <= 23) {
        ctx.time = { hour, minute: 0 };
        recordToken(ctx, matchBare, 'time');
        return;
      }
    }
    matchBare = regexBare.exec(ctx.source);
  }
}

/** 7. Priority markers. */
function parsePriority(ctx: ParseContext): 1 | 2 | 3 | null {
  // High via keyword: !срочно / !важно (word may follow the bang).
  const regexKeyword = new RegExp(`!(?:срочно|важно)${WB_AFTER}`, 'gi');
  const matchKeyword = findFreeMatch(ctx.source, regexKeyword, ctx.consumed);
  if (matchKeyword !== null) {
    recordToken(ctx, matchKeyword, 'priority');
    return 1;
  }
  // Bang runs: !!! or more => high(1); !! => medium(2); ! => high(1).
  const regexBangs = /!{1,}/g;
  const matchBangs = findFreeMatch(ctx.source, regexBangs, ctx.consumed);
  if (matchBangs !== null) {
    recordToken(ctx, matchBangs, 'priority');
    const count = matchBangs[0].length;
    if (count === 2) {
      return 2;
    }
    return 1; // single bang or !!! and longer => high
  }
  return null;
}

/**
 * 0. Standalone hashtags: #word (letters/digits/_/Cyrillic, internal hyphens allowed),
 * preceded only by start-of-string or whitespace so URL fragments like
 * `https://example.com/#docs` are preserved (#697), hyphenated tags like `#QA-TEST`
 * stay intact (#615), and day/time tag names like `#завтра` / `#вечером` are claimed
 * before date/time parsing (#698).
 */
function parseTags(ctx: ParseContext): string[] {
  const tags: string[] = [];
  const regex = new RegExp(
    `(?<=^|\\s)#([${WORD_CHAR}](?:[${WORD_CHAR}-]*[${WORD_CHAR}])?)(?![${WORD_CHAR}-])`,
    'g'
  );
  let match: RegExpExecArray | null = regex.exec(ctx.source);
  while (match !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const name = match[1];
    if (name !== undefined && !ctx.consumed.overlaps(start, end)) {
      ctx.consumed.add(start, end);
      ctx.tokens.push({ text: match[0], kind: 'tag' });
      tags.push(name);
    }
    match = regex.exec(ctx.source);
  }
  return tags;
}

/**
 * Combine the recognized date and time into a dueAt string:
 *
 * - date + time => local ISO string with timezone offset.
 * - date only   => plain `YYYY-MM-DD` so backend stores 23:59 in org/user TZ (GitLab #328).
 * - time only   => today at that time, rolled to tomorrow if already passed.
 * - neither     => null.
 */
function resolveDueAt(
  date: DateResult | null,
  time: TimeResult | null,
  now: Date
): string | null {
  if (date === null && time === null) {
    return null;
  }
  if (date !== null) {
    if (time === null) {
      return toDateOnly(date);
    }
    return toLocalIso(makeLocalDate(date, time));
  }
  // time only
  const t = time as TimeResult;
  const today = dateComponents(now);
  let candidate = makeLocalDate(today, t);
  if (candidate.getTime() <= now.getTime()) {
    candidate = makeLocalDate(addDays(today, 1), t);
  }
  return toLocalIso(candidate);
}

/**
 * Parse a quick-add string into structured task fields.
 *
 * @param input Raw user text.
 * @param now   Reference "current" time (defaults to `new Date()`).
 */
export function parseQuickAdd(input: string, now: Date = new Date()): ParsedQuickAdd {
  const source = input ?? '';
  const ctx: ParseContext = {
    source,
    now,
    consumed: new Consumed(),
    tokens: [],
    date: null,
    time: null
  };

  // Order encodes the documented precedence: standalone #tags first so
  // #завтра / #вечером are never split into dates/times (#698).
  const tags = parseTags(ctx);
  parseFullNumericDate(ctx);
  parseRelativeDay(ctx);
  parseShortNumericDate(ctx);
  parseWeekday(ctx);
  parseRelativeOffset(ctx);
  parsePartOfDay(ctx);
  parseExplicitTime(ctx);
  const priority = parsePriority(ctx);

  const dueAt = resolveDueAt(ctx.date, ctx.time, now);
  const title = ctx.consumed.residual(source);

  return {
    title,
    dueAt,
    priority,
    tags,
    tokens: ctx.tokens
  };
}

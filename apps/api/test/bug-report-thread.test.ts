import { afterAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import {
  listBugFiles, storeBugFile, deleteBugFile, BUG_FILE_MAX_BYTES, BUG_FILES_PER_REPORT,
} from '../src/bugs/files.js';
import { addBugComment, listBugComments } from '../src/bugs/comments.js';

/**
 * Вложения и переписка багрепорта.
 *
 * Один автоснимок экрана редко объясняет проблему, а разбор до этого шёл в одну
 * сторону: разбирающий закрывал репорт с комментарием, спросить и ответить было
 * негде. Проверяем то, на чём это ломается тихо: несколько файлов в одном
 * репорте, повторная отправка того же файла, опознание картинки по содержимому
 * (у снимка из буфера имени нет) и адресат уведомления о реплике.
 */
const MARK = `BUGTHREAD-${Date.now()}`;
const SLOW = { timeout: 60000 };

/** Однопиксельный PNG: сигнатура настоящая, поэтому опознаётся как картинка. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const reportIds: number[] = [];
let createdOtherId: number | null = null;

async function makeReport(reporterId: number, assigneeId: number | null): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO bug_reports (account_id, reporter_id, assignee_id, description)
     VALUES ($1,$2,$3,$4) RETURNING id`,
    [acc, reporterId, assigneeId, `${MARK} репорт`]
  )).rows[0].id as number;
  reportIds.push(Number(id));
  return Number(id);
}

describe('вложения багрепорта', () => {
  it('в одном репорте живут несколько файлов, повторный — не плодит строк', SLOW, async () => {
    const reportId = await makeReport(1, 1);

    const shot = await storeBugFile(1, reportId, PNG, '');
    expect(shot.isImage, 'снимок без имени опознан по содержимому').toBe(true);
    expect(shot.filename, 'безымянному снимку имя придумано').toBeTruthy();

    const doc = await storeBugFile(1, reportId, Buffer.from('шаг 1, шаг 2'), 'шаги.txt');
    expect(doc.isImage, 'текстовый файл картинкой не считается').toBe(false);

    await storeBugFile(1, reportId, PNG, 'тот-же-снимок.png');

    const files = await listBugFiles(reportId);
    expect(files.length, 'два разных файла, повторный слился с первым').toBe(2);
    expect(files.some((f) => f.filename === 'тот-же-снимок.png'), 'имя у повторного обновилось').toBe(true);
  });

  it('пустое тело и чужой репорт не принимаются', SLOW, async () => {
    const reportId = await makeReport(1, 1);
    await expect(storeBugFile(1, reportId, Buffer.alloc(0), 'x.png')).rejects.toThrow(/Пустое тело/);
    await expect(storeBugFile(1, 999_999_999, PNG, 'x.png')).rejects.toThrow(/не найден/i);
  });

  /*
   * Потолки нужны, чтобы в репорт не уехал дамп базы: место на боевом стенде
   * общее с самой базой и бэкапами. Проверяем оба и то, что упереться в них —
   * не тупик: лишнее убирается, и место освобождается.
   */
  it('файл сверх потолка не принимается, а в отказе назван сам потолок', SLOW, async () => {
    const reportId = await makeReport(1, 1);
    const huge = Buffer.alloc(BUG_FILE_MAX_BYTES + 1, 7);
    // Число в сообщении берём из той же константы: человеку называют предел, и
    // разъехавшийся текст («до 10 МБ» при потолке в 25) хуже отсутствующего.
    const limitMb = Math.round(BUG_FILE_MAX_BYTES / 1024 / 1024);

    await expect(storeBugFile(1, reportId, huge, 'дамп.bin'))
      .rejects.toThrow(new RegExp(`больше ${limitMb} МБ`, 'i'));
  });

  it('больше десяти вложений репорт не берёт, но повтор того же файла не считается новым', SLOW, async () => {
    const reportId = await makeReport(1, 1);
    for (let i = 0; i < BUG_FILES_PER_REPORT; i++) {
      await storeBugFile(1, reportId, Buffer.from(`файл номер ${i}`), `f${i}.txt`);
    }
    expect((await listBugFiles(reportId)).length).toBe(BUG_FILES_PER_REPORT);

    // Тот же файл повторно — прежняя строка, отказа быть не должно.
    await storeBugFile(1, reportId, Buffer.from('файл номер 0'), 'f0-again.txt');
    expect((await listBugFiles(reportId)).length).toBe(BUG_FILES_PER_REPORT);

    await expect(storeBugFile(1, reportId, Buffer.from('одиннадцатый'), 'f10.txt'))
      .rejects.toThrow(/уже приложено 10 файлов/i);
  });

  it('убранное вложение освобождает место под новое', SLOW, async () => {
    const reportId = await makeReport(1, 1);
    const first = await storeBugFile(1, reportId, Buffer.from('первый'), 'a.txt');
    for (let i = 1; i < BUG_FILES_PER_REPORT; i++) {
      await storeBugFile(1, reportId, Buffer.from(`ещё ${i}`), `b${i}.txt`);
    }
    await expect(storeBugFile(1, reportId, Buffer.from('лишний'), 'c.txt')).rejects.toThrow(/уже приложено/i);

    expect(await deleteBugFile(reportId, first.id)).toBe(true);
    const added = await storeBugFile(1, reportId, Buffer.from('лишний'), 'c.txt');

    expect(added.filename).toBe('c.txt');
    expect((await listBugFiles(reportId)).length).toBe(BUG_FILES_PER_REPORT);
    expect(await deleteBugFile(reportId, 999_999_999)).toBe(false);
  });
});

describe('переписка в багрепорте', () => {
  it('реплики обеих сторон идут по порядку, а уведомление уходит второй стороне', SLOW, async () => {
    const acc = await accountId();
    // Репортёр — один человек, разбирающий — другой: иначе «вторая сторона»
    // совпадёт с автором и проверять будет нечего.
    const other = Number((await pool.query(
      `INSERT INTO users (account_id, login, name, surname, role, type, status)
       VALUES ($1, $2, 'Bug', 'Thread', 'member', 'user', 'active') RETURNING id`,
      [acc, `bug-thread-${Date.now()}-${process.pid}`]
    )).rows[0].id);
    createdOtherId = other;

    const reportId = await makeReport(other, 1);
    const noticePattern = `Багрепорт #${reportId}:%`;
    const before = (await pool.query(
      `SELECT count(*)::int AS n FROM notifications WHERE type='bug_comment' AND text LIKE $1`,
      [noticePattern]
    )).rows[0].n as number;

    await addBugComment(1, reportId, 'Какой браузер?');
    await addBugComment(other, reportId, 'Яндекс, снимок приложил');

    const thread = await listBugComments(reportId);
    expect(thread.map((c) => c.text)).toEqual(['Какой браузер?', 'Яндекс, снимок приложил']);
    expect(thread[0]!.authorName, 'у реплики есть автор — анонимок в разборе не бывает').toBeTruthy();

    const notices = (await pool.query(
      `SELECT user_id AS "userId" FROM notifications
        WHERE type='bug_comment' AND text LIKE $1 ORDER BY id DESC LIMIT 2`,
      [noticePattern]
    )).rows as Array<{ userId: number }>;
    const after = (await pool.query(
      `SELECT count(*)::int AS n FROM notifications WHERE type='bug_comment' AND text LIKE $1`,
      [noticePattern]
    )).rows[0].n as number;
    expect(after - before, 'на каждую реплику — одно уведомление').toBe(2);
    expect(new Set(notices.map((n) => Number(n.userId))), 'каждый узнал о реплике другого')
      .toEqual(new Set([1, other]));
  });

  it('пустая реплика не сохраняется', SLOW, async () => {
    const reportId = await makeReport(1, 1);
    await expect(addBugComment(1, reportId, '   ')).rejects.toThrow(/Пустая реплика/);
  });
});

afterAll(async () => {
  try {
    for (const reportId of reportIds) {
      await pool.query(`DELETE FROM notifications WHERE type='bug_comment' AND text LIKE $1`,
        [`Багрепорт #${reportId}:%`]);
    }
    if (reportIds.length) {
      await pool.query('DELETE FROM bug_reports WHERE id = ANY($1::bigint[])', [reportIds]);
    }
    if (createdOtherId != null) await pool.query('DELETE FROM users WHERE id=$1', [createdOtherId]);
  } catch { /* ignore cleanup failure */ }
  await pool.end();
});

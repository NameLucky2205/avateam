import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { type Viewer } from '../src/records.js';
import { storeRecordImage, resolveImageForViewer } from '../src/files/record-images.js';
import { sniffImageMime, safeFilename, extensionOf } from '../src/files/image-type.js';
import { sanitizePageHtml } from '../src/record-page/model.js';
import { readStored } from '../src/files/storage.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Картинки страницы записи.
 *
 * Проверяем ровно те места, где путь «вставил картинку → она видна» ломается
 * незаметно: определение типа по содержимому (а не по слову клиента), права на
 * файл, и стык с санитайзером — адрес, который выдаёт загрузка, обязан
 * переживать очистку разметки. Если стык разойдётся, картинка будет исчезать
 * при сохранении, и виноватым будет выглядеть редактор.
 */
const MARK = `IMG-${Date.now()}`;

// Настоящий однопиксельный PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBP', 'ascii'),
]);

let owner: Viewer;
let stranger: Viewer;
let strangerId = 0;
let recordId = 0;

beforeAll(async () => {
  const acc = await accountId();
  const actorId = await testActorId();
  owner = { userId: actorId, role: 'owner', isStaff: true };

  // Сотрудник без доступа к записи: рядовой участник, не состоящий в команде и
  // не назначенный исполнителем.
  strangerId = Number(
    (await pool.query(
      `INSERT INTO users (account_id, login, name, surname, role, kind)
       VALUES ($1,$2,'Чужой','Сотрудник','member','staff') RETURNING id`,
      [acc, `${MARK}-stranger`]
    )).rows[0].id
  );
  stranger = { userId: strangerId, role: 'member', isStaff: true };

  recordId = ((await createTestTask(`${MARK}-запись`)) as { id: number }).id;
});

describe('тип картинки определяется по содержимому', () => {
  it('распознаёт PNG, JPEG, GIF и WebP', () => {
    expect(sniffImageMime(PNG)).toBe('image/png');
    expect(sniffImageMime(JPEG)).toBe('image/jpeg');
    expect(sniffImageMime(GIF)).toBe('image/gif');
    expect(sniffImageMime(WEBP)).toBe('image/webp');
  });

  it('HTML со скриптом не проходит, как бы он ни назывался', () => {
    // Главный сценарий: файл «схема.png» с заголовком image/png, внутри которого
    // разметка. Догадайся браузер по содержимому — выполнил бы её на нашем домене.
    expect(sniffImageMime(Buffer.from('<script>alert(1)</script>', 'utf8'))).toBeNull();
  });

  it('SVG отвергается намеренно — это XML, в котором допустим скрипт', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    expect(sniffImageMime(Buffer.from(svg, 'utf8'))).toBeNull();
  });

  it('пустой файл не картинка', () => {
    expect(sniffImageMime(Buffer.alloc(0))).toBeNull();
  });

  it('RIFF без WEBP внутри не считается картинкой', () => {
    const riffWave = Buffer.concat([
      Buffer.from('RIFF', 'ascii'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WAVE', 'ascii'),
    ]);
    expect(sniffImageMime(riffWave)).toBeNull();
  });
});

describe('имя файла', () => {
  it('расширение приводится к распознанному типу', () => {
    // «счёт.pdf» с содержимым PNG не должен сохраниться под именем, обещающим PDF.
    expect(safeFilename('счёт.pdf', 'image/png')).toBe('счёт.png');
  });

  it('путь в имени не выживает', () => {
    expect(safeFilename('../../etc/passwd', 'image/png')).not.toContain('/');
    expect(safeFilename('..\\..\\secret', 'image/png')).not.toContain('\\');
  });

  it('пустое имя заменяется на осмысленное', () => {
    expect(safeFilename('', 'image/gif')).toBe(`изображение.${extensionOf('image/gif')}`);
    expect(safeFilename(undefined, 'image/jpeg')).toBe('изображение.jpg');
  });
});

describe('загрузка и выдача', () => {
  it('картинка сохраняется и читается по ключу', async () => {
    const img = await storeRecordImage(owner, recordId, PNG, 'схема.png');
    expect(img.mime).toBe('image/png');
    expect(img.key).toMatch(/^[a-f0-9]{64}$/);
    expect(img.url).toBe(`/api/files/${img.key}`);

    const found = await resolveImageForViewer(owner, img.key);
    expect(found?.mimeType).toBe('image/png');
    // Содержимое на диске совпадает с тем, что загрузили.
    expect(await readStored(found!.storageKey)).toEqual(PNG);
  });

  it('повторная вставка той же картинки не плодит вложения', async () => {
    const before = (await pool.query(
      'SELECT count(*)::int AS n FROM record_attachments WHERE record_id=$1', [recordId]
    )).rows[0].n as number;

    await storeRecordImage(owner, recordId, GIF, 'один.gif');
    await storeRecordImage(owner, recordId, GIF, 'один.gif');

    const after = (await pool.query(
      'SELECT count(*)::int AS n FROM record_attachments WHERE record_id=$1', [recordId]
    )).rows[0].n as number;
    expect(after).toBe(before + 1);
  });

  it('не-картинка отвергается с 415', async () => {
    await expect(
      storeRecordImage(owner, recordId, Buffer.from('<script>alert(1)</script>'), 'x.png')
    ).rejects.toMatchObject({ status: 415 });
  });

  it('пустое тело отвергается', async () => {
    await expect(storeRecordImage(owner, recordId, Buffer.alloc(0), 'x.png'))
      .rejects.toMatchObject({ status: 400 });
  });

  it('в чужую запись загрузить нельзя', async () => {
    await expect(storeRecordImage(stranger, recordId, PNG, 'x.png'))
      .rejects.toMatchObject({ status: 404 });
  });
});

describe('права на файл', () => {
  it('тот, кому не видна запись, не получает и картинку', async () => {
    const img = await storeRecordImage(owner, recordId, JPEG, 'скрин.jpg');
    expect(await resolveImageForViewer(owner, img.key)).not.toBeNull();
    // Права на файл — права на запись: иначе адрес картинки становится обходом
    // видимости договора.
    expect(await resolveImageForViewer(stranger, img.key)).toBeNull();
  });

  it('несуществующий и некорректный ключ отвечают одинаково', async () => {
    // Разные ответы позволили бы перебором узнать, какие файлы есть в аккаунте.
    expect(await resolveImageForViewer(owner, 'не-ключ')).toBeNull();
    expect(await resolveImageForViewer(owner, 'a'.repeat(64))).toBeNull();
  });
});

describe('стык с санитайзером страницы', () => {
  it('адрес от загрузки переживает очистку разметки', async () => {
    const img = await storeRecordImage(owner, recordId, WEBP, 'диаграмма.webp');
    const html = sanitizePageHtml(`<p><img src="${img.url}" alt="схема"></p>`);
    // Если бы форматы адреса разошлись, картинка молча исчезала бы при
    // сохранении страницы, и виноватым выглядел бы редактор.
    expect(html).toContain(`src="${img.url}"`);
  });

  it('чужой адрес картинки вырезается', () => {
    const html = sanitizePageHtml('<p><img src="https://tracker.example.com/pixel.png"></p>');
    expect(html).not.toContain('tracker.example.com');
    expect(html).not.toContain('<img');
  });

  it('blob-адрес до базы не долетает', () => {
    // Редактор показывает картинки через blob:, а сохраняет канонический адрес.
    // Санитайзер — страховка на случай, если обратная замена не сработает.
    const html = sanitizePageHtml('<p><img src="blob:http://localhost:5173/abc-def"></p>');
    expect(html).not.toContain('blob:');
  });
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM record_attachments WHERE record_id = $1', [recordId]);
    await pool.query(`DELETE FROM records WHERE title LIKE '%' || $1 || '%'`, [MARK]);
    await pool.query('DELETE FROM users WHERE id = $1', [strangerId]);
  } catch {
    /* ignore cleanup failure */
  }
  await pool.end();
});

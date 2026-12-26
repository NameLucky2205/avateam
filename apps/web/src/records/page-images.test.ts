import { describe, it, expect } from 'vitest';

import { imageKeysIn, toDisplayHtml, toStorageHtml, orphanBlobs } from './page-images';

/**
 * Подмена адресов картинок между хранимым и показываемым видом.
 *
 * Главное свойство: путь «показали → сохранили» обязан возвращать ровно тот же
 * канонический адрес. Разойдись он — сервер вырежет <img> при очистке разметки,
 * картинка исчезнет из документа, и выглядеть это будет как потеря содержимого.
 */
const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);
const BLOB_A = 'blob:http://localhost:5173/aaaa-1111';
const BLOB_B = 'blob:http://localhost:5173/bbbb-2222';

describe('поиск ключей в разметке', () => {
  it('находит все картинки без повторов, в порядке появления', () => {
    const html = `<img src="/api/files/${KEY_B}"><p>текст</p><img src="/api/files/${KEY_A}"><img src="/api/files/${KEY_B}">`;
    expect(imageKeysIn(html)).toEqual([KEY_B, KEY_A]);
  });

  it('пустая разметка — пустой список', () => {
    expect(imageKeysIn('<p>без картинок</p>')).toEqual([]);
  });

  it('не принимает за ключ произвольную строку в адресе', () => {
    expect(imageKeysIn('<img src="/api/files/../../etc/passwd">')).toEqual([]);
    expect(imageKeysIn('<img src="/api/files/короткий">')).toEqual([]);
  });
});

describe('показ: канонический адрес → blob', () => {
  it('подменяет известные ключи', () => {
    const html = `<img src="/api/files/${KEY_A}" alt="схема">`;
    const out = toDisplayHtml(html, new Map([[KEY_A, BLOB_A]]));
    expect(out).toBe(`<img src="${BLOB_A}" alt="схема">`);
  });

  it('неизвестный ключ остаётся каноническим', () => {
    // Пусть картинка не загрузится, чем подменится на чужую или исчезнет.
    const html = `<img src="/api/files/${KEY_B}">`;
    expect(toDisplayHtml(html, new Map([[KEY_A, BLOB_A]]))).toBe(html);
  });
});

describe('сохранение: blob → канонический адрес', () => {
  it('возвращает канонический вид', () => {
    const html = `<img src="${BLOB_A}" alt="схема">`;
    const res = toStorageHtml(html, new Map([[BLOB_A, KEY_A]]));
    expect(res.html).toBe(`<img src="/api/files/${KEY_A}" alt="схема">`);
    expect(res.unresolved).toBe(0);
  });

  it('неизвестный blob считается и остаётся на месте', () => {
    const res = toStorageHtml(`<img src="${BLOB_B}">`, new Map([[BLOB_A, KEY_A]]));
    expect(res.unresolved).toBe(1);
  });

  it('не трогает обычные ссылки и уже канонические адреса', () => {
    const html = `<a href="https://example.com">ссылка</a><img src="/api/files/${KEY_A}">`;
    const res = toStorageHtml(html, new Map());
    expect(res.html).toBe(html);
    expect(res.unresolved).toBe(0);
  });
});

describe('круговой путь', () => {
  it('показ и сохранение возвращают исходную разметку', () => {
    // Ровно то свойство, ради которого обе функции и написаны.
    const original = `<p>До</p><img src="/api/files/${KEY_A}" alt="раз"><p>между</p><img src="/api/files/${KEY_B}" alt="два"><p>после</p>`;
    const keyToBlob = new Map([[KEY_A, BLOB_A], [KEY_B, BLOB_B]]);
    const blobToKey = new Map([[BLOB_A, KEY_A], [BLOB_B, KEY_B]]);

    const shown = toDisplayHtml(original, keyToBlob);
    expect(shown).not.toContain('/api/files/');

    const saved = toStorageHtml(shown, blobToKey);
    expect(saved.html).toBe(original);
    expect(saved.unresolved).toBe(0);
  });

  it('картинка, добавленная в редакторе, тоже возвращается к каноническому виду', () => {
    // Вставка из буфера: файл загружен, в документ вставлен blob, ключ известен.
    const shown = `<p>текст</p><img src="${BLOB_A}">`;
    const saved = toStorageHtml(shown, new Map([[BLOB_A, KEY_A]]));
    expect(saved.html).toBe(`<p>текст</p><img src="/api/files/${KEY_A}">`);
  });
});

describe('уборка неиспользуемых blob', () => {
  it('находит ссылки, которых больше нет в документе', () => {
    // Без отзыва objectURL содержимое висит в памяти вкладки до перезагрузки.
    const html = `<img src="${BLOB_A}">`;
    const map = new Map([[BLOB_A, KEY_A], [BLOB_B, KEY_B]]);
    expect(orphanBlobs(html, map)).toEqual([BLOB_B]);
  });

  it('пока ссылка в документе — она не сирота', () => {
    expect(orphanBlobs(`<img src="${BLOB_A}">`, new Map([[BLOB_A, KEY_A]]))).toEqual([]);
  });
});

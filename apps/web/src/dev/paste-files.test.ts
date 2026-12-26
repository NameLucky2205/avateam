// Разбор файлов из буфера перед прикреплением к задаче.
//
// Цена ошибки: снимок без имени уедет на сервер как «file» и потеряется среди
// таких же, а файл сверх потолка упрётся в сервер уже ПОСЛЕ создания задачи —
// человек увидит задачу без картинки и не поймёт, почему.
import { describe, it, expect } from 'vitest';
import { attachmentName, pickPastedFiles, isImage, MAX_FILE_BYTES, remainingAfterUpload } from './paste-files';

/** File с заданным размером: настоящие байты тесту не нужны. */
const fileOf = (name: string, type: string, size = 10): File => {
  const f = new File([], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

const AT = new Date(2026, 8, 12, 14, 5, 9);

describe('attachmentName', () => {
  it('собственное имя файла сохраняется', () => {
    expect(attachmentName(fileOf('договор.pdf', 'application/pdf'), AT)).toBe('договор.pdf');
  });

  it('снимок из буфера без имени получает имя со временем и расширением', () => {
    expect(attachmentName(fileOf('', 'image/png'), AT)).toBe('снимок-14-05-09.png');
  });

  it('незнакомый тип без имени всё равно даёт png, а не пустое расширение', () => {
    expect(attachmentName(fileOf('', ''), AT)).toBe('снимок-14-05-09.png');
  });
});

describe('pickPastedFiles', () => {
  it('обычные файлы проходят, имена проставлены', () => {
    // Arrange
    const files = [fileOf('схема.png', 'image/png'), fileOf('', 'image/jpeg')];

    // Act
    const res = pickPastedFiles(files, MAX_FILE_BYTES, AT);

    // Assert
    expect(res.accepted.map((a) => a.name)).toEqual(['схема.png', 'снимок-14-05-09.jpeg']);
    expect(res.tooBig).toEqual([]);
  });

  it('имя пришито к самому файлу — загрузка берёт его из file.name', () => {
    // Подпись рядом с файлом до сервера не доезжает: вложение отправляется
    // с file.name, и безымянный снимок сохранялся как «file».
    const res = pickPastedFiles([fileOf('', 'image/png')], MAX_FILE_BYTES, AT);

    expect(res.accepted[0]?.file.name).toBe('снимок-14-05-09.png');
    expect(res.accepted[0]?.file.type).toBe('image/png');
  });

  it('свой файл не пересобирается — остаётся тем же объектом', () => {
    const original = fileOf('договор.pdf', 'application/pdf');

    expect(pickPastedFiles([original], MAX_FILE_BYTES, AT).accepted[0]?.file).toBe(original);
  });

  it('файл сверх потолка не проходит и назван — иначе о нём нечего сказать', () => {
    const res = pickPastedFiles([fileOf('дамп.zip', 'application/zip', MAX_FILE_BYTES + 1)], MAX_FILE_BYTES, AT);

    expect(res.accepted).toEqual([]);
    expect(res.tooBig).toEqual(['дамп.zip']);
  });

  it('ровно потолок ещё проходит: граница не должна отсекать допустимое', () => {
    const res = pickPastedFiles([fileOf('ровно.bin', '', MAX_FILE_BYTES)], MAX_FILE_BYTES, AT);

    expect(res.accepted).toHaveLength(1);
  });

  it('годные берём даже когда рядом негодный — вставку целиком не теряем', () => {
    const res = pickPastedFiles(
      [fileOf('мелкий.png', 'image/png'), fileOf('огромный.mov', 'video/quicktime', MAX_FILE_BYTES * 2)],
      MAX_FILE_BYTES, AT,
    );

    expect(res.accepted.map((a) => a.name)).toEqual(['мелкий.png']);
    expect(res.tooBig).toEqual(['огромный.mov']);
  });

  it('пустая вставка — пустой разбор, а не ошибка', () => {
    expect(pickPastedFiles([], MAX_FILE_BYTES, AT)).toEqual({ accepted: [], tooBig: [] });
  });
});

describe('isImage', () => {
  it('картинка показывается миниатюрой, документ — скрепкой', () => {
    expect(isImage(fileOf('a.png', 'image/png'))).toBe(true);
    expect(isImage(fileOf('a.pdf', 'application/pdf'))).toBe(false);
  });
});

describe('файлы после отправки', () => {
  const a = { key: 1 }; const b = { key: 2 }; const late = { key: 3 };

  it('файл, вставленный во время сохранения, остаётся в форме', () => {
    expect(remainingAfterUpload([a, b, late], [a, b], [])).toEqual([late]);
  });

  it('недоехавший остаётся, доехавший уходит', () => {
    expect(remainingAfterUpload([a, b], [a, b], [b])).toEqual([b]);
  });

  it('недоехавший файл, убранный во время сохранения, назад не возвращается', () => {
    expect(remainingAfterUpload([b], [a, b], [a])).toEqual([]);
  });
});

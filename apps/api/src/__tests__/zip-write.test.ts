import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildZip } from '../files/zip-write.js';

/**
 * Архив собирается своими руками, без библиотеки, и ошибка в формате тихая:
 * файл скачается, а откроется он или нет — выяснится у того, кому его отдали.
 * Поэтому читаем результат ЧУЖОЙ реализацией формата — модулем zipfile из
 * Python: своя же функция разбора повторила бы и своё же заблуждение.
 *
 * Почему не системный unzip: Info-ZIP на macOS не понимает флаг UTF-8 в именах
 * и на «договор.pdf» уходит в интерактивный вопрос — проверяет он не архив, а
 * себя. Целостность самих данных он при этом подтверждает (`unzip -t` → OK).
 */
function readZip(zip: Buffer, script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'avateam-zip-'));
  try {
    const path = join(dir, 'out.zip');
    writeFileSync(path, zip);
    return execFileSync('python3', ['-c', script, path], { encoding: 'utf8' }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('сборка zip', () => {
  it('читается как архив: имена, содержимое и контрольные суммы на месте', () => {
    const zip = buildZip([
      { name: 'task.json', data: Buffer.from('{"id":42,"title":"Задача"}', 'utf8') },
      { name: 'files/7-договор.pdf', data: Buffer.from('%PDF-1.4 тело', 'utf8') },
    ]);

    const out = readZip(zip, [
      'import sys, zipfile',
      'z = zipfile.ZipFile(sys.argv[1])',
      'print("|".join(z.namelist()))',
      'print(z.read("task.json").decode())',
      'print(z.read("files/7-договор.pdf").decode())',
      'print(z.testzip() or "целы")',
    ].join('\n'));

    expect(out.split('\n')).toEqual([
      'task.json|files/7-договор.pdf',
      '{"id":42,"title":"Задача"}',
      '%PDF-1.4 тело',
      'целы',
    ]);
  });

  it('кириллица в имени не превращается в крокозябры', () => {
    const zip = buildZip([{ name: 'файлы/отчёт за май.txt', data: Buffer.from('данные', 'utf8') }]);

    const out = readZip(zip, [
      'import sys, zipfile',
      'z = zipfile.ZipFile(sys.argv[1])',
      'info = z.infolist()[0]',
      // 0x800: имена в UTF-8. Без него Проводник Windows покажет мусор.
      'print(info.filename, info.flag_bits & 0x800 != 0)',
    ].join('\n'));

    expect(out).toBe('файлы/отчёт за май.txt True');
  });

  it('пустой архив остаётся читаемым архивом, а не обрубком', () => {
    const out = readZip(buildZip([]), [
      'import sys, zipfile',
      'print(len(zipfile.ZipFile(sys.argv[1]).namelist()))',
    ].join('\n'));

    expect(out).toBe('0');
  });
});

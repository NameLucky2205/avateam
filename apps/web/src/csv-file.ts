/**
 * CSV для Excel: файл начинается с BOM (U+FEFF).
 *
 * Сервер BOM ставит, но браузер читает ответ через Response.text(), а
 * UTF-8-декодер fetch ведущий BOM срезает. В файл уходил UTF-8 без метки, и
 * русский Excel открывал его в cp1251 — кракозябры (GitLab #96). Метку ставим
 * при сохранении, один раз: повторный BOM Excel показал бы мусором в первой
 * ячейке.
 */
const BOM = '﻿';

export function withBom(csv: string): string {
  return csv.startsWith(BOM) ? csv : BOM + csv;
}

export function csvBlob(csv: string): Blob {
  return new Blob([withBom(csv)], { type: 'text/csv;charset=utf-8' });
}

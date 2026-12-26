// Проверка бюджета сборки: сколько браузер скачает при первом открытии.
//
// Считаем не размер всех файлов, а критический путь — то, что перечислено в
// index.html: сам вход, предзагружаемые куски вендора и стили. Именно их ждёт
// человек, прежде чем увидит интерфейс.
//
// Порог из правил проекта: страница приложения — не больше 300 КБ сжатых.

import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const DIST = 'dist';
const LIMIT_KB = 300;

const html = readFileSync(join(DIST, 'index.html'), 'utf8');
const files = [...new Set([...html.matchAll(/assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g)].map((m) => m[0]))];

if (files.length === 0) {
  console.error('Не нашёл ни одного файла в index.html — сборки нет или её формат изменился');
  process.exit(1);
}

let total = 0;
const rows = files.map((f) => {
  const size = gzipSync(readFileSync(join(DIST, f)), { level: 9 }).length;
  total += size;
  return { f, size };
}).sort((a, b) => b.size - a.size);

for (const { f, size } of rows) {
  console.log(`  ${f.padEnd(44)} ${(size / 1024).toFixed(1)} КБ`);
}

const totalKb = total / 1024;
console.log(`  ${'ИТОГО'.padEnd(44)} ${totalKb.toFixed(1)} КБ сжатых (предел ${LIMIT_KB})`);

if (totalKb > LIMIT_KB) {
  console.error(`\nПревышен бюджет первой загрузки: ${totalKb.toFixed(1)} КБ вместо ${LIMIT_KB}.`);
  console.error('Разделите код: раздел, который открывают редко, должен грузиться по требованию.');
  process.exit(1);
}

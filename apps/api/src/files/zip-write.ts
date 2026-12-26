// Сборка zip-архива. Без внешних зависимостей — как и разбор в extract-text.ts:
// формат несложный, а лишняя библиотека в проде стоит дороже сорока строк.
//
// Пишем в один буфер: архив с задачей — это её описание плюс вложения, десятки
// мегабайт в худшем случае. Потоковая запись понадобится, когда появится
// выгрузка целого проекта, — тогда и появится.

import { deflateRawSync } from 'node:zlib';

export interface ZipFile {
  /** Путь внутри архива; слэши — разделители папок. */
  name: string;
  data: Buffer;
}

/** Таблица CRC32 — считается один раз при загрузке модуля. */
const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Дата в формате MS-DOS: zip хранит время именно так, местным временем и с
 * двухсекундной точностью. Год считается от 1980 — более ранние даты формат не
 * умеет вовсе, поэтому подпираем их снизу.
 */
function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * Собрать архив.
 *
 * Метод — deflate: вложения чаще всего уже сжаты (jpeg, pdf), но описание и
 * комментарии — текст, и на нём разница заметная. Имена пишем в UTF-8 и
 * поднимаем флаг 0x800: без него кириллические имена файлов распаковываются
 * крокозябрами в Проводнике Windows.
 */
export function buildZip(files: readonly ZipFile[], now: Date = new Date()): Buffer {
  const { time, date } = dosDateTime(now);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const compressed = deflateRawSync(file.data);
    const crc = crc32(file.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // версия для распаковки
    local.writeUInt16LE(0x800, 6);       // имена в UTF-8
    local.writeUInt16LE(8, 8);           // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);        // чем создан
    central.writeUInt16LE(20, 6);        // версия для распаковки
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuf, end]);
}

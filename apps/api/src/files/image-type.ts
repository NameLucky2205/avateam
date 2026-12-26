// Тип картинки — по содержимому, а не по тому, что сказал клиент.
//
// Content-Type в запросе и расширение в имени файла задаёт отправитель, поэтому
// доверять им нельзя: файл с именем «схема.png» и заголовком image/png может
// оказаться HTML со скриптом, и браузер, догадавшись по содержимому, выполнит
// его на нашем домене. Поэтому тип определяется по сигнатуре первых байтов, а
// всё, чего нет в перечне, отвергается.
//
// SVG в перечень НЕ входит намеренно: это XML, внутри которого допустимы
// <script> и обработчики событий. Показывать его через <img> относительно
// безопасно, но один недосмотр в отдаче (Content-Disposition, прямое открытие
// по ссылке) превращает хранилище в площадку для запуска чужого кода на нашем
// домене. Растровых форматов для документации достаточно.

/** Разрешённые типы картинок. Ключ — MIME, который отдаём при скачивании. */
export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

interface Signature {
  mime: ImageMime;
  /** Байты в начале файла; null — байт может быть любым. */
  magic: readonly (number | null)[];
  /** Дополнительная проверка для форматов с контейнером (WEBP). */
  extra?: (buf: Buffer) => boolean;
}

const SIGNATURES: readonly Signature[] = [
  // \x89 P N G \r \n \x1a \n
  { mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  // JPEG: FF D8 FF — дальше маркер приложения, он разный
  { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  // GIF87a / GIF89a
  { mime: 'image/gif', magic: [0x47, 0x49, 0x46, 0x38, null, 0x61] },
  // RIFF....WEBP — размер между сигнатурами произвольный, поэтому проверяем хвост
  {
    mime: 'image/webp',
    magic: [0x52, 0x49, 0x46, 0x46],
    extra: (buf) => buf.length >= 12 && buf.toString('ascii', 8, 12) === 'WEBP',
  },
];

/**
 * MIME картинки по содержимому. null — формат не распознан или запрещён.
 *
 * Пустой буфер тоже даёт null: файл нулевой длины не картинка, а чаще всего
 * сорвавшаяся загрузка, и сохранять его незачем.
 */
export function sniffImageMime(buf: Buffer): ImageMime | null {
  if (buf.length === 0) return null;

  for (const sig of SIGNATURES) {
    if (buf.length < sig.magic.length) continue;
    const matches = sig.magic.every((b, i) => b === null || buf[i] === b);
    if (!matches) continue;
    if (sig.extra && !sig.extra(buf)) continue;
    return sig.mime;
  }
  return null;
}

/** Расширение для имени файла по MIME — чтобы скачанный файл открывался. */
export function extensionOf(mime: ImageMime): string {
  switch (mime) {
    case 'image/png': return 'png';
    case 'image/jpeg': return 'jpg';
    case 'image/gif': return 'gif';
    case 'image/webp': return 'webp';
  }
}

/**
 * Имя файла из заголовка запроса: только базовое имя, без путей и управляющих
 * символов. Расширение приводим к распознанному типу, иначе «счёт.pdf.png»
 * с содержимым PNG сохранится под именем, обещающим PDF.
 */
export function safeFilename(raw: string | undefined, mime: ImageMime): string {
  const base = (raw ?? '')
    .replace(/[\\/]/g, ' ')            // путь в имени — попытка вылезти из каталога
    .replace(/[\u0000-\u001f\u007f]/g, '')   // управляющие символы: ломают заголовки ответа
    .trim()
    .slice(0, 120);

  const stem = base.replace(/\.[A-Za-z0-9]{1,8}$/, '').trim();
  return `${stem || 'изображение'}.${extensionOf(mime)}`;
}

// Документы для тестов: настоящие .docx собираются библиотекой docx (как это
// делает Word — с колонтитулами, таблицами, разбитыми на куски тегами), а
// вредные архивы — вручную, байт за байтом, потому что ни одна честная
// библиотека не соберёт зашифрованную запись или перекрывающиеся данные.

import { deflateRawSync } from 'node:zlib';
import {
  Document, Footer, FootnoteReferenceRun, Header, Packer, Paragraph, Table, TableCell, TableRow, TextRun, type IRunOptions,
} from 'docx';
import { buildZip } from '../../../files/zip-write.js';
import { inflateEntry, readZipEntries } from '../docx/zip.js';

export type RunSpec = string | IRunOptions;
export type ParagraphSpec = string | readonly RunSpec[];

export interface DocxSpec {
  readonly body: readonly ParagraphSpec[];
  readonly header?: readonly ParagraphSpec[];
  readonly footer?: readonly ParagraphSpec[];
  /** Таблица в конце тела: строки → ячейки → абзацы. */
  readonly table?: readonly (readonly (readonly string[])[])[];
  /** Сноски внизу страницы (word/footnotes.xml): по абзацу на сноску, ссылки — в первом абзаце тела. */
  readonly footnotes?: readonly ParagraphSpec[];
  /** Концевые сноски (word/endnotes.xml): текст сноски; библиотека docx их не умеет — дописываем части сами. */
  readonly endnotes?: readonly string[];
}

function paragraph(spec: ParagraphSpec, footnoteIds: readonly number[] = []): Paragraph {
  const runs = typeof spec === 'string' ? [spec] : spec;
  return new Paragraph({ children: [...runs.map((r) => new TextRun(typeof r === 'string' ? { text: r } : r)),
    ...footnoteIds.map((id) => new FootnoteReferenceRun(id))] });
}

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const xmlText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Концевые сноски так, как их пишет Word: служебные заметки-разделители с id
 * -1 и 0, затем обычные; часть объявлена в [Content_Types].xml и связана с
 * document.xml, ссылки на сноски стоят в конце первого абзаца.
 */
export function withEndnotes(buf: Buffer, endnotes: readonly string[]): Buffer {
  return rezip(buf, (parts) => {
    const notes = endnotes.map((text, i) => `<w:endnote w:id="${i + 1}"><w:p><w:r><w:t xml:space="preserve">${xmlText(text)}</w:t></w:r></w:p></w:endnote>`);
    parts.set('word/endnotes.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:endnotes ${W_NS}>`
      + '<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>'
      + '<w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>'
      + `${notes.join('')}</w:endnotes>`));
    const types = parts.get('[Content_Types].xml')!.toString('utf8');
    parts.set('[Content_Types].xml', Buffer.from(types.replace('</Types>',
      '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/></Types>')));
    const rels = parts.get('word/_rels/document.xml.rels')!.toString('utf8');
    parts.set('word/_rels/document.xml.rels', Buffer.from(rels.replace('</Relationships>',
      '<Relationship Id="rIdEndnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>')));
    const refs = endnotes.map((_, i) => `<w:r><w:endnoteReference w:id="${i + 1}"/></w:r>`).join('');
    const doc = parts.get('word/document.xml')!.toString('utf8');
    parts.set('word/document.xml', Buffer.from(doc.replace('</w:p>', `${refs}</w:p>`)));
  });
}

/** Настоящий .docx, собранный библиотекой docx. */
export async function buildDocx(spec: DocxSpec): Promise<Buffer> {
  const table = spec.table ? [new Table({
    rows: spec.table.map((row) => new TableRow({
      children: row.map((cell) => new TableCell({ children: cell.map((p) => paragraph(p)) })),
    })),
  })] : [];
  const footnoteIds = (spec.footnotes ?? []).map((_, i) => i + 1);
  const built = await Packer.toBuffer(new Document({
    footnotes: spec.footnotes ? Object.fromEntries(spec.footnotes.map((note, i) => [i + 1, { children: [paragraph(note)] }])) : undefined,
    sections: [{
      headers: spec.header ? { default: new Header({ children: spec.header.map((p) => paragraph(p)) }) } : undefined,
      footers: spec.footer ? { default: new Footer({ children: spec.footer.map((p) => paragraph(p)) }) } : undefined,
      children: [...spec.body.map((p, i) => paragraph(p, i === 0 ? footnoteIds : [])), ...table],
    }],
  }));
  return spec.endnotes?.length ? withEndnotes(built, spec.endnotes) : built;
}

/** Части готового .docx: имя → содержимое. */
export function unzipParts(buf: Buffer): Map<string, Buffer> {
  return new Map(readZipEntries(buf).map((e) => [e.name, inflateEntry(buf, e)]));
}

/** Пересобрать .docx с правкой частей (добавить макрос, внешнюю связь, DOCTYPE…). */
export function rezip(buf: Buffer, edit: (parts: Map<string, Buffer>) => void): Buffer {
  const parts = unzipParts(buf);
  edit(parts);
  return buildZip([...parts].map(([name, data]) => ({ name, data })));
}

export interface RawEntry {
  readonly name: string;
  readonly data: Buffer;
  readonly method?: 0 | 8;
  readonly flags?: number;
  /** Подложное «распакованный размер» в заголовках. */
  readonly declaredSize?: number;
  readonly localName?: string;
  readonly extra?: Buffer;
}

export interface RawZipOptions {
  readonly zip64Locator?: boolean;
  /** Сместить данные второй записи на первую: перекрытие, как у «слоистой» бомбы. */
  readonly overlapSecond?: boolean;
}

/** Архив руками — чтобы собрать то, что честная библиотека не соберёт. */
export function rawZip(entries: readonly RawEntry[], options: RawZipOptions = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const offsets: number[] = [];
  for (const [i, e] of entries.entries()) {
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(e.data) : e.data;
    const size = e.declaredSize ?? e.data.length;
    const name = Buffer.from(e.name, 'utf8');
    const localName = Buffer.from(e.localName ?? e.name, 'utf8');
    const extra = e.extra ?? Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.flags ?? 0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(localName.length, 26);
    const at = options.overlapSecond && i === 1 ? offsets[0]! : offset;
    offsets.push(at);
    if (!(options.overlapSecond && i === 1)) {
      locals.push(local, localName, body);
      offset += 30 + localName.length + body.length;
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.flags ?? 0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(at, 42);
    centrals.push(central, name, extra);
  }
  const dir = Buffer.concat(centrals);
  const locator = options.zip64Locator ? Buffer.alloc(20) : Buffer.alloc(0);
  if (options.zip64Locator) locator.writeUInt32LE(0x07064b50, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, locator, end]);
}

/** Минимальные части, без которых Word-документа нет. */
export function minimalDocxParts(documentXml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Текст</w:t></w:r></w:p></w:body></w:document>'): RawEntry[] {
  return [
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>') },
    { name: 'word/document.xml', data: Buffer.from(documentXml) },
  ];
}

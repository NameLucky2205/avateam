// Разбор XML частей .docx. Один вход для всех частей, чтобы проверка на
// DOCTYPE/ENTITY не зависела от того, кто и зачем разбирает часть:
// объявленные сущности — это и чтение файлов сервера (XXE), и «миллиард
// смешков», раздувающий пару килобайт в гигабайты. Word их не пишет никогда,
// так что отказ ничего не стоит честным файлам.

import { DOMParser, type Document, type Element, type Node } from '@xmldom/xmldom';
import { docxError, inflateEntry, type ZipEntry } from './zip.js';

/** Текст части. UTF-16 и нулевые байты Word в .docx не пишет — значит, подделка. */
export function readXmlPart(buf: Buffer, entry: ZipEntry): string {
  const bytes = inflateEntry(buf, entry);
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff) || bytes.includes(0)) {
    throw docxError('damaged');
  }
  const text = bytes.toString('utf8').replace(/^﻿/, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw docxError('doctype');
  return text;
}

/** DOM части. Ошибка разбора — это повреждённый файл, а не 500 с текстом парсера. */
export function parseXml(text: string): Document {
  const parser = new DOMParser({
    onError: (level: string) => {
      if (level !== 'warning') throw docxError('damaged');
    },
  });
  try {
    return parser.parseFromString(text, 'text/xml');
  } catch {
    throw docxError('damaged');
  }
}

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;

export function isElement(node: Node | null | undefined): node is Element {
  return node?.nodeType === ELEMENT_NODE;
}

/** Дочерние элементы по локальному имени (префиксы бывают любыми). */
export function childElements(node: Node, localName?: string): Element[] {
  const out: Element[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (isElement(child) && (!localName || child.localName === localName)) out.push(child);
  }
  return out;
}

/** Все потомки с локальным именем — в порядке документа. */
export function descendants(node: Node, localName: string): Element[] {
  const out: Element[] = [];
  const walk = (current: Node): void => {
    for (let child = current.firstChild; child; child = child.nextSibling) {
      if (!isElement(child)) continue;
      if (child.localName === localName) out.push(child);
      walk(child);
    }
  };
  walk(node);
  return out;
}

/** Атрибут по локальному имени: w:author и author — одно и то же. */
export function attr(el: Element, localName: string): string | null {
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes.item(i);
    if (a && (a.localName === localName || a.name === localName)) return a.value;
  }
  return null;
}

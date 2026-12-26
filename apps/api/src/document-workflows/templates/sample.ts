// Образец шаблона договора (.docx) с полями каталога.
//
// Было: чтобы сделать первый шаблон, администратор должен был сам набрать в
// Word теги {{party.inn}} и т. п. по списку «Поля» — на проде шаблонов 0.
// Стало: «Скачать образец» — обычный договор услуг, где на местах реквизитов,
// сумм и дат уже стоят поля. Его правят под себя в Word и загружают обратно.
// Образец проходит ту же проверку, что любой загружаемый шаблон (тест).
// Точку после дат словами и НДС («до {{contract.due_date_text}}.») оставляем:
// так пишут фразу, а вторую точку после «г.» убирает заполнение (docx/dots.ts).

import PizZip from 'pizzip';

/** Текст образца: абзацы; «#» в начале — заголовок. Поля только из каталога. */
export const SAMPLE_PARAGRAPHS: readonly string[] = [
  '#ДОГОВОР № {{doc.number}}',
  'г. {{doc.city}}                                                                                    {{doc.date_quoted}}',
  '{{our.legal_name}}, именуемое в дальнейшем «Исполнитель», в лице {{our.signer}}, с одной стороны, и {{party.legal_name}}, именуемое в дальнейшем «Заказчик», в лице {{party.signer}}, с другой стороны, заключили настоящий договор о нижеследующем.',
  '#1. Предмет договора',
  '1.1. Исполнитель обязуется по заданию Заказчика оказать услуги: {{contract.subject}}, а Заказчик обязуется принять и оплатить их.',
  '1.2. Срок оказания услуг: до {{contract.due_date_text}}.',
  '#2. Цена и порядок расчётов',
  '2.1. Стоимость услуг составляет {{contract.amount_full}}, {{contract.vat_text}}.',
  '2.2. Порядок оплаты: {{contract.payment_terms}}.',
  '#3. Срок действия договора',
  '3.1. Договор вступает в силу {{contract.start_date_text}} и действует до {{contract.end_date_text}}.',
  '#4. Реквизиты и подписи сторон',
  // Реквизиты — одной строкой без пустых мест (GitLab #124): отдельные
  // необязательные поля оставляли «КПП , ОГРН , р/с  в , БИК , к/с .».
  'Исполнитель: {{our.legal_name}}, {{our.requisites}}.',
  'Заказчик: {{party.legal_name}}, {{party.requisites}}.',
  'Исполнитель: ____________ / {{our.ceo}} /          Заказчик: ____________ / {{party.ceo}} /',
  // Раздела «Как пользоваться образцом» в файле больше нет: он попадал в
  // сформированный договор (GitLab #124). Справка — в настройках, рядом с
  // кнопкой «Скачать образец».
];

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Абзац Word одним фрагментом текста: тег не разрезан на части, проверка его увидит. */
function paragraph(line: string): string {
  const heading = line.startsWith('#');
  const text = escapeXml(heading ? line.slice(1) : line);
  const props = heading ? '<w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>' : '<w:pPr><w:spacing w:after="120"/><w:jc w:val="both"/></w:pPr>';
  const run = heading ? '<w:rPr><w:b/></w:rPr>' : '';
  return `<w:p>${props}<w:r>${run}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

/** Минимальный корректный .docx: типы, связи, документ. */
export function sampleTemplateDocx(): Buffer {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '</Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>');
  zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + SAMPLE_PARAGRAPHS.map(paragraph).join('')
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>'
    + '</w:body></w:document>');
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

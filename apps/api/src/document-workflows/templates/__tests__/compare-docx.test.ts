import { describe, expect, it } from 'vitest';
import { compareDocx } from '../compare/compare.js';
import { alignBlocks, wordDiff } from '../compare/align.js';
import { documentBlocks, referenceBlocks } from '../compare/blocks.js';
import { MAX_COMPARE_BLOCKS, MAX_FINDINGS, type ReferenceCandidate } from '../compare/types.js';
import { fillTemplate } from '../docx/fill.js';
import { docxContent, type DocxContent, type TextBlock } from '../docx/text.js';
import { buildDocx } from './docx-fixtures.js';

/**
 * Сверка экземпляра клиента с эталоном — главный вопрос: «можно подписывать
 * или клиент что-то поменял?». Отличия должны называться по-человечески
 * (изменён пункт, добавлен, удалён, другое значение поля), а неизменённый
 * договор — честно получать «соответствует».
 */
const b = (text: string, part: TextBlock['part'] = 'body'): TextBlock => ({ part, kind: 'paragraph', text });
const content = (blocks: TextBlock[], extra: Partial<DocxContent> = {}): DocxContent =>
  ({ blocks, changes: [], comments: [], macros: false, externalTargets: [], ...extra });

const TEMPLATE: TextBlock[] = [
  b('ДОГОВОР ОКАЗАНИЯ УСЛУГ № {{doc.number}}'),
  b('г. {{doc.city}} {{doc.date_quoted}}'),
  b('1. Предмет договора'),
  b('1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.'),
  b('2. Цена и порядок расчётов'),
  b('2.1. Стоимость услуг составляет {{contract.amount_full}}, {{contract.vat_text}}.'),
  b('2.2. Оплата производится в течение 10 рабочих дней с даты выставления счёта.'),
  b('3. Ответственность сторон'),
  b('3.1. За просрочку оплаты Заказчик уплачивает пени в размере 0,1 % от суммы долга за каждый день.'),
  b('Заказчик: {{party.name}}, ИНН {{party.inn}}'),
  b('Договор оказания услуг № {{doc.number}} от {{doc.date}}', 'header'),
];
const FILLED: TextBlock[] = [
  b('ДОГОВОР ОКАЗАНИЯ УСЛУГ № У-015/26'),
  b('г. Москва «12» октября 2026 г.'),
  b('1. Предмет договора'),
  b('1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.'),
  b('2. Цена и порядок расчётов'),
  b('2.1. Стоимость услуг составляет 120 000,00 (сто двадцать тысяч) рублей 00 копеек, в том числе НДС 22 % — 21 639,34 руб..'),
  b('2.2. Оплата производится в течение 10 рабочих дней с даты выставления счёта.'),
  b('3. Ответственность сторон'),
  b('3.1. За просрочку оплаты Заказчик уплачивает пени в размере 0,1 % от суммы долга за каждый день.'),
  b('Заказчик: ООО «Ромашка», ИНН 7701234567'),
  b('Договор оказания услуг № У-015/26 от 12.10.2026', 'header'),
];
const template = (extra: Partial<ReferenceCandidate> = {}): ReferenceCandidate =>
  ({ id: 'template:1', kind: 'template', blocks: TEMPLATE, ...extra });
const replace = (blocks: TextBlock[], i: number, text: string) => blocks.map((x, k) => (k === i ? { ...x, text } : x));

describe('сверка .docx: вердикт', () => {
  it('договор, сформированный из шаблона, — «соответствует»', () => {
    const result = compareDocx(content(FILLED), [template()]);
    expect(result.verdict).toBe('match');
    expect(result.summary).toBe('соответствует');
    expect(result.referenceId).toBe('template:1');
    expect(result.notes[0]).toContain('Подписи, печати');
  });

  it('пробелы, кавычки, ё, регистр и нумерация отличием не считаются', () => {
    const loose = replace(replace(FILLED, 3, 'ИСПОЛНИТЕЛЬ  обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.'),
      6, '2) Оплата производится в течение 10 рабочих дней с даты выставления счета.');
    expect(compareDocx(content(loose), [template()]).verdict).toBe('match');
  });

  it('изменённый пункт — с пословными отличиями', () => {
    const changed = replace(FILLED, 6, '2.2. Оплата производится в течение 30 рабочих дней с даты подписания акта.');
    const result = compareDocx(content(changed), [template()]);
    expect(result.verdict).toBe('differs');
    expect(result.counts.changed).toBe(1);
    expect(result.summary).toBe('есть отличия: 1 (изменено 1)');
    const words = result.findings[0]!.words!;
    expect(words.filter((w) => w.op === 'removed').map((w) => w.text.trim())).toEqual(['10', 'выставления счёта']);
    expect(words.filter((w) => w.op === 'added').map((w) => w.text.trim())).toEqual(['30', 'подписания акта']);
  });

  it('добавленный и удалённый пункты', () => {
    const edited = [...FILLED.slice(0, 7), b('2.3. Заказчик вправе удерживать неустойку из суммы оплаты без согласия Исполнителя.'),
      ...FILLED.slice(7, 8), ...FILLED.slice(9)];
    const result = compareDocx(content(edited), [template()]);
    expect(result.counts).toMatchObject({ added: 1, removed: 1, changed: 0 });
    expect(result.findings.find((f) => f.type === 'removed')?.reference).toContain('пени');
    expect(result.findings.find((f) => f.type === 'added')?.document).toContain('удерживать неустойку');
  });

  it('значение поля сверяется с ожидаемым: другой ИНН — отдельная находка', () => {
    const wrongInn = replace(FILLED, 9, 'Заказчик: ООО «Ромашка», ИНН 7701234568');
    const result = compareDocx(content(wrongInn), [template({ expected: new Map([['party.inn', '7701234567'], ['party.name', 'ООО «Ромашка»']]) })]);
    expect(result.counts).toMatchObject({ value: 1, changed: 0 });
    expect(result.findings[0]!.field).toEqual({ key: 'party.inn', label: 'ИНН контрагента', expected: '7701234567', actual: '7701234568' });
  });

  it('правки рецензирования и комментарии клиента — тоже отличия', () => {
    const result = compareDocx(content(FILLED, {
      changes: [{ kind: 'delete', author: 'Юрист', date: null, text: '10' }],
      comments: [{ author: 'Юрист', date: null, text: 'Предлагаем 30 дней' }],
    }), [template()]);
    expect(result.counts).toMatchObject({ revision: 1, comment: 1 });
    expect(result.findings.map((f) => f.text)).toEqual(['Удалено: 10', 'Предлагаем 30 дней']);
  });

  it('чужой документ — «не похож ни на один шаблон»', () => {
    const alien = [b('Арендодатель передаёт Арендатору во временное владение и пользование нежилое помещение'),
      b('Арендная плата вносится ежемесячно не позднее пятого числа текущего месяца')];
    const result = compareDocx(content(alien), [template()]);
    expect(result.verdict).toBe('unrelated');
    expect(result.summary).toBe('не похож ни на один шаблон');
    expect(result.findings).toEqual([]);
  });

  it('пустой документ — сверка невозможна', () => {
    expect(compareDocx(content([]), [template()]).verdict).toBe('impossible');
  });

  it('колонтитулы сверяются отдельно от тела', () => {
    // Окно {{doc.number}} в шапке примет любой номер; меняем текст вне окна.
    const header = replace(FILLED, 10, 'Договор оказания платных услуг № У-015/26 от 12.10.2026');
    const result = compareDocx(content(header), [template()]);
    expect(result.findings.map((f) => [f.type, f.part])).toEqual([['changed', 'header']]);
  });

  it('макросы и внешние связи в экземпляре клиента попадают в пометки', () => {
    const result = compareDocx(content(FILLED, { macros: true, externalTargets: ['oleObject: http://x'] }), [template()]);
    expect(result.flags.macros).toBe(true);
    expect(result.notes.join(' ')).toContain('макросы');
    expect(result.notes.join(' ')).toContain('http://x');
  });

  it('находок храним не больше 300, но считаем все', () => {
    const many = [...FILLED, ...Array.from({ length: 320 }, (_, i) => b(`Дополнительное условие номер ${i} про особый порядок приёмки`))];
    const result = compareDocx(content(many), [template()]);
    expect(result.counts.added).toBe(320);
    expect(result.findings.length).toBe(MAX_FINDINGS);
    expect(result.truncated).toBe(true);
  });
});

describe('сверка .docx: выбор эталона', () => {
  const other: TextBlock[] = [b('ДОГОВОР ПОСТАВКИ № {{doc.number}}'), b('Поставщик обязуется передать в собственность Покупателя товар по спецификации')];

  it('из нескольких шаблонов выбирается самый похожий', () => {
    const result = compareDocx(content(FILLED), [{ id: 'template:2', kind: 'template', blocks: other }, template()]);
    expect(result.referenceId).toBe('template:1');
  });

  it('редакция карточки важнее шаблона, если похожа', () => {
    const result = compareDocx(content(FILLED), [template(), { id: 'edition:7', kind: 'edition', blocks: TEMPLATE }]);
    expect(result.referenceId).toBe('edition:7');
  });

  it('непохожая редакция уступает похожему шаблону', () => {
    const result = compareDocx(content(FILLED), [{ id: 'edition:7', kind: 'edition', blocks: other }, template()]);
    expect(result.referenceId).toBe('template:1');
  });
});

describe('выравнивание', () => {
  it('огромный непохожий документ не держит сервер: выравнивание приблизительное', () => {
    const ref = referenceBlocks(Array.from({ length: 2500 }, (_, i) => b(`эталонный пункт ${i}`)));
    const doc = documentBlocks(Array.from({ length: 2500 }, (_, i) => b(`другой пункт ${i}`)));
    const started = Date.now();
    const alignment = alignBlocks(ref, doc);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(alignment.approximate).toBe(true);
  });

  it('при большом расхождении не перебирает все пары одинаковых абзацев', () => {
    const ref = referenceBlocks(Array.from({ length: 100 }, () => b('Старое условие')));
    let reads = 0;
    const doc = documentBlocks(Array.from({ length: 2200 }, () => b('Новое условие'))).map((block) => ({
      ...block,
      get key() { reads++; return block.key; },
    }));
    const alignment = alignBlocks(ref, doc);
    expect(reads).toBeLessThan(10 * doc.length);
    expect(alignment.pairs).toHaveLength(0);
    expect(alignment.hunks[0]!.refs).toHaveLength(ref.length);
    expect(alignment.hunks[0]!.docs).toHaveLength(doc.length);
  });

  it('точно выравнивает большой похожий документ после вставки в начале', () => {
    const blocks = Array.from({ length: 2300 }, (_, i) => b(`обязательство номер ${i}`));
    const alignment = alignBlocks(referenceBlocks(blocks), documentBlocks([b('Введение'), ...blocks]));
    expect(alignment.approximate).toBe(false);
    expect(alignment.hunks).toEqual([{ refs: [], docs: [0] }]);
    expect(alignment.pairs).toHaveLength(blocks.length);
    expect(alignment.pairs.every(({ ref, doc }) => doc === ref + 1)).toBe(true);
  });

  it('сохраняет общий конец с полями после вставки длиннее предела правок', () => {
    const added = Array.from({ length: 2101 }, (_, i) => b(`Приложение ${i}`));
    const ref = referenceBlocks([b('ИНН {{party.inn}}'), b('Подписи сторон')]);
    const doc = documentBlocks([...added, b('ИНН 7701234567'), b('Подписи сторон')]);
    const alignment = alignBlocks(ref, doc);
    expect(alignment.approximate).toBe(true);
    expect(alignment.pairs.map((p) => [p.ref, p.doc])).toEqual([[0, 2101], [1, 2102]]);
    expect(alignment.pairs[0]!.values.get('party.inn')).toEqual(['7701234567']);
    expect(alignment.hunks).toEqual([{ refs: [], docs: added.map((_, i) => i) }]);
  });

  it('среди больших правок находит повторы и поля, сохраняя каждый несовпавший абзац', () => {
    const old = Array.from({ length: 1100 }, (_, i) => b(`Старое условие ${i}`));
    const added = Array.from({ length: 1100 }, (_, i) => b(`Новое условие ${i}`));
    const ref = referenceBlocks([b('Введение'), ...old, b('Раздел'), b('ИНН {{party.inn}}'), b('Раздел'), b('Оплата')]);
    const doc = documentBlocks([b('Введение'), ...added, b('Раздел'), b('КПП 123'), b('ИНН 7701234567'), b('Раздел'), b('Гарантии')]);
    const alignment = alignBlocks(ref, doc);
    expect(alignment.approximate).toBe(true);
    expect(alignment.pairs.map((p) => [p.ref, p.doc])).toEqual([[0, 0], [1101, 1101], [1102, 1103], [1103, 1104]]);
    expect(alignment.pairs[2]!.values.get('party.inn')).toEqual(['7701234567']);
    const changed = old.map((_, i) => i + 1);
    expect(alignment.hunks).toEqual([
      { refs: changed, docs: changed },
      { refs: [], docs: [1102] },
      { refs: [1104], docs: [1105] },
    ]);
  });

  it('в пословном отличии окно показывает ожидаемое значение', () => {
    const [refBlock] = referenceBlocks([b('Срок {{contract.due_date}} включительно')]);
    const [docBlock] = documentBlocks([b('Срок 31.12.2026 не включительно')]);
    const words = wordDiff(refBlock!, docBlock!, new Map([['contract.due_date', '30.11.2026']]));
    const of = (op: string) => words.filter((w) => w.op === op).map((w) => w.text.trim());
    expect(of('removed')).toEqual(['30', '11']);
    expect(of('added')).toEqual(['31', '12', 'не']);
    expect(words.map((w) => w.text).join('')).toContain('включительно');
  });
});

describe('сверка .docx: от шаблона Word до экземпляра клиента', () => {
  it('сформированный договор совпадает со своим шаблоном, правка клиента находится', async () => {
    const templateBuf = await buildDocx({
      body: ['Договор № {{doc.number}}', '1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С.', 'Оплата в течение 10 дней. ИНН {{party.inn}}'],
      header: ['{{our.name}}'],
    });
    const reference: ReferenceCandidate = { id: 'template:9', kind: 'template', blocks: docxContent(templateBuf, 'template').blocks };
    const values = new Map([['doc.number', 'У-015/26'], ['party.inn', '7701234567'], ['our.name', 'ООО «Наша»']]);
    const filled = fillTemplate(templateBuf, values);
    expect(compareDocx(docxContent(filled), [reference]).verdict).toBe('match');

    const client = await buildDocx({
      body: ['Договор № У-015/26', 'Исполнитель обязуется оказать услуги по сопровождению программ 1С.', 'Оплата в течение 45 дней. ИНН 7701234567'],
      header: ['ООО «Наша»'],
    });
    const result = compareDocx(docxContent(client), [{ ...reference, expected: values }]);
    expect(result.verdict).toBe('differs');
    expect(result.counts.changed).toBe(1);
  });
});

/**
 * Жучок №223: клиент переписал условие в сноске — сверка обязана это увидеть,
 * а значение поля в сноске сверяется с ожидаемым так же, как в теле.
 */
describe('сверка .docx: сноски', () => {
  const body = ['Договор № {{doc.number}}', '1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С.', 'Оплата по счёту.'];
  const values = new Map([['doc.number', 'У-015/26'], ['party.inn', '7701234567']]);

  it('неизменённые сноски — «соответствует»; изменённая сноска и чужой ИНН в ней — находки сноски', async () => {
    const templateBuf = await buildDocx({ body, footnotes: ['Срок оплаты — 5 рабочих дней. ИНН заказчика {{party.inn}}'],
      endnotes: ['Пени — 0,1 % за каждый день просрочки'] });
    const reference: ReferenceCandidate = { id: 'template:7', kind: 'template', blocks: docxContent(templateBuf, 'template').blocks, expected: values };
    expect(compareDocx(docxContent(fillTemplate(templateBuf, values)), [reference]).verdict).toBe('match');

    const filledBody = ['Договор № У-015/26', body[1]!, body[2]!];
    // В сноске — только чужой ИНН, в концевой сноске — другие пени.
    const client = await buildDocx({ body: filledBody, footnotes: ['Срок оплаты — 5 рабочих дней. ИНН заказчика 7700000000'],
      endnotes: ['Пени — 0,01 % за каждый день просрочки'] });
    const result = compareDocx(docxContent(client), [reference]);
    expect(result.verdict).toBe('differs');
    expect(result.findings.map((f) => [f.type, f.part])).toEqual([['value', 'footnote'], ['changed', 'endnote']]);
    expect(result.findings[0]).toMatchObject({ field: expect.objectContaining({ key: 'party.inn' }) });
  });

  it('удалённая клиентом сноска — «удалён пункт» в сносках', async () => {
    const templateBuf = await buildDocx({ body, footnotes: ['Срок оплаты — 5 рабочих дней'] });
    const reference: ReferenceCandidate = { id: 'template:8', kind: 'template', blocks: docxContent(templateBuf, 'template').blocks, expected: values };
    const client = await buildDocx({ body: ['Договор № У-015/26', body[1]!, body[2]!] });
    const result = compareDocx(docxContent(client), [reference]);
    expect(result.findings).toEqual([expect.objectContaining({ type: 'removed', part: 'footnote' })]);
  });
});

describe('сверка .docx: пределы', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => b(`${i + 1}. Пункт приложения номер ${i + 1}`));

  it('документ больше предела абзацев — «сверка невозможна» с причиной, а не минуты выравнивания', () => {
    const result = compareDocx(content([...FILLED, ...many(MAX_COMPARE_BLOCKS)]), [template()]);
    expect(result.verdict).toBe('impossible');
    expect(result.summary).toContain(`больше ${MAX_COMPARE_BLOCKS} абзацев`);
  });

  it('эталон за пределом в выбор не попадает, остальные — сверяются', () => {
    const huge = template({ id: 'template:2', blocks: [...TEMPLATE, ...many(MAX_COMPARE_BLOCKS)] });
    const result = compareDocx(content(FILLED), [huge, template()]);
    expect(result.referenceId).toBe('template:1');
  });
});

// GitLab #124 × сверка: «{{contract.vat_text}}.» при заполнении даёт одну
// точку («… руб.»), а не две. Собственная редакция обязана сверяться
// «соответствует» — граница окна идёт по ожидаемому значению с общей точкой.
describe('сверка: точка значения и точка шаблона сошлись в одну', () => {
  it('сформированный договор — «соответствует», значение поля — с точкой', async () => {
    const body = [
      'ДОГОВОР № {{doc.number}}',
      '2.1. Стоимость услуг составляет {{contract.amount_full}}, {{contract.vat_text}}.',
      'Срок: до {{contract.due_date_text}}. Далее текст договора без полей.',
      'Заказчик: {{party.name}}, ИНН {{party.inn}}',
    ];
    const vals = {
      'doc.number': 'X-001/26',
      'contract.amount_full': '120 000,00 (сто двадцать тысяч) рублей 00 копеек',
      'contract.vat_text': 'в том числе НДС 22 % — 21 639,34 руб.',
      'contract.due_date_text': '20 октября 2026 г.',
      'party.name': 'ООО «Ромашка»',
      'party.inn': '7701234567',
    };
    const tpl = await buildDocx({ body });
    const filled = docxContent(fillTemplate(tpl, new Map(Object.entries(vals))));
    expect(filled.blocks[1]!.text).toMatch(/руб\.$/);
    const result = compareDocx(filled, [{ id: 'edition:1', kind: 'edition', blocks: docxContent(tpl).blocks,
      expected: new Map(Object.entries(vals)) }]);
    expect(result.findings).toEqual([]);
    expect(result.verdict).toBe('match');
  });

  it('клиент дописал после значения — отличие всё равно видно', async () => {
    const tpl = await buildDocx({ body: ['Стоимость: {{contract.vat_text}}.', 'Прочий текст договора без полей вовсе.'] });
    const vals = { 'contract.vat_text': 'НДС — 2 000,00 руб.' };
    const client = await buildDocx({ body: ['Стоимость: НДС — 3 000,00 руб.', 'Прочий текст договора без полей вовсе.'] });
    const result = compareDocx(docxContent(client), [{ id: 'edition:1', kind: 'edition', blocks: docxContent(tpl).blocks,
      expected: new Map(Object.entries(vals)) }]);
    expect(result.verdict).toBe('differs');
  });
});

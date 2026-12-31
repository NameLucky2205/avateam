import { describe, expect, it } from 'vitest';
import { comparePdfLines } from '../compare/pdf.js';
import { buildResult, NO_FLAGS } from '../compare/result.js';
import type { ReferenceCandidate } from '../compare/types.js';
import type { TextBlock } from '../docx/text.js';

const b = (text: string): TextBlock => ({ part: 'body', kind: 'paragraph', text });

const TEMPLATE: ReferenceCandidate = {
  id: 'template:1',
  kind: 'template',
  blocks: [
    b('ДОГОВОР ОКАЗАНИЯ УСЛУГ № {{doc.number}}'),
    b('1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.'),
    b('2.1. Оплата производится в течение 10 рабочих дней с даты выставления счёта.'),
    b('2.2. Стороны признают юридическую силу документов, подписанных электронной подписью в системе электронного документооборота.'),
    b('Заказчик: {{party.name}}, ИНН {{party.inn}}'),
  ],
};

const BASE_LINES = [
  'ДОГОВОР ОКАЗАНИЯ УСЛУГ № У-015/26',
  '1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.',
  '2.1. Оплата производится в течение 10 рабочих дней с даты выставления счёта.',
  '2.2. Стороны признают юридическую силу документов, подписанных электронной подписью в системе электронного документооборота.',
  'Заказчик: ООО «Ромашка», ИНН 7701234567',
];

describe('#483: сверка PDF работает fail-closed при превышении лимита правок или таймауте diffArrays', () => {
  it('при превышении стандартного maxEditLength (5000 токенов) возвращает impossible, а не ложный match', () => {
    // Текст шаблона присутствует полностью (coverage = 1.0 >= MIN_COVERAGE),
    // но клиент дописал >5000 дополнительных слов.
    const appendixLines = Array.from(
      { length: 260 },
      (_, i) => `Дополнительное условие ${i} стороны согласовали особый порядок ответственности и неустойки ${i} по оплате услуг без ограничений ответственности исполнителя в случае задержки поставки программного продукта`,
    );
    const result = comparePdfLines({ lines: [...BASE_LINES, ...appendixLines], ocr: false }, [TEMPLATE]);

    expect(result.verdict).toBe('impossible');
    expect(result.verdict).not.toBe('match');
    expect(result.coverage).toBeGreaterThanOrEqual(0.5);
    expect(result.referenceId).toBe('template:1');
    expect(result.flags.pdf).toBe(true);
    expect(result.flags.approximate).toBe(true);
    expect(result.summary).toContain('сверка невозможна');
    expect(result.notes[0]).toMatch(/вручную|docx/i);
  });

  it('при таймауте или малом лимите diffArrays возвращает impossible и сохраняет флаг ocr', () => {
    const edited = BASE_LINES.map((l) => l.replace('10 рабочих дней', '90 календарных дней с правом отсрочки платежа'));
    const byLimit = comparePdfLines({ lines: edited, ocr: true }, [TEMPLATE], { maxEditLength: 1 });
    expect(byLimit.verdict).toBe('impossible');
    expect(byLimit.flags.ocr).toBe(true);
    expect(byLimit.flags.approximate).toBe(true);

    const byTimeout = comparePdfLines({ lines: edited, ocr: false }, [TEMPLATE], { timeout: -1 });
    expect(byTimeout.verdict).toBe('impossible');
    expect(byTimeout.flags.approximate).toBe(true);
  });

  it('непохожий PDF с покрытием ниже порога по-прежнему получает verdict unrelated', () => {
    const unrelated = Array.from(
      { length: 40 },
      (_, i) => `Протокол совещания подразделения ${i} по внутренним административным вопросам планирования квартала`,
    );
    const result = comparePdfLines({ lines: unrelated, ocr: false }, [TEMPLATE]);
    expect(result.verdict).toBe('unrelated');
  });

  it('buildResult блокирует fail-open: approximate=true с пустыми findings никогда не становится match', () => {
    const result = buildResult({
      findings: [],
      coverage: 0.95,
      referenceId: 'template:1',
      flags: { ...NO_FLAGS, pdf: true, approximate: true },
    });
    expect(result.verdict).toBe('impossible');
    expect(result.coverage).toBe(0.95);
    expect(result.referenceId).toBe('template:1');
    expect(result.flags.approximate).toBe(true);
    expect(result.summary).toContain('сверка невозможна');
  });

  it('buildResult сохраняет differs при approximate=true и непустых findings, и match при approximate=false', () => {
    const differs = buildResult({
      findings: [{ type: 'changed', part: 'body', reference: 'а', document: 'б' }],
      coverage: 0.85,
      referenceId: 'template:1',
      flags: { ...NO_FLAGS, approximate: true },
    });
    expect(differs.verdict).toBe('differs');

    const matched = buildResult({
      findings: [],
      coverage: 0.95,
      referenceId: 'template:1',
      flags: { ...NO_FLAGS, pdf: true, approximate: false },
    });
    expect(matched.verdict).toBe('match');
  });
});

import { describe, expect, it } from 'vitest';
import { documentFileName, EMPTY_PLACEHOLDER_HINT, FORMAT_LABELS, WORKFLOW_PLACEHOLDERS } from './document-utils';

describe('подсказка конструктора шаблонов', () => {
  it('не обещает пустых мест в договоре Word: там пустое поле останавливает формирование', () => {
    expect(EMPTY_PLACEHOLDER_HINT).not.toMatch(/станут пустыми/);
    expect(EMPTY_PLACEHOLDER_HINT).toMatch(/Word[^.]*не сформируется/);
  });

  it('называет плейсхолдеры, которые договор берёт из клиента и условий сделки', () => {
    const values = WORKFLOW_PLACEHOLDERS.map(item => item.value);
    expect(values).toEqual(expect.arrayContaining(['{{data.party_inn}}', '{{data.bank_corr_account}}', '{{data.amount}}']));
    expect(values.every(value => /^\{\{data\.[a-z_]+\}\}$/.test(value))).toBe(true);
    expect(WORKFLOW_PLACEHOLDERS.every(item => item.label.trim().length > 0)).toBe(true);
  });
});

describe('скачивание документа карточки', () => {
  it('у Word-документа без файла — текст .txt, а не «.undefined»', () => {
    expect(documentFileName('Договор № 1', 'docx')).toBe('Договор № 1.txt');
    expect(documentFileName('Акт', 'markdown')).toBe('Акт.md');
    expect(FORMAT_LABELS.docx).toBe('Word');
  });
});

import { describe, expect, it } from 'vitest';
import { DECIMAL_MAX_FRACTION_DIGITS, DECIMAL_MAX_INT_DIGITS } from '@avateam/shared';
import { amountSql, numericTextSql } from '../amount-sql.js';

/*
 * Само правило разбора проверяет база (интеграционные тесты воронки и
 * отчётов в CI); здесь — что выражение собрано из одного места и не теряет
 * разделители разрядов и минус (жучки №115, №120, №141).
 */
describe('разбор суммы из поля записи', () => {
  it('убирает пробелы-разряды, включая неразрывные', () => {
    expect(numericTextSql("x")).toContain('[[:space:]\\u00a0\\u202f\\u2009]');
  });
  it('принимает минус и дробную часть через запятую или точку', () => {
    expect(numericTextSql('x')).toContain("'^-?[0-9]{1,15}([.,][0-9]{1,6})?$'");
    expect(numericTextSql('x')).toContain("replace(");
  });
  it('сумма сделки — поле amount выбранной записи', () => {
    expect(amountSql('w')).toContain("w.data->>'amount'");
    expect(amountSql()).toContain("r.data->>'amount'");
  });
  it('пределы те же, что у проверки ввода и канбана (GitLab #92)', () => {
    expect(numericTextSql('x')).toContain(`{1,${DECIMAL_MAX_INT_DIGITS}}`);
    expect(numericTextSql('x')).toContain(`{1,${DECIMAL_MAX_FRACTION_DIGITS}}`);
  });
});

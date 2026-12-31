import { afterEach, describe, expect, it } from 'vitest';
import { formatNumber, setLocale } from '@/i18n';
import { cellValue, emptyRow, formatAmountForEdit, parseAmountInput, varianceTone, withPlanCell } from './bdr-view';
import type { BdrReport } from '../api';

const zeros = () => Array.from({ length: 12 }, () => 0);
const totals = () => ({ fact: zeros(), plan: zeros(), factTotal: 0, planTotal: 0 });

function report(): BdrReport {
  const revenue = { ...emptyRow('income', 'r1', '90.1', 'Выручка'), fact: zeros().map((_, i) => (i === 9 ? 1000 : 0)), factTotal: 1000 };
  return {
    year: 2026, rows: [revenue], income: { ...totals(), fact: revenue.fact, factTotal: 1000 },
    expense: totals(), profit: { ...totals(), fact: revenue.fact, factTotal: 1000 },
    factMonths: [10], factAsOf: null, factError: null,
  };
}

describe('ячейки БДР', () => {
  it('факт, план (null — не вводили) и отклонение от плана', () => {
    expect(cellValue(1000, null, 'fact')).toBe(1000);
    expect(cellValue(1000, null, 'plan')).toBeNull();
    expect(cellValue(1000, 0, 'plan')).toBe(0);
    expect(cellValue(1000, 1500, 'variance')).toBe(-500);
    expect(cellValue(1000, null, 'variance')).toBeNull();
  });

  it('доходов меньше плана — плохо, расходов меньше плана — хорошо', () => {
    expect(varianceTone('income', -500)).toBe('bad');
    expect(varianceTone('expense', -500)).toBe('good');
    expect(varianceTone('profit', 10)).toBe('good');
    expect(varianceTone('expense', 0)).toBe('none');
    expect(varianceTone('income', null)).toBe('none');
  });
});

describe('ввод плана', () => {
  it('понимает пробелы, запятую, знак рубля; пусто — стереть план', () => {
    expect(parseAmountInput('1 500 000,50')).toBe(1_500_000.5);
    expect(parseAmountInput('1500000.5 ₽')).toBe(1_500_000.5);
    expect(parseAmountInput('-200')).toBe(-200);
    expect(parseAmountInput('0')).toBe(0);
    expect(parseAmountInput('  ')).toBeNull();
  });

  it('нечисло — ошибка, а не тихий ноль', () => {
    for (const bad of ['abc', '1,2,3', '10.123', '1e5']) expect(() => parseAmountInput(bad)).toThrow();
  });

  describe('локализованный ввод и редактирование в RU и EN (#771)', () => {
    afterEach(async () => {
      await setLocale('ru', { persistRemote: false });
    });

    it('в EN-локали корректно разбирает разделитель тысяч-запятую и десятичную точку без искажения в 10–100 раз', async () => {
      await setLocale('en', { persistRemote: false });
      expect(parseAmountInput('1,000')).toBe(1000);
      expect(parseAmountInput('5,000')).toBe(5000);
      expect(parseAmountInput('6,000')).toBe(6000);
      expect(parseAmountInput('1,234.56')).toBe(1234.56);
      expect(parseAmountInput('1,500.5')).toBe(1500.5);
      expect(parseAmountInput('1,000,000')).toBe(1_000_000);
      expect(parseAmountInput('1000000')).toBe(1_000_000);
      expect(parseAmountInput('1000')).toBe(1000);
      expect(parseAmountInput('1 234,56')).toBe(1234.56);
      expect(parseAmountInput('1\u00a0234,56')).toBe(1234.56);
      expect(parseAmountInput('$1,234.56')).toBe(1234.56);
      expect(parseAmountInput('-$1,234.56')).toBe(-1234.56);
      expect(parseAmountInput('$-1,234.56')).toBe(-1234.56);
      expect(parseAmountInput('-1,000')).toBe(-1000);
      expect(parseAmountInput('-0')).toBe(0);

      // Оборванная запятая-группировка (например, 5,000 -> 5,00 или 10,5) в EN отклоняется, а не молча превращается в 5 или 10.5
      for (const bad of ['5,00', '5,0', '10,5', '1,23.45', '1,234.567', '10.123', '1,2,3', '$', '₽', '12$34']) {
        expect(() => parseAmountInput(bad)).toThrow();
      }
    }, 20_000);

    it('в RU-локали сохраняет запятую как десятичный разделитель и безопасно принимает EN-форматы', async () => {
      await setLocale('ru', { persistRemote: false });
      expect(parseAmountInput('1 234,56')).toBe(1234.56);
      expect(parseAmountInput('1\u00a0234,56')).toBe(1234.56);
      expect(parseAmountInput('10,5')).toBe(10.5);
      expect(parseAmountInput('555,50')).toBe(555.5);
      expect(parseAmountInput('1000000')).toBe(1_000_000);
      expect(parseAmountInput('1,234.56')).toBe(1234.56);
      expect(parseAmountInput('1,000,000')).toBe(1_000_000);
      expect(parseAmountInput('1.234,56')).toBe(1234.56);

      // В RU три знака после одиночной запятой (опечатка в копейках) отклоняются, а не умножаются на 1000
      for (const bad of ['1,000', '10,123', '1 500,123', '10.123', '1,2,3', '₽']) {
        expect(() => parseAmountInput(bad)).toThrow();
      }
    });

    it('formatAmountForEdit убирает разделители разрядов и обе формы (edit и display) дают 100% round-trip в RU и EN', () => {
      expect(formatAmountForEdit(null, 'en')).toBe('');
      expect(formatAmountForEdit(5000, 'en')).toBe('5000');
      expect(formatAmountForEdit(1234.56, 'en')).toBe('1234.56');
      expect(formatAmountForEdit(1000000, 'en')).toBe('1000000');
      expect(formatAmountForEdit(5000, 'ru')).toBe('5000');
      expect(formatAmountForEdit(1234.56, 'ru')).toBe('1234,56');
      expect(formatAmountForEdit(-0, 'en')).toBe('0');

      const samples = [0, 10.5, 500, 1000, 1234.56, 5000, 1_000_000, -1234.56];
      for (const locale of ['ru', 'en'] as const) {
        for (const amount of samples) {
          const formattedDisplay = formatNumber(amount, { maximumFractionDigits: 2, locale });
          const formattedEdit = formatAmountForEdit(amount, locale);
          expect(parseAmountInput(formattedDisplay, locale)).toBe(amount);
          expect(parseAmountInput(formattedEdit, locale)).toBe(amount);
        }
      }
    });
  });

  it('правка ячейки пересчитывает строку, итог раздела и прибыль, не трогая исходный отчёт', () => {
    const before = report();
    const after = withPlanCell(before, { section: 'income', ref: 'r1', code: '90.1', title: 'Выручка', monthIndex: 9, amount: 1500 });
    expect(after.rows[0]!.plan[9]).toBe(1500);
    expect(after.rows[0]!.planTotal).toBe(1500);
    expect(after.income.planTotal).toBe(1500);
    expect(after.profit.plan[9]).toBe(1500);
    expect(before.rows[0]!.plan[9]).toBeNull();
    const withRent = withPlanCell(after, { section: 'expense', ref: 'x1', code: '26', title: 'Аренда', monthIndex: 9, amount: 400 });
    expect(withRent.rows.map((r) => r.title)).toEqual(['Выручка', 'Аренда']);
    expect(withRent.profit.plan[9]).toBe(1100);
    expect(withRent.profit.factTotal).toBe(1000);
  });
});

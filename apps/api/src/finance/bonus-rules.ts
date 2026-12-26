import type { PayrollTypeInfo } from '../integrations/onec-payroll-types.js';

export type Classification = 'bonus' | 'other';
export interface Decision {
  classification: Classification | null;
  origin: 'automatic' | 'manual' | 'unknown' | 'contract';
  reason: string;
  manual: Classification | null;
  title: string | null;
  archived: boolean;
  incomeCode: string | null;
}

export function words(s: string) {
  return s.replace(/([а-яё])([А-ЯЁ])/g, '$1 $2').toLowerCase().replace(/ё/g, 'е')
    .replace(/\+/g, ' плюс ').replace(/[^а-яa-z0-9]+/g, ' ').trim();
}

// Определяем сам вид выплаты. Упоминание премии в базе расчёта недостаточно.
const premium = /^(?:(?:ежемесячная|месячная|разовая|единовременная|квартальная|ежеквартальная|годовая|производственная|непроизводственная) )?(?:премия|премии|премирование)(?:$| (?!и(?: |$)))/;
const mixed = /(?:^| )(?:оклад[а-я]*|надбавк[а-я]*|доплат[а-я]*|коэффициент[а-я]*|компенсаци[а-я]*|резерв[а-я]*|отпуск[а-я]*|больничн[а-я]*|удержани[а-я]*|пособи[а-я]*|зарплат[а-я]*|материальная помощь|матпомощь|оплата|аванс|вместе|включая|плюс|без|не)(?: |$)/;
const ordinary = [
  /^(?:оплата по окладу|оклад)(?: (?:ауп\d*|пр(?: иб)?|по дням|по часам))?$/,
  /^(?:повременная оплата труда|сдельная оплата труда|районный коэффициент|северная надбавка|районные северные надбавки)$/,
  /^(?:доплата за совмещение должностей|доплата до (?:уровня )?мрот|материальная помощь|договор оказания услуг)$/,
  /^(?:компенсация (?:ежегодного |неиспользованного )?отпуска(?: при увольнении)?|отпуск|отпускные|оплата отпуска|оплата больничного|больничный лист)$/,
  /^оплата по среднему заработку(?: при нахождении работника в командировке)?$/,
  /^пособие по уходу за ребенком(?: до \d+(?: \d+)? лет)?$/,
  /^процентная надбавка за работу в районах крайнего севера$/,
];

export function classifyType(info?: PayrollTypeInfo, manual: Classification | null = null): Decision {
  const title = info?.title || null;
  const incomeCode = info?.incomeCode ?? null;
  const result = (classification: Classification | null, reason: string): Decision => ({
    classification, title, archived: info?.archived ?? false, incomeCode, manual, reason,
    origin: manual ? 'manual' : classification ? 'automatic' : 'unknown',
  });
  if (manual) return result(manual, 'Сохранена отметка владельца для этого вида.');
  if (!info) return result(null, 'Нет данных о виде начисления в 1С.');

  const labels = [info.title, info.predefined, info.category, info.operation, info.incomeCategory].map(words);
  const explicit = labels.some(value => premium.test(value));
  const other = labels.some(value => ordinary.some(rule => rule.test(value)));
  const indirect = labels.some(value => /(?:^| )преми[а-я]*/.test(value) && !premium.test(value));
  const conflict = (explicit || incomeCode === '2002') && (other || mixed.test(words(info.title)) || mixed.test(words(info.predefined)));
  // Код 2003 охватывает разные вознаграждения. Сам по себе он не доказывает премию.
  if (indirect || conflict) {
    return result(null, 'Признаки начисления неоднозначны. Нужна сверка.');
  }
  if (incomeCode === '2002') return result('bonus', 'Код дохода НДФЛ 2002.');
  if (explicit) return result('bonus', 'Премия указана в виде начисления 1С.');
  if (other) return result('other', 'Распознан другой вид начисления 1С.');
  return result(null, 'Недостаточно данных для определения премии.');
}

export const contractDecision: Decision = {
  classification: 'other', title: null, archived: false, incomeCode: null, origin: 'contract', manual: null,
  reason: 'Отдельная строка начислений по договорам.',
};

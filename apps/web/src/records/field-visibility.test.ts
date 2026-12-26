import { describe, expect, it } from 'vitest';
import { isFieldHidden, shownInCard, shownInCreateForm } from './field-visibility';

const plain = { key: 'vazhnost', options: {} };
const hidden = { key: 'vazhnost', options: { hidden: true } };

describe('скрытое поле типа (жучок №113: «Приоритет», «Приоритет(спр)», «Важность» в одной карточке)', () => {
  it('скрыто только при options.hidden === true', () => {
    expect(isFieldHidden(hidden)).toBe(true);
    expect(isFieldHidden(plain)).toBe(false);
    expect(isFieldHidden({ key: 'x', options: { hidden: 'yes' } })).toBe(false);
    expect(isFieldHidden({ key: 'x', options: null })).toBe(false);
  });

  it('в карточке скрытое пустое поле не показываем, обычное — показываем всегда', () => {
    expect(shownInCard(hidden, undefined)).toBe(false);
    expect(shownInCard(hidden, '')).toBe(false);
    expect(shownInCard(hidden, [])).toBe(false);
    expect(shownInCard(plain, undefined)).toBe(true);
  });

  it('скрытое поле со значением остаётся на виду: значение не теряется молча', () => {
    expect(shownInCard(hidden, 'Высокая')).toBe(true);
    expect(shownInCard(hidden, 0)).toBe(true);
    expect(shownInCard(hidden, false)).toBe(true);
  });

  it('в форме создания скрытого поля нет, если только оно не обязательное', () => {
    expect(shownInCreateForm(hidden)).toBe(false);
    expect(shownInCreateForm(plain)).toBe(true);
    expect(shownInCreateForm({ key: 'x', options: { hidden: true, required: true } })).toBe(true);
  });
});

// Решение владельца 21.10.2026: «Прогресс, %» проекта заменён расчётом (0212).
describe('поле, выведенное из употребления (options.retired)', () => {
  const retired = { key: 'progress', options: { hidden: true, retired: true } };

  it('не показывается в карточке и с заполненным значением', () => {
    expect(shownInCard(retired, undefined)).toBe(false);
    expect(shownInCard(retired, 40)).toBe(false);
  });

  it('нет в форме создания, даже если когда-то было обязательным', () => {
    expect(shownInCreateForm(retired)).toBe(false);
    expect(shownInCreateForm({ ...retired, options: { ...retired.options, required: true } })).toBe(false);
  });
});

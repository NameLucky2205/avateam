import { describe, expect, it } from 'vitest';
import { innFillHint } from './inn-fill-hint';

// GitLab #102: форма не обещает того, чего в карточке нет.
describe('подсказка под ИНН в форме создания', () => {
  it('DaData настроен — называет блок так же, как карточка', () => {
    expect(innFillHint(true)).toContain('«Заполнить из DaData»');
    expect(innFillHint(true)).not.toContain('Заполнить по ИНН');
  });
  it('DaData не настроен — никакой кнопки не обещает', () => {
    expect(innFillHint(false)).not.toMatch(/DaData|Заполнить по/);
  });
  it('пока не знаем — молчит', () => {
    expect(innFillHint(null)).toBeNull();
  });
});

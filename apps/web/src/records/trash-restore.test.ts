import { describe, expect, it } from 'vitest';
import { restoreToast } from './trash-restore';

describe('тост восстановления из Корзины (GitLab #105)', () => {
  it('говорит «Восстановлено» и называет запись с типом', () => {
    const t = restoreToast({ title: 'QA-TEST B T15', objectTypeName: 'Задача' });
    expect(t.message).toBe('Восстановлено');
    expect(t.description).toContain('Задача «QA-TEST B T15»');
  });

  it('пустое название не превращается в «»', () => {
    expect(restoreToast({ title: '  ' }).description).toContain('«Без названия»');
  });
});

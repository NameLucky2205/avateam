import { describe, expect, it } from 'vitest';
import { attachmentProblem, COMPOSE_FILE_MAX_BYTES, COMPOSE_TOTAL_MAX_BYTES } from './compose-limits';
import { replyAllRecipients } from './mail-types';

// Аудит почты 16.10.2026, H3: файл в окне письма должен либо уйти вместе с
// письмом, либо получить понятный отказ ещё до загрузки.
describe('attachmentProblem', () => {
  it('обычный файл проходит', () => {
    expect(attachmentProblem(0, { size: 1024 })).toBeNull();
  });

  it('пустой и слишком большой файл — отказ', () => {
    expect(attachmentProblem(0, { size: 0 })).toBe('Пустой файл');
    expect(attachmentProblem(0, { size: COMPOSE_FILE_MAX_BYTES + 1 })).toMatch(/больше 20 МБ/);
  });

  it('вместе с уже приложенными не больше 25 МБ', () => {
    expect(attachmentProblem(COMPOSE_TOTAL_MAX_BYTES - 5, { size: 6 })).toMatch(/вместе больше 25 МБ/);
    expect(attachmentProblem(COMPOSE_TOTAL_MAX_BYTES - 5, { size: 5 })).toBeNull();
  });
});

// L1: «Ответить всем» ставил в копию собственный адрес.
describe('replyAllRecipients', () => {
  const me = 'me@example.com';

  it('свой адрес не попадает ни в «Кому», ни в копию', () => {
    const r = replyAllRecipients({
      from: { name: 'Клиент', email: 'client@x.ru' },
      to: [{ name: null, email: 'ME@example.com' }, { name: null, email: 'boss@x.ru' }],
      cc: [{ name: null, email: 'client@x.ru' }, { name: null, email: 'acc@x.ru' }],
    }, [me]);

    expect(r).toEqual({ to: 'client@x.ru', cc: 'boss@x.ru, acc@x.ru' });
  });

  it('ответ всем на своё письмо — «Кому» те, кому оно было адресовано', () => {
    const r = replyAllRecipients({
      from: { name: null, email: me },
      to: [{ name: null, email: 'client@x.ru' }],
      cc: [{ name: null, email: 'acc@x.ru' }],
    }, [me]);

    expect(r).toEqual({ to: 'client@x.ru', cc: 'acc@x.ru' });
  });
});

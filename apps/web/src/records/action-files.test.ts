import { describe, expect, it } from 'vitest';
import { actionFiles } from './action-files';

describe('actionFiles — файлы клиента в сообщении', () => {
  it('сохранённые — со ссылкой на вложение; ещё не скачанные — «загружается»', () => {
    expect(actionFiles({ files: [{ kind: 'photo', attachmentId: 5 }, { kind: 'file', name: 'акт.pdf', size: 2048 }] })).toEqual([
      { key: 0, label: 'Фото', attachmentId: 5, size: null, failed: false },
      { key: 1, label: 'акт.pdf', attachmentId: null, size: 2048, failed: false },
    ]);
  });

  it('не скачался после всех попыток — failed, а не вечное «загружается»', () => {
    expect(actionFiles({ files: [{ kind: 'voice', failed: true }] })).toEqual([
      { key: 0, label: 'Голосовое сообщение', attachmentId: null, size: null, failed: true },
    ]);
  });

  it('нет файлов или мусор — пусто', () => {
    expect(actionFiles(null)).toEqual([]);
    expect(actionFiles({ files: 'x' })).toEqual([]);
    expect(actionFiles({ files: [null, 3] })).toEqual([]);
  });
});

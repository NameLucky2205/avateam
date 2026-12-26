import { describe, expect, it } from 'vitest';
import type { RecordAttachment } from '../api';
import { attachmentType, browseAttachments, previewKind } from './attachment-browser';

const file = (id: number, filename: string, mimeType: string | null, source = 'upload'): RecordAttachment => ({
  id, filename, mimeType, source, size: 12, createdAt: '2026-10-28T12:00:00Z', hasContent: true, extracted: null,
});

describe('файлы записи', () => {
  const files = [file(1, 'Договор.pdf', 'application/pdf'), file(2, 'Смета.csv', 'text/csv', 'email'), file(3, 'Фото.png', 'image/png')];
  it('ищет по имени и группирует найденные файлы по виду', () => {
    expect(browseAttachments(files, 'смета', 'type').map((group) => [group.label, group.items[0]?.id]))
      .toEqual([['Таблицы', 2]]);
    expect(browseAttachments(files, '', 'type').map((group) => group.label)).toEqual(['Документы', 'Таблицы', 'Изображения']);
  });
  it('группирует в локальном поясе как подпись файла, сначала новые даты, затем неизвестные', () => {
    const dated = [
      { ...files[0]!, createdAt: '???' },
      { ...files[1]!, createdAt: new Date(2026, 9, 31, 23, 58).toISOString() },
      { ...files[2]!, createdAt: new Date(2026, 10, 1, 0, 1).toISOString() },
      { ...file(4, 'Акт.pdf', 'application/pdf'), createdAt: new Date(2026, 10, 1, 23).toISOString() },
    ];
    expect(browseAttachments(dated, '', 'date').map(group => [group.label, ...group.items.map(item => item.id)]))
      .toEqual([['01.11.2026', 3, 4], ['31.10.2026', 2], ['Дата не указана', 1]]);
    expect(dated.map(item => item.id)).toEqual([1, 2, 3, 4]);
  });

  it('ищет по автору и имени файла одновременно', () => {
    const authored = [{ ...files[0]!, uploadedByName: 'Анна Тестовая' }, files[1]!];
    expect(browseAttachments(authored, 'тестовая договор', 'none')[0]?.items.map(item => item.id)).toEqual([1]);
  });

  it('находит вложения писем по источнику, не теряя исходный список', () => {
    expect(browseAttachments(files, 'из письма', 'source')[0]?.items.map((item) => item.id)).toEqual([2]);
    expect(files).toHaveLength(3);
  });
  it('сохраняет поиск и группировку импортированных файлов с пустым MIME без небезопасного предпросмотра', () => {
    const missingMime = [file(4, 'Импорт.pdf', null), file(5, 'Без типа', null)];
    expect(previewKind(missingMime[0]!)).toBeNull();
    expect(attachmentType(missingMime[0]!)).toBe('Документы');
    expect(browseAttachments(missingMime, '', 'type').map((group) => group.label)).toEqual(['Документы', 'Другие файлы']);
    expect(browseAttachments(missingMime, 'импорт', 'none')[0]?.items[0]?.id).toBe(4);
  });
  it('передаёт DOCX и XLSX в серверный предпросмотр, не принимая HTML или файлы макросов', () => {
    expect(previewKind(file(1, 'Смета.XLSX', 'application/octet-stream'))).toBe('xlsx');
    expect(previewKind(file(2, 'Письмо.docx', null))).toBe('docx');
    expect(previewKind(file(3, 'Письмо.docx', 'text/html'))).toBeNull();
    expect(previewKind(file(4, 'Макрос.xlsm', null))).toBeNull();
  });
  it('не разрешает активное содержимое под видом предпросмотра', () => {
    expect(previewKind(file(1, 'Обман.png', 'text/html'))).toBeNull();
    expect(previewKind(file(2, 'image.svg', 'image/svg+xml'))).toBeNull();
    expect(previewKind(files[0]!)).toBe('pdf');
    expect(previewKind(files[2]!)).toBe('image');
  });
});

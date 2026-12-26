// Разбор ссылок на внешние документы: что показываем внутри записи, а что нет.
//
// Ошибка здесь дорога в обе стороны: не узнаем ссылку — человек снова видит
// синий текст вместо таблицы; узнаем лишнее — в карточку встанет чужой сайт
// в рамке, чего никто не просил.
import { describe, it, expect } from 'vitest';
import { embedOf, isEmbeddable } from './embed-url';

describe('embedOf — Google', () => {
  it('документ показывается в режиме preview', () => {
    const e = embedOf('https://docs.google.com/document/d/1AbC_dEf/edit?usp=sharing');
    expect(e?.kind).toBe('google-doc');
    expect(e?.src).toBe('https://docs.google.com/document/d/1AbC_dEf/preview');
    expect(e?.label).toBe('Google Документ');
  });

  it('таблица — тоже preview, якорь и параметры отбрасываются', () => {
    const e = embedOf('https://docs.google.com/spreadsheets/d/XYZ123/edit#gid=0');
    expect(e?.src).toBe('https://docs.google.com/spreadsheets/d/XYZ123/preview');
  });

  it('презентация — embed: у неё свой адрес показа', () => {
    const e = embedOf('https://docs.google.com/presentation/d/PPT9/edit');
    expect(e?.src).toBe('https://docs.google.com/presentation/d/PPT9/embed');
  });

  it('исходная ссылка сохраняется — по ней открывают оригинал', () => {
    const href = 'https://docs.google.com/document/d/1AbC_dEf/edit?usp=sharing';
    expect(embedOf(href)?.href).toBe(href);
  });

  it('без идентификатора документа встраивать нечего', () => {
    expect(embedOf('https://docs.google.com/document/')).toBeNull();
    expect(embedOf('https://docs.google.com/')).toBeNull();
  });
});

describe('embedOf — Figma', () => {
  it('файл и макет показываются через embed.figma.com', () => {
    const e = embedOf('https://www.figma.com/design/KEY/Макет?node-id=1-2');
    expect(e?.kind).toBe('figma');
    expect(e?.src).toContain('https://embed.figma.com/design/KEY/');
    expect(e?.src).toContain('embed-host=avateam');
    // Параметры оригинала не теряются: node-id открывает нужный экран.
    expect(e?.src).toContain('node-id=1-2');
  });

  it('прототип и доска тоже умеют встраиваться', () => {
    expect(embedOf('https://www.figma.com/proto/KEY/Прототип')?.kind).toBe('figma');
    expect(embedOf('https://www.figma.com/board/KEY/Доска')?.kind).toBe('figma');
  });

  it('раздел вне списка — обычная ссылка', () => {
    expect(embedOf('https://www.figma.com/files/recent')).toBeNull();
  });
});

describe('embedOf — чужое и мусор', () => {
  it('посторонний сайт не встраивается', () => {
    expect(embedOf('https://example.com/doc')).toBeNull();
    expect(isEmbeddable('https://erp.example.com/record/1')).toBe(false);
  });

  it('http и не-ссылки отвергаются: в рамку пускаем только https', () => {
    expect(embedOf('http://docs.google.com/document/d/ID/edit')).toBeNull();
    expect(embedOf('просто текст')).toBeNull();
    expect(embedOf('')).toBeNull();
  });
});

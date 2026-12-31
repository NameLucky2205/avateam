// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Callout } from './editor-callout';

const editors: Editor[] = [];

function createEditor(content: string): Editor {
  const editor = new Editor({
    content,
    extensions: [StarterKit.configure({ trailingNode: false }), Callout],
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

describe('Callout (выноска, #695)', () => {
  it('оборачивает абзац в выноску и меняет её вид без вложенной выноски', () => {
    const editor = createEditor('<p>Важное примечание</p>');
    editor.commands.setTextSelection(3);

    expect(editor.commands.toggleCallout('info')).toBe(true);
    expect(editor.getHTML()).toBe('<aside data-callout="info"><p>Важное примечание</p></aside>');

    // Выбор другого вида в той же выноске обновляет data-callout вместо вложения.
    expect(editor.commands.toggleCallout('warn')).toBe(true);
    expect(editor.getHTML()).toBe('<aside data-callout="warn"><p>Важное примечание</p></aside>');
    expect(editor.getHTML().match(/<aside\b/g)).toHaveLength(1);
  });

  it('меняет вид многоабзацной выноски целиком и снимает её при повторном выборе того же вида', () => {
    const editor = createEditor('<aside data-callout="info"><p>Первый абзац</p><p>Второй абзац</p></aside>');
    editor.commands.setTextSelection(4);

    expect(editor.commands.toggleCallout('danger')).toBe(true);
    expect(editor.getHTML()).toBe('<aside data-callout="danger"><p>Первый абзац</p><p>Второй абзац</p></aside>');

    // Повторный выбор того же вида снимает всю выноску целиком, не расщепляя абзацы.
    expect(editor.commands.toggleCallout('danger')).toBe(true);
    expect(editor.getHTML()).toBe('<p>Первый абзац</p><p>Второй абзац</p>');
  });

  it('setCallout внутри существующей выноски обновляет вид вместо создания вложенной', () => {
    const editor = createEditor('<aside data-callout="note"><p>Текст</p></aside>');
    editor.commands.setTextSelection(3);

    expect(editor.commands.setCallout('success')).toBe(true);
    expect(editor.getHTML()).toBe('<aside data-callout="success"><p>Текст</p></aside>');
  });

  it('приводит неизвестный data-callout при разборе HTML к безопасному info', () => {
    const editor = createEditor('<aside data-callout="unknown-kind"><p>Текст</p></aside>');
    expect(editor.getHTML()).toBe('<aside data-callout="info"><p>Текст</p></aside>');
  });
});

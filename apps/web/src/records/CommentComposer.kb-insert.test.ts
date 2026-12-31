// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import CommentComposer from './CommentComposer.vue';
import RichCommentEditor from './RichCommentEditor.vue';
import { draftKeyOf, loadDraft, saveDraft } from './comment-draft';

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  remove: vi.fn(),
  send: vi.fn(),
  search: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    uploadRecordAttachment: mocks.upload,
    deleteRecordAttachment: mocks.remove,
    search: mocks.search,
  },
}));

vi.mock('./ImageMarkupDialog.vue', () => ({
  __esModule: true,
  default: defineComponent({ render: () => null }),
}));

const RICH_DRAFT_HTML =
  '<p>Проверь <strong>срочно</strong> и <em>внимательно</em> ' +
  '<span data-type="mention" data-mention="user" data-id="7" data-label="@ivan">@ivan</span> ' +
  'по <span data-type="recordMention" data-mention="record" data-id="42" data-label="#42 Договор">#42 Договор</span></p>' +
  '<ul><li><p>Пункт первый</p></li><li><p>Пункт второй</p></li></ul>';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('RichCommentEditor.appendText (#668)', () => {
  it('добавляет статью в конец, сохраняя форматирование, список и узлы упоминаний', async () => {
    const editorRef = ref<InstanceType<typeof RichCommentEditor> | null>(null);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(RichCommentEditor, {
        ref: editorRef,
        users: [{ id: 7, login: 'ivan', name: 'Иван Петров' }],
        initialHtml: RICH_DRAFT_HTML,
      }),
    }));
    app.mount(host);
    await flush();

    editorRef.value!.appendText('Инструкция БЗ\nШаг 1 & <script>alert(1)</script>\n\nШаг 2');
    await flush();

    const { html, text } = editorRef.value!.read();
    expect(html).toContain('<strong>срочно</strong>');
    expect(html).toContain('<em>внимательно</em>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>');
    expect(html).toContain('data-mention="user"');
    expect(html).toContain('data-id="7"');
    expect(html).toContain('data-mention="record"');
    expect(html).toContain('data-id="42"');
    expect(html).toContain('Инструкция БЗ');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(text).toContain('Проверь срочно и внимательно @ivan');
    expect(text).toContain('Пункт первый');
    expect(text).toContain('Инструкция БЗ');
    expect(text).toContain('Шаг 2');
  });

  it('в пустом редакторе не создаёт лишний пустой абзац в начале', async () => {
    const editorRef = ref<InstanceType<typeof RichCommentEditor> | null>(null);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(RichCommentEditor, { ref: editorRef, users: [] }),
    }));
    app.mount(host);
    await flush();

    editorRef.value!.appendText('Ссылка на статью: https://kb.local/1');
    await flush();

    const { html, text } = editorRef.value!.read();
    expect(html).toBe('<p>Ссылка на статью: https://kb.local/1</p>');
    expect(text).toBe('Ссылка на статью: https://kb.local/1');
  });
});

describe('CommentComposer.insertText (#668): вставка из Базы знаний с сохранением черновика', () => {
  it('сохраняет разметку и упоминания в localStorage и после повторного открытия обращения', async () => {
    const key = draftKeyOf(777);
    saveDraft(localStorage, key, RICH_DRAFT_HTML, 'Проверь срочно @ivan');

    const mountComposer = async () => {
      const composerRef = ref<InstanceType<typeof CommentComposer> | null>(null);
      const el = document.createElement('div');
      host = el;
      document.body.append(el);
      const instance = createApp(defineComponent({
        setup: () => () => h(CommentComposer, {
          ref: composerRef,
          users: [{ id: 7, login: 'ivan', name: 'Иван Петров' }],
          recordId: 777,
          draftKey: key,
          defaultInternal: true,
          onSend: mocks.send,
        }),
      }));
      app = instance;
      instance.mount(el);
      await flush();
      await flush();
      await flush();
      return { composerRef, el, instance };
    };

    const first = await mountComposer();
    first.composerRef.value!.insertText('Статья из БЗ\nГотовое решение проблемы');
    await flush();

    const saved = loadDraft(localStorage, key);
    expect(saved).not.toBeNull();
    expect(saved).toContain('<strong>срочно</strong>');
    expect(saved).toContain('<ul>');
    expect(saved).toContain('data-mention="user"');
    expect(saved).toContain('data-id="7"');
    expect(saved).toContain('Статья из БЗ');
    expect(saved).toContain('Готовое решение проблемы');

    // Симулируем закрытие и повторное открытие обращения.
    first.instance.unmount();
    first.el.remove();
    app = undefined;
    host = undefined;

    const second = await mountComposer();
    const sendBtn = [...second.el.querySelectorAll('button')].find((b) => b.textContent?.includes('Сохранить заметку'))!;
    expect(sendBtn.disabled).toBe(false);
    sendBtn.click();
    await flush();

    expect(mocks.send).toHaveBeenCalledTimes(1);
    const payload = mocks.send.mock.calls[0]![0] as { text: string; html: string; isHidden: boolean };
    expect(payload.isHidden).toBe(true);
    expect(payload.html).toContain('<strong>срочно</strong>');
    expect(payload.html).toContain('<ul>');
    expect(payload.html).toContain('data-mention="user"');
    expect(payload.html).toContain('data-id="7"');
    expect(payload.html).toContain('Статья из БЗ');
    expect(payload.html).toContain('Готовое решение проблемы');
    expect(payload.text).toContain('Пункт второй');
    expect(payload.text).toContain('Готовое решение проблемы');
  });

  it('не теряет вставку, вызванную до завершения асинхронной загрузки редактора', async () => {
    const key = draftKeyOf(778);
    saveDraft(localStorage, key, RICH_DRAFT_HTML, 'Проверь срочно @ivan');

    const composerRef = ref<InstanceType<typeof CommentComposer> | null>(null);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(CommentComposer, {
        ref: composerRef,
        users: [{ id: 7, login: 'ivan', name: 'Иван Петров' }],
        recordId: 778,
        draftKey: key,
        onSend: mocks.send,
      }),
    }));
    app.mount(host);
    // Вызываем сразу после mount — до разрешения defineAsyncComponent.
    composerRef.value!.insertText('Статья: https://kb.local/42');
    await flush();
    await flush();
    await flush();

    const saved = loadDraft(localStorage, key);
    expect(saved).toContain('<strong>срочно</strong>');
    expect(saved).toContain('data-mention="user"');
    expect(saved).toContain('Статья: https://kb.local/42');
  });
});

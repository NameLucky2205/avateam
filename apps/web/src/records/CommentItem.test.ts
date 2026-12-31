// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import type { RecordAction } from './record-detail';

const editorState = vi.hoisted(() => ({
  text: '',
  html: '',
  setDraft(text: string, html?: string) {
    this.text = text;
    this.html = html ?? `<p>${text}</p>`;
  },
}));

vi.mock('./RichCommentEditor.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    __esModule: true,
    default: defineComponent({
      props: { initialHtml: { type: String, default: '' } },
      emits: ['input', 'submit'],
      setup(props, { emit, expose }) {
        editorState.html = props.initialHtml;
        editorState.text = props.initialHtml.replace(/<[^>]*>/g, '').trim();
        expose({
          read: () => ({ text: editorState.text, html: editorState.html }),
          focus: vi.fn(),
        });
        return () => h('textarea', {
          'data-test': 'mock-edit-editor',
          value: editorState.text,
          onInput: (e: Event) => {
            const val = (e.target as HTMLTextAreaElement).value;
            editorState.setDraft(val);
            emit('input');
          },
          onKeydown: (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') emit('submit');
          },
        });
      },
    }),
  };
});

import CommentItem from './CommentItem.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

function makeAction(over: Partial<RecordAction> = {}): RecordAction {
  return {
    id: 501,
    type: 'comment',
    direction: null,
    channel: null,
    text: 'Исходный текст комментария',
    payload: { html: '<p>Исходный текст комментария</p>' },
    authorId: 5,
    createdAt: '2026-12-30T10:00:00.000Z',
    editedAt: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

function buttonByText(label: string): HTMLButtonElement | undefined {
  return [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
}

describe('CommentItem (#748): сохранение черновика правки при ошибке сохранения', () => {
  it('оставляет редактор открытым с изменённым текстом при ошибке и закрывает только после успешного обновления', async () => {
    const action = ref<RecordAction>(makeAction());
    const onEdit = vi.fn();

    host = document.createElement('div');
    document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(CommentItem, {
        action: action.value,
        authorName: 'Иван Петров',
        viewer: { id: 5, role: 'member' },
        myUserId: 5,
        onEdit,
      }),
    }));
    app.mount(host);
    await flush();

    // Открываем режим правки.
    buttonByText('Править')!.click();
    await flush();
    await flush();

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-test="mock-edit-editor"]');
    expect(textarea).not.toBeNull();
    expect(textarea!.value).toBe('Исходный текст комментария');

    // Меняем текст на длинную правку.
    textarea!.value = 'Новая длинная правка, которую нельзя терять при 500';
    textarea!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    // Нажимаем «Сохранить» — сервер отвечает ошибкой, поэтому родитель НЕ обновляет action.
    buttonByText('Сохранить')!.click();
    await flush();

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenLastCalledWith({
      actionId: 501,
      text: 'Новая длинная правка, которую нельзя терять при 500',
      html: '<p>Новая длинная правка, которую нельзя терять при 500</p>',
    });

    // Редактор остался открыт, текст в нём сохранён!
    const stillOpen = host.querySelector<HTMLTextAreaElement>('[data-test="mock-edit-editor"]');
    expect(stillOpen).not.toBeNull();
    expect(stillOpen!.value).toBe('Новая длинная правка, которую нельзя терять при 500');

    // Повторное нажатие «Сохранить» отправляет ту же правку.
    buttonByText('Сохранить')!.click();
    await flush();
    expect(onEdit).toHaveBeenCalledTimes(2);

    // Родитель получил ответ сервера и обновил action (новый editedAt и текст) → редактор закрывается.
    action.value = {
      ...action.value,
      text: 'Новая длинная правка, которую нельзя терять при 500',
      payload: { html: '<p>Новая длинная правка, которую нельзя терять при 500</p>' },
      editedAt: '2026-12-30T10:05:00.000Z',
    };
    await flush();

    expect(host.querySelector('[data-test="mock-edit-editor"]')).toBeNull();
    expect(host.textContent).toContain('Новая длинная правка, которую нельзя терять при 500');
  });

  it('не закрывает редактор, если во время правки у комментария обновились только реакции', async () => {
    const action = ref<RecordAction>(makeAction());

    host = document.createElement('div');
    document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(CommentItem, {
        action: action.value,
        authorName: 'Иван Петров',
        viewer: { id: 5, role: 'member' },
        myUserId: 5,
      }),
    }));
    app.mount(host);
    await flush();

    buttonByText('Править')!.click();
    await flush();
    await flush();

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-test="mock-edit-editor"]')!;
    textarea.value = 'Черновик в процессе';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    // Коллега поставил реакцию: новый объект action, но id/editedAt/text/html/isDeleted не изменились.
    action.value = {
      ...action.value,
      payload: { html: '<p>Исходный текст комментария</p>', reactions: { '👍': [9] } },
    };
    await flush();

    expect(host.querySelector<HTMLTextAreaElement>('[data-test="mock-edit-editor"]')?.value).toBe('Черновик в процессе');

    // Явная «Отмена» закрывает редактор.
    buttonByText('Отмена')!.click();
    await flush();
    expect(host.querySelector('[data-test="mock-edit-editor"]')).toBeNull();
  });

  it('закрывает редактор при смене action.id или при удалении комментария', async () => {
    const action = ref<RecordAction>(makeAction());

    host = document.createElement('div');
    document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(CommentItem, {
        action: action.value,
        authorName: 'Иван Петров',
        viewer: { id: 5, role: 'member' },
        myUserId: 5,
      }),
    }));
    app.mount(host);
    await flush();

    buttonByText('Править')!.click();
    await flush();
    await flush();
    expect(host.querySelector('[data-test="mock-edit-editor"]')).not.toBeNull();

    action.value = makeAction({ id: 502, text: 'Другой комментарий' });
    await flush();
    expect(host.querySelector('[data-test="mock-edit-editor"]')).toBeNull();
  });

  it('при saving=true отключает кнопку «Сохранить» и блокирует повторную отправку по Ctrl+Enter', async () => {
    const action = ref<RecordAction>(makeAction());
    const saving = ref(false);
    const onEdit = vi.fn();

    host = document.createElement('div');
    document.body.append(host);
    app = createApp(defineComponent({
      setup: () => () => h(CommentItem, {
        action: action.value,
        authorName: 'Иван Петров',
        viewer: { id: 5, role: 'member' },
        myUserId: 5,
        saving: saving.value,
        onEdit,
      }),
    }));
    app.mount(host);
    await flush();

    buttonByText('Править')!.click();
    await flush();
    await flush();

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-test="mock-edit-editor"]')!;
    textarea.value = 'Обновлённый текст';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    // Во время активного сохранения кнопка отключена, клик и Ctrl+Enter не шлют edit.
    saving.value = true;
    await flush();
    const saveBtn = buttonByText('Сохранить')!;
    expect(saveBtn.disabled).toBe(true);
    saveBtn.click();
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await flush();
    expect(onEdit).not.toHaveBeenCalled();

    // После снятия saving повторная отправка снова доступна.
    saving.value = false;
    await flush();
    expect(saveBtn.disabled).toBe(false);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await flush();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});

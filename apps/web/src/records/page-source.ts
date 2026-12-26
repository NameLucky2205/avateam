// Источник документа для RecordPageEditor: откуда читать, куда сохранять,
// куда класть картинки. Редактор один на всех — страница записи и статья
// вики отличаются только этим, и ни одна из них не должна знать про другую.
import { api } from '../api';
import { reqKeepalive } from '../http';
import { t } from '@/i18n';

export interface PageDoc {
  content: string;
  updatedAt: string | null;
}

export interface PageSource {
  /** Смена ключа — редактор перечитывает документ. */
  key: string;
  /** Подсказка в пустом документе. */
  placeholder?: string;
  load(): Promise<PageDoc>;
  save(html: string): Promise<{ updatedAt: string | null }>;
  /**
   * Сохранить при уходе со страницы. Синхронный ответ: `true` — запрос принят
   * браузером и доедет, `false` — не влез в keepalive, и уходить с текстом
   * нельзя молча.
   */
  saveOnLeave(html: string): boolean;
  uploadImage(file: File): Promise<{ key: string; filename: string }>;
  /**
   * Не-картинка из буфера или перетаскиванием: договор в PDF, таблица, архив.
   *
   * Раньше в текст можно было вставить только картинку, а документ приходилось
   * отдельно грузить во «Вложения» и оттуда на него ссылаться. Источник без
   * этого метода файлы не принимает, и редактор честно об этом скажет.
   */
  uploadFile?(file: File): Promise<{ url: string; filename: string }>;
}

/** Развёрнутое описание записи (задачи, договора, проекта). */
export function recordPageSource(recordId: number): PageSource {
  return {
    key: `record:${recordId}`,
    load: async () => {
      const page = await api.recordPage(recordId);
      return { content: page.content, updatedAt: page.updatedAt };
    },
    save: async (html) => {
      const page = await api.saveRecordPage(recordId, html);
      return { updatedAt: page.updatedAt };
    },
    saveOnLeave: (html) => reqKeepalive(`/api/records/${recordId}/page`, 'PUT', { content: html }),
    uploadImage: (file) => api.uploadRecordImage(recordId, file),
    uploadFile: async (file) => {
      const att = await api.uploadRecordAttachment(recordId, file);
      return { url: `/api/attachments/${att.id}/download`, filename: att.filename || file.name };
    },
  };
}

/** Статья вики: тело — текстовые блоки страницы; живые блоки досок редактор не трогает. */
export function wikiPageSource(pageId: number, space: 'wiki' | 'helpdesk' = 'wiki', reloadSeq = 0): PageSource {
  return {
    key: reloadSeq > 0 ? `wiki:${pageId}:${reloadSeq}` : `wiki:${pageId}`,
    placeholder: t('Текст статьи… «/» — блоки, «@» — упоминание'),
    load: async () => {
      const page = await api.boards.wikiPage(pageId, space);
      const content = page.blocks
        .filter((b): b is { type: 'text'; html: string } => b.type === 'text')
        .map((b) => b.html)
        .join('');
      return { content, updatedAt: page.updatedAt };
    },
    save: (html) => api.boards.patchWikiPage(pageId, { html }),
    saveOnLeave: (html) => reqKeepalive(`/api/dev/wiki/${pageId}`, 'PATCH', { html }),
    uploadImage: (file) => api.boards.uploadWikiImage(pageId, file),
    // Документ в статье — такая же ссылка, как в описании записи: жаловались,
    // что в вики нельзя вставить файл вовсе (жучок №62).
    uploadFile: async (file) => {
      const att = await api.boards.uploadWikiFile(pageId, file);
      return { url: att.url, filename: att.filename || file.name };
    },
  };
}

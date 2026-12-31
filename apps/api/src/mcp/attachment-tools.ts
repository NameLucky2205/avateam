// MCP-инструменты вложений записи: приложить файл и получить список вложений (Milestone #25, #320).
//
// Повторно использует штатное файловое хранилище (../files/storage.ts) и
// record_attachments (../files/record-attachments.ts), поэтому приложенные
// агентом файлы сразу видны во вкладке «Файлы» карточки и пишутся в ленту.
//
// Серверная валидация до записи на диск и в БД:
//  - максимальный декодированный размер 5 МБ (и проверка длины base64 до декодирования);
//  - очистка имени файла (cleanFilename) и запрет пустых/точечных имён;
//  - белый список безопасных расширений и MIME-типов (исполняемые файлы, скрипты,
//    HTML и SVG отклоняются с понятным сообщением на русском).

import path from 'node:path';
import { pool } from '../db.js';
import { can } from '../permissions.js';
import { getRecord, isRecordAuditor, type Viewer } from '../records.js';
import { attachmentReadSql } from '../files/attachment-visibility.js';
import { sniffImageMime } from '../files/image-type.js';
import { addUploadedAttachment, cleanFilename } from '../files/record-attachments.js';
import { putFile } from '../files/storage.js';
import {
  asObject,
  FORBIDDEN,
  InvalidToolArgs,
  NOT_FOUND,
  requireId,
  requireString,
  type McpTool,
} from './args.js';
import { t } from '@avateam/shared';

/** Предел декодированного размера вложения через MCP: 5 МБ. */
export const MCP_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
/** Запас по длине base64 до декодирования (чтобы не аллоцировать огромный буфер). */
const MAX_BASE64_CHARS = Math.ceil(MCP_ATTACHMENT_MAX_BYTES / 3) * 4 + 4;

/** Белый список безопасных расширений вложений. */
export const ALLOWED_ATTACHMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  // Изображения (без .svg — активный XML/XSS)
  '.png', '.jpg', '.jpeg', '.gif', '.webp',
  // Текст, логи, данные
  '.txt', '.md', '.log', '.json', '.csv', '.yaml', '.yml',
  // Документы и таблицы
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.rtf',
  // Архивы
  '.zip',
]);

/** Белый список безопасных MIME-типов вложений (без text/html, image/svg+xml, скриптов, бинарников). */
export const ALLOWED_ATTACHMENT_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/x-log',
  'text/rtf',
  'text/yaml',
  'application/json',
  'application/pdf',
  'application/zip',
  'application/x-zip-compressed',
  'application/rtf',
  'application/x-yaml',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
]);

export interface ValidatedAttachment {
  filename: string;
  mimeType: string;
  buffer: Buffer;
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Нормализовать MIME-тип (убрать параметры вроде `; charset=utf-8`, привести к нижнему регистру). */
export function normalizeMimeType(raw: string): string {
  return raw.split(';')[0]!.trim().toLowerCase();
}

/**
 * Проверить имя, MIME-тип и base64-содержимое файла.
 * Бросает InvalidToolArgs с понятным русским сообщением при любом нарушении.
 */
export function validateAttachmentInput(input: {
  filename: string;
  mimeType: string;
  contentBase64: string;
}): ValidatedAttachment {
  let filename: string;
  try {
    filename = cleanFilename(input.filename);
  } catch {
    throw new InvalidToolArgs('Некорректное имя файла: укажите непустое имя без путей и управляющих символов');
  }
  if (filename === '.' || filename === '..' || /^\.+$/.test(filename)) {
    throw new InvalidToolArgs('Недопустимое имя файла');
  }

  const ext = path.extname(filename).toLowerCase();
  if (!ext || !ALLOWED_ATTACHMENT_EXTENSIONS.has(ext)) {
    throw new InvalidToolArgs(
      `Недопустимый тип файла «${ext || '(без расширения)'}»: разрешены изображения (png, jpg, gif, webp), `
      + 'текст и логи (txt, md, log, json, csv), документы (pdf, doc/docx, xls/xlsx, ppt/pptx) и архивы (zip)'
    );
  }

  const mimeType = normalizeMimeType(input.mimeType);
  if (!ALLOWED_ATTACHMENT_MIMES.has(mimeType)) {
    throw new InvalidToolArgs(
      `Недопустимый MIME-тип «${mimeType || '(пусто)'}»: разрешены только безопасные форматы `
      + '(изображения png/jpeg/gif/webp, текст/логи/json/csv, PDF, офисные документы, ZIP)'
    );
  }

  const cleanedBase64 = input.contentBase64.replace(/\s+/g, '');
  if (!cleanedBase64) {
    throw new InvalidToolArgs('Файл пустой: передайте непустое содержимое в base64');
  }
  if (cleanedBase64.length > MAX_BASE64_CHARS) {
    throw new InvalidToolArgs('Файл слишком большой: максимальный размер вложения через MCP — 5 МБ');
  }
  if (cleanedBase64.length % 4 !== 0 || !BASE64_RE.test(cleanedBase64)) {
    throw new InvalidToolArgs('Некорректное содержимое в поле "contentBase64": ожидается валидная строка base64');
  }

  const buffer = Buffer.from(cleanedBase64, 'base64');
  if (buffer.length === 0) {
    throw new InvalidToolArgs('Файл пустой: передайте непустое содержимое в base64');
  }
  if (buffer.length > MCP_ATTACHMENT_MAX_BYTES) {
    const sizeMb = (buffer.length / (1024 * 1024)).toFixed(2);
    throw new InvalidToolArgs(t('Файл слишком большой ({v0} МБ): максимальный размер вложения через MCP — 5 МБ', { v0: sizeMb }));
  }

  if (mimeType.startsWith('image/')) {
    const sniffed = sniffImageMime(buffer);
    if (!sniffed || sniffed !== mimeType) {
      throw new InvalidToolArgs(
        t('Содержимое файла не соответствует заявленному типу изображения «{v0}»', { v0: mimeType }),
      );
    }
  }

  return { filename, mimeType, buffer };
}

/** Проверить права чтения и редактирования записи перед загрузкой вложения. */
async function assertCanAttachToRecord(recordId: number, viewer: Viewer): Promise<void> {
  const record = await getRecord(recordId, viewer);
  if (!record) throw NOT_FOUND('Запись');
  if (record.rights && !record.rights.edit) {
    throw FORBIDDEN('Прикрепление файлов к этой записи запрещено');
  }
  if (!(await can(record.objectTypeKey, viewer.role, 'edit'))) {
    throw FORBIDDEN('Недостаточно прав: редактирование записей этого типа запрещено');
  }
  if (await isRecordAuditor(recordId, viewer.userId)) {
    throw FORBIDDEN('Роль «наблюдатель» на этой записи — доступно только чтение');
  }
}

export const attachmentTools: McpTool[] = [
  {
    name: 'attach_file',
    description:
      'Приложить файл к записи (появится во вкладке «Файлы» и в ленте карточки). '
      + 'Максимум 5 МБ (в base64). Разрешены изображения (png/jpg/gif/webp), текст и логи (txt/md/log/json/csv), '
      + 'документы (pdf/docx/xlsx) и zip; исполняемые файлы, скрипты, HTML и SVG отклоняются. '
      + 'Требует право на редактирование записи.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
        filename: { type: 'string', minLength: 1, maxLength: 200, description: 'Имя файла с расширением, например error.log или screen.png' },
        mimeType: { type: 'string', minLength: 1, maxLength: 150, description: 'MIME-тип файла, например text/plain или image/png' },
        contentBase64: { type: 'string', minLength: 1, description: 'Содержимое файла в кодировке base64 (до 5 МБ после декодирования)' },
      },
      required: ['recordId', 'filename', 'mimeType', 'contentBase64'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const filenameRaw = requireString(obj, 'filename');
      const mimeTypeRaw = requireString(obj, 'mimeType');
      const contentBase64 = requireString(obj, 'contentBase64');

      const validated = validateAttachmentInput({
        filename: filenameRaw,
        mimeType: mimeTypeRaw,
        contentBase64,
      });

      await assertCanAttachToRecord(recordId, viewer);

      const stored = await putFile(validated.buffer);
      const row = await addUploadedAttachment({
        recordId,
        actorId: viewer.userId,
        filename: validated.filename,
        mimeType: validated.mimeType,
        sizeBytes: validated.buffer.length,
        storageKey: stored.storageKey,
        sha256: stored.sha256,
      });
      return { ok: true, recordId, attachment: { ...row, sha256: stored.sha256 } };
    },
  },
  {
    name: 'list_attachments',
    description:
      'Список вложений записи (имя файла, MIME-тип, размер, автор, дата загрузки) с учётом прав видимости записи и вложений.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
      },
      required: ['recordId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const record = await getRecord(recordId, viewer);
      if (!record) throw NOT_FOUND('Запись');

      const params: unknown[] = [recordId];
      const visibility = attachmentReadSql(viewer, params);
      const rows = (await pool.query(
        `SELECT a.id, a.filename, a.mime_type AS "mimeType", a.size_bytes AS "sizeBytes",
                a.created_at AS "createdAt", (a.storage_key IS NOT NULL) AS "hasContent",
                a.source, a.sha256, a.uploaded_by AS "uploadedBy",
                NULLIF(btrim(COALESCE(u.name, '') || ' ' || COALESCE(u.surname, '')), '') AS "uploadedByName"
           FROM record_attachments a
           LEFT JOIN users u ON u.id = a.uploaded_by
          WHERE a.record_id = $1 ${visibility}
          ORDER BY a.id`,
        params
      )).rows;

      return { recordId, attachments: rows, count: rows.length };
    },
  },
];

// Чтение загружаемого файла шаблона из тела запроса.
//
// Было: предел чтения тела равнялся пределу шаблона (10 МБ), и файл крупнее
// получал от парсера «Тело запроса слишком велико» — непонятно, что делать
// (аудит 16.10.2026). Стало: маршруты читают с двойным запасом — файл чуть
// больше предела доходит до inspectDocx и получает «Предел — 10 МБ»; совсем
// большой упирается в предел чтения, но с тем же человеческим текстом.

import express, { type RequestHandler } from 'express';
import { z } from 'zod';
import { DOCX_SIZE_LIMITS } from './docx/inspect.js';

export const TEMPLATE_TOO_BIG = `Файл шаблона больше ${DOCX_SIZE_LIMITS.template / 1024 / 1024} МБ. `
  + 'Уменьшите или удалите крупные картинки в документе, сохраните его заново и загрузите.';

/** Query приходит строками: 'false' нельзя преобразовывать через Boolean('false'). */
export const templateUploadQuery = z.object({
  name: z.string().trim().min(1).max(200), type: z.string().trim().max(50).optional(),
  kind: z.string().trim().max(100).optional(), filename: z.string().trim().max(200).optional(),
  isActive: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
});

/** Тело запроса как Buffer; превышение предела — 413 с переданным текстом. */
export function rawUpload(limitBytes: number, tooBig: string): RequestHandler {
  const read = express.raw({ type: '*/*', limit: limitBytes });
  return (req, res, next) => {
    read(req, res, (err?: unknown) => {
      if ((err as { type?: string } | undefined)?.type === 'entity.too.large') {
        next(Object.assign(new Error(tooBig), { status: 413 }));
        return;
      }
      next(err);
    });
  };
}

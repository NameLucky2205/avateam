// Отдача файла хранилища в HTTP-ответ — одна на все маршруты.
//
// Было: функция жила в server.ts, а маршруты в отдельных модулях (шаблоны
// договоров, багрепорты) писали голый `fileStream(key).pipe(res)`. У потока
// чтения без обработчика ошибок ENOENT — строка в базе есть, файла на диске нет
// (потеря диска, неполный перенос, уборка) — становится uncaughtException и
// роняет весь процесс API: одна битая версия шаблона клала сервер всем.
// Прежний вариант в server.ts процесс берёг, но обещанного 410 не отдавал:
// pipeline при ошибке источника уничтожает и ответ, и человек получал оборванное
// соединение (поймал тест 16.10.2026).
// Стало: общий модуль. Ответ подключаем к потоку только после того, как файл
// открылся: не открылся — 410 с понятной ошибкой; сломался посреди отдачи —
// обрываем соединение (заголовки уже ушли, другого способа сказать нет).

import { pipeline } from 'node:stream';
import type { Response } from 'express';
import { logger } from '../logger.js';
import { fileStream } from './storage.js';

/** Файл недоступен: строка в базе есть, содержимого на диске нет. */
export const STORED_FILE_GONE = 'Содержимое файла недоступно';

function gone(res: Response): void {
  if (res.headersSent || res.destroyed) { res.destroy(); return; }
  // Заголовок «скачать как …» уже выставлен вызывающим — ответ об ошибке
  // не должен сохраниться у человека файлом с именем договора.
  res.removeHeader('Content-Disposition');
  res.status(410).json({ error: STORED_FILE_GONE });
}

/** Отдать файл хранилища в ответ. Заголовки (тип, имя) выставляет вызывающий. */
export function sendStoredFile(res: Response, storageKey: string): void {
  const stream = fileStream(storageKey);
  const failedToOpen = (err: Error): void => {
    logger.error({ err, storageKey }, 'файл хранилища не открылся');
    gone(res);
  };
  stream.once('error', failedToOpen);
  stream.once('open', () => {
    stream.off('error', failedToOpen);
    pipeline(stream, res, (err) => {
      if (!err) return;
      // Клиент оборвал соединение — не ошибка сервера.
      if ((err as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE') return;
      logger.error({ err, storageKey }, 'отдача файла из хранилища не удалась');
      gone(res);
    });
  });
}

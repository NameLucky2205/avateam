// Проверка числовых параметров маршрута (:id, :recordId, :boardId, …).
//
// Единое правило: номер записи — положительное целое. Слово на месте номера —
// это не «некорректный id», а промах мимо маршрута: GET /api/records/search
// отвечал «Некорректный id», хотя search живёт на POST, и человек искал ошибку
// в своём запросе, которой там не было.
//
// ВАЖНО, как именно промах обрабатывается. Отвечать 404 прямо здесь нельзя:
// проверка параметра срабатывает ДО того, как Express дошёл до нужного
// маршрута, и обрывает поиск. Так сломались все собирательные пути под
// /api/records — search, counts, funnel, batch, export, import: их перехватывал
// app.use('/api/records/:id'), параметр «search» не проходил проверку, и
// запрос получал 404, не добравшись до своего обработчика (на боевом это
// красная плашка «Маршрут не найден: POST /api/records/search» в списке задач).
//
// Поэтому здесь next('route'): текущий маршрут пропускается, поиск продолжается.
// Настоящий промах поймает общий обработчик 404 в конце цепочки — и ответ для
// человека не изменится.

import type { Express, NextFunction, Request, Response, Router } from 'express';
import { t } from '@avateam/shared';

/**
 * Номер записи: положительное целое без ведущего нуля.
 * Длина ограничена — «58488.5» и число на сто знаков это мусор, а не запись.
 */
const ID_RE = /^[1-9][0-9]{0,14}$/;

/** Слово вместо номера — это другой маршрут, а не ошибочный номер. */
const WORD_RE = /^[a-z][a-z0-9_-]*$/i;

/** Параметры маршрутов, которые обязаны быть номером записи. */
export const ID_PARAM_NAMES: readonly string[] = [
  'id', 'recordId', 'columnId', 'boardId', 'actionId', 'userId', 'pageId',
  'messageId', 'attachmentId', 'agentId', 'labelId', 'threadId', 'documentId',
];

/** Навесить проверку на все числовые параметры приложения или дочернего роутера. */
export function registerIdParams(app: Express | Router): void {
  for (const name of ID_PARAM_NAMES) {
    app.param(name, (req: Request, res: Response, next: NextFunction, value: string) => {
      const raw = String(value);
      if (ID_RE.test(raw)) { next(); return; }
      // Слово — значит мы не на том маршруте: уступаем дорогу следующему.
      if (WORD_RE.test(raw)) { next('route'); return; }
      res.status(400).json({
        error: t('Некорректный {v0}: «{v1}» — нужен положительный целый номер', { v0: name, v1: raw.slice(0, 40) }),
      });
    });
  }
}

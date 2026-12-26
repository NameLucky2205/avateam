/**
 * Сохранение недописанного при уходе со страницы.
 *
 * Редактор сохраняет с задержкой, и `onBeforeUnmount` тут не помогает: при F5
 * или закрытии вкладки Vue ничего не размонтирует — страницу просто убивают
 * вместе с недоработавшим таймером. Человек написал описание, вставил снимки
 * (они уходят на сервер сразу, отдельными запросами) и обновил страницу:
 * картинки оставались во «Файлах», а текст исчезал. Жучок №61.
 *
 * Отсюда три события вместо одного:
 * - `beforeunload` — последний шанс отправить; keepalive-запрос браузер
 *   доставит уже после смерти вкладки, а если он не годится (текст крупнее
 *   64 КБ), спрашиваем человека, уходить ли;
 * - `visibilitychange` на hidden — вкладку свернули или переключили: страница
 *   ещё жива, сохраняем обычным запросом;
 * - на телефоне `beforeunload` может не прийти вовсе, и hidden остаётся
 *   единственным сигналом.
 */

export interface SaveOnLeaveHooks {
  /** Есть ли что сохранять прямо сейчас. */
  isDirty: () => boolean;
  /** Обычное сохранение — когда страница ещё жива. */
  saveNow: () => void;
  /**
   * Сохранение вдогонку уходящей странице. `true` — запрос принят браузером,
   * `false` — не влез, и молча терять текст нельзя.
   */
  saveOnLeave: () => boolean;
}

/** Подписаться на уход со страницы. Возвращает отписку — звать в onBeforeUnmount. */
export function watchPageLeave(hooks: SaveOnLeaveHooks): () => void {
  const onBeforeUnload = (e: BeforeUnloadEvent): void => {
    if (!hooks.isDirty()) return;
    if (hooks.saveOnLeave()) return;
    e.preventDefault();
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden' && hooks.isDirty()) hooks.saveNow();
  };

  window.addEventListener('beforeunload', onBeforeUnload);
  document.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    window.removeEventListener('beforeunload', onBeforeUnload);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

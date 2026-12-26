import { t } from '@/i18n';
/**
 * Загрузка экрана, у которого есть главная часть и необязательные.
 *
 * Раньше необязательные запросы гасились `.catch(() => [])`: обрыв связи
 * выглядел как «подзадач нет», «команд нет», «шаблонов нет» — и человек
 * действовал по неправде (создавал запись без команды, думал, что файлов не
 * было). Правило проекта — молча не терять (docs/agent/consistency.md).
 *
 * Здесь упавшая часть по-прежнему не роняет весь экран — показываем то, что
 * пришло, — но её имя копится, и экран одним сообщением говорит, чего на нём
 * нет. Технические подробности уходят в консоль: их подбирает жучок
 * (bugs/console-buffer.ts).
 */
export interface PartialLoad {
  /** Промис части экрана: при ошибке — запасное значение, а имя части — в список. */
  part<T>(promise: Promise<T>, fallback: T, what: string): Promise<T>;
  /** Что не загрузилось — по порядку отказа, без повторов. */
  readonly failed: readonly string[];
  /** Текст для тоста или `null`, если всё пришло. */
  message(): string | null;
}

export function partialLoad(): PartialLoad {
  let failed: readonly string[] = Object.freeze([]);
  return {
    part<T>(promise: Promise<T>, fallback: T, what: string): Promise<T> {
      return promise.catch((error: unknown) => {
        if (!failed.includes(what)) failed = Object.freeze([...failed, what]);
        console.warn(`[загрузка] не пришло «${what}»:`, error);
        return fallback;
      });
    },
    get failed(): readonly string[] {
      return failed;
    },
    message(): string | null {
      if (!failed.length) return null;
      return t('Не загрузилось: {v0}. Остальное на экране — обновите страницу, чтобы повторить.', { v0: failed.join(', ') });
    },
  };
}

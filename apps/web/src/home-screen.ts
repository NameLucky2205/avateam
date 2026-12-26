/**
 * Куда ведёт логотип в шапке — «домой».
 *
 * Дом — раздел, закреплённый стартовым («Этот раздел будет открываться при
 * входе»), а без закрепа — «Задачи», как при первом входе. Логотип был просто
 * картинкой: вернуться на привычный экран можно было только через вкладки.
 */
export type HomeTarget =
  | { kind: 'type'; key: string }
  | { kind: 'special'; key: string };

const DEFAULT_HOME: HomeTarget = { kind: 'type', key: 'task' };
const TYPE_KEY = /^type:([a-z0-9_-]+)$/i;

/** Разобрать закреп (`avateam.home`: «mail», «type:task»). Мусор — «Задачи». */
export function resolveHomeScreen(raw: string | null, specials: readonly string[]): HomeTarget {
  if (!raw) return DEFAULT_HOME;
  const type = TYPE_KEY.exec(raw)?.[1];
  if (type) return { kind: 'type', key: type };
  return specials.includes(raw) ? { kind: 'special', key: raw } : DEFAULT_HOME;
}

import { onUnmounted, readonly, ref, type Ref } from 'vue';

/**
 * Реактивный matchMedia: возвращает Ref<boolean>, отражающий совпадение
 * media-запроса. SSR-безопасно (если matchMedia недоступен — false).
 * Слушатель снимается при размонтировании компонента-владельца.
 *
 * Пример: const isWide = useMediaQuery('(min-width: 1024px)');
 */
export function useMediaQuery(query: string): Readonly<Ref<boolean>> {
  const matches = ref(false);

  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return readonly(matches);
  }

  const mql = window.matchMedia(query);
  matches.value = mql.matches;

  const onChange = (e: MediaQueryListEvent): void => {
    matches.value = e.matches;
  };
  mql.addEventListener('change', onChange);
  onUnmounted(() => mql.removeEventListener('change', onChange));

  return readonly(matches);
}

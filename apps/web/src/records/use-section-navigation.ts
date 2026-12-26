import { onBeforeUnmount, onMounted } from 'vue';
import { readHash } from './view-hash';

/**
 * Ссылка внутри того же раздела не пересоздаёт компонент. Читаем её и при
 * переходах браузера. Собственные writeHash используют History API без этих
 * событий. Если браузер прислал оба события, экран сверяет уже выбранный ID.
 */
export function useSectionNavigation(section: string, apply: () => void): void {
  function sync(): void {
    if (readHash('view') === section) apply();
  }
  onMounted(() => {
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    sync();
  });
  onBeforeUnmount(() => {
    window.removeEventListener('popstate', sync);
    window.removeEventListener('hashchange', sync);
  });
}

// Экран, который грузится отдельным файлом: пока файла нет — «Загружаем…», не пришёл — сообщение с повтором.
// Без этого под вкладками пусто, и это неотличимо от сломанного экрана (GitLab #392).
import { defineAsyncComponent, h, type Component } from 'vue';
import { t } from '@/i18n';

const BOX = 'px-4 py-8 text-center text-sm';

export function asyncScreen<T extends Component>(loader: () => Promise<{ default: T }>, loading: string): T {
  return defineAsyncComponent({
    loader: loader as unknown as () => Promise<T>,
    delay: 0,
    loadingComponent: () => h('p', { role: 'status', class: `${BOX} text-muted-foreground` }, loading),
    errorComponent: () => h('div', { role: 'alert', class: `${BOX} text-destructive` }, [
      h('p', t('Экран не загрузился. Проверьте связь и обновите страницу.')),
      h('button', { type: 'button', class: 'mt-2 underline underline-offset-2 outline-none focus-visible:focus-ring', onClick: () => window.location.reload() }, t('Обновить страницу')),
    ]),
  });
}

import { markRaw, watch, type Ref } from 'vue';
import { useDocumentVisibility } from '@vueuse/core';
import { toast } from '@/components/ui/sonner';
import { req } from '../http';
import { activeHoliday, holidayDialogOpen, holidayState } from './state';

// Sonner измеряет карточку сразу после монтирования. Асинхронный компонент
// в этот момент ещё пуст, и при наведении карточка уезжает из-под курсора.
import HolidayWelcome from './HolidayWelcome.vue';

/** Уведомление живёт в той же очереди, что предложение обновить Team ERP. */
export function useHolidayWelcome(staffId: Ref<number | null>, blocked: Ref<boolean>): void {
  const visibility = useDocumentVisibility();
  watch([staffId, () => activeHoliday.value?.id], ([user, id], _, cleanup) => {
    if (!user || !id) return;
    let shown = false;
    let disposed = false;
    let notification: number | string | undefined;
    const hide = () => {
      if (notification != null) toast.dismiss(notification);
      notification = undefined;
    };
    const channel = typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(`holiday-welcome:${user}:${id}`) : null;
    if (channel) channel.onmessage = () => {
      if (shown) return;
      shown = true;
      hide();
    };
    function acknowledge() {
      if (disposed || shown) return;
      shown = true;
      channel?.postMessage('seen');
      // Не заменяем состояние запоздавшим ответом, пока сотрудник редактирует профиль.
      void req('/api/holidays/me', {
        method: 'PUT', body: JSON.stringify({ themeId: id, dismiss: true }),
      }).catch(() => {
        // Если отметка не дошла, при следующем входе сервер снова предложит настройку.
      });
    }
    const stop = watch([blocked, visibility, holidayDialogOpen, () => holidayState.value?.welcomeSeen, () => activeHoliday.value?.defaults.mode],
      ([busy, visible, editing, seen]) => {
        const theme = activeHoliday.value;
        if (seen !== false || !theme || theme.id !== id || theme.defaults.mode === 'off') {
          hide();
          return;
        }
        if (editing) {
          hide();
          acknowledge();
          return;
        }
        if (busy) {
          hide();
          return;
        }
        if (shown || notification != null || visible !== 'visible') return;
        notification = toast.custom(markRaw(HolidayWelcome), {
          duration: 60_000,
          componentProps: {
            theme,
            onShown: () => { if (notification != null) acknowledge(); },
            onConfigure: () => {
              if (!disposed && notification != null) holidayDialogOpen.value = true;
            },
          },
        });
      }, { immediate: true });
    cleanup(() => {
      disposed = true;
      channel?.close();
      stop();
      hide();
    });
  }, { immediate: true });
}

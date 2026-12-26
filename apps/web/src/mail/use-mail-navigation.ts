import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { toast } from '@/components/ui/sonner';
import { useSectionNavigation } from '../records/use-section-navigation';
import { readHash, readRawHash, writeHash } from '../records/view-hash';
import type { MailStore } from './use-mail';
import { useMailSettings } from './use-mail-settings';
import { t } from '@/i18n';

/** В адрес попадает только полноэкранная переписка. Превью живёт отдельно. */
export function useMailNavigation(mail: MailStore, showThreads: () => void, standalone: () => boolean) {
  const settings = useMailSettings();
  const visible = ref(false);
  let target: { id: string } | null = null;

  function dismiss(): void {
    // Сохраняем загруженное письмо в превью, снимаем только незавершённый выбор.
    if (target && mail.activeThreadId.value === target.id && mail.readerLoading.value
      && !mail.threadMessages.value.length && mail.rightPane.value.kind === 'reader') mail.closeReader();
    target = null;
    visible.value = false;
  }

  const fullOpen = computed({
    get: () => visible.value,
    set(open: boolean) {
      if (open) return;
      dismiss();
      if (readHash('view') === 'mail') writeHash('thread', null);
    },
  });

  function linkedId(): string | null {
    try { return decodeURIComponent(readRawHash('thread') ?? ''); }
    catch { return null; }
  }

  async function openFull(id: string, linked = false): Promise<void> {
    // Один переход браузера может вызвать и popstate, и hashchange.
    if (target?.id === id) return;
    const request = { id };
    target = request;
    const wanted = () => target === request && readHash('view') === 'mail'
      && (!linked || linkedId() === id);
    if (linked) {
      // Первичная загрузка настройки группировки может сбросить читалку.
      await settings.ensureLoaded();
      if (!wanted()) return;
      showThreads();
    }
    await mail.openThread(id, wanted);
    if (!wanted()) return;
    if (mail.activeThreadId.value === id && mail.threadMessages.value.length) {
      visible.value = true;
      if (!linked) writeHash('thread', id);
      return;
    }
    dismiss();
    if (linked) {
      writeHash('thread', null);
      toast.error(t('Письмо по ссылке не найдено: его удалили или оно в чужом ящике'));
    }
  }

  function syncFromUrl(): void {
    const id = linkedId();
    if (id) {
      void openFull(id, true);
      return;
    }
    dismiss();
    if (id === null) {
      writeHash('thread', null);
      toast.error(t('Некорректная ссылка на письмо'));
    }
  }

  // Письмо из CRM или «Людей» уже прочитано. При отключённой панели
  // и на узком экране без отдельного окна пользователь увидел бы лишь список.
  watch(mail.linkedReaderId, id => {
    if (!id) return;
    mail.linkedReaderId.value = null;
    if (readHash('view') !== 'mail' || mail.activeThreadId.value !== id) return;
    showThreads();
    // В карточку контакта можно уйти из другой открытой переписки.
    // Сохраняем полное окно и меняем адрес на выбранное в карточке письмо.
    if (standalone() || visible.value || readHash('thread')) {
      target = { id };
      visible.value = true;
      writeHash('thread', id);
    }
  }, { immediate: true });

  watch(() => mail.rightPane.value, pane => {
    if (pane.kind === 'compose' && target) fullOpen.value = false;
  });

  useSectionNavigation('mail', syncFromUrl);
  onBeforeUnmount(() => {
    mail.cancelMessageLink();
    dismiss();
  });
  return { fullOpen, openFull };
}

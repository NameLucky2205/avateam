<script setup lang="ts">
// Вкладка «Отправка»: задержка отправки, цитирование оригинала при ответе,
// горячая клавиша отправки, запрос уведомления о прочтении.
import MailToggle from './MailToggle.vue';
import MailSegmented from './MailSegmented.vue';
import type { MailSettingsDraft } from './mail-settings-draft';
import type { MailSendShortcut } from '../../api';
import { UNDO_SEND_OPTIONS, SEND_SHORTCUT_OPTIONS } from './mail-settings-options';
import { t } from '@/i18n';

const props = defineProps<{ draft: MailSettingsDraft }>();

function onUndoChange(v: number): void {
  props.draft.undoSendSeconds = v;
}
function onShortcutChange(v: MailSendShortcut): void {
  props.draft.sendShortcut = v;
}
</script>

<template>
  <div class="space-y-5">
    <MailSegmented
      :model-value="draft.undoSendSeconds"
      :options="UNDO_SEND_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))"
      :label="t('Задержка отправки')"
      :aria-label="t('Задержка отправки письма')"
      @update:model-value="onUndoChange"
    />
    <p class="-mt-3 text-xs leading-snug text-muted-foreground"> {{ t('Письмо ждёт в «Исходящих» указанное число секунд — до этого его можно остановить.') }} </p>

    <MailToggle
      v-model="draft.quoteOnReply"
      :label="t('Цитировать оригинал при ответе')"
      :hint="t('Вставлять текст исходного письма в ответы и пересылку.')"
    />

    <MailSegmented
      :model-value="draft.sendShortcut"
      :options="SEND_SHORTCUT_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))"
      :label="t('Горячая клавиша отправки')"
      :aria-label="t('Горячая клавиша отправки письма')"
      @update:model-value="onShortcutChange"
    />

    <MailToggle
      v-model="draft.requestReadReceipt"
      :label="t('Запрашивать уведомление о прочтении')"
      :hint="t('Получателю будет предложено подтвердить прочтение письма.')"
    />
  </div>
</template>

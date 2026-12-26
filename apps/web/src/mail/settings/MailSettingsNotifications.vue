<script setup lang="ts">
// Вкладка «Уведомления».
//
// Было (аудит почты 16.10.2026, M7): переключатель «Уведомлять о новых
// письмах» ничего не делал — настройку ничто не читало, а подпись обещала
// уведомления. Обещать то, чего нет, хуже, чем честно сказать, как есть,
// поэтому переключателя нет, а есть описание того, что работает на деле.
import { Bell } from '@/components/icons';
import type { MailSettingsDraft } from './mail-settings-draft';
import { t } from '@/i18n';

defineProps<{ draft: MailSettingsDraft }>();
</script>

<template>
  <div class="space-y-3 text-sm">
    <p class="flex items-start gap-2 text-foreground">
      <Bell class="mt-0.5 size-4 shrink-0 text-muted-foreground" /> {{ t('О новых письмах сообщает счётчик непрочитанных у раздела «Почта» в шапке — он обновляется раз в минуту, даже когда почта не открыта.') }} </p>
    <p class="text-xs leading-snug text-muted-foreground"> {{ t('Отдельного уведомления на каждое письмо пока нет. Если ящик перестал забирать почту, придёт уведомление в колокольчик.') }} </p>
  </div>
</template>

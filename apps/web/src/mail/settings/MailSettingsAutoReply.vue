<script setup lang="ts">
// Вкладка «Автоответ» (vacation responder): включение, период (от/до),
// тема и текст автоответа, статус-подсказка. Поля периода/темы/текста показываются
// только при включённом автоответе.
import { computed } from 'vue';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { CalendarClock, Info } from '@/components/icons';
import MailToggle from './MailToggle.vue';
import type { MailSettingsDraft } from './mail-settings-draft';
import { t } from '@/i18n';

const props = defineProps<{ draft: MailSettingsDraft }>();

/** '2026-10-20' → «20.10.2026»: дата в подсказке — всегда с годом. */
function dateLabel(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

// Статус-подсказка: отражает текущее состояние автоответа и заданный период.
// Автоответ настоящий (аудит 16.10.2026, M7): его ставит приём почты.
const statusText = computed<string>(() => {
  if (!props.draft.autoReplyEnabled) return t('Автоответ выключен.');
  if (!props.draft.autoReplyText.trim()) return t('Автоответ включён, но без текста отвечать нечем — напишите текст.');
  const from = dateLabel(props.draft.autoReplyFrom);
  const to = dateLabel(props.draft.autoReplyTo);
  if (from && to) return t('Автоответ работает с {v0} по {v1} включительно.', { v0: from, v1: to });
  if (from) return t('Автоответ работает начиная с {v0}.', { v0: from });
  if (to) return t('Автоответ работает по {v0} включительно.', { v0: to });
  return t('Автоответ работает без ограничения по датам.');
});
</script>

<template>
  <div class="space-y-4">
    <MailToggle
      v-model="draft.autoReplyEnabled"
      :label="t('Включить автоответ')"
      :hint="t('Автоматически отвечать на входящие письма (например, в отпуске).')"
    />

    <div v-if="draft.autoReplyEnabled" class="space-y-4 rounded-lg border border-border bg-muted/30 p-3">
      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1.5">
          <Label for="ar-from" class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <CalendarClock class="size-3.5" /> {{ t('С даты') }} </Label>
          <Input id="ar-from" v-model="draft.autoReplyFrom" type="date" class="h-9" />
        </div>
        <div class="space-y-1.5">
          <Label for="ar-to" class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <CalendarClock class="size-3.5" /> {{ t('По дату') }} </Label>
          <Input id="ar-to" v-model="draft.autoReplyTo" type="date" class="h-9" />
        </div>
      </div>

      <div class="space-y-1.5">
        <Label for="ar-subject" class="text-xs font-medium text-muted-foreground">{{ t('Тема автоответа') }}</Label>
        <Input id="ar-subject" v-model="draft.autoReplySubject" :placeholder="t('Меня нет на месте')" class="h-9" />
      </div>

      <div class="space-y-1.5">
        <Label for="ar-text" class="text-xs font-medium text-muted-foreground">{{ t('Текст автоответа') }}</Label>
        <Textarea
          id="ar-text"
          v-model="draft.autoReplyText"
          :placeholder="t('Здравствуйте! Я отвечу на ваше письмо после…')"
          class="min-h-[100px] resize-y leading-relaxed"
        />
      </div>
    </div>

    <p class="flex items-start gap-1.5 text-xs leading-snug text-muted-foreground">
      <Info class="mt-0.5 size-3.5 shrink-0" />
      {{ statusText }}
    </p>
    <p v-if="draft.autoReplyEnabled" class="text-xs leading-snug text-muted-foreground"> {{ t('Отвечаем с того ящика, на который пришло письмо, и одному отправителю — не чаще раза в сутки. Рассылкам, роботам и письмам в ящик поддержки автоответ не уходит. У ящика должна быть настроена отправка — иначе ответ останется в «Исходящих» с ошибкой.') }} </p>
  </div>
</template>

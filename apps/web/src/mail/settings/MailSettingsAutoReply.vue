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

const props = defineProps<{ draft: MailSettingsDraft }>();

/** '2026-10-20' → «20.10.2026»: дата в подсказке — всегда с годом. */
function dateLabel(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

// Статус-подсказка: отражает текущее состояние автоответа и заданный период.
// Автоответ настоящий (аудит 16.10.2026, M7): его ставит приём почты.
const statusText = computed<string>(() => {
  if (!props.draft.autoReplyEnabled) return 'Автоответ выключен.';
  if (!props.draft.autoReplyText.trim()) return 'Автоответ включён, но без текста отвечать нечем — напишите текст.';
  const from = dateLabel(props.draft.autoReplyFrom);
  const to = dateLabel(props.draft.autoReplyTo);
  if (from && to) return `Автоответ работает с ${from} по ${to} включительно.`;
  if (from) return `Автоответ работает начиная с ${from}.`;
  if (to) return `Автоответ работает по ${to} включительно.`;
  return 'Автоответ работает без ограничения по датам.';
});
</script>

<template>
  <div class="space-y-4">
    <MailToggle
      v-model="draft.autoReplyEnabled"
      label="Включить автоответ"
      hint="Автоматически отвечать на входящие письма (например, в отпуске)."
    />

    <div v-if="draft.autoReplyEnabled" class="space-y-4 rounded-lg border border-border bg-muted/30 p-3">
      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1.5">
          <Label for="ar-from" class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <CalendarClock class="size-3.5" /> С даты
          </Label>
          <Input id="ar-from" v-model="draft.autoReplyFrom" type="date" class="h-9" />
        </div>
        <div class="space-y-1.5">
          <Label for="ar-to" class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <CalendarClock class="size-3.5" /> По дату
          </Label>
          <Input id="ar-to" v-model="draft.autoReplyTo" type="date" class="h-9" />
        </div>
      </div>

      <div class="space-y-1.5">
        <Label for="ar-subject" class="text-xs font-medium text-muted-foreground">Тема автоответа</Label>
        <Input id="ar-subject" v-model="draft.autoReplySubject" placeholder="Меня нет на месте" class="h-9" />
      </div>

      <div class="space-y-1.5">
        <Label for="ar-text" class="text-xs font-medium text-muted-foreground">Текст автоответа</Label>
        <Textarea
          id="ar-text"
          v-model="draft.autoReplyText"
          placeholder="Здравствуйте! Я отвечу на ваше письмо после…"
          class="min-h-[100px] resize-y leading-relaxed"
        />
      </div>
    </div>

    <p class="flex items-start gap-1.5 text-xs leading-snug text-muted-foreground">
      <Info class="mt-0.5 size-3.5 shrink-0" />
      {{ statusText }}
    </p>
    <p v-if="draft.autoReplyEnabled" class="text-xs leading-snug text-muted-foreground">
      Отвечаем с того ящика, на который пришло письмо, и одному отправителю — не чаще раза в сутки.
      Рассылкам, роботам и письмам в ящик поддержки автоответ не уходит. У ящика должна быть
      настроена отправка — иначе ответ останется в «Исходящих» с ошибкой.
    </p>
  </div>
</template>

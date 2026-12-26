<script setup lang="ts">
/**
 * Заметка команды в переписке (GitLab #178): жёлтый пузырь. Клиенту не уходит —
 * это сказано прямо в пузыре, чтобы её не приняли за отправленное письмо.
 */
import { ref } from 'vue';
import { Button } from '@/components/ui/button';
import type { MailThreadNote } from '../api';
import { formatMailDateFull, formatMailMoment } from './mail-types';
import { t } from '@/i18n';

defineProps<{ note: MailThreadNote }>();
const emit = defineEmits<{ remove: [] }>();
/** Убрать — в два нажатия: заметку видят коллеги, случайный клик её не сотрёт. */
const confirming = ref(false);
</script>

<template>
  <article class="flex justify-center" :data-test="`thread-note-${note.id}`">
    <div class="max-w-[85%] rounded-2xl border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-fg">
      <header class="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs">
        <span class="font-medium">{{ t('Заметка для команды ·') }} {{ note.mine ? t('Вы') : note.authorName }}</span>
        <time :datetime="note.createdAt" :title="formatMailDateFull(note.createdAt)">{{ formatMailMoment(note.createdAt) }}</time>
        <span class="opacity-80">{{ t('клиенту не отправлена') }}</span>
      </header>
      <p class="whitespace-pre-wrap break-words">{{ note.body }}</p>
      <footer v-if="note.mine" class="mt-1 text-xs">
        <Button v-if="!confirming" type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs font-normal text-current underline-offset-2" :aria-label="t('Убрать заметку от {v0}', { v0: formatMailMoment(note.createdAt) })" @click="confirming = true">{{ t('убрать') }}</Button>
        <template v-else>
          <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs font-medium text-current underline" data-test="thread-note-remove" @click="emit('remove')">{{ t('да, убрать') }}</Button>
          <Button type="button" variant="link" size="xs" class="ml-2 h-auto px-0 py-0 text-xs font-normal text-current underline-offset-2" @click="confirming = false">{{ t('оставить') }}</Button>
        </template>
      </footer>
    </div>
  </article>
</template>

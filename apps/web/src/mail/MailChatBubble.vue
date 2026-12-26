<script setup lang="ts">
/**
 * Письмо как сообщение чата (GitLab #175): входящие слева, наши справа, имя и
 * время. Показан только новый текст; цитаты прошлых писем и подпись — под
 * «показать цитату». «Оригинал» открывает письмо целиком, карточкой.
 */
import { computed, ref } from 'vue';
import { Paperclip } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { MailMessageDetail } from '../api';
import { addrLabel, cleanMailPlainText, formatMailDateFull, formatMailMoment } from './mail-types';
import { t } from '@/i18n';

const props = defineProps<{ message: MailMessageDetail }>();
const emit = defineEmits<{ original: [] }>();
const quoteOpen = ref(false);
const quoteId = `mail-chat-quote-${props.message.id}`;
const cleanOwn = computed(() => cleanMailPlainText(props.message.chat?.own));
const cleanHidden = computed(() => cleanMailPlainText(props.message.chat?.hidden));
</script>

<template>
  <article class="flex" :class="message.direction === 'out' ? 'justify-end' : 'justify-start'" :data-test="`chat-bubble-${message.id}`">
    <div
      class="max-w-[85%] rounded-2xl border px-3 py-2 text-sm shadow-sm"
      :class="message.direction === 'out' ? 'rounded-br-sm border-primary/20 bg-primary/10' : 'rounded-bl-sm border-border bg-card'"
    >
      <header class="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        <span class="font-medium text-foreground">{{ message.direction === 'out' ? t('Вы') : addrLabel(message.from) }}</span>
        <time :datetime="message.date" :title="formatMailDateFull(message.date)">{{ formatMailMoment(message.date) }}</time>
        <span v-if="message.unread" class="rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground">{{ t('новое') }}</span>
      </header>
      <p class="whitespace-pre-wrap break-words text-foreground" data-test="chat-own">{{ cleanOwn }}</p>
      <pre
        v-if="quoteOpen && cleanHidden" :id="quoteId"
        class="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/60 p-2 font-sans text-xs text-muted-foreground" data-test="chat-quote"
      >{{ cleanHidden }}</pre>
      <footer class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <Button
          v-if="cleanHidden" type="button" variant="link" size="xs" class="h-auto min-h-6 px-0 py-0 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-foreground"
          :aria-expanded="quoteOpen" :aria-controls="quoteId" data-test="chat-quote-toggle" @click="quoteOpen = !quoteOpen"
        >{{ quoteOpen ? t('скрыть цитату') : t('…показать цитату') }}</Button>
        <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-0 py-0 text-xs font-normal underline-offset-2" data-test="chat-original" @click="emit('original')">{{ t('Оригинал') }}</Button>
        <span v-if="message.hasAttachments" class="inline-flex items-center gap-0.5 text-muted-foreground" :title="t('Вложения — в оригинале письма')">
          <Paperclip class="size-3" /> {{ t('вложения') }} </span>
      </footer>
    </div>
  </article>
</template>

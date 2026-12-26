<script setup lang="ts">
// Разбор багрепорта перепиской.
//
// До этого разговор был в одну сторону: разбирающий закрывал репорт с
// комментарием, репортёр получал уведомление — и всё. Уточнить «на какой доске
// это было?» он не мог, а репортёр не мог ответить.
//
// Тот же компонент стоит и в консоли, и в «Моих репортах»: разговор один, и
// выглядеть он должен одинаково с обеих сторон.
import { onMounted, ref } from 'vue';
import { api, type BugReportComment } from '../api';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { Loader2, Send } from '@/components/icons';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  reportId: number;
  /** Свой id — свои реплики выравниваем вправо, как в любом разговоре. */
  meId: number | null;
}>();

const emit = defineEmits<{ (e: 'sent'): void }>();

const comments = ref<BugReportComment[]>([]);
const loading = ref(true);
const text = ref('');
const sending = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  try {
    comments.value = await api.bugReportComments(props.reportId);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить переписку'));
  } finally {
    loading.value = false;
  }
}

async function send(): Promise<void> {
  const body = text.value.trim();
  if (!body || sending.value) return;
  sending.value = true;
  try {
    const added = await api.addBugReportComment(props.reportId, body);
    comments.value = [...comments.value, added];
    text.value = '';
    emit('sent');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отправить'));
  } finally {
    sending.value = false;
  }
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString(intlLocale(), {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

onMounted(load);
</script>

<template>
  <section class="flex min-h-0 flex-col gap-2">
    <h3 class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Переписка') }}<template v-if="comments.length"> · {{ comments.length }}</template>
    </h3>

    <p v-if="loading" class="text-xs text-muted-foreground">{{ t('Загрузка…') }}</p>
    <ul v-else-if="comments.length" class="flex max-h-64 flex-col gap-2 overflow-y-auto pr-1">
      <li
        v-for="c in comments"
        :key="c.id"
        class="max-w-[85%] rounded-lg px-2.5 py-1.5 text-sm"
        :class="c.authorId === meId
          ? 'self-end bg-primary/10'
          : 'self-start bg-muted'"
      >
        <div class="mb-0.5 flex items-baseline gap-2 text-[11px] text-muted-foreground">
          <span class="font-medium text-foreground">{{ c.authorName }}</span>
          <span>{{ fmtTime(c.createdAt) }}</span>
        </div>
        <p class="whitespace-pre-wrap leading-relaxed">{{ c.text }}</p>
      </li>
    </ul>
    <p v-else class="text-xs text-muted-foreground"> {{ t('Пока пусто. Напишите сюда — вторая сторона получит уведомление.') }} </p>

    <div class="flex items-end gap-1.5">
      <Textarea
        v-model="text"
        :rows="2"
        class="min-h-0 flex-1 resize-none"
        :placeholder="t('Ответить в репорте… Ctrl+Enter — отправить')"
        @keydown.ctrl.enter.prevent="send"
        @keydown.meta.enter.prevent="send"
      />
      <Button size="sm" class="gap-1.5" :aria-label="t('Отправить')" :disabled="sending || !text.trim()" @click="send">
        <Loader2 v-if="sending" class="size-4 animate-spin" />
        <Send v-else class="size-4" />
      </Button>
    </div>
  </section>
</template>

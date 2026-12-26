<script setup lang="ts">
/**
 * Вид «Люди» (GitLab #176): слева собеседники — контакт CRM или адрес, справа
 * вся переписка с выбранным одной лентой по времени, независимо от темы.
 * Рассылки, уведомления и noreply сюда не попадают; общие адреса (info@) стоят
 * отдельной строкой. «Оригинал» у письма открывает его в исходной переписке.
 */
import { computed, onMounted, ref } from 'vue';
import { ArrowUpRight, Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { api, type MailMessageDetail, type MailPerson } from '../api';
import MailChatBubble from './MailChatBubble.vue';
import { formatMailDate, formatMailDateFull, initials } from './mail-types';
import { t } from '@/i18n';

const emit = defineEmits<{ 'open-message': [id: number]; 'open-contact': [id: number] }>();

const people = ref<MailPerson[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const activeKey = ref<string | null>(null);
const feed = ref<MailMessageDetail[]>([]);
const feedLoading = ref(false);
const feedError = ref<string | null>(null);
const active = computed(() => people.value.find((p) => p.key === activeKey.value) ?? null);

async function load(): Promise<void> {
  loading.value = true; error.value = null;
  try {
    people.value = await api.mail.people();
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить собеседников');
  } finally {
    loading.value = false;
  }
}

async function open(key: string): Promise<void> {
  activeKey.value = key; feed.value = []; feedError.value = null; feedLoading.value = true;
  try {
    const list = await api.mail.personFeed(key);
    // Пока шёл запрос, выбрали другого человека — этот ответ уже не нужен.
    if (activeKey.value === key) feed.value = list;
  } catch (e) {
    if (activeKey.value === key) feedError.value = e instanceof Error ? e.message : t('Не удалось загрузить переписку');
  } finally {
    if (activeKey.value === key) feedLoading.value = false;
  }
}

/** Тема показывается там, где она сменилась: лента идёт сквозь разные переписки. */
function subjectChanged(index: number): boolean {
  const norm = (s: string): string => s.replace(/^((re|fwd?|ответ|пересл)\s*:\s*)+/i, '').trim().toLowerCase();
  return index === 0 || norm(feed.value[index]!.subject) !== norm(feed.value[index - 1]!.subject);
}

onMounted(load);
</script>

<template>
  <div class="flex h-full min-h-0 gap-2" data-test="mail-people">
    <aside class="flex w-80 shrink-0 flex-col overflow-hidden rounded-card border border-border bg-card shadow-card" :aria-label="t('Собеседники')">
      <div v-if="loading" class="grid flex-1 place-items-center text-muted-foreground"><Loader2 class="size-5 animate-spin" /></div>
      <div v-else-if="error" class="p-4 text-sm text-destructive" role="alert">
        {{ error }}
        <Button type="button" variant="link" size="xs" class="h-auto p-0 text-sm text-destructive underline" @click="load">{{ t('Повторить') }}</Button>
      </div>
      <p v-else-if="!people.length" class="p-4 text-sm text-muted-foreground" data-test="people-empty"> {{ t('Переписки с людьми пока нет. Рассылки и уведомления сюда не попадают.') }} </p>
      <ul v-else class="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
        <li v-for="p in people" :key="p.key">
          <Button
            type="button"
            variant="ghost"
            :selected="p.key === activeKey"
            class="h-auto w-full min-w-0 items-start justify-start gap-2.5 rounded-none border-0 px-3 py-2 text-left font-normal whitespace-normal focus-visible:focus-ring-inset [&_svg:not(.v5b-glass-icon)]:size-3"
            :aria-current="p.key === activeKey ? 'true' : undefined"
            :data-test="`person-${p.key}`"
            @click="open(p.key)"
          >
            <span class="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">{{ initials(p.name) }}</span>
            <span class="min-w-0 flex-1">
              <span class="flex items-baseline gap-2">
                <span class="min-w-0 flex-1 truncate text-sm" :class="p.unread ? 'font-semibold text-foreground' : 'font-medium text-foreground'">{{ p.name }}</span>
                <time class="shrink-0 text-xs tabular-nums text-muted-foreground" :title="formatMailDateFull(p.lastDate)">{{ formatMailDate(p.lastDate) }}</time>
              </span>
              <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
                <ArrowUpRight v-if="p.lastDirection === 'out'" class="size-3 shrink-0" :aria-label="t('Последнее письмо — ваше')" />
                <span class="min-w-0 flex-1 truncate">{{ p.lastSubject || t('(без темы)') }}</span>
                <span v-if="p.unread" class="shrink-0 rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground" :title="t('Непрочитанных: {v0}', { v0: p.unread })" data-test="person-unread">{{ p.unread }}</span>
              </span>
            </span>
          </Button>
        </li>
      </ul>
    </aside>

    <section class="flex min-w-0 flex-1 flex-col overflow-hidden rounded-card border border-border bg-card shadow-card">
      <div v-if="!active" class="grid flex-1 place-items-center px-6 text-center text-sm text-muted-foreground"> {{ t('Выберите человека слева — здесь будет вся переписка с ним, независимо от темы письма.') }} </div>
      <template v-else>
        <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border p-3">
          <h1 class="text-lg font-semibold text-foreground">{{ active.name }}</h1>
          <span class="text-xs text-muted-foreground">{{ active.email }}</span>
          <Button v-if="active.contactId != null" type="button" variant="link" size="xs" class="h-auto p-0 font-normal" data-test="person-contact" @click="emit('open-contact', active.contactId!)">{{ t('Карточка контакта ↗') }}</Button>
        </header>
        <div class="min-h-0 flex-1 space-y-2 overflow-y-auto bg-muted/20 p-3" data-test="person-feed">
          <div v-if="feedLoading" class="grid place-items-center py-8 text-muted-foreground"><Loader2 class="size-5 animate-spin" /></div>
          <p v-if="feedError" class="text-sm text-destructive" role="alert">{{ feedError }}</p>
          <template v-for="(m, i) in feed" :key="m.id">
            <p v-if="subjectChanged(i)" class="pt-2 text-center text-xs text-muted-foreground" data-test="person-subject">
              <Button type="button" variant="link" size="xs" class="h-auto min-w-0 whitespace-normal p-0 font-normal text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset" :title="t('Открыть переписку целиком')" @click="emit('open-message', m.id)">{{ m.subject || t('(без темы)') }}</Button>
            </p>
            <MailChatBubble v-if="m.chat?.chat" :message="m" @original="emit('open-message', m.id)" />
            <Button
              v-else
              type="button"
              variant="outline"
              size="xs"
              class="mx-auto flex h-auto min-w-0 whitespace-normal border-dashed py-1.5 font-normal text-muted-foreground focus-visible:focus-ring-inset"
              :data-test="`person-card-${m.id}`"
              @click="emit('open-message', m.id)"
            >{{ t('Письмо с оформлением от') }} {{ formatMailDate(m.date) }} {{ t('— открыть в переписке') }}</Button>
          </template>
        </div>
      </template>
    </section>
  </div>
</template>

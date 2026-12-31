<script setup lang="ts">
/**
 * Сводка по клиенту перед звонком или встречей (GitLab #294).
 *
 * Было: перед звонком сотрудник листает ленту клиента, чтобы вспомнить, на чём
 * остановились. Стало: кнопка «Сводка» — что важно, что обещали, следующий шаг.
 * Каждое утверждение ведёт на запись-источник; сводка строится только из того,
 * что видит сам сотрудник, и никуда не сохраняется.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { api, type ClientSummary, type SummaryFact, type SummaryPoint } from '../api';
import { calendarTimeZone, loadCalendarTimeZone } from '../calendar/calendar-timezone';
import { factLabel, summarySections } from './client-summary';
import { t } from '@/i18n';

const props = defineProps<{ contactId: number }>();
const emit = defineEmits<{ 'open-record': [id: number]; 'open-mail': [payload: { messageId: number; reply: boolean }] }>();

const open = ref(false);
const loading = ref(false);
const error = ref<string | null>(null);
const summary = ref<ClientSummary | null>(null);
const factByRef = computed(() => new Map((summary.value?.facts ?? []).map((f) => [f.ref, f])));
const sections = computed(() => (summary.value ? summarySections(summary.value) : []));

// Другая карточка — прежняя сводка к ней не относится.
/** Номер запроса: ответ применяется, только если он последний и для этой же карточки. */
let seq = 0;
watch(() => props.contactId, () => { seq += 1; open.value = false; summary.value = null; error.value = null; loading.value = false; });

async function load(): Promise<void> {
  // Каждый вызов — платный запрос к ИИ: второй, пока идёт первый, не начинаем.
  if (loading.value) return;
  const mine = ++seq;
  loading.value = true; error.value = null;
  try {
    const result = await api.clientSummary(props.contactId);
    if (mine === seq) summary.value = result;
  } catch (e) {
    if (mine === seq) error.value = e instanceof Error ? e.message : t('Не удалось подготовить сводку');
  } finally {
    if (mine === seq) loading.value = false;
  }
}

function toggle(): void {
  open.value = !open.value;
  if (open.value && !summary.value && !loading.value) void load();
}

/** Источник открывается там, где его можно прочитать: своё письмо — в «Почте», остальное — в карточке записи. */
function openFact(fact: SummaryFact): void {
  if (fact.messageId != null && fact.mine) emit('open-mail', { messageId: fact.messageId, reply: false });
  else if (fact.recordId != null) emit('open-record', fact.recordId);
}
const sourcesOf = (point: SummaryPoint): SummaryFact[] => point.sources.flatMap((ref) => { const f = factByRef.value.get(ref); return f ? [f] : []; });
const labelOf = (fact: SummaryFact): string => factLabel(fact, calendarTimeZone.value);
onMounted(() => { void loadCalendarTimeZone().catch(() => {}); });
</script>

<template>
  <div class="mb-3" data-test="client-summary">
    <Button
      type="button"
      variant="outline"
      size="xs"
      :selected="open"
      class="h-auto rounded-md px-2.5 py-1 text-xs font-medium text-primary shadow-none"
      :aria-expanded="open"
      aria-controls="client-summary-body"
      data-test="client-summary-toggle"
      @click="toggle"
    >{{ t('Сводка перед звонком') }}</Button>
    <section v-if="open" id="client-summary-body" class="mt-2 rounded-lg border border-border bg-muted/30 p-3 text-sm" :aria-label="t('Сводка по клиенту')">
      <p v-if="loading" class="text-muted-foreground" data-test="client-summary-loading">{{ t('Готовим сводку по ленте клиента…') }}</p>
      <Banner v-if="error" tone="danger" class="py-2 text-xs">
        {{ error }}
        <template #actions>
          <Button type="button" variant="link" size="xs" class="h-auto p-0 text-current underline" @click="load">{{ t('Повторить') }}</Button>
        </template>
      </Banner>
      <template v-if="summary && !loading">
        <p v-if="summary.note" class="mb-2 text-xs text-muted-foreground" data-test="client-summary-note">{{ summary.note }}</p>
        <div v-for="section in sections" :key="section.key" class="mb-2 last:mb-0" :data-test="`client-summary-${section.key}`">
          <h4 class="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ section.title }}</h4>
          <ul class="space-y-1.5">
            <li v-for="(point, i) in section.points" :key="i">
              <span>{{ point.text }}</span>
              <span class="ml-1 inline-flex flex-wrap gap-1 align-middle">
                <Button
                  v-for="fact in sourcesOf(point)" :key="fact.ref"
                  type="button"
                  variant="outline"
                  size="xs"
                  class="h-auto rounded-full bg-background px-1.5 py-0.5 text-[10px] font-normal text-primary shadow-none hover:underline"
                  :title="fact.text ? t('Источник: {v0} — {v1}', { v0: labelOf(fact), v1: fact.text }) : t('Источник: {v0}', { v0: labelOf(fact) })"
                  :aria-label="t('Открыть источник: {v0}', { v0: labelOf(fact) })" :data-test="`client-summary-source-${fact.ref}`" @click="openFact(fact)"
                >{{ labelOf(fact) }}</Button>
              </span>
            </li>
          </ul>
        </div>
        <div v-if="!summary.ai && summary.facts.length" data-test="client-summary-facts">
          <h4 class="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ t('Последние события') }}</h4>
          <ul class="space-y-1">
            <li v-for="fact in summary.facts.slice(0, 12)" :key="fact.ref" class="flex gap-2">
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto shrink-0 justify-start p-0 text-left text-sm font-normal"
                :data-test="`client-summary-source-${fact.ref}`"
                @click="openFact(fact)"
              >{{ labelOf(fact) }}</Button>
              <span class="min-w-0 truncate text-muted-foreground">{{ fact.text }}</span>
            </li>
          </ul>
        </div>
        <p class="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span v-if="summary.ai" data-test="client-summary-ai">{{ t('Выводы сделал ИИ — проверьте по источникам.') }}</span>
          <span>{{ t('Только по записям, которые видите вы. Сводка не сохраняется.') }}</span>
          <Button
            type="button"
            variant="link"
            size="xs"
            class="h-auto p-0 text-[11px] font-normal text-muted-foreground underline hover:text-foreground"
            data-test="client-summary-refresh"
            @click="load"
          >{{ t('Обновить') }}</Button>
        </p>
      </template>
    </section>
  </div>
</template>

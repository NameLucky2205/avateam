<script setup lang="ts">
/**
 * Привязка события общения к договору или сделке (GitLab #292).
 *
 * Метка в строке ленты: «Договор: …», «уточнить» (кандидатов несколько, выбирает
 * человек) или «привязать». По нажатию — действующие договоры и открытые сделки
 * клиента: выбор в один клик, ниже история — кто, когда, откуда и куда.
 */
import { computed, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { api, type CommunicationLink, type ContactHistoryAction, type LinkCandidate, type LinkHistoryEntry, type LinkSourceKind } from '../api';
import { formatDateTime } from './record-detail';
import { linkChip, linkHistoryLine, linkTargetLabel } from './contact-feed';
import { t } from '@/i18n';

/* cardId — карточка, из которой работают с привязкой: контрагент или контакт события. */
const props = defineProps<{ item: ContactHistoryAction; cardId: number }>();
const emit = defineEmits<{ 'open-record': [id: number] }>();

const source = computed<{ kind: LinkSourceKind; id: number }>(() =>
  (props.item.messageId != null ? { kind: 'email', id: props.item.messageId } : { kind: 'action', id: props.item.id }));
/** Решение, принятое здесь: лента перечитается позже, а метка должна смениться сразу. */
const changed = ref<CommunicationLink | null | undefined>(undefined);
const link = computed(() => (changed.value !== undefined ? changed.value : props.item.link ?? null));
const chip = computed(() => linkChip(link.value));

const open = ref(false);
const loading = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);
const candidates = ref<LinkCandidate[]>([]);
const history = ref<LinkHistoryEntry[]>([]);

watch(() => `${source.value.kind}:${source.value.id}`, () => {
  changed.value = undefined; open.value = false; error.value = null; candidates.value = []; history.value = [];
});

async function toggle(): Promise<void> {
  open.value = !open.value;
  if (!open.value) return;
  const key = `${source.value.kind}:${source.value.id}`;
  loading.value = true; error.value = null;
  try {
    const [list, details] = await Promise.all([
      api.linkCandidates(props.cardId),
      api.linkDetails(props.cardId, source.value.kind, source.value.id),
    ]);
    if (key !== `${source.value.kind}:${source.value.id}`) return;
    candidates.value = list; history.value = details.history;
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить договоры и сделки');
  } finally {
    loading.value = false;
  }
}

async function choose(recordId: number | null): Promise<void> {
  if (saving.value) return;
  const key = `${source.value.kind}:${source.value.id}`;
  saving.value = true; error.value = null;
  try {
    const saved = await api.setLink(props.cardId, source.value.kind, source.value.id, recordId);
    // Пока шёл запрос, строку могли занять другим событием — чужой ответ не пишем.
    if (key !== `${source.value.kind}:${source.value.id}`) return;
    changed.value = saved;
    history.value = (await api.linkDetails(props.cardId, source.value.kind, source.value.id)).history;
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось сохранить привязку');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <span class="inline-flex flex-wrap items-center gap-1">
    <Button
      v-if="link?.recordId != null"
      type="button"
      variant="link"
      size="xs"
      class="h-auto rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary hover:underline"
      :title="t('Открыть: {v0}', { v0: link.recordTitle })"
      data-test="feed-link-open"
      @click="emit('open-record', link.recordId!)"
    >{{ chip.label }}</Button>
    <Button
      type="button"
      variant="ghost"
      size="xs"
      class="h-auto rounded-full px-1.5 py-0.5 text-[10px] font-medium"
      :class="chip.buttonClass"
      :aria-expanded="open"
      :title="chip.hint"
      data-test="feed-link-toggle"
      @click="toggle"
    >{{ chip.action }}</Button>
  </span>
  <div v-if="open" class="mt-1 basis-full rounded-lg border bg-muted/30 p-2 text-xs" data-test="feed-link-panel">
    <p v-if="loading" class="text-muted-foreground">{{ t('Загружаем договоры и сделки…') }}</p>
    <p v-if="error" class="text-destructive" role="alert">{{ error }}</p>
    <template v-if="!loading">
      <p v-if="!candidates.length && !error" class="text-muted-foreground">{{ t('У клиента нет действующих договоров и открытых сделок, доступных вам.') }}</p>
      <ul v-else class="flex flex-wrap gap-1.5">
        <li v-for="k in candidates" :key="k.id">
          <Button
            type="button"
            variant="outline"
            size="xs"
            :selected="link?.recordId === k.id"
            class="h-auto whitespace-normal rounded-md px-2 py-1 text-left text-xs font-normal shadow-none disabled:opacity-60"
            :class="link?.recordId === k.id
              ? 'border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)] text-text-accent disabled:border-[var(--v5b-selected-border)] disabled:bg-[var(--v5b-selected-bg)] disabled:text-text-accent'
              : 'bg-background'"
            :disabled="saving || link?.recordId === k.id"
            :aria-pressed="link?.recordId === k.id"
            :data-test="`feed-link-candidate-${k.id}`"
            @click="choose(k.id)"
          >{{ linkTargetLabel(k.typeKey) }}: {{ k.title || t('без названия') }}<span v-if="k.statusName" class="text-muted-foreground"> · {{ k.statusName }}</span></Button>
        </li>
      </ul>
      <Button
        v-if="link?.state === 'linked'"
        type="button"
        variant="link"
        size="xs"
        class="mt-1.5 h-auto p-0 text-xs font-normal text-muted-foreground underline hover:text-foreground disabled:opacity-60"
        :disabled="saving"
        data-test="feed-link-clear"
        @click="choose(null)"
      >{{ t('Снять привязку') }}</Button>
      <ol v-if="history.length" class="mt-2 space-y-0.5 border-t pt-1.5 text-muted-foreground" :aria-label="t('История привязки')" data-test="feed-link-history">
        <li v-for="(h, i) in history" :key="i">{{ formatDateTime(h.decidedAt) }} · {{ linkHistoryLine(h) }}</li>
      </ol>
    </template>
  </div>
</template>

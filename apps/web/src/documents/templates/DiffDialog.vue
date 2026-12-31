<script setup lang="ts">
// Окно отличий: слева — список пунктов с типом, справа — выбранный абзац
// с выделенными словами. Удалённое и добавленное подписано словами, а не
// только цветом. Подписи, печати и оформление не сверяются — это сказано
// в пометках сверки прямо.
import { computed, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Comparison } from './templates-api';
import { capitalizeSentence, findingPreview, findingTitle, verdictChip } from './view';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean; comparison: Comparison | null }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();
const selected = ref(0);
watch(() => props.comparison?.id, () => { selected.value = 0; });

const verdict = computed(() => (props.comparison ? verdictChip(props.comparison.verdict, props.comparison.summary) : null));
const current = computed(() => props.comparison?.findings[selected.value] ?? null);
const normalizedNotes = computed(() => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of props.comparison?.notes ?? []) {
    const clean = capitalizeSentence(raw);
    const key = clean.toLocaleLowerCase('ru');
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
});
const impossibleSummary = computed(() => {
  const c = props.comparison;
  if (!c || c.verdict !== 'impossible' || !c.summary) return '';
  const summaryClean = capitalizeSentence(c.summary);
  const summaryLower = summaryClean.toLocaleLowerCase('ru');
  // Если причина уже показана в notes (например, «сверка невозможна: <note>»), не дублируем её повторно (W9-11).
  if (normalizedNotes.value.some((note) => summaryLower.includes(note.toLocaleLowerCase('ru')) || note.toLocaleLowerCase('ru').includes(summaryLower))) {
    return '';
  }
  return summaryClean;
});
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-5xl">
      <DialogHeader>
        <DialogTitle>{{ t('Сверка с договором:') }} {{ verdict?.text }}</DialogTitle>
        <DialogDescription>
          <span v-for="note in normalizedNotes" :key="note" class="block">{{ note }}</span>
          <span v-if="comparison?.truncated" class="block">{{ t('Показаны первые 300 отличий.') }}</span>
        </DialogDescription>
      </DialogHeader>
      <div v-if="comparison?.findings.length" class="grid min-h-0 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <ol class="max-h-[60vh] overflow-auto rounded-md border text-sm">
          <li v-for="(f, i) in comparison.findings" :key="i">
            <Button type="button" variant="ghost" :selected="i === selected" :aria-current="i === selected"
              class="block h-auto w-full rounded-none p-2 text-left text-sm whitespace-normal" :class="i === selected ? 'font-medium' : 'font-normal'"
              @click="selected = i">
              {{ findingTitle(f) }}
              <span class="block truncate text-xs text-muted-foreground">{{ findingPreview(f) }}</span>
            </Button>
          </li>
        </ol>
        <section v-if="current" class="max-h-[60vh] overflow-auto rounded-md border p-3 text-sm" aria-live="polite">
          <h3 class="mb-2 font-medium">{{ findingTitle(current) }}</h3>
          <template v-if="current.field">
            <p>{{ t('В договоре должно быть:') }} <strong>{{ current.field.expected }}</strong></p>
            <p>{{ t('В документе клиента:') }} <strong>{{ current.field.actual || t('пусто') }}</strong></p>
          </template>
          <p v-else-if="current.words" class="leading-relaxed">
            <template v-for="(w, i) in current.words" :key="i">
              <span v-if="w.op === 'same'">{{ w.text }}</span>
              <del v-else-if="w.op === 'removed'" class="bg-[var(--v5b-destructive-soft-bg)] text-[var(--v5b-destructive-soft-fg)] px-0.5" :title="t('удалено')">
                <span class="sr-only">{{ t('удалено:') }} </span>{{ w.text }}</del>
              <ins v-else class="bg-status-success-bg px-0.5 no-underline" :title="t('добавлено')">
                <span class="sr-only">{{ t('добавлено:') }} </span>{{ w.text }}</ins>
            </template>
          </p>
          <template v-else>
            <p v-if="current.reference"><span class="text-muted-foreground">{{ t('Было в договоре:') }}</span> {{ current.reference }}</p>
            <p v-if="current.document"><span class="text-muted-foreground">{{ t('В документе клиента:') }}</span> {{ current.document }}</p>
            <p v-if="current.text">{{ current.text }}</p>
          </template>
          <p v-if="current.words" class="mt-3 text-xs text-muted-foreground">{{ t('Зачёркнуто — удалено клиентом, подчёркнуто фоном — добавлено.') }}</p>
        </section>
      </div>
      <p v-else-if="comparison?.verdict === 'match'" class="text-sm">{{ t('Текст совпадает с договором.') }}</p>
      <!-- Было (жучок №193): «не похож ни на один шаблон» повторялось в заголовке и
           в теле, и было непонятно, сохранён ли файл. Говорим, где он и почему не
           стал экземпляром договора. -->
      <div v-else-if="comparison && (comparison.verdict === 'unrelated' || comparison.verdict === 'impossible')" class="space-y-2 text-sm">
        <p v-if="impossibleSummary">{{ impossibleSummary }}</p>
        <p>{{ t('Файл сохранён в карточке — он во вкладке «Файлы».') }}</p>
        <p class="text-muted-foreground"> {{ t('Экземпляром договора он не стал: сверять его не с чем. Если это подписанный клиентом договор, сначала сформируйте договор по шаблону («Сформировать договор»), затем загрузите экземпляр снова.') }} </p>
      </div>
      <p v-else-if="comparison" class="text-sm">{{ comparison.summary }}</p>
    </DialogContent>
  </Dialog>
</template>

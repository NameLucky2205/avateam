<script setup lang="ts">
// Полоса потоковой оценки бэклога с клавиатуры (GitLab #442): клавиши 1–7 ставят
// оценку и сразу переводят фокус на следующую задачу, ↑/↓ пропускают, Backspace снимает.
import { computed, ref, watch } from 'vue';
import type { BacklogItem } from '../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ArrowDown, ArrowUp, X } from '@/components/icons';
import { MAX_ESTIMATE_POINTS, parseBacklogEstimate, quickEstimatePresets } from './backlog-estimate';
import type { EstimateScale } from './estimate-scale';

const props = defineProps<{
  item: BacklogItem | null;
  taskKey: string | null;
  scale: EstimateScale;
  /** Сколько задач оценили за эту сессию. */
  doneCount: number;
  /** Сколько задач без оценки осталось в очереди. */
  leftCount: number;
  /** Идут фоновые сохранения оценок. */
  savingCount: number;
}>();

const emit = defineEmits<{
  (e: 'estimate', points: number | null): void;
  (e: 'move', dir: 1 | -1): void;
  (e: 'close'): void;
}>();

const presets = computed(() => quickEstimatePresets(props.scale));
const canChange = computed(() => props.item?.canChange === true);
const custom = ref('');
const invalid = ref(false);

watch(() => props.item?.id, () => {
  custom.value = '';
  invalid.value = false;
});

function submitCustom(): void {
  if (!props.item || !canChange.value) return;
  const raw = custom.value.trim();
  if (!raw) { emit('move', 1); return; }
  const parsed = parseBacklogEstimate(raw, props.scale);
  if (parsed === 'invalid') { invalid.value = true; return; }
  invalid.value = false;
  custom.value = '';
  emit('estimate', parsed);
}

function onInputKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') { e.preventDefault(); emit('close'); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); emit('move', 1); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); emit('move', -1); return; }
  if (e.key === 'Enter') { e.preventDefault(); submitCustom(); }
}
</script>

<template>
  <section
    data-test="backlog-estimate-bar"
    aria-label="Быстрая оценка с клавиатуры"
    class="flex flex-col gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2.5 text-sm"
  >
    <div class="flex flex-wrap items-center gap-2">
      <span class="font-medium text-foreground">Быстрая оценка</span>
      <span class="text-xs text-muted-foreground" data-test="quick-estimate-stats">
        оценено: {{ doneCount }} · без оценки: {{ leftCount }}<template v-if="savingCount > 0"> · сохраняем…</template>
      </span>
      <div class="ml-auto flex items-center gap-1">
        <Button type="button" size="sm" variant="ghost" class="h-7 px-2 disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5" aria-label="Предыдущая задача" title="Предыдущая (↑ или K)" data-test="quick-est-prev" :disabled="!item" @click="emit('move', -1)">
          <ArrowUp class="size-3.5" />
        </Button>
        <Button type="button" size="sm" variant="ghost" class="h-7 px-2 disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5" aria-label="Следующая задача" title="Следующая (↓ или J)" data-test="quick-est-next" :disabled="!item" @click="emit('move', 1)">
          <ArrowDown class="size-3.5" />
        </Button>
        <Button type="button" size="sm" variant="ghost" class="h-7 gap-1 px-2 [&_svg:not(.v5b-glass-icon)]:size-3.5" data-test="quick-est-close" @click="emit('close')">
          <X class="size-3.5" /> Готово
        </Button>
      </div>
    </div>

    <template v-if="item">
      <p class="truncate text-xs text-muted-foreground" :title="item.title" data-test="quick-estimate-current">
        <span class="font-medium text-foreground">{{ taskKey }}</span> · {{ item.title }}
      </p>

      <div v-if="canChange" class="flex flex-wrap items-center gap-1.5">
        <Button
          v-for="p in presets"
          :key="p.points"
          type="button"
          :variant="item.estimate === p.points ? 'default' : 'outline'"
          size="sm"
          :selected="item.estimate === p.points"
          :data-test="`quick-est-btn-${p.points}`"
          :aria-pressed="item.estimate === p.points"
          class="gap-1.5 px-2.5"
          @click="emit('estimate', p.points)"
        >
          <kbd class="rounded border border-current/25 px-1 text-[10px] opacity-75">{{ p.key }}</kbd>
          <span>{{ p.label }}</span>
        </Button>

        <Button
          v-if="item.estimate != null"
          type="button"
          variant="outline"
          size="sm"
          data-test="quick-est-clear"
          title="Снять оценку (Backspace)"
          class="px-2.5 font-normal text-muted-foreground hover:text-foreground"
          @click="emit('estimate', null)"
        >Снять</Button>

        <Input
          v-if="scale === 'number'"
          v-model="custom"
          type="text"
          inputmode="decimal"
          class="h-8 w-28 bg-background text-xs"
          :aria-invalid="invalid || undefined"
          :title="invalid ? `Укажите число от 0 до ${MAX_ESTIMATE_POINTS}` : undefined"
          placeholder="Своё + Enter"
          aria-label="Своя оценка, Enter сохраняет и переходит к следующей"
          data-test="quick-estimate-input"
          @input="invalid = false"
          @keydown="onInputKeydown"
        />
        <span v-if="invalid" class="text-xs text-destructive" data-test="quick-estimate-error">от 0 до {{ MAX_ESTIMATE_POINTS }}</span>
        <span class="text-xs text-muted-foreground max-sm:hidden">Клавиши 1–{{ presets.length }} ставят оценку и идут дальше · ↑↓ пропустить · Esc выйти</span>
      </div>
      <p v-else class="text-xs text-muted-foreground">У вас нет права менять эту задачу — нажмите ↓, чтобы перейти к следующей.</p>
    </template>
    <p v-else class="text-xs text-muted-foreground" data-test="quick-estimate-empty">В этом отборе задач больше нет.</p>
  </section>
</template>

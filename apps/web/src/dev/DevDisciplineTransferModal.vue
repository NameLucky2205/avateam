<script setup lang="ts">
// Перенос направления из тегов (GitLab #359): предпросмотр, запись, откат.
// Запись — только по кнопке и только после предпросмотра: окно сначала считает,
// сколько задач получит какое направление, и ничего не меняет.
import { computed, ref, watch } from 'vue';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { TASK_DISCIPLINE_OPTIONS, disciplineLabel } from '@avateam/shared';
import { api, type DisciplineAmbiguousMode, type DisciplineTransferReport } from '../api';
import DevSelect from './DevSelect.vue';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  /** Данные задач изменились: доска перечитывает карточки. */
  (e: 'applied'): void;
}>();

const loading = ref(false);
const working = ref(false);
const error = ref('');
const preview = ref<DisciplineTransferReport | null>(null);
/** Сколько задач сейчас несут направление, поставленное переносом: их снимет откат. */
const undoPreview = ref<DisciplineTransferReport | null>(null);
const undoArmed = ref(false);
/** Правило для задач, чьи теги называют несколько направлений. По умолчанию их не трогаем. */
const ambiguousMode = ref<DisciplineAmbiguousMode>('skip');
const AMBIGUOUS_OPTIONS: ReadonlyArray<{ value: DisciplineAmbiguousMode; label: string }> = [
  { value: 'skip', label: 'оставить без направления' },
  { value: 'first', label: 'взять первый тег задачи' },
  { value: 'priority', label: 'взять по приоритету' },
];
/** Спорных всего, до правила: оставшиеся человеку плюс решённые правилом. */
const ambiguousTotal = computed(() => (preview.value ? preview.value.ambiguous + (preview.value.resolved ?? 0) : 0));
const combos = computed(() => preview.value?.ambiguousCombos ?? []);
const comboLabel = (list: readonly string[]): string => list.map((d) => disciplineLabel(d)).join(' + ');

const toAssign = computed(() => (preview.value
  ? Object.values(preview.value.byDiscipline).reduce((sum, n) => sum + n, 0) : 0));
const rows = computed(() => TASK_DISCIPLINE_OPTIONS
  .map((o) => ({ value: o.value, label: o.label, count: preview.value?.byDiscipline[o.value] ?? 0 }))
  .filter((r) => r.count > 0));

/** Запросы предпросмотра и записи: правило «оставить» в запрос не идёт — он остаётся прежним. */
const modeBody = (): { ambiguous?: DisciplineAmbiguousMode } =>
  (ambiguousMode.value === 'skip' ? {} : { ambiguous: ambiguousMode.value });

async function loadPreview(): Promise<void> {
  loading.value = true;
  error.value = '';
  preview.value = null;
  undoPreview.value = null;
  undoArmed.value = false;
  try {
    const [forward, back] = await Promise.all([
      api.boards.disciplineFromTags({ dryRun: true, ...modeBody() }),
      api.boards.disciplineFromTags({ dryRun: true, undo: true }),
    ]);
    preview.value = forward;
    undoPreview.value = back;
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось построить предпросмотр';
  } finally {
    loading.value = false;
  }
}

watch(() => props.open, (v) => {
  if (!v) return;
  ambiguousMode.value = 'skip';
  void loadPreview();
});
// Сменили правило — пересчитываем: кнопка записи должна называть число для выбранного правила.
watch(ambiguousMode, () => { if (props.open) void loadPreview(); });

async function apply(): Promise<void> {
  if (!preview.value || working.value || toAssign.value === 0) return;
  working.value = true;
  error.value = '';
  try {
    const result = await api.boards.disciplineFromTags({ dryRun: false, ...modeBody() });
    toast.success(`Направление проставлено у задач: ${result.changed}`);
    emit('applied');
    emit('update:open', false);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось перенести направления';
  } finally {
    working.value = false;
  }
}

async function undo(): Promise<void> {
  if (working.value || !undoPreview.value?.candidates) return;
  // Первое нажатие только взводит кнопку: откат меняет много задач разом.
  if (!undoArmed.value) { undoArmed.value = true; return; }
  working.value = true;
  error.value = '';
  try {
    const result = await api.boards.disciplineFromTags({ dryRun: false, undo: true });
    toast.success(`Направление снято у задач: ${result.changed}`);
    emit('applied');
    emit('update:open', false);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось отменить перенос';
  } finally {
    working.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-lg" data-test="discipline-transfer-modal">
      <DialogHeader>
        <DialogTitle>Направление из тегов</DialogTitle>
      </DialogHeader>

      <div class="space-y-3 text-sm">
        <p class="text-xs text-muted-foreground">
          Задачи на досках разработки, у которых направление не указано, получают его по тегам: «Frontend», «Backend»,
          «Management», «UX/UI» и другим. Теги остаются как были. Направление, выбранное человеком, не меняется.
        </p>

        <p v-if="loading" class="text-xs text-muted-foreground" data-test="discipline-transfer-loading">Считаем…</p>
        <p v-else-if="error" role="alert" class="text-xs text-destructive" data-test="discipline-transfer-error">{{ error }}</p>

        <template v-if="preview && !loading">
          <p data-test="discipline-transfer-summary">
            Задач без направления: <b>{{ preview.candidates }}</b>. Получат направление: <b>{{ toAssign }}</b>.
          </p>
          <ul v-if="rows.length" class="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs" data-test="discipline-transfer-rows">
            <li v-for="r in rows" :key="r.value" class="flex justify-between gap-2" :data-discipline="r.value">
              <span>{{ r.label }}</span><span class="tabular-nums text-muted-foreground">{{ r.count }}</span>
            </li>
          </ul>
          <p class="text-xs text-muted-foreground" data-test="discipline-transfer-skipped">
            Останутся без направления: спорных — {{ preview.ambiguous }} (теги называют несколько направлений),
            без подходящих тегов — {{ preview.untagged }}. Их разбирают вручную, фильтром «Без направления».
          </p>
          <!-- Спорные: теги называют несколько направлений. Правило выбирает владелец, исход виден до записи. -->
          <div v-if="ambiguousTotal > 0" class="rounded-md border border-border p-2 text-xs" data-test="discipline-transfer-ambiguous">
            <div class="flex flex-wrap items-center gap-1.5">
              <span>Спорные задачи ({{ ambiguousTotal }}):</span>
              <DevSelect
                v-model="ambiguousMode"
                :options="AMBIGUOUS_OPTIONS"
                :disabled="loading || working"
                aria-label="Правило для спорных задач"
                data-test="discipline-transfer-mode"
                class="h-7 w-auto min-w-48 border-control bg-background px-2 text-xs shadow-none"
              />
            </div>
            <p v-if="ambiguousMode === 'first'" class="mt-1 text-muted-foreground">
              Берётся направление того тега, который стоит у задачи раньше. Порядок тегов мог сложиться случайно.
            </p>
            <p v-else-if="ambiguousMode === 'priority'" class="mt-1 text-muted-foreground">
              Порядок: Mobile, Frontend, Backend, DevOps, QA, UX/UI, Motion, Контент, Документация, Management.
              Ремесло раньше управления; порядок среди ремёсел — договорённость.
            </p>
            <ul v-if="combos.length" class="mt-1 space-y-0.5" data-test="discipline-transfer-combos">
              <li v-for="c in combos" :key="c.disciplines.join('+')" class="flex justify-between gap-2">
                <span>
                  {{ comboLabel(c.disciplines) }}
                  <span v-if="c.resolvesTo" class="text-muted-foreground">→ {{ disciplineLabel(c.resolvesTo) }}</span>
                </span>
                <span class="tabular-nums text-muted-foreground">{{ c.count }}</span>
              </li>
            </ul>
          </div>
          <details v-if="preview.sample.length" class="text-xs">
            <summary class="cursor-pointer text-muted-foreground">Примеры: {{ preview.sample.length }}</summary>
            <ul class="mt-1 space-y-0.5" data-test="discipline-transfer-sample">
              <li v-for="s in preview.sample" :key="s.recordId" class="flex gap-2">
                <span class="min-w-0 flex-1 truncate" :title="s.title">{{ s.title }}</span>
                <span class="shrink-0 text-muted-foreground">{{ s.tags.join(', ') }} → {{ disciplineLabel(s.discipline) }}</span>
              </li>
            </ul>
          </details>

          <div v-if="undoPreview && undoPreview.candidates > 0" class="rounded-md border border-border p-2 text-xs" data-test="discipline-transfer-undo-block">
            <p class="text-muted-foreground">
              Переносом уже проставлено направление у задач: {{ undoPreview.candidates }}. Отмена снимет его только у них;
              направление, выбранное человеком, останется.
            </p>
            <Button
              variant="ghost" size="sm" class="mt-1 h-7 px-2 text-xs text-destructive"
              :disabled="working"
              data-test="discipline-transfer-undo"
              @click="undo"
            >{{ undoArmed ? `Точно снять у ${undoPreview.candidates} задач?` : 'Отменить перенос' }}</Button>
          </div>
        </template>
      </div>

      <DialogFooter>
        <Button variant="ghost" :disabled="working" @click="emit('update:open', false)">Закрыть</Button>
        <Button
          v-if="preview && toAssign > 0"
          :disabled="loading || working"
          data-test="discipline-transfer-confirm"
          @click="apply"
        >{{ working ? 'Переносим…' : `Проставить у ${toAssign} задач` }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

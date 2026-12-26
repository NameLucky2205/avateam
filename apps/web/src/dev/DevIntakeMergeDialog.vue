<script setup lang="ts">
// Окно «Склеить дубль» во входящих разработки: похожие открытые задачи с % совпадения
// или номер основной задачи вручную. Закрывается задача, из которой окно открыто.
import { computed, ref, watch } from 'vue';
import { api, type IntakeDuplicateHint, type IntakeItem } from '../api';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2 } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  /** Задача-дубль; null — окно закрыто. */
  item: IntakeItem | null;
  /** Ключ задачи для показа — с приставкой её проекта. */
  keyOf: (task: { id: number; projectId: number | null }) => string;
  submitting: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
  (e: 'submit', targetId: number, reason: string | undefined): void;
}>();

const mergeCandidates = ref<IntakeDuplicateHint[]>([]);
const mergeLoading = ref(false);
const mergeManualId = ref('');
const mergeReason = ref('');

const parsedMergeId = computed(() => {
  const raw = String(mergeManualId.value ?? '').trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
});

watch(() => props.item?.id, async (id) => {
  const item = props.item;
  if (id == null || !item) return;
  mergeCandidates.value = [...item.duplicateHints];
  mergeManualId.value = item.duplicateHints[0] ? String(item.duplicateHints[0].id) : '';
  mergeReason.value = '';
  mergeLoading.value = true;
  try {
    const res = await api.devIntake.duplicates(id);
    if (props.item?.id !== id) return;
    mergeCandidates.value = res.candidates;
    if (!mergeManualId.value && res.candidates[0]) {
      mergeManualId.value = String(res.candidates[0].id);
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить кандидатов в дубли'));
  } finally {
    if (props.item?.id === id) mergeLoading.value = false;
  }
}, { immediate: true });

function submit(): void {
  if (parsedMergeId.value == null || props.submitting) return;
  emit('submit', parsedMergeId.value, mergeReason.value.trim() || undefined);
}
</script>

<template>
  <Dialog :open="item != null" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{{ t('Склеить дубль') }} {{ item ? keyOf(item) : '' }}</DialogTitle>
      </DialogHeader>
      <div class="flex flex-col gap-3 text-sm">
        <p class="text-xs text-muted-foreground"> {{ t('Вложения, наблюдатели, связи и ссылка на GitLab issue будут перенесены в выбранную основную задачу, а дубль закроется.') }} </p>

        <div v-if="mergeLoading" class="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 class="size-3.5 animate-spin" /> {{ t('Ищем похожие задачи…') }} </div>

        <div v-else-if="mergeCandidates.length > 0" class="flex flex-col gap-1.5">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Похожие открытые задачи') }}</span>
          <Button
            v-for="cand in mergeCandidates"
            :key="cand.id"
            type="button"
            variant="outline"
            size="xs"
            :selected="parsedMergeId === cand.id"
            :aria-pressed="parsedMergeId === cand.id"
            :data-test="`merge-candidate-${cand.id}`"
            class="flex h-auto w-full justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-normal shadow-none motion-safe:active:translate-y-0"
            @click="mergeManualId = String(cand.id)"
          >
            <span class="min-w-0 flex-1 truncate">
              <span class="mr-1 font-mono text-muted-foreground">{{ keyOf(cand) }}</span>{{ cand.title }}
            </span>
            <span class="shrink-0 rounded border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-1.5 py-0.5 font-semibold text-[var(--tone-warning-fg)]">
              {{ cand.similarityPct }}%
            </span>
          </Button>
        </div>

        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Номер основной задачи (ID)') }}</span>
          <input
            v-model="mergeManualId"
            data-test="merge-target-id"
            type="number"
            min="1"
            :placeholder="t('Например, 1234')"
            class="h-9 rounded-md border border-control bg-background px-2.5 text-sm outline-none focus:border-primary"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Комментарий (необязательно)') }}</span>
          <textarea
            v-model="mergeReason"
            rows="2"
            :placeholder="t('Пояснение к склейке…')"
            class="rounded-md border border-control bg-background p-2 text-sm outline-none focus:border-primary"
          />
        </label>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="default" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
        <Button
          type="button"
          variant="default"
          size="default"
          data-test="merge-submit"
          :disabled="parsedMergeId == null || submitting"
          @click="submit"
        >
          {{ submitting ? t('Склеиваем…') : t('Склеить') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { api, type EnableMoveOnStatusReport } from '../api';
import { t } from '@/i18n';

const MAX_SHOWN_MOVES_PER_BOARD = 25;

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'applied', report: EnableMoveOnStatusReport): void;
}>();

const loading = ref(false);
const applying = ref(false);
const error = ref('');
const preview = ref<EnableMoveOnStatusReport | null>(null);

async function loadPreview(): Promise<void> {
  loading.value = true;
  error.value = '';
  preview.value = null;
  try {
    preview.value = await api.boards.enableMoveOnStatus({ dryRun: true });
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось построить предпросмотр');
  } finally {
    loading.value = false;
  }
}

watch(() => props.open, (v) => {
  if (v) void loadPreview();
});

async function apply(): Promise<void> {
  if (!preview.value || applying.value) return;
  applying.value = true;
  error.value = '';
  try {
    const result = await api.boards.enableMoveOnStatus({ dryRun: false });
    toast.success(t('Связь включена на досках: {v0}, перенесено карточек: {v1}', { v0: result.totalBoards, v1: result.totalMoves }));
    emit('applied', result);
    emit('update:open', false);
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось применить изменения');
  } finally {
    applying.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-lg" data-test="bs-enable-move-modal">
      <DialogHeader>
        <DialogTitle>{{ t('Включить связь «статус ↔ колонка» на всех досках') }}</DialogTitle>
      </DialogHeader>

      <div class="space-y-3 text-sm">
        <p v-if="loading" class="text-xs text-muted-foreground" data-test="bs-enable-move-loading"> {{ t('Проверяем доски и карточки, которые переедут…') }} </p>

        <p v-else-if="error" role="alert" class="text-xs text-destructive" data-test="bs-enable-move-error">
          {{ error }}
        </p>

        <template v-else-if="preview">
          <p v-if="preview.totalBoards === 0" class="text-xs text-muted-foreground" data-test="bs-enable-move-empty"> {{ t('На всех активных досках связь «статус ↔ колонка» уже включена.') }} </p>

          <template v-else>
            <p class="text-xs text-muted-foreground" data-test="bs-enable-move-summary"> {{ t('Будет включено досок:') }} <strong>{{ preview.totalBoards }}</strong>{{ t('. Карточек переедет в колонку своего статуса:') }} <strong>{{ preview.totalMoves }}</strong>.
            </p>

            <div class="max-h-72 space-y-2.5 overflow-y-auto rounded-md border border-border p-2.5">
              <div
                v-for="board in preview.boards"
                :key="board.boardId"
                class="space-y-1 border-b border-border/60 pb-2 last:border-b-0 last:pb-0"
                data-test="bs-enable-move-board"
              >
                <div class="flex items-center justify-between gap-2 text-xs font-medium">
                  <span class="truncate">{{ board.boardName }}</span>
                  <span class="shrink-0 text-muted-foreground">
                    {{ board.moves.length ? t('переездов: {v0}', { v0: board.moves.length }) : t('без переносов') }}
                  </span>
                </div>
                <ul v-if="board.moves.length" class="space-y-0.5 pl-2 text-xs text-muted-foreground">
                  <li v-for="m in board.moves.slice(0, MAX_SHOWN_MOVES_PER_BOARD)" :key="m.recordId">
                    #{{ m.recordId }} {{ m.title }}: {{ m.fromColumnName }} → {{ m.toColumnName }}
                  </li>
                  <li v-if="board.moves.length > MAX_SHOWN_MOVES_PER_BOARD" class="italic"> {{ t('…и ещё') }} {{ board.moves.length - MAX_SHOWN_MOVES_PER_BOARD }}
                  </li>
                </ul>
              </div>
            </div>
          </template>
        </template>
      </div>

      <DialogFooter>
        <Button variant="ghost" :disabled="applying" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
        <Button
          v-if="preview && preview.totalBoards > 0"
          :disabled="loading || applying"
          data-test="bs-enable-move-confirm"
          @click="apply"
        >
          {{ applying ? t('Применяем…') : t('Включить на {v0} досках', { v0: preview.totalBoards }) }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

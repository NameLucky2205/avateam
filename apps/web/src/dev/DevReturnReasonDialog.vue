<script setup lang="ts">
// Модальное окно выбора причины возврата задачи с проверки (GitLab #404).
// Открывается по требованию сервера (400 return_reason_required), возвращает
// выбранную причину и пояснение или null при отмене.
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import {
  MAX_RETURN_NOTE_LEN,
  TASK_RETURN_REASONS,
  returnReasonRequiresNote,
  type TaskReturnReason,
} from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { ReturnReasonAnswer } from '../records/return-reason-prompt';
import { t } from '@/i18n';

interface PendingAsk {
  subtitle: string | null;
  resolve: (answer: ReturnReasonAnswer | null) => void;
}

const pending = shallowRef<PendingAsk | null>(null);
const selected = ref<TaskReturnReason | null>(null);
const note = ref('');
let disposed = false;

const needsNote = computed(() => selected.value != null && returnReasonRequiresNote(selected.value));
const trimmedNote = computed(() => note.value.trim());
const noteTooLong = computed(() => trimmedNote.value.length > MAX_RETURN_NOTE_LEN);
const canSubmit = computed(() => {
  if (!selected.value || noteTooLong.value) return false;
  if (needsNote.value && !trimmedNote.value) return false;
  return true;
});

function finish(answer: ReturnReasonAnswer | null): void {
  const req = pending.value;
  pending.value = null;
  selected.value = null;
  note.value = '';
  req?.resolve(answer);
}

function submit(): void {
  if (!canSubmit.value || !selected.value) return;
  const trimmed = trimmedNote.value;
  finish(trimmed ? { returnReason: selected.value, returnNote: trimmed } : { returnReason: selected.value });
}

onBeforeUnmount(() => {
  disposed = true;
  finish(null);
});

function ask(subtitle?: string): Promise<ReturnReasonAnswer | null> {
  if (disposed || pending.value) return Promise.resolve(null);
  selected.value = null;
  note.value = '';
  return new Promise<ReturnReasonAnswer | null>((resolve) => {
    pending.value = { subtitle: subtitle?.trim() || null, resolve };
  });
}

defineExpose({ ask });
</script>

<template>
  <Dialog :open="pending !== null" @update:open="(v) => { if (!v) finish(null); }">
    <DialogContent class="sm:max-w-md" :description="t('Причина возврата задачи с проверки')">
      <DialogHeader>
        <DialogTitle>{{ t('Причина возврата с проверки') }}</DialogTitle>
      </DialogHeader>

      <div class="space-y-3 text-sm" data-test="return-reason-dialog">
        <p class="text-xs text-muted-foreground">
          {{ pending?.subtitle || t('Укажите, что нужно поправить — причина появится у исполнителя и в отчёте.') }}
        </p>

        <div class="grid gap-1.5" role="radiogroup" :aria-label="t('Причина возврата')">
          <Button
            v-for="item in TASK_RETURN_REASONS"
            :key="item.key"
            type="button"
            variant="outline"
            size="default"
            role="radio"
            :selected="selected === item.key"
            :aria-checked="selected === item.key"
            :data-test="`return-reason-option-${item.key}`"
            class="flex h-auto w-full justify-between px-3 py-2 text-left text-sm whitespace-normal shadow-none motion-safe:active:translate-y-0"
            :class="selected === item.key ? 'font-medium' : 'font-normal'"
            @click="selected = item.key"
          >
            <span>{{ t(item.label) }}</span>
            <span
              class="size-3.5 shrink-0 rounded-full border transition-colors"
              :class="selected === item.key ? 'border-primary bg-primary' : 'border-muted-foreground/40'"
            ></span>
          </Button>
        </div>

        <div class="space-y-1">
          <label class="block text-xs font-medium text-muted-foreground" for="return-reason-note"> {{ t('Пояснение') }} {{ needsNote ? t('(обязательно)') : t('(по желанию)') }}
          </label>
          <Textarea
            id="return-reason-note"
            v-model="note"
            data-test="return-reason-note"
            rows="3"
            :maxlength="MAX_RETURN_NOTE_LEN"
            :placeholder="needsNote ? t('Опишите, что именно нужно переделать…') : t('Конкретный шаг, ошибка или ссылка — если поможет исполнителю')"
            @keydown.meta.enter.prevent="submit"
            @keydown.ctrl.enter.prevent="submit"
          />
          <p v-if="noteTooLong" class="text-xs text-destructive"> {{ t('Не больше') }} {{ MAX_RETURN_NOTE_LEN }} {{ t('символов.') }} </p>
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="ghost" size="default" data-test="return-reason-cancel" @click="finish(null)">{{ t('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" :disabled="!canSubmit" data-test="return-reason-submit" @click="submit">{{ t('Вернуть в работу') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

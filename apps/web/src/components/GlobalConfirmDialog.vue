<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  cancelActiveDialog,
  confirmDialogState,
  resolveConfirmDialog,
  resolvePromptDialog,
} from '@/lib/confirm-dialog';
import { t } from '@/i18n';

const active = computed(() => confirmDialogState.current);
const open = computed(() => active.value !== null);

const draft = ref('');
const validationError = ref('');
const fieldWrapRef = ref<HTMLElement | null>(null);

watch(active, async (next) => {
  validationError.value = '';
  if (next?.kind === 'prompt') {
    draft.value = next.defaultValue;
    await nextTick();
    const control = fieldWrapRef.value?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
    if (control) {
      control.focus();
      if (!next.multiline && next.defaultValue) {
        control.select();
      }
    }
  } else {
    draft.value = '';
  }
}, { immediate: true });

watch(draft, () => {
  if (validationError.value) validationError.value = '';
});

const canSubmitPrompt = computed(() => {
  if (active.value?.kind !== 'prompt') return true;
  if (!active.value.required) return true;
  return draft.value.trim().length > 0;
});

function onOpenChange(nextOpen: boolean): void {
  if (!nextOpen) cancelActiveDialog();
}

function onCancel(): void {
  cancelActiveDialog();
}

function onSubmit(): void {
  const current = active.value;
  if (!current) return;
  if (current.kind === 'confirm') {
    resolveConfirmDialog(true);
    return;
  }
  if (current.required && !draft.value.trim()) {
    validationError.value = t('Заполните это поле');
    return;
  }
  resolvePromptDialog(draft.value);
}

function onTextareaKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    onSubmit();
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <DialogContent
      v-if="active"
      :role="active.kind === 'confirm' ? 'alertdialog' : 'dialog'"
      class="z-[var(--z-confirm,80)] max-w-md"
      overlay-class="z-[var(--z-confirm,80)]"
      :description="active.message || active.title"
    >
      <form data-test="global-confirm-dialog" class="flex flex-col gap-4" @submit.prevent="onSubmit">
        <DialogHeader>
          <DialogTitle class="whitespace-pre-line pr-6 leading-snug">{{ active.title }}</DialogTitle>
        </DialogHeader>

        <p
          v-if="active.message"
          data-test="global-dialog-message"
          class="whitespace-pre-line text-sm leading-relaxed text-muted-foreground"
        >
          {{ active.message }}
        </p>

        <div v-if="active.kind === 'prompt'" ref="fieldWrapRef" class="flex flex-col gap-1.5">
          <Textarea
            v-if="active.multiline"
            v-model="draft"
            data-test="global-dialog-input"
            :aria-label="active.placeholder || active.title"
            :placeholder="active.placeholder"
            :aria-invalid="validationError ? 'true' : undefined"
            rows="4"
            @keydown="onTextareaKeydown"
          />
          <Input
            v-else
            v-model="draft"
            data-test="global-dialog-input"
            :aria-label="active.placeholder || active.title"
            :placeholder="active.placeholder"
            :aria-invalid="validationError ? 'true' : undefined"
          />
          <p v-if="validationError" class="text-xs text-destructive" role="alert">
            {{ validationError }}
          </p>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            data-test="global-dialog-cancel"
            @click="onCancel"
          >
            {{ active.cancelLabel }}
          </Button>
          <Button
            type="submit"
            data-test="global-dialog-confirm"
            :variant="active.kind === 'confirm' && active.destructive ? 'destructive' : 'default'"
            :disabled="active.kind === 'prompt' && !canSubmitPrompt"
          >
            {{ active.confirmLabel }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

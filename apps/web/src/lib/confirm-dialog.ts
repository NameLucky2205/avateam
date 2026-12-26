import { reactive } from 'vue';
import { t } from '@/i18n';

export interface ConfirmDialogOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

export interface PromptDialogOptions {
  title: string;
  message?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  multiline?: boolean;
  required?: boolean;
}

export type ActiveDialog =
  | {
      kind: 'confirm';
      title: string;
      message: string;
      confirmLabel: string;
      cancelLabel: string;
      destructive: boolean;
      resolve: (ok: boolean) => void;
    }
  | {
      kind: 'prompt';
      title: string;
      message: string;
      placeholder: string;
      defaultValue: string;
      confirmLabel: string;
      cancelLabel: string;
      multiline: boolean;
      required: boolean;
      resolve: (value: string | null) => void;
    };

interface ConfirmDialogState {
  current: ActiveDialog | null;
  queue: ActiveDialog[];
}

export const confirmDialogState = reactive<ConfirmDialogState>({
  current: null,
  queue: [],
});

function enqueue(entry: ActiveDialog): void {
  if (!confirmDialogState.current) {
    confirmDialogState.current = entry;
  } else {
    confirmDialogState.queue = [...confirmDialogState.queue, entry];
  }
}

function advance(): void {
  if (confirmDialogState.queue.length > 0) {
    const [next, ...rest] = confirmDialogState.queue;
    confirmDialogState.current = next ?? null;
    confirmDialogState.queue = rest;
  } else {
    confirmDialogState.current = null;
  }
}

export function openConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    enqueue({
      kind: 'confirm',
      title: options.title,
      message: options.message ?? '',
      confirmLabel: options.confirmLabel ?? t('Подтвердить'),
      cancelLabel: options.cancelLabel ?? t('Отмена'),
      destructive: options.destructive ?? false,
      resolve,
    });
  });
}

export function openPromptDialog(options: PromptDialogOptions): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    enqueue({
      kind: 'prompt',
      title: options.title,
      message: options.message ?? '',
      placeholder: options.placeholder ?? '',
      defaultValue: options.defaultValue ?? '',
      confirmLabel: options.confirmLabel ?? t('Сохранить'),
      cancelLabel: options.cancelLabel ?? t('Отмена'),
      multiline: options.multiline ?? false,
      required: options.required ?? false,
      resolve,
    });
  });
}

export function resolveConfirmDialog(ok: boolean): void {
  const active = confirmDialogState.current;
  if (!active || active.kind !== 'confirm') return;
  advance();
  active.resolve(ok);
}

export function resolvePromptDialog(value: string | null): void {
  const active = confirmDialogState.current;
  if (!active || active.kind !== 'prompt') return;
  if (value !== null && active.required && !value.trim()) return;
  advance();
  active.resolve(value);
}

export function cancelActiveDialog(): void {
  const active = confirmDialogState.current;
  if (!active) return;
  advance();
  if (active.kind === 'confirm') active.resolve(false);
  else active.resolve(null);
}

/** Сбрасывает очередь и отменяет все ожидающие диалоги (для тестов). */
export function resetConfirmDialogs(): void {
  const pending: ActiveDialog[] = [
    ...(confirmDialogState.current ? [confirmDialogState.current] : []),
    ...confirmDialogState.queue,
  ];
  confirmDialogState.current = null;
  confirmDialogState.queue = [];
  for (const item of pending) {
    if (item.kind === 'confirm') item.resolve(false);
    else item.resolve(null);
  }
}

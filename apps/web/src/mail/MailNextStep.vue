<script setup lang="ts">
/**
 * «Следующий шаг» в шапке переписки (GitLab #177).
 *
 * Было: задача из письма — через полный диалог; по ветке не видно, ждёт ли она
 * чьего-то действия. Стало: что сделать, срок (завтра) и исполнитель (я) — и
 * задача создана. Пока она открыта, у ветки отметка «ждёт: … до …».
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { api, type MailConvertInput, type MailMessageDetail, type MailNextStep } from '../api';
import { currentUser } from '../auth';
import { canBeAssigned, type Person } from '../lib/people';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { nextStepBase, nextStepBody, nextStepError, nextStepLabel, nextStepOverdue, tomorrowInput } from './next-step';
import { useNextSteps } from './use-next-steps';
import { conversionRequest } from './conversion-request';
import { t } from '@/i18n';

const props = defineProps<{ messages: MailMessageDetail[]; ownEmails: string[] }>();
const emit = defineEmits<{ created: [recordId: number]; 'open-record': [recordId: number] }>();

const ids = computed(() => props.messages.map((m) => m.id));
const { steps, reload } = useNextSteps(ids);
/** Шаги ветки: по одному на задачу, ближайший по сроку первым. */
const waiting = computed<MailNextStep[]>(() => {
  const byRecord = new Map<number, MailNextStep>();
  for (const step of steps.value.values()) byRecord.set(step.recordId, step);
  return [...byRecord.values()].sort((l, r) => (l.dueAt ?? '9').localeCompare(r.dueAt ?? '9'));
});

const open = ref(false);
const busy = ref(false);
let formVersion = 0;
let attempt: { messageId: number; body: MailConvertInput; dueDate: string } | null = null;
const convert = conversionRequest();
const form = reactive({ title: '', dueDate: tomorrowInput(), assigneeId: null as number | null });
const users = ref<Person[]>([]);
const assignableUsers = computed(() => users.value.filter(canBeAssigned));
const error = computed(() => nextStepError(form));

function onAssigneeChange(v: unknown): void {
  if (typeof v !== 'string') return;
  const id = Number(v);
  form.assigneeId = Number.isFinite(id) ? id : null;
}

function close(): void {
  open.value = false;
  attempt = null;
}

async function show(): Promise<void> {
  if (busy.value) return;
  if (open.value) return close();
  open.value = true;
  form.title = ''; form.dueDate = tomorrowInput(); form.assigneeId = currentUser.value?.id ?? null;
  if (users.value.length) return;
  try {
    users.value = await api.users();
  } catch {
    // Без списка исполнителем остаётся текущий человек — форма работает.
  }
}
// Другая переписка — ни черновик, ни ответ старого запроса к ней не относятся.
// Новое письмо, добавленное к открытой ветке, не должно сбросить ввод.
watch([() => props.messages[0]?.threadId, ids] as const, ([thread, current], [previous, prior]) => {
  if (thread === previous) {
    const baseId = attempt?.messageId ?? prior[0];
    if (baseId != null && current.includes(baseId)) return;
    if (attempt) toast.error(t('Исходное письмо больше не в переписке. Проверьте, сохранилась ли задача.'));
  }
  formVersion++;
  close();
  busy.value = false;
});
onBeforeUnmount(() => { formVersion++; });

async function save(): Promise<void> {
  const base = attempt ? props.messages.find(message => message.id === attempt?.messageId) : nextStepBase(props.messages);
  if (!open.value || !base || busy.value || error.value) return;
  const version = formVersion;
  busy.value = true;
  try {
    // После потери ответа повторяем команду для исходного письма и клиента.
    // Измениться могут только три поля, доступные сотруднику в форме.
    const draft = nextStepBody(base, form, props.ownEmails);
    attempt ??= { messageId: base.id, body: draft, dueDate: form.dueDate };
    const result = await convert(attempt.messageId, {
      ...attempt.body,
      title: draft.title,
      assigneeIds: draft.assigneeIds,
      dueAt: form.dueDate === attempt.dueDate ? attempt.body.dueAt : draft.dueAt,
    });
    if (version !== formVersion) return;
    toast.success(t('Следующий шаг записан: задача «{v0}»', { v0: result.title }));
    close();
    await reload();
    if (version === formVersion) emit('created', result.recordId);
  } catch (e) {
    if (version !== formVersion) return;
    toast.error(e instanceof Error ? e.message : t('Не удалось записать следующий шаг'));
  } finally {
    if (version === formVersion) busy.value = false;
  }
}
</script>

<template>
  <div class="mt-2 flex flex-wrap items-center gap-2 text-xs" data-test="next-step">
    <Button
      v-for="step in waiting" :key="step.recordId" type="button" variant="ghost" size="xs"
      class="h-auto max-w-full min-w-0 rounded-full px-2 py-0.5 text-left text-xs whitespace-normal hover:underline"
      :class="nextStepOverdue(step) ? 'bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)] hover:bg-[var(--tone-danger-bg)]' : 'bg-status-warning-bg text-status-warning-fg hover:bg-status-warning-bg'"
      :title="nextStepOverdue(step) ? t('Срок прошёл. Открыть задачу') : t('Открыть задачу')"
      :data-test="`next-step-waiting-${step.recordId}`" @click="emit('open-record', step.recordId)"
    >{{ nextStepLabel(step) }}</Button>
    <Button
      type="button" variant="outline" size="xs" class="text-primary"
      :disabled="busy" :aria-expanded="open" aria-controls="next-step-form" data-test="next-step-toggle" @click="show"
    >{{ t('Следующий шаг') }}</Button>
  </div>
  <form v-if="open" id="next-step-form" class="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-border bg-muted/30 p-2 text-xs" data-test="next-step-form" @submit.prevent="save">
    <label class="flex min-w-48 flex-1 flex-col gap-1">
      <span class="text-muted-foreground">{{ t('Что сделать') }}</span>
      <input v-model="form.title" :disabled="busy" class="h-8 rounded-md border border-input bg-background px-2 text-sm" maxlength="300" :placeholder="t('Отправить КП')" data-test="next-step-title" autofocus />
    </label>
    <label class="flex flex-col gap-1">
      <span class="text-muted-foreground">{{ t('Срок') }}</span>
      <input v-model="form.dueDate" :disabled="busy" type="date" class="h-8 rounded-md border border-input bg-background px-2 text-sm" data-test="next-step-due" />
    </label>
    <div class="flex flex-col gap-1">
      <span class="text-muted-foreground">{{ t('Исполнитель') }}</span>
      <Select
        :model-value="form.assigneeId != null ? String(form.assigneeId) : undefined"
        :disabled="busy"
        @update:model-value="onAssigneeChange"
      >
        <SelectTrigger class="h-8 min-w-36" :aria-label="t('Исполнитель')" data-test="next-step-assignee">
          <SelectValue :placeholder="t('Исполнитель')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-if="currentUser && !users.some((u) => u.id === currentUser!.id)" :value="String(currentUser.id)">{{ t('Я') }}</SelectItem>
          <SelectItem v-for="u in assignableUsers" :key="u.id" :value="String(u.id)">{{ u.name }}</SelectItem>
        </SelectContent>
      </Select>
    </div>
    <Button type="submit" variant="default" size="sm" :disabled="busy || error != null" :title="error ?? undefined" data-test="next-step-save">
      {{ busy ? t('Записываем…') : t('Записать') }}
    </Button>
    <Button type="button" variant="ghost" size="sm" :disabled="busy" class="text-muted-foreground hover:text-foreground" @click="close">{{ t('Отмена') }}</Button>
  </form>
</template>

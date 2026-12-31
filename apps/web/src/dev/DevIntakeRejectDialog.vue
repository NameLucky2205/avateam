<script setup lang="ts">
// Окно «Отклонить задачу» в «Разборе»: причина из списка обязательна, пояснение — по
// желанию. Задача не удаляется: уходит в «Отклонённые» с причиной, и её можно вернуть.
import { computed, ref, watch } from 'vue';
import { REJECT_REASONS, type RejectReasonKey } from '@avateam/shared';
import type { IntakeGitlabAccess, IntakeItem } from '../api';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import PersonAvatar from './PersonAvatar.vue';
import { relativeAge } from './intake-rows';
import type { RunCheck } from './use-intake-reject';
import { t, tp } from '@/i18n';

export interface RejectSubmit {
  reasonKey: RejectReasonKey;
  note: string;
  closeGitlab: boolean;
  notifyAuthor: boolean;
  /** Отклонить с той же причиной и остальные задачи прогона. */
  alsoRest: boolean;
}

const props = defineProps<{
  item: IntakeItem | null;
  /** Ключ задачи для показа. */
  taskKey: string;
  /** Остальные задачи того же прогона агента; пусто — флажка «остальные» нет. */
  rest: readonly IntakeItem[];
  /** true — окно открыто кнопкой «Отклонить все»: отклоняется весь прогон. */
  wholeRun: boolean;
  /** Проверка права на задачи прогона и её итог. */
  check: RunCheck;
  permittedCount: number;
  deniedCount: number;
  gitlab: IntakeGitlabAccess;
  /** Кто сейчас работает: сам себе уведомление не шлёт. */
  meId: number | null;
  submitting: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'recheck'): void;
  (e: 'submit', payload: RejectSubmit): void;
}>();

const reasonKey = ref<RejectReasonKey | ''>('');
const note = ref('');
const closeGitlab = ref(true);
const notifyAuthor = ref(true);
const alsoRest = ref(false);

const tasks = (n: number): string => `${n} ${tp(n, ['задачу', 'задачи', 'задач'], ['task', 'tasks'])}`;
const hasLink = (i: IntakeItem): boolean => i.gitIssueUrl != null || i.gitIssueIid != null;
const hasGitlab = computed(() => {
  if (!props.item) return false;
  return hasLink(props.item) || ((props.wholeRun || alsoRest.value) && props.rest.some(hasLink));
});
const sourceLine = computed(() => {
  const item = props.item;
  if (!item) return '';
  const parts = [item.authorName ?? t('Автор не указан')];
  if (item.gitRepoPath && item.gitIssueIid != null) parts.push(`${item.gitRepoPath} #${item.gitIssueIid}`);
  parts.push(relativeAge(item.createdAt));
  return parts.join(' · ');
});
/** Почему сообщить некому; пусто — есть кому. */
const authorBlock = computed(() => {
  const item = props.item;
  if (!item || item.authorKind === 'integration' || item.authorId == null) return t('Автор не найден в ERP — сообщить некому.');
  return item.authorId === props.meId ? t('Эту задачу завели вы.') : '';
});
const title = computed(() => {
  if (!props.wholeRun) return t('Отклонить задачу');
  return props.check === 'ready' ? t('Отклонить весь прогон — {v0}', { v0: tasks(props.permittedCount) }) : t('Отклонить весь прогон');
});
const deniedText = computed(() => {
  const n = props.deniedCount;
  if (n === 0) return '';
  return props.permittedCount === 0
    ? t('У вас нет права менять эти задачи.')
    : t('Ещё {v0} {v1} в разборе: у вас нет права {v2} менять.', { v0: n, v1: tp(n, ['останется', 'останутся', 'останутся'], ['remains', 'remain']), v2: n === 1 ? t('её') : t('их') });
});
const canSubmit = computed(() => Boolean(reasonKey.value) && !props.submitting
  && (!props.wholeRun || (props.check === 'ready' && props.permittedCount > 0)));

watch(() => props.item?.id ?? null, (id) => {
  if (id == null) return;
  reasonKey.value = '';
  note.value = '';
  closeGitlab.value = true;
  notifyAuthor.value = true;
  alsoRest.value = false;
}, { immediate: true });

function submit(): void {
  if (!reasonKey.value || !canSubmit.value) return;
  emit('submit', {
    reasonKey: reasonKey.value,
    note: note.value.trim(),
    closeGitlab: hasGitlab.value && props.gitlab.available && closeGitlab.value,
    notifyAuthor: !authorBlock.value && notifyAuthor.value,
    alsoRest: props.wholeRun || alsoRest.value,
  });
}
</script>

<template>
  <Dialog :open="item != null" @update:open="(v) => { if (!v) emit('close'); }">
    <DialogContent class="sm:max-w-[520px]">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
      </DialogHeader>

      <div class="flex flex-col gap-4 text-sm">
        <div v-if="item" class="flex min-w-0 items-center gap-3">
          <PersonAvatar :name="item.authorName ?? '?'" :kind="item.authorKind" class="size-8 text-xs" />
          <div class="min-w-0">
            <p class="truncate text-xs text-muted-foreground">{{ sourceLine }}</p>
            <p class="break-words font-medium text-foreground">
              <span class="mr-1 font-mono text-xs text-muted-foreground">{{ taskKey }}</span>{{ item.title }}
            </p>
            <p v-if="wholeRun && rest.length > 0" class="text-xs text-muted-foreground"> {{ t('и ещё') }} {{ rest.length }} {{ tp(rest.length, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }} {{ t('этого прогона') }} </p>
          </div>
        </div>

        <fieldset>
          <legend class="mb-2 text-sm font-medium text-foreground"> {{ t('Причина') }}<span class="ml-0.5 text-destructive" aria-hidden="true">*</span>
          </legend>
          <div class="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2">
            <label
              v-for="r in REJECT_REASONS"
              :key="r.key"
              class="flex cursor-pointer items-center gap-2 text-sm text-foreground"
            >
              <input
                v-model="reasonKey"
                type="radio"
                name="intake-reject-reason"
                required
                :value="r.key"
                :data-test="`reject-reason-${r.key}`"
                class="size-4 accent-primary"
              />
              {{ t(r.label) }}
            </label>
          </div>
        </fieldset>

        <div class="flex flex-col gap-1.5">
          <Label for="intake-reject-note">{{ t('Пояснение') }}</Label>
          <Textarea
            id="intake-reject-note"
            v-model="note"
            data-test="reject-note"
            maxlength="3800"
            class="min-h-[88px]"
            :placeholder="t('Например: исправлено в версии от 10.12')"
          />
        </div>

        <div class="flex flex-col gap-3 border-t border-border pt-4">
          <div v-if="hasGitlab">
            <label class="flex items-center gap-2" :class="gitlab.available ? 'cursor-pointer' : 'text-muted-foreground'">
              <Checkbox
                :model-value="gitlab.available && closeGitlab"
                :disabled="!gitlab.available"
                :aria-describedby="gitlab.available ? undefined : 'intake-reject-gitlab-why'"
                data-test="reject-close-gitlab"
                @update:model-value="closeGitlab = $event === true"
              /> {{ t('Закрыть задачу в GitLab с этой причиной') }} </label>
            <p v-if="!gitlab.available" id="intake-reject-gitlab-why" data-test="reject-gitlab-why" class="mt-1 pl-6 text-xs text-muted-foreground"> {{ t('Недоступно:') }} {{ gitlab.reason ?? t('запись в GitLab выключена') }}{{ t('. В ERP задача отклонится, в GitLab останется открытой.') }} </p>
          </div>

          <div>
            <label class="flex items-center gap-2" :class="authorBlock ? 'text-muted-foreground' : 'cursor-pointer'">
              <Checkbox
                :model-value="!authorBlock && notifyAuthor"
                :disabled="Boolean(authorBlock)"
                :aria-describedby="authorBlock ? 'intake-reject-author-why' : undefined"
                data-test="reject-notify-author"
                @update:model-value="notifyAuthor = $event === true"
              /> {{ t('Сообщить автору') }} </label>
            <p v-if="authorBlock" id="intake-reject-author-why" class="mt-1 pl-6 text-xs text-muted-foreground">{{ authorBlock }}</p>
          </div>

          <div v-if="check !== 'none'" aria-live="polite">
            <p v-if="check === 'error'" data-test="reject-check-error" class="text-xs text-destructive"> {{ t('Не удалось проверить права на остальные задачи прогона.') }} <Button type="button" variant="link" size="xs" class="inline h-auto p-0 text-xs text-current underline" @click="emit('recheck')">{{ t('Повторить') }}</Button>
            </p>
            <p v-else-if="check === 'loading'" class="text-xs text-muted-foreground">{{ t('Проверяем права на остальные задачи прогона…') }}</p>
            <template v-else>
              <label v-if="!wholeRun && permittedCount > 0" class="flex cursor-pointer items-center gap-2">
                <Checkbox :model-value="alsoRest" data-test="reject-also-rest" @update:model-value="alsoRest = $event === true" /> {{ t('Отклонить так же') }} {{ permittedCount === 1 ? t('ещё') : t('остальные') }} {{ tasks(permittedCount) }} {{ t('этого прогона') }} </label>
              <p
                v-if="deniedText && (wholeRun || permittedCount > 0)"
                data-test="reject-denied"
                class="text-xs text-muted-foreground"
                :class="wholeRun ? '' : 'mt-1 pl-6'"
              >
                {{ deniedText }}
              </p>
            </template>
          </div>

          <p class="text-xs text-muted-foreground"> {{ t('Задача получит статус «Отменена» и уйдёт в «Отклонённые» — оттуда её можно вернуть.') }} </p>
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" size="default" :disabled="submitting" @click="emit('close')">{{ t('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" data-test="reject-submit" :disabled="!canSubmit" @click="submit">
          {{ submitting ? t('Отклоняем…') : t('Отклонить') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

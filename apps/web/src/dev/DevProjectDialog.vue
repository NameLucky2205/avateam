<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ProjectVisibilityInfo, ProjectVisibilityInput } from '@avateam/shared';
import { Loader2 } from '@/components/icons';
import { api, type Board } from '../api';
import { currentUser } from '../auth';
import { personLabel, type Person } from '../lib/people';
import { DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/sonner';
import CounterpartyPicker from '../records/CounterpartyPicker.vue';
import AssigneePicker from './AssigneePicker.vue';
import DevSelect from './DevSelect.vue';
import SettingsFrame from './SettingsFrame.vue';
import { avatarColor, initials } from './board-avatars';
import type { ProjectKind } from '../api/boards';
import {
  PROJECT_KIND_OPTIONS, normalizeTaskKey, suggestTaskKey, taskKeyProblem, type ProjectNode,
} from './project-code';
import { t, intlLocale } from '@/i18n';

const props = withDefaults(defineProps<{
  open: boolean;
  /** Видимость на странице «Настройки проекта», а не окном (GitLab #397). */
  inline?: boolean;
  projectId?: number | null;
  existingProjectNames?: string[];
  /** Проекты, в которые новый можно вложить. */
  projects?: ProjectNode[];
  /** Ключи задач, уже выданные проектам: подбор обходит их. */
  takenTaskKeys?: string[];
}>(), { projectId: null, existingProjectNames: () => [], projects: () => [], takenTaskKeys: () => [] });
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
  (e: 'created', result: { projectId: number; title: string; board: Board }): void;
  (e: 'saved', projectId: number): void;
}>();

const title = ref('');
const mode = ref<ProjectVisibilityInput['mode']>('private');
const selected = ref<number[]>([]);
const metadata = ref<ProjectVisibilityInfo | null>(null);
const people = ref<Person[]>([]);
const peopleLoading = ref(false);
const peopleError = ref('');
const peopleLoaded = ref(false);
const loading = ref(false);
const error = ref('');
const saving = ref(false);
// Проект и первая доска создаются двумя запросами. Если второй оборвался,
// повторяем только его: повторное «Создать» не должно оставлять дубли проекта.
const createdProjectId = ref<number | null>(null);
// Тип, родитель и ключ сохраняются отдельным запросом после создания проекта.
// Если он оборвался — поля остаются доступными: исправить и повторить.
const kind = ref<ProjectKind | ''>('');
const parentId = ref<number | ''>('');
const taskKeyRaw = ref('');
const settingsSaved = ref(false);
const taskKey = computed<string>({
  get: () => taskKeyRaw.value,
  set: (value) => { taskKeyRaw.value = value.toUpperCase().replace(/\s+/g, ''); },
});
const suggestedKey = computed(() => suggestTaskKey(title.value, props.takenTaskKeys));
const parentChoices = computed(() => [...props.projects].sort((a, b) => a.name.localeCompare(b.name, intlLocale())));
const kindOptions: ReadonlyArray<{ value: ProjectKind | ''; label: string }> = [
  { value: '', label: t('Не указано') },
  ...PROJECT_KIND_OPTIONS.map((o) => ({ value: o.value, label: `${t(o.label)} — ${t(o.hint).toLowerCase()}` })),
];
const parentOptions = computed<Array<{ value: number | ''; label: string }>>(() => [
  { value: '', label: t('Ни в какой — верхний уровень') },
  ...parentChoices.value.map((p) => ({ value: p.projectId, label: p.name })),
]);
// Карточка проекта при создании: описание, заказчик и участники (GitLab #372).
const SUMMARY_MAX = 1000;
const CUSTOMER_MAX = 200;
const summary = ref('');
const customer = ref('');
const customerId = ref<number | null>(null);
const customerTitle = ref<string | null>(null);
const members = ref<number[]>([]);
// Участники добавляются после создания проекта; при обрыве повтор добавляет только оставшихся.
const membersDone = ref<number[]>([]);
const memberChoices = computed(() => people.value.filter((person) =>
  person.status === 'active' && person.kind === 'staff' && person.type === 'user'));
function toggleMember(id: number): void {
  if (saving.value || createdProjectId.value != null) return;
  members.value = members.value.includes(id) ? members.value.filter((value) => value !== id) : [...members.value, id];
}
/** Кого из участников выбранная видимость оставит без доступа к проекту. */
const membersWithoutAccess = computed(() => {
  if (mode.value === 'all') return [];
  const me = ownerId.value;
  return members.value.filter((id) => id !== me && !(mode.value === 'selected' && selected.value.includes(id)));
});
const hasSettings = computed(() => kind.value !== '' || parentId.value !== '' || normalizeTaskKey(taskKeyRaw.value) !== null
  || summary.value.trim() !== '' || (customerId.value == null && customer.value.trim() !== ''));
const keyExample = computed(() => {
  const key = normalizeTaskKey(taskKeyRaw.value);
  return `${key && !taskKeyProblem(key) ? key : 'AVA'}-60408`;
});
let session = 0;
let peopleRequest = 0;

const editing = computed(() => props.projectId != null);
const canEdit = computed(() => !editing.value || metadata.value?.canManage === true);
const frozen = computed(() => saving.value || loading.value || !canEdit.value || createdProjectId.value != null);
const ownerId = computed(() => editing.value ? metadata.value?.ownerId : currentUser.value?.id);
const candidates = computed(() => people.value.filter((person) =>
  person.status === 'active' && person.kind === 'staff' && person.type === 'user' && person.id !== ownerId.value
));
const unavailable = computed(() => selected.value.filter((id) => !candidates.value.some((person) => person.id === id)));
const problem = computed(() => {
  if (!editing.value && taskKeyProblem(taskKeyRaw.value)) return taskKeyProblem(taskKeyRaw.value)!;
  if (!editing.value && summary.value.trim().length > SUMMARY_MAX) return t('Описание не длиннее {v0} знаков', { v0: SUMMARY_MAX });
  if (!editing.value && customerId.value == null && customer.value.trim().length > CUSTOMER_MAX) return t('Заказчик не длиннее {v0} знаков', { v0: CUSTOMER_MAX });
  if (createdProjectId.value != null) return '';
  if (loading.value || !canEdit.value) return '';
  if (!editing.value) {
    if (!title.value.trim()) return t('Назовите проект');
    if (props.existingProjectNames.some((name) => name.toLocaleLowerCase() === title.value.trim().toLocaleLowerCase())) {
      return t('Проект с таким названием уже есть');
    }
  }
  if (mode.value !== 'selected') return '';
  if (!peopleLoaded.value || peopleLoading.value || peopleError.value) return t('Дождитесь загрузки списка сотрудников');
  if (!selected.value.length) return t('Выберите хотя бы одного сотрудника');
  if (unavailable.value.length) return t('Уберите недоступных сотрудников из выбранных');
  return '';
});

function togglePerson(id: number): void {
  if (frozen.value) return;
  selected.value = selected.value.includes(id) ? selected.value.filter((value) => value !== id) : [...selected.value, id];
}

async function loadPeople(): Promise<void> {
  const request = ++peopleRequest;
  const activeSession = session;
  peopleLoading.value = true;
  peopleError.value = '';
  try {
    const result = await api.users();
    if (request !== peopleRequest || activeSession !== session || !props.open) return;
    people.value = result;
    peopleLoaded.value = true;
  } catch (reason) {
    if (request !== peopleRequest || activeSession !== session || !props.open) return;
    peopleError.value = reason instanceof Error ? reason.message : t('Не удалось загрузить сотрудников');
  } finally {
    if (request === peopleRequest && activeSession === session) peopleLoading.value = false;
  }
}

async function loadProject(activeSession = session): Promise<void> {
  if (props.projectId == null) return;
  loading.value = true;
  error.value = '';
  metadata.value = null;
  try {
    const project = await api.record(props.projectId);
    if (activeSession !== session || !props.open) return;
    title.value = project.title;
    metadata.value = project.projectVisibility ?? null;
    if (!metadata.value?.canManage) {
      error.value = t('У вас нет права менять видимость этого проекта');
      return;
    }
    mode.value = metadata.value.mode;
    selected.value = metadata.value.userIds.filter((id) => id !== metadata.value?.ownerId);
  } catch (reason) {
    if (activeSession !== session || !props.open) return;
    error.value = reason instanceof Error ? reason.message : t('Не удалось загрузить настройки проекта');
  } finally {
    if (activeSession === session) loading.value = false;
  }
}

watch(() => [props.open, props.projectId] as const, async ([open]) => {
  const activeSession = ++session;
  if (!open) return;
  error.value = '';
  peopleLoaded.value = false;
  people.value = [];
  if (createdProjectId.value == null) {
    title.value = '';
    mode.value = 'private';
    selected.value = [];
    metadata.value = null;
    kind.value = '';
    parentId.value = '';
    taskKeyRaw.value = '';
    settingsSaved.value = false;
    summary.value = '';
    customer.value = '';
    customerId.value = null;
    customerTitle.value = null;
    members.value = [];
    membersDone.value = [];
  }
  void loadPeople();
  if (editing.value) await loadProject(activeSession);
}, { immediate: true });

function changeOpen(value: boolean): void {
  if (!saving.value) emit('update:open', value);
}

async function save(): Promise<void> {
  if (saving.value || loading.value || !canEdit.value || problem.value) return;
  saving.value = true;
  error.value = '';
  let step: 'project' | 'settings' | 'members' | 'board' = 'project';
  const projectVisibility: ProjectVisibilityInput = {
    mode: mode.value,
    userIds: mode.value === 'selected' ? [...selected.value] : [],
  };
  try {
    if (props.projectId != null) {
      await api.updateRecord(props.projectId, { projectVisibility });
      toast.success(t('Видимость проекта сохранена'));
      emit('saved', props.projectId);
    } else {
      if (createdProjectId.value == null) {
        const project = await api.createRecord({
          objectTypeKey: 'project',
          title: title.value.trim(),
          projectVisibility,
          ...(customerId.value != null ? { counterpartyId: customerId.value } : {}),
        });
        createdProjectId.value = project.id;
        title.value = project.title;
      }
      const projectId = createdProjectId.value;
      if (hasSettings.value && !settingsSaved.value) {
        step = 'settings';
        await api.boards.saveProjectCode(projectId, {
          kind: kind.value === '' ? null : kind.value,
          isProduct: kind.value === 'internal',
          taskKey: normalizeTaskKey(taskKeyRaw.value),
          parentId: parentId.value === '' ? null : Number(parentId.value),
          codeMode: null, externalUrl: '', repoIds: [],
          ...(summary.value.trim() ? { summary: summary.value.trim() } : {}),
          ...(customerId.value == null && customer.value.trim() ? { customer: customer.value.trim() } : {}),
        });
        settingsSaved.value = true;
      }
      step = 'members';
      for (const userId of members.value) {
        if (membersDone.value.includes(userId)) continue;
        await api.addAssignee(projectId, userId, 'participant');
        membersDone.value = [...membersDone.value, userId];
      }
      step = 'board';
      const board = await api.boards.create({ name: t('Задачи'), kind: 'standard', projectId });
      emit('created', { projectId, title: title.value, board });
      createdProjectId.value = null;
      settingsSaved.value = false;
      membersDone.value = [];
      toast.success(t('Проект создан'));
    }
    emit('update:open', false);
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : t('Не удалось сохранить проект');
    error.value = createdProjectId.value == null ? message
      : step === 'members'
        ? t('Проект уже создан. Не удалось добавить участников: {v0}. Повторите — добавятся только оставшиеся.', { v0: message })
      : step === 'settings'
        ? t('Проект уже создан. Не удалось сохранить тип, ключ и вложенность: {v0}. Исправьте и повторите.', { v0: message })
        : t('Проект уже создан. Не удалось создать первую доску: {v0}. Повторите создание доски.', { v0: message });
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <SettingsFrame
    :open="open" :inline="inline" :title="editing ? t('Видимость проекта') : t('Новый проект')"
    content-class="max-h-[90vh] overflow-y-auto sm:max-w-xl"
    :sr-description="editing ? t('Выберите, кто сможет видеть проект, его доски и задачи') : t('Название, тип, ключ задач и кто видит проект')"
    @update:open="changeOpen"
  >
      <form class="space-y-4" @submit.prevent="save">
        <div v-if="loading" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем настройки проекта…') }} </div>
        <div v-else-if="editing && !inline" class="text-sm font-medium">{{ title }}</div>
        <div v-else-if="!editing" class="flex items-end gap-3">
          <!-- Значок проекта собирается из названия на глазах: так он будет выглядеть в шапке карточки. -->
          <span
            class="grid size-10 shrink-0 place-items-center rounded-xl text-sm font-bold text-white transition-colors"
            :class="title.trim() ? '' : 'bg-muted text-muted-foreground'"
            :style="title.trim() ? { backgroundColor: avatarColor(title.trim()) } : undefined"
            aria-hidden="true" data-test="project-create-badge"
          >{{ title.trim() ? initials(title.trim()) : '?' }}</span>
          <div class="min-w-0 flex-1 space-y-1.5">
            <Label for="dev-project-name">{{ t('Название проекта') }}</Label>
            <Input id="dev-project-name" v-model="title" :disabled="frozen" :placeholder="t('Название проекта')" autofocus />
          </div>
        </div>

        <fieldset v-if="!editing" :disabled="saving || settingsSaved" data-test="project-create-about" class="min-w-0 space-y-2">
          <legend class="mb-2 text-sm font-medium">{{ t('О проекте') }}</legend>
          <textarea
            v-model="summary" data-test="project-create-summary" rows="2" :maxlength="SUMMARY_MAX"
            :placeholder="t('Коротко: что это за проект и зачем он')" :aria-label="t('Описание проекта')"
            class="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary"
          ></textarea>
          <div class="space-y-1.5" data-test="project-create-customer-picker">
            <fieldset :disabled="frozen" class="min-w-0">
              <CounterpartyPicker v-model="customerId" v-model:title="customerTitle" />
            </fieldset>
            <input
              v-if="customerId == null"
              v-model="customer" data-test="project-create-customer" :maxlength="CUSTOMER_MAX"
              :placeholder="t('Или заказчик текстом, если нет в справочнике')" :aria-label="t('Заказчик проекта')"
              class="h-8 w-full rounded-md border border-border bg-background px-2 text-sm outline-none focus:border-primary"
            />
          </div>
        </fieldset>

        <!-- min-w-0: fieldset по умолчанию не уже своего содержимого, и длинное название проекта в списке «Входит в» распирало окно. -->
        <fieldset v-if="!editing" :disabled="saving || settingsSaved" data-test="project-create-settings" class="min-w-0 space-y-2">
          <legend class="mb-2 text-sm font-medium">{{ t('Что это за проект') }}</legend>
          <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm">
            <label for="dev-project-kind" class="text-muted-foreground">{{ t('Тип') }}</label>
            <DevSelect
              id="dev-project-kind" v-model="kind" :options="kindOptions" :disabled="saving || settingsSaved"
              data-test="project-create-kind" :aria-label="t('Тип')"
              class="h-8 w-full min-w-0 border-control bg-background px-2 text-sm shadow-none"
            />
            <template v-if="parentChoices.length">
              <label for="dev-project-parent" class="text-muted-foreground">{{ t('Входит в') }}</label>
              <DevSelect
                id="dev-project-parent" v-model="parentId" :options="parentOptions" :disabled="saving || settingsSaved"
                data-test="project-create-parent" :aria-label="t('Входит в')"
                class="h-8 w-full min-w-0 border-control bg-background px-2 text-sm shadow-none"
              />
            </template>
            <label for="dev-project-key" class="text-muted-foreground">{{ t('Ключ задач') }}</label>
            <div class="flex flex-wrap items-center gap-2">
              <input id="dev-project-key" v-model="taskKey" data-test="project-create-key" maxlength="6" autocomplete="off" spellcheck="false"
                :placeholder="suggestedKey ?? 'AVA'"
                class="h-8 w-24 rounded-md border border-border bg-background px-2 font-mono text-sm uppercase outline-none focus:border-primary" />
              <Button
                v-if="suggestedKey && !taskKeyRaw"
                type="button"
                variant="outline"
                size="xs"
                data-test="project-create-key-suggest"
                class="h-auto min-h-6 rounded px-2 py-1 text-xs font-normal text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
                @click="taskKey = suggestedKey ?? ''"
              >{{ t('Взять') }} {{ suggestedKey }}</Button>
              <span class="text-xs text-muted-foreground" data-test="project-create-key-hint">{{ t('Задачи:') }} {{ keyExample }}</span>
            </div>
          </div>
          <p class="text-xs text-muted-foreground">{{ t('Всё это можно задать и поменять позже в карточке проекта.') }}</p>
        </fieldset>

        <fieldset v-if="!editing" :disabled="saving || createdProjectId != null" data-test="project-create-members" class="min-w-0 space-y-2">
          <legend class="mb-2 text-sm font-medium">{{ t('Участники') }}</legend>
          <p v-if="peopleLoading" role="status" class="text-xs text-muted-foreground">{{ t('Загружаем сотрудников…') }}</p>
          <template v-else-if="peopleLoaded">
            <AssigneePicker :people="memberChoices" :selected="members" :placeholder="t('Кто работает над проектом')" :aria-label="t('Выбрать участников проекта')" @toggle="toggleMember" />
            <div v-if="members.length" class="flex flex-wrap gap-1.5" :aria-label="t('Участники проекта')">
              <Button
                v-for="id in members"
                :key="id"
                type="button"
                variant="outline"
                size="xs"
                data-test="project-create-member"
                class="h-auto min-h-6 rounded-md px-2 py-1 text-xs font-normal shadow-none motion-safe:active:translate-y-0"
                @click="toggleMember(id)"
              >
                {{ people.find((person) => person.id === id) ? personLabel(people.find((person) => person.id === id)!) : t('Сотрудник №{v0}', { v0: id }) }} ×
              </Button>
            </div>
          </template>
          <p class="text-xs text-muted-foreground">{{ t('Участники видны на вкладке «Команда» карточки проекта. Состав можно поменять позже.') }}</p>
          <p v-if="membersWithoutAccess.length" data-test="project-create-members-warning" class="text-xs text-status-warning-fg">
            {{ membersWithoutAccess.length === 1 ? t('Один участник не увидит') : t('Участников, которые не увидят проект: {v0}. Они не увидят', { v0: membersWithoutAccess.length }) }} {{ t('проект при выбранной видимости — откройте проект всем или добавьте их в «Выбранным людям».') }} </p>
        </fieldset>

        <fieldset v-if="canEdit && !loading" :disabled="frozen" class="min-w-0 space-y-2">
          <legend class="mb-2 text-sm font-medium">{{ t('Кто видит проект') }}</legend>
          <label class="flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
            <span class="relative inline-flex size-6 shrink-0 items-center justify-center">
              <input v-model="mode" type="radio" name="dev-project-visibility" value="all" class="peer absolute inset-0 size-6 cursor-pointer opacity-0" />
              <span aria-hidden="true" class="grid size-4 place-items-center rounded-full border border-control bg-surface-card transition-colors peer-checked:border-primary peer-focus-visible:focus-ring after:size-2 after:rounded-full after:bg-primary after:opacity-0 peer-checked:after:opacity-100"></span>
            </span> {{ t('Всем сотрудникам') }} </label>
          <label class="flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
            <span class="relative inline-flex size-6 shrink-0 items-center justify-center">
              <input v-model="mode" type="radio" name="dev-project-visibility" value="private" class="peer absolute inset-0 size-6 cursor-pointer opacity-0" />
              <span aria-hidden="true" class="grid size-4 place-items-center rounded-full border border-control bg-surface-card transition-colors peer-checked:border-primary peer-focus-visible:focus-ring after:size-2 after:rounded-full after:bg-primary after:opacity-0 peer-checked:after:opacity-100"></span>
            </span> {{ t('Только мне') }} </label>
          <label class="flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
            <span class="relative inline-flex size-6 shrink-0 items-center justify-center">
              <input v-model="mode" type="radio" name="dev-project-visibility" value="selected" class="peer absolute inset-0 size-6 cursor-pointer opacity-0" />
              <span aria-hidden="true" class="grid size-4 place-items-center rounded-full border border-control bg-surface-card transition-colors peer-checked:border-primary peer-focus-visible:focus-ring after:size-2 after:rounded-full after:bg-primary after:opacity-0 peer-checked:after:opacity-100"></span>
            </span> {{ t('Выбранным людям') }} </label>
          <div v-if="mode === 'selected'" class="space-y-2 pt-1">
            <p v-if="peopleLoading" role="status" class="text-xs text-muted-foreground">{{ t('Загружаем сотрудников…') }}</p>
            <div v-else-if="peopleError" class="space-y-1">
              <p role="alert" class="text-xs text-destructive">{{ t('Не удалось загрузить сотрудников:') }} {{ peopleError }}</p>
              <Button type="button" size="sm" variant="outline" @click="loadPeople">{{ t('Повторить загрузку') }}</Button>
            </div>
            <template v-else-if="peopleLoaded">
              <AssigneePicker :people="candidates" :selected="selected" :placeholder="t('Выбрать сотрудников')" :aria-label="t('Выбрать сотрудников с доступом к проекту')" @toggle="togglePerson" />
              <div v-if="selected.length" class="flex flex-wrap gap-1.5" :aria-label="t('Сотрудники с доступом')">
                <Button
                  v-for="id in selected"
                  :key="id"
                  type="button"
                  variant="outline"
                  size="xs"
                  class="h-auto min-h-6 rounded-md px-2 py-1 text-xs font-normal shadow-none motion-safe:active:translate-y-0"
                  :aria-label="t('Убрать доступ: {v0}', { v0: people.find((person) => person.id === id) ? personLabel(people.find((person) => person.id === id)!) : t('недоступный сотрудник №{v0}', { v0: id }) })"
                  @click="togglePerson(id)"
                >
                  {{ people.find((person) => person.id === id) ? personLabel(people.find((person) => person.id === id)!) : t('Недоступный сотрудник №{v0}', { v0: id }) }} ×
                </Button>
              </div>
              <p v-if="!candidates.length" class="text-xs text-muted-foreground">{{ t('Нет доступных сотрудников для выбора') }}</p>
            </template>
            <p class="text-xs text-muted-foreground">{{ t('Автор проекта всегда сохраняет доступ.') }}</p>
          </div>
        </fieldset>

        <p class="text-xs text-muted-foreground">{{ t('Видимость действует на проект, его доски и задачи. Её можно изменить позже.') }}</p>
        <p v-if="createdProjectId != null" class="text-xs text-muted-foreground">{{ t('Проект создан с выбранной видимостью. Осталось создать доску «Задачи».') }}</p>
        <p v-if="problem" class="text-xs text-muted-foreground">{{ problem }}</p>
        <div v-if="error" class="space-y-2">
          <p role="alert" class="text-sm text-destructive">{{ error }}</p>
          <Button v-if="editing && !metadata && !loading" type="button" size="sm" variant="outline" @click="loadProject()">{{ t('Повторить загрузку настроек') }}</Button>
        </div>
        <component :is="inline ? 'div' : DialogFooter" :class="inline ? 'flex justify-end gap-2 border-t border-border pt-3' : undefined">
          <Button v-if="!inline" type="button" variant="ghost" size="default" :disabled="saving" @click="changeOpen(false)">{{ t('Отмена') }}</Button>
          <Button type="submit" variant="default" size="default" :disabled="saving || loading || !canEdit || !!problem">
            <Loader2 v-if="saving" class="mr-2 size-4 animate-spin" />
            {{ createdProjectId != null ? (hasSettings && !settingsSaved ? t('Сохранить и создать доску') : t('Создать доску')) : editing ? t('Сохранить') : t('Создать проект') }}
          </Button>
        </component>
      </form>
  </SettingsFrame>
</template>

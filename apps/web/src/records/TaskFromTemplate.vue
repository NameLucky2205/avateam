<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { currentUser, token } from '../auth';
import { personLabel, pickerGroups, type Person } from '../lib/people';
import { taskSettingsRequest, type TaskTemplate } from '../tasks/task-settings-api';
import PersonPickMenu from './PersonPickMenu.vue';
import { t as tr } from '@/i18n';

const props = defineProps<{ parentId: number; projectId: number | null; people: Person[] }>();
const emit = defineEmits<{ created: [] }>();
const open = ref(false);
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const templates = ref<TaskTemplate[]>([]);
const selectedId = ref<TaskTemplate['id'] | null>(null);
const selected = computed(() => templates.value.find(t => t.id === selectedId.value));
const title = ref('');
const dueAt = ref('');
const assigneeIds = ref<number[]>([]);
// Группировка нужна только для поиска. Ответственным становится первый выбранный.
const available = computed(() => new Map(pickerGroups(props.people)
  .flatMap(group => group.people).map(person => [person.id, person] as const)));
const assignees = computed(() => assigneeIds.value.map(id => available.value.get(id))
  .filter((person): person is Person => !!person));
const bug = ref({ steps: '', expected: '', actual: '', evidence: '' });
const isBug = computed(() => selected.value?.body.preset === 'bug');
const ready = computed(() => !!selected.value && !!title.value.trim() && !!dueAt.value && assignees.value.length > 0
  && (!isBug.value || (!!bug.value.steps.trim() && !!bug.value.expected.trim())));
let generation = 0;

function reset() {
  generation++;
  open.value = false;
  loading.value = saving.value = false;
  templates.value = [];
  selectedId.value = null;
  title.value = dueAt.value = error.value = '';
  bug.value = { steps: '', expected: '', actual: '', evidence: '' };
  assigneeIds.value = [];
}

watch([token, () => currentUser.value?.id, () => props.parentId, () => props.projectId], reset, { flush: 'sync' });
onBeforeUnmount(reset);

async function setOpen(value: boolean) {
  if (saving.value) return;
  reset();
  if (!value || !token.value || !currentUser.value || currentUser.value.isStaff === false) return;
  const request = generation;
  open.value = loading.value = true;
  const me = currentUser.value.id;
  if (available.value.has(me)) assigneeIds.value = [me];
  const query = new URLSearchParams({ parentId: String(props.parentId) });
  if (props.projectId !== null) query.set('projectId', String(props.projectId));
  try {
    const list = await taskSettingsRequest<TaskTemplate[]>(`templates?${query}`);
    if (request === generation) templates.value = list;
  } catch (e) {
    if (request === generation) error.value = e instanceof Error ? e.message : tr('Не удалось загрузить шаблоны');
  } finally { if (request === generation) loading.value = false; }
}

function pickTemplate(value: unknown): void {
  const match = templates.value.find((item) => String(item.id) === String(value));
  selectedId.value = match ? match.id : null;
}

watch(selected, template => {
  title.value = template?.body.title ?? '';
  bug.value = { steps: '', expected: '', actual: '', evidence: '' };
});

async function create() {
  if (!open.value || !selected.value || !ready.value || saving.value || !token.value) return;
  const request = generation;
  saving.value = true;
  error.value = '';
  try {
    const result = await taskSettingsRequest<{ id: number; created: number }>(`templates/${selected.value.id}/create`, 'POST', {
      parentId: props.parentId, projectId: props.projectId, title: title.value.trim(), dueAt: dueAt.value,
      assigneeIds: assignees.value.map(person => person.id),
      ...(isBug.value ? { bug: { ...bug.value } } : {}),
    });
    if (request !== generation) return;
    reset();
    toast.success(tr('Создана задача №{v0}', { v0: result.id }));
    emit('created');
  } catch (e) {
    if (request === generation) error.value = e instanceof Error ? e.message : tr('Не удалось создать задачу');
  } finally { if (request === generation) saving.value = false; }
}
</script>

<template>
  <Dialog :open="open" @update:open="setOpen">
    <DialogTrigger as-child>
      <Button type="button" size="sm" variant="outline" class="h-8"> {{ tr('Из шаблона') }} </Button>
    </DialogTrigger>
    <DialogContent class="max-w-[min(30rem,calc(100vw-2rem))]">
      <DialogHeader><DialogTitle>{{ tr('Подзадача из шаблона') }}</DialogTitle></DialogHeader>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <p v-if="loading" role="status" class="text-sm text-muted-foreground">{{ tr('Загружаем шаблоны…') }}</p>
      <p v-else-if="!error && !templates.length" class="text-sm">{{ tr('Нет доступных шаблонов') }}</p>
      <form v-if="templates.length" class="grid min-w-0 gap-3 text-sm" @submit.prevent.stop="create">
        <fieldset :disabled="saving" class="grid min-w-0 gap-3">
          <div class="grid min-w-0 gap-1">
            <span>{{ tr('Шаблон') }}</span>
            <Select
              :model-value="selectedId != null ? String(selectedId) : ''"
              :disabled="saving"
              @update:model-value="pickTemplate"
            >
              <SelectTrigger :aria-label="tr('Шаблон')">
                <SelectValue :placeholder="tr('Выберите шаблон')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="t in templates" :key="t.id" :value="String(t.id)">{{ t.name }}{{ t.projectId ? tr(' · проект') : '' }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <template v-if="selected">
            <label class="grid gap-1">{{ tr('Название задачи') }}<Input v-model="title" required maxlength="300" /></label>
            <label class="grid gap-1">{{ tr('Срок') }}<Input v-model="dueAt" type="date" required /></label>
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="w-full">{{ tr('Исполнители') }}</span>
              <span v-if="assignees.length" class="w-full break-words text-xs text-muted-foreground">{{ tr('Ответственный —') }} {{ personLabel(assignees[0]!) }}</span>
              <span v-if="!assignees.length" class="w-full text-xs text-muted-foreground">{{ people.length ? tr('Выберите хотя бы одного исполнителя') : tr('Не удалось загрузить список сотрудников. Откройте карточку заново.') }}</span>
              <Button v-for="person in assignees" :key="person.id" variant="secondary" class="max-w-full" size="sm" type="button"
                :aria-label="tr('Снять исполнителя ') + personLabel(person)" @click="assigneeIds = assigneeIds.filter(id => id !== person.id)">
                <span class="truncate">{{ personLabel(person) }}</span> ×
              </Button>
              <PersonPickMenu :people="people" :exclude="assigneeIds" :title="tr('Добавить исполнителя')" @pick="assigneeIds.push($event)">
                <Button type="button" size="sm" variant="outline" :disabled="assigneeIds.length >= 50">{{ tr('Добавить исполнителя') }}</Button>
              </PersonPickMenu>
            </div>
            <p v-if="selected.body.children.length" class="text-xs text-muted-foreground">{{ tr('Подзадачи шаблона получат тот же срок и тех же исполнителей.') }}</p>
            <template v-if="isBug">
              <label class="grid gap-1">{{ tr('Шаги воспроизведения') }}<Textarea v-model="bug.steps" required maxlength="10000" /></label>
              <label class="grid gap-1">{{ tr('Ожидаемый результат') }}<Textarea v-model="bug.expected" required maxlength="10000" /></label>
              <label class="grid gap-1">{{ tr('Фактический результат') }}<Textarea v-model="bug.actual" maxlength="10000" /></label>
              <label class="grid gap-1">{{ tr('Подтверждение') }}<Textarea v-model="bug.evidence" maxlength="10000" /></label>
            </template>
          </template>
          <div class="flex justify-end gap-2">
            <Button type="button" variant="ghost" @click="setOpen(false)">{{ tr('Отмена') }}</Button>
            <Button type="submit" :disabled="!ready || saving">{{ saving ? tr('Создаём…') : tr('Создать') }}</Button>
          </div>
        </fieldset>
      </form>
    </DialogContent>
  </Dialog>
</template>

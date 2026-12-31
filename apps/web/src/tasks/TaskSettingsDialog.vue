<script setup lang="ts">
import { computed, ref, toRaw, watch } from 'vue';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { openConfirmDialog } from '@/lib/confirm-dialog';
import { currentUser } from '../auth';
import { taskSettingsRequest, type CompletionPolicies, type CompletionPolicy, type TaskTemplate, type TaskTemplateNode } from './task-settings-api';
import TaskTemplateNodeEditor from './TaskTemplateNodeEditor.vue';
import TaskRecordPicker from './TaskRecordPicker.vue';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (event: 'update:open', value: boolean): void; (event: 'created', id: number): void }>();
const open = computed({ get: () => props.open, set: (value: boolean) => emit('update:open', value) });
const admin = computed(() => ['owner', 'admin'].includes(currentUser.value?.role ?? ''));
const tab = ref<'templates' | 'completion'>('templates');
const templates = ref<TaskTemplate[]>([]);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const name = ref('');
const draftBody = ref<TaskTemplateNode>({ title: '', checklist: [], children: [] });
const editingId = ref<number | null>(null);
const dueAt = ref('');
const projectIds = ref<number[]>([]);
const projectId = computed(() => projectIds.value[0] ?? null);
const projectOnly = ref(false);
const selectedId = ref<TaskTemplate['id'] | null>(null);
const taskTitle = ref('');
const bug = ref({ steps: '', expected: '', actual: '', evidence: '' });
let generation = 0;
const policies = ref<CompletionPolicies>({ types: {}, projects: {} });
const policyScope = ref<'types' | 'projects'>('types');
const policyProjectId = ref('');
const policyProjectIds = ref<number[]>([]);
const policy = ref<CompletionPolicy>({ children: 'confirm', checklist: 'allow' });

async function load(): Promise<void> {
  const request = ++generation;
  loading.value = true; error.value = ''; templates.value = [];
  try {
    const path = projectId.value == null ? 'templates' : `templates?projectId=${projectId.value}`;
    const list = await taskSettingsRequest<TaskTemplate[]>(path);
    if (request !== generation) return;
    templates.value = list;
    if (admin.value) {
      const result = await taskSettingsRequest<CompletionPolicies>('completion-policies');
      if (request !== generation) return;
      policies.value = result;
      selectPolicy();
    }
  } catch (e) {
    if (request === generation) error.value = e instanceof Error ? e.message : t('Не удалось загрузить настройки');
  } finally { if (request === generation) loading.value = false; }
}
watch([() => props.open, projectId], ([visible]) => {
  selectedId.value = null;
  reset();
  if (visible) void load();
  else generation++;
}, { immediate: true });

function selectPolicy(): void {
  const selected = policyScope.value === 'types' ? policies.value.types.task : policies.value.projects[policyProjectId.value];
  policy.value = { ...(selected ?? policies.value.types.task ?? { children: 'confirm', checklist: 'allow' }) };
}
watch([policyScope, policyProjectId], selectPolicy);
watch(policyProjectIds, (ids) => { policyProjectId.value = ids[0] != null ? String(ids[0]) : ''; });

function reset(): void {
  editingId.value = null; name.value = '';
  projectOnly.value = projectId.value != null;
  draftBody.value = { title: '', checklist: [], children: [] };
}
function edit(template: TaskTemplate): void {
  selectedId.value = null;
  editingId.value = typeof template.id === 'number' ? template.id : null;
  projectOnly.value = editingId.value == null ? projectId.value != null : template.projectId != null;
  name.value = template.name; draftBody.value = structuredClone(toRaw(template.body));
}
function cleanNode(node: TaskTemplateNode): TaskTemplateNode {
  return { ...node, checklist: node.checklist.map((text) => text.trim()).filter(Boolean), children: node.children.map(cleanNode) };
}
async function save(): Promise<void> {
  if (busy.value || !name.value.trim() || !draftBody.value.title.trim()) return;
  busy.value = true;
  try {
    const body = cleanNode(draftBody.value);
    await taskSettingsRequest(editingId.value == null ? 'templates' : `templates/${editingId.value}`,
      editingId.value == null ? 'POST' : 'PUT', { name: name.value, body, projectId: projectOnly.value ? projectId.value : null });
    reset(); await load(); toast.success(t('Шаблон сохранён'));
  } catch (e) { toast.error(e instanceof Error ? e.message : t('Не удалось сохранить шаблон')); }
  finally { busy.value = false; }
}
function choose(template: TaskTemplate): void {
  taskTitle.value = template.body.title;
  bug.value = { steps: '', expected: '', actual: '', evidence: '' };
  selectedId.value = template.id;
}

async function create(template: TaskTemplate): Promise<void> {
  if (busy.value || !currentUser.value || !dueAt.value || !taskTitle.value.trim()) return;
  busy.value = true;
  try {
    const result = await taskSettingsRequest<{ id: number; created: number }>(`templates/${template.id}/create`, 'POST', {
      title: taskTitle.value.trim(), dueAt: dueAt.value, assigneeIds: [currentUser.value.id], projectId: projectId.value,
      ...(template.body.preset === 'bug' ? { bug: bug.value } : {}),
    });
    toast.success(t('Создано задач: {v0}. Исполнитель — вы', { v0: result.created }));
    emit('created', result.id); open.value = false;
  } catch (e) { toast.error(e instanceof Error ? e.message : t('Не удалось создать задачи')); }
  finally { busy.value = false; }
}
async function remove(template: TaskTemplate): Promise<void> {
  if (!(await openConfirmDialog({
    title: t('Удалить шаблон «{v0}»?', { v0: template.name }),
    message: t('Созданные задачи останутся.'),
    confirmLabel: t('Удалить'),
    destructive: true,
  }))) return;
  busy.value = true;
  try {
    const scope = template.projectId ? `?projectId=${template.projectId}` : '';
    await taskSettingsRequest(`templates/${template.id}${scope}`, 'DELETE'); await load();
  }
  catch (e) { toast.error(e instanceof Error ? e.message : t('Не удалось удалить шаблон')); }
  finally { busy.value = false; }
}
async function savePolicy(inherit = false): Promise<void> {
  const key = policyScope.value === 'types' ? 'task' : policyProjectId.value;
  if (!key) { toast.error(t('Укажите номер проекта')); return; }
  busy.value = true;
  try {
    policies.value = await taskSettingsRequest<CompletionPolicies>(
      `completion-policies/${policyScope.value}/${key}`,
      inherit ? 'DELETE' : 'PUT',
      inherit ? undefined : policy.value,
    );
    selectPolicy(); toast.success(t('Правило завершения сохранено'));
  } catch (e) { toast.error(e instanceof Error ? e.message : t('Не удалось сохранить правило')); }
  finally { busy.value = false; }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>{{ t('Шаблоны и правила задач') }}</DialogTitle></DialogHeader>
      <div class="flex gap-2"><Button size="sm" :variant="tab === 'templates' ? 'default' : 'outline'" @click="tab = 'templates'">{{ t('Шаблоны') }}</Button><Button v-if="admin" size="sm" :variant="tab === 'completion' ? 'default' : 'outline'" @click="tab = 'completion'">{{ t('Завершение задач') }}</Button></div>
      <div v-if="tab === 'templates'" class="space-y-2">
        <p class="text-xs text-muted-foreground">{{ t('Выберите проект, чтобы увидеть его шаблоны и создать в нём задачи.') }}</p>
        <fieldset :disabled="busy">
          <TaskRecordPicker v-model="projectIds" :types="['project']" :label="t('Проект, если нужен')" />
        </fieldset>
      </div>
      <p v-if="loading" role="status" class="text-sm text-muted-foreground">{{ t('Загрузка…') }}</p>
      <p v-else-if="error" role="alert" class="text-sm text-destructive">{{ error }} <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-sm text-destructive underline" @click="load">{{ t('Повторить') }}</Button></p>
      <div v-else-if="tab === 'templates'" class="space-y-4">
        <div v-for="template in templates" :key="template.id" data-test="template-card" class="flex flex-wrap items-center gap-2 rounded-md border p-3">
          <div class="min-w-0 basis-full sm:min-w-44 sm:basis-0 sm:grow" data-test="template-meta">
            <p class="break-words font-medium">{{ template.name }}</p>
            <p class="text-xs text-muted-foreground">
              {{ typeof template.id === 'string' ? t('Готовый шаблон') : (template.projectId ? t('Проект') : t('Аккаунт')) + ' · №' + template.id }} {{ t('· подзадач') }} {{ template.body.children.length }}
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2" data-test="template-actions">
            <Button size="sm" :disabled="busy" :data-test="`use-template-${template.id}`" @click="choose(template)">{{ t('Использовать') }}</Button>
            <Button v-if="typeof template.id === 'string'" size="sm" variant="ghost" :disabled="busy" @click="edit(template)">{{ t('Настроить копию') }}</Button>
            <template v-else-if="admin || template.createdBy === currentUser?.id">
              <Button size="sm" variant="ghost" :disabled="busy" @click="edit(template)">{{ t('Изменить') }}</Button>
              <Button size="sm" variant="ghost" :disabled="busy" @click="remove(template)">{{ t('Удалить') }}</Button>
            </template>
          </div>
          <div v-if="selectedId === template.id" class="w-full space-y-2 border-t pt-3">
            <Label for="task-title">{{ t('Название задачи') }}</Label>
            <Input id="task-title" v-model="taskTitle" maxlength="300" />
            <Label for="template-due">{{ t('Срок задач · исполнитель — вы') }}</Label>
            <Input id="template-due" v-model="dueAt" type="date" />
            <template v-if="template.body.preset === 'bug'">
              <Label for="bug-steps">{{ t('Шаги воспроизведения') }}</Label>
              <Textarea id="bug-steps" v-model="bug.steps" required maxlength="10000" />
              <Label for="bug-expected">{{ t('Ожидаемый результат') }}</Label>
              <Textarea id="bug-expected" v-model="bug.expected" required maxlength="10000" />
              <Label for="bug-actual">{{ t('Фактический результат') }}</Label>
              <Textarea id="bug-actual" v-model="bug.actual" maxlength="10000" />
              <Label for="bug-evidence">{{ t('Доказательства или ссылки') }}</Label>
              <Textarea id="bug-evidence" v-model="bug.evidence" maxlength="10000" />
            </template>
            <ul v-if="template.body.checklist.length" class="list-inside list-disc text-xs text-muted-foreground">
              <li v-for="(item, index) in template.body.checklist" :key="index">{{ item }}</li>
            </ul>
            <Button
              data-test="create-from-template"
              :disabled="busy || !dueAt || !taskTitle.trim() || (template.body.preset === 'bug' && (!bug.steps.trim() || !bug.expected.trim()))"
              @click="create(template)"
            >{{ t('Создать задачи') }}</Button>
            <Button variant="ghost" :disabled="busy" @click="selectedId = null">{{ t('Отмена') }}</Button>
          </div>
        </div>
        <div class="space-y-2 rounded-md border p-3">
          <h3 class="font-medium">{{ editingId ? t('Изменить шаблон') : t('Новый шаблон') }}</h3>
          <p v-if="draftBody.preset === 'bug'" class="text-xs text-muted-foreground">{{ t('При создании задачи потребуется заполнить шаги и ожидаемый результат.') }}</p>
          <Label for="template-scope">{{ t('Кому доступен шаблон') }}</Label>
          <Select
            :model-value="projectOnly ? 'project' : 'account'"
            :disabled="editingId != null || busy"
            @update:model-value="(v) => { projectOnly = v === 'project'; }"
          >
            <SelectTrigger id="template-scope" :aria-label="t('Кому доступен шаблон')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="account">{{ t('Всем сотрудникам аккаунта') }}</SelectItem>
              <SelectItem v-if="projectId" value="project">{{ t('Только в выбранном проекте') }}</SelectItem>
            </SelectContent>
          </Select>
          <Label for="template-name">{{ t('Название шаблона') }}</Label><Input id="template-name" v-model="name" maxlength="120" />
          <TaskTemplateNodeEditor v-model="draftBody" />
          <div class="flex gap-2"><Button :disabled="busy || !name.trim() || !draftBody.title.trim()" @click="save">{{ t('Сохранить шаблон') }}</Button><Button v-if="editingId || draftBody.preset" variant="ghost" @click="reset">{{ t('Отмена') }}</Button></div>
        </div>
      </div>
      <div v-else class="space-y-3">
        <p class="text-xs text-muted-foreground">{{ t('Правило проекта имеет приоритет над правилом типа. Без настройки сохраняется подтверждение закрытия подзадач.') }}</p>
        <Label for="completion-scope">{{ t('Где действует правило') }}</Label>
        <Select
          :model-value="policyScope"
          @update:model-value="(v) => { if (v === 'types' || v === 'projects') policyScope = v; }"
        >
          <SelectTrigger id="completion-scope" :aria-label="t('Где действует правило')">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="types">{{ t('Все задачи') }}</SelectItem>
            <SelectItem value="projects">{{ t('Выбранный проект') }}</SelectItem>
          </SelectContent>
        </Select>
        <TaskRecordPicker v-if="policyScope === 'projects'" v-model="policyProjectIds" :types="['project']" :label="t('Проект')" />
        <Label for="completion-children">{{ t('Открытые подзадачи') }}</Label>
        <Select
          :model-value="policy.children"
          @update:model-value="(v) => { if (v === 'confirm' || v === 'block' || v === 'allow') policy.children = v; }"
        >
          <SelectTrigger id="completion-children" :aria-label="t('Открытые подзадачи')">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="confirm">{{ t('Предлагать завершить вместе') }}</SelectItem>
            <SelectItem value="block">{{ t('Запрещать закрытие родителя') }}</SelectItem>
            <SelectItem value="allow">{{ t('Разрешать закрыть только родителя') }}</SelectItem>
          </SelectContent>
        </Select>
        <Label for="completion-checklist">{{ t('Незавершённый чек-лист') }}</Label>
        <Select
          :model-value="policy.checklist"
          @update:model-value="(v) => { if (v === 'allow' || v === 'block') policy.checklist = v; }"
        >
          <SelectTrigger id="completion-checklist" :aria-label="t('Незавершённый чек-лист')">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="allow">{{ t('Разрешать закрытие') }}</SelectItem>
            <SelectItem value="block">{{ t('Запрещать закрытие до выполнения всех пунктов') }}</SelectItem>
          </SelectContent>
        </Select>
        <div class="flex gap-2"><Button :disabled="busy" @click="savePolicy()">{{ t('Сохранить правило') }}</Button><Button :disabled="busy" variant="outline" @click="savePolicy(true)">{{ t('Сбросить к наследуемому') }}</Button></div>
      </div>
    </DialogContent>
  </Dialog>
</template>

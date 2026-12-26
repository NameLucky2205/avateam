<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { req } from '../http';
import { confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import RunsList from './RunsList.vue';
import type { WorkflowRun } from './workflow-types';

const props = defineProps<{ projectId: number }>();
const fields = { priority: 'Приоритет', severity: 'Критичность', component: 'Компонент', environment: 'Окружение' };
const events = { created: 'Задача создана', field_changed: 'Изменилось поле', schedule: 'По расписанию' };
const actions = { set_field: 'Изменить поле', create_record: 'Создать задачу', notify: 'Уведомить меня', http_request: 'Вызвать вебхук' };
const schedules: Record<string, string> = {
  '1h': 'Каждый час', '0 9 * * *': 'Каждый день в 9:00', '0 9 * * 1-5': 'По будням в 9:00', '0 9 * * 1': 'По понедельникам в 9:00',
};
type Field = keyof typeof fields;
type Rule = {
  id: number; name: string; active: boolean;
  trigger: { projectId: number; type: 'record_event' | 'schedule'; event?: 'created' | 'field_changed'; fieldKey?: Field; cron?: string; targetTaskId?: number };
  steps: Array<{ type: keyof typeof actions; config: Record<string, unknown> }>;
};
function draftOf(rule?: Rule) {
  const trigger = rule?.trigger;
  const step = rule?.steps[0];
  const config = step?.config ?? {};
  return {
    id: rule?.id, name: rule?.name ?? '', active: rule?.active ?? true,
    event: (trigger?.type === 'schedule' ? 'schedule' : trigger?.event ?? 'created') as keyof typeof events,
    fieldKey: trigger?.fieldKey ?? 'severity', cron: trigger?.cron ?? '0 9 * * *',
    targetTaskId: trigger?.targetTaskId, action: step?.type ?? 'notify',
    field: (config.fieldKey ?? 'priority') as Field, value: String(config.value ?? '2'),
    title: String(config.title ?? ''), dueInDays: Number(config.dueInDays ?? 1),
    text: String(config.text ?? ''), url: String(config.url ?? ''),
  };
}

const list = ref<Rule[]>([]);
const draft = ref<ReturnType<typeof draftOf> | null>(null);
const journal = ref<Rule | null>(null);
const runs = ref<WorkflowRun[]>([]);
const total = ref(0);
const busy = ref(false);
const error = ref('');
const endpoint = (suffix = '') => `/api/workflows${suffix}?projectId=${props.projectId}`;

async function request(action: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try { await action(); }
  catch (e) { error.value = e instanceof Error ? e.message : 'Не удалось выполнить запрос'; }
  finally { busy.value = false; }
}

onMounted(() => request(async () => { list.value = await req<Rule[]>(endpoint()); }));

function back(): void {
  draft.value = null; journal.value = null; error.value = '';
}

function openRuns(rule: Rule, more = false): void {
  void request(async () => {
    journal.value = rule;
    if (!more) { runs.value = []; total.value = 0; }
    const result = await req<{ data: WorkflowRun[]; meta: { total: number } }>(
      endpoint(`/${rule.id}/runs`) + `&limit=30&offset=${runs.value.length}`,
    );
    runs.value.push(...result.data); total.value = result.meta.total;
  });
}

function save(): void {
  const form = draft.value;
  if (!form) return;
  const trigger = form.event === 'schedule'
    ? { projectId: props.projectId, type: 'schedule', cron: form.cron,
        ...(form.action === 'set_field' ? { targetTaskId: form.targetTaskId } : {}) }
    : { projectId: props.projectId, type: 'record_event', event: form.event, objectTypeKey: 'task',
        ...(form.event === 'field_changed' ? { fieldKey: form.fieldKey } : {}) };
  const config = {
    set_field: { fieldKey: form.field, value: form.value },
    create_record: { title: form.title, dueInDays: form.dueInDays },
    notify: { text: form.text }, http_request: { url: form.url },
  }[form.action];
  const steps = [{ id: 'action', type: form.action, config }];
  const body = JSON.stringify({ name: form.name, active: form.active, trigger, steps });
  void request(async () => {
    const saved = await req<Rule>(endpoint(form.id ? `/${form.id}` : ''), { method: form.id ? 'PATCH' : 'POST', body });
    list.value = [saved, ...list.value.filter(item => item.id !== saved.id)];
    back();
  });
}

async function remove(rule: Rule): Promise<void> {
  if (!await confirmAction(`Удалить правило «${rule.name}»?`, {
    effect: 'Удалится и журнал срабатываний.', scope: 'Только это правило проекта.', undo: 'Восстановить правило нельзя.',
  })) return;
  await request(async () => {
    await req(endpoint(`/${rule.id}`), { method: 'DELETE' });
    list.value = list.value.filter(item => item.id !== rule.id);
  });
}
</script>

<template>
  <div class="space-y-3 text-sm" data-test="project-rules">
    <p class="text-xs text-muted-foreground">Мои правила действуют на всех досках проекта. Действия выполняются с моими правами.</p>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <p v-if="busy" role="status" class="text-muted-foreground">Загрузка…</p>
    <template v-if="journal">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-medium">Срабатывания · {{ journal.name }}</h3>
        <Button size="sm" variant="outline" :disabled="busy" @click="openRuns(journal)">Обновить</Button>
      </div>
      <RunsList :runs="runs" :loading="busy" />
      <Button v-if="runs.length < total" size="sm" variant="outline" :disabled="busy" @click="openRuns(journal, true)">Ещё</Button>
      <Button size="sm" variant="ghost" :disabled="busy" @click="back">К правилам</Button>
    </template>
    <form v-else-if="draft" class="space-y-3" @submit.prevent="save">
      <fieldset :disabled="busy" class="space-y-3">
        <label>Название правила<input v-model.trim="draft.name" maxlength="200" required /></label>
        <label>Когда
          <select v-model="draft.event" data-test="project-rule-event">
            <option v-for="(label, key) in events" :key="key" :value="key">{{ label }}</option>
          </select>
        </label>
        <label v-if="draft.event === 'field_changed'">Поле задачи
          <select v-model="draft.fieldKey">
            <option v-for="(label, key) in fields" :key="key" :value="key">{{ label }}</option>
          </select>
        </label>
        <label v-if="draft.event === 'schedule'">Расписание в часовом поясе компании
          <select v-model="draft.cron">
            <option v-if="!schedules[draft.cron]" :value="draft.cron">{{ draft.cron }}</option>
            <option v-for="(label, key) in schedules" :key="key" :value="key">{{ label }}</option>
          </select>
        </label>
        <label>Что сделать
          <select v-model="draft.action" data-test="project-rule-action">
            <option v-for="(label, key) in actions" :key="key" :value="key">{{ label }}</option>
          </select>
        </label>
        <template v-if="draft.action === 'set_field'">
          <label v-if="draft.event === 'schedule'">Номер задачи проекта<input v-model.number="draft.targetTaskId" type="number" min="1" required /></label>
          <label>Какое поле изменить
            <select v-model="draft.field" @change="draft.value = draft.field === 'priority' ? '2' : draft.field === 'severity' ? 'P2' : ''">
              <option v-for="(label, key) in fields" :key="key" :value="key">{{ label }}</option>
            </select>
          </label>
          <label>Новое значение
            <select v-if="draft.field === 'priority' || draft.field === 'severity'" v-model="draft.value">
              <option v-for="choice in draft.field === 'priority' ? ['1', '2', '3'] : ['P0', 'P1', 'P2', 'P3']" :key="choice">{{ choice }}</option>
            </select>
            <input v-else v-model.trim="draft.value" maxlength="100" required />
          </label>
        </template>
        <template v-else-if="draft.action === 'create_record'">
          <label>Название новой задачи для меня<input v-model.trim="draft.title" maxlength="300" required /></label>
          <label>Срок в днях с момента запуска<input v-model.number="draft.dueInDays" type="number" min="1" max="365" required /></label>
        </template>
        <label v-else-if="draft.action === 'notify'">Текст уведомления<input v-model.trim="draft.text" maxlength="500" required /></label>
        <template v-else>
          <label>HTTPS-адрес вебхука<input v-model.trim="draft.url" type="url" required maxlength="2000" /></label>
          <p class="text-xs text-muted-foreground">POST отправит тип события, номер проекта и номер задачи, если он есть.</p>
        </template>
        <label class="inline-flex items-center gap-2"><input v-model="draft.active" type="checkbox" />Правило включено</label>
        <div class="flex flex-wrap gap-2">
          <Button type="submit" :disabled="busy || !draft.name">Сохранить правило</Button>
          <Button type="button" variant="ghost" :disabled="busy" @click="back">Отмена</Button>
        </div>
      </fieldset>
    </form>
    <template v-else>
      <Button size="sm" :disabled="busy" @click="draft = draftOf()">Новое правило</Button>
      <p v-if="!busy && !error && !list.length" class="text-muted-foreground">В этом проекте у вас пока нет правил.</p>
      <article v-for="rule in list" :key="rule.id" class="space-y-2 rounded-md border p-3">
        <h3 class="break-words font-medium">{{ rule.name }} · {{ rule.active ? 'Включено' : 'Отключено' }}</h3>
        <p v-if="rule.steps[0]" class="text-xs text-muted-foreground">
          {{ rule.trigger.event ? events[rule.trigger.event] : 'По расписанию' }} → {{ actions[rule.steps[0].type] }}
        </p>
        <div class="flex flex-wrap gap-1">
          <Button size="sm" :disabled="busy" variant="outline" @click="openRuns(rule)">Журнал</Button>
          <Button size="sm" :disabled="busy" variant="ghost" @click="draft = draftOf(rule)">Изменить</Button>
          <Button size="sm" :disabled="busy" variant="ghost" @click="remove(rule)">Удалить</Button>
        </div>
      </article>
    </template>
  </div>
</template>

<style scoped>
fieldset label { display: flex; flex-direction: column; gap: .25rem; }
fieldset label:has(input[type="checkbox"]) { flex-direction: row; }
select, input:not([type="checkbox"]) {
  width: 100%; min-height: 2.25rem; border: 1px solid var(--border); border-radius: .375rem;
  padding-inline: .5rem; background: var(--background); color: var(--foreground);
}
</style>

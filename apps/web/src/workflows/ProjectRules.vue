<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { req } from '../http';
import { confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import RunsList from './RunsList.vue';
import type { WorkflowRun } from './workflow-types';
import { t } from '@/i18n';

const props = defineProps<{ projectId: number }>();
const fields = { priority: t('Приоритет'), severity: t('Критичность'), component: t('Компонент'), environment: t('Окружение') };
const events = { created: t('Задача создана'), field_changed: t('Изменилось поле'), schedule: t('По расписанию') };
const actions = { set_field: t('Изменить поле'), create_record: t('Создать задачу'), notify: t('Уведомить меня'), http_request: t('Вызвать вебхук') };
const schedules: Record<string, string> = {
  '1h': t('Каждый час'), '0 9 * * *': t('Каждый день в 9:00'), '0 9 * * 1-5': t('По будням в 9:00'), '0 9 * * 1': t('По понедельникам в 9:00'),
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
  catch (e) { error.value = e instanceof Error ? e.message : t('Не удалось выполнить запрос'); }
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
    set_field: { fieldKey: form.field, value: form.value.trim() },
    create_record: { title: form.title.trim(), dueInDays: form.dueInDays },
    notify: { text: form.text.trim() }, http_request: { url: form.url.trim() },
  }[form.action];
  const steps = [{ id: 'action', type: form.action, config }];
  const body = JSON.stringify({ name: form.name.trim(), active: form.active, trigger, steps });
  void request(async () => {
    const saved = await req<Rule>(endpoint(form.id ? `/${form.id}` : ''), { method: form.id ? 'PATCH' : 'POST', body });
    list.value = [saved, ...list.value.filter(item => item.id !== saved.id)];
    back();
  });
}

async function remove(rule: Rule): Promise<void> {
  if (!await confirmAction(t('Удалить правило «{v0}»?', { v0: rule.name }), {
    effect: t('Удалится и журнал срабатываний.'), scope: t('Только это правило проекта.'), undo: t('Восстановить правило нельзя.'),
  })) return;
  await request(async () => {
    await req(endpoint(`/${rule.id}`), { method: 'DELETE' });
    list.value = list.value.filter(item => item.id !== rule.id);
  });
}
</script>

<template>
  <div class="space-y-3 text-sm" data-test="project-rules">
    <p class="text-xs text-muted-foreground">{{ t('Мои правила действуют на всех досках проекта. Действия выполняются с моими правами.') }}</p>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <p v-if="busy" role="status" class="text-muted-foreground">{{ t('Загрузка…') }}</p>
    <template v-if="journal">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-medium">{{ t('Срабатывания ·') }} {{ journal.name }}</h3>
        <Button size="sm" variant="outline" :disabled="busy" @click="openRuns(journal)">{{ t('Обновить') }}</Button>
      </div>
      <RunsList :runs="runs" :loading="busy" />
      <Button v-if="runs.length < total" size="sm" variant="outline" :disabled="busy" @click="openRuns(journal, true)">{{ t('Ещё') }}</Button>
      <Button size="sm" variant="ghost" :disabled="busy" @click="back">{{ t('К правилам') }}</Button>
    </template>
    <form v-else-if="draft" class="space-y-3" @submit.prevent="save">
      <fieldset :disabled="busy" class="space-y-3">
        <label>{{ t('Название правила') }}<Input v-model="draft.name" maxlength="200" required /></label>
        <div class="flex flex-col gap-1">
          <span>{{ t('Когда') }}</span>
          <Select
            :model-value="draft.event"
            :disabled="busy"
            @update:model-value="(v) => { if (v != null && draft) draft.event = String(v) as keyof typeof events; }"
          >
            <SelectTrigger :aria-label="t('Когда')" data-test="project-rule-event">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="(label, key) in events" :key="key" :value="key">{{ label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div v-if="draft.event === 'field_changed'" class="flex flex-col gap-1">
          <span>{{ t('Поле задачи') }}</span>
          <Select
            :model-value="draft.fieldKey"
            :disabled="busy"
            @update:model-value="(v) => { if (v != null && draft) draft.fieldKey = String(v) as Field; }"
          >
            <SelectTrigger :aria-label="t('Поле задачи')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="(label, key) in fields" :key="key" :value="key">{{ label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div v-if="draft.event === 'schedule'" class="flex flex-col gap-1">
          <span>{{ t('Расписание в часовом поясе компании') }}</span>
          <Select
            :model-value="draft.cron"
            :disabled="busy"
            @update:model-value="(v) => { if (v != null && draft) draft.cron = String(v); }"
          >
            <SelectTrigger :aria-label="t('Расписание в часовом поясе компании')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-if="draft.cron && !schedules[draft.cron]" :value="draft.cron">{{ draft.cron }}</SelectItem>
              <SelectItem v-for="(label, key) in schedules" :key="key" :value="key">{{ label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="flex flex-col gap-1">
          <span>{{ t('Что сделать') }}</span>
          <Select
            :model-value="draft.action"
            :disabled="busy"
            @update:model-value="(v) => { if (v != null && draft) draft.action = String(v) as keyof typeof actions; }"
          >
            <SelectTrigger :aria-label="t('Что сделать')" data-test="project-rule-action">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="(label, key) in actions" :key="key" :value="key">{{ label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <template v-if="draft.action === 'set_field'">
          <label v-if="draft.event === 'schedule'">
            {{ t('Номер задачи проекта') }}
            <Input
              :model-value="draft.targetTaskId ?? ''"
              type="number"
              min="1"
              required
              @update:model-value="(v) => { if (draft) draft.targetTaskId = v === '' || v == null ? undefined : Number(v); }"
            />
          </label>
          <div class="flex flex-col gap-1">
            <span>{{ t('Какое поле изменить') }}</span>
            <Select
              :model-value="draft.field"
              :disabled="busy"
              @update:model-value="(v) => {
                if (v != null && draft) {
                  const next = String(v) as Field;
                  draft.field = next;
                  draft.value = next === 'priority' ? '2' : next === 'severity' ? 'P2' : '';
                }
              }"
            >
              <SelectTrigger :aria-label="t('Какое поле изменить')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="(label, key) in fields" :key="key" :value="key">{{ label }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div v-if="draft.field === 'priority' || draft.field === 'severity'" class="flex flex-col gap-1">
            <span>{{ t('Новое значение') }}</span>
            <Select
              :model-value="draft.value"
              :disabled="busy"
              @update:model-value="(v) => { if (v != null && draft) draft.value = String(v); }"
            >
              <SelectTrigger :aria-label="t('Новое значение')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="choice in draft.field === 'priority' ? ['1', '2', '3'] : ['P0', 'P1', 'P2', 'P3']" :key="choice" :value="choice">{{ choice }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <label v-else>{{ t('Новое значение') }}<Input v-model="draft.value" maxlength="100" required /></label>
        </template>
        <template v-else-if="draft.action === 'create_record'">
          <label>{{ t('Название новой задачи для меня') }}<Input v-model="draft.title" maxlength="300" required /></label>
          <label>
            {{ t('Срок в днях с момента запуска') }}
            <Input
              :model-value="draft.dueInDays"
              type="number"
              min="1"
              max="365"
              required
              @update:model-value="(v) => { if (draft) draft.dueInDays = Number(v); }"
            />
          </label>
        </template>
        <label v-else-if="draft.action === 'notify'">{{ t('Текст уведомления') }}<Input v-model="draft.text" maxlength="500" required /></label>
        <template v-else>
          <label>{{ t('HTTPS-адрес вебхука') }}<Input v-model="draft.url" type="url" required maxlength="2000" /></label>
          <p class="text-xs text-muted-foreground">{{ t('POST отправит тип события, номер проекта и номер задачи, если он есть.') }}</p>
        </template>
        <label class="inline-flex items-center gap-2"><input v-model="draft.active" type="checkbox" />{{ t('Правило включено') }}</label>
        <div class="flex flex-wrap gap-2">
          <Button type="submit" :disabled="busy || !draft.name.trim()">{{ t('Сохранить правило') }}</Button>
          <Button type="button" variant="ghost" :disabled="busy" @click="back">{{ t('Отмена') }}</Button>
        </div>
      </fieldset>
    </form>
    <template v-else>
      <Button size="sm" :disabled="busy" @click="draft = draftOf()">{{ t('Новое правило') }}</Button>
      <p v-if="!busy && !error && !list.length" class="text-muted-foreground">{{ t('В этом проекте у вас пока нет правил.') }}</p>
      <article v-for="rule in list" :key="rule.id" class="space-y-2 rounded-md border p-3">
        <h3 class="break-words font-medium">{{ rule.name }} · {{ rule.active ? t('Включено') : t('Отключено') }}</h3>
        <p v-if="rule.steps[0]" class="text-xs text-muted-foreground">
          {{ rule.trigger.event ? events[rule.trigger.event] : t('По расписанию') }} → {{ actions[rule.steps[0].type] }}
        </p>
        <div class="flex flex-wrap gap-1">
          <Button size="sm" :disabled="busy" variant="outline" @click="openRuns(rule)">{{ t('Журнал') }}</Button>
          <Button size="sm" :disabled="busy" variant="ghost" @click="draft = draftOf(rule)">{{ t('Изменить') }}</Button>
          <Button size="sm" :disabled="busy" variant="ghost" @click="remove(rule)">{{ t('Удалить') }}</Button>
        </div>
      </article>
    </template>
  </div>
</template>

<style scoped>
fieldset label { display: flex; flex-direction: column; gap: .25rem; }
fieldset label:has(input[type="checkbox"]) { flex-direction: row; }
</style>

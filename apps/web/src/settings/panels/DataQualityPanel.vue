<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, type Person } from '../../api';
import { req } from '../../http';
import { token } from '../../auth';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { t } from '@/i18n';

const PossibleDuplicates = defineAsyncComponent(() => import('../../crm/PossibleDuplicates.vue'));
interface Check { key: string; label: string; count: number; fix: 'due' | 'assignee' | 'unlink' | null }
interface QualityRecord { id: number; title: string; objectTypeKey: string; objectTypeName: string; updatedAt: string }
interface Summary { checks: Check[]; duplicates: { groups: number; checked: number; truncated: boolean } }
interface Preview { records: QualityRecord[]; fingerprint: string }
const summary = ref<Summary | null>(null);
const checkKey = ref('missing_assignee');
const records = ref<QualityRecord[]>([]);
const selected = ref<number[]>([]);
const EMPTY_ASSIGNEE = '__none__';
const users = ref<Person[]>([]);
const assigneeId = ref('');
const dueAt = ref('');
const busy = ref(false);
const error = ref('');
const preview = ref<Preview | null>(null);
const check = computed(() => summary.value?.checks.find((item) => item.key === checkKey.value));
watch([selected, assigneeId, dueAt, checkKey], () => { preview.value = null; }, { deep: true });

function openRecord(id: number): void { window.open('/record/' + id, '_blank', 'noopener'); }
// Слияние дублей может перезапустить проверку во время любого запроса или подтверждения.
let revision = 0;
function resetRows(): void {
  records.value = []; selected.value = []; preview.value = null;
}
watch(token, () => {
  revision++; busy.value = false; error.value = '';
  resetRows(); summary.value = null; users.value = []; assigneeId.value = ''; dueAt.value = '';
}, { flush: 'sync' });
onBeforeUnmount(() => { revision++; });

async function run(action: (active: () => boolean) => Promise<void>, fallback: string): Promise<void> {
  const request = ++revision;
  const active = () => request === revision;
  busy.value = true; error.value = '';
  try { await action(active); }
  catch (cause) {
    if (active()) error.value = cause instanceof Error ? cause.message : fallback;
  } finally { if (active()) busy.value = false; }
}

async function loadRecords(active: () => boolean): Promise<void> {
  const offset = records.value.length;
  const loaded = await req<QualityRecord[]>('/api/data-quality/records?check=' + encodeURIComponent(checkKey.value) + '&offset=' + offset);
  if (!active()) return;
  records.value = [...records.value, ...loaded];
  preview.value = null;
}
function load(): Promise<void> {
  resetRows();
  return run(async active => {
    const [loaded, people] = await Promise.all([req<Summary>('/api/data-quality'), api.users()]);
    if (!active()) return;
    summary.value = loaded; users.value = people.filter((person) => person.status === 'active' && person.kind === 'staff' && person.type === 'user');
    await loadRecords(active);
  }, t('Не удалось проверить данные'));
}
function choose(key: string): void {
  if (busy.value) return;
  checkKey.value = key;
  resetRows();
  void run(loadRecords, t('Не удалось загрузить записи'));
}
function fix(): { assigneeId?: number; dueAt?: string } {
  if (check.value?.fix === 'assignee') {
    if (!assigneeId.value) throw new Error(t('Выберите исполнителя'));
    return { assigneeId: Number(assigneeId.value) };
  }
  if (check.value?.fix === 'due') {
    const date = new Date(dueAt.value);
    if (!dueAt.value || Number.isNaN(date.getTime())) throw new Error(t('Укажите срок'));
    return { dueAt: date.toISOString() };
  }
  return {};
}
function previewFix(): void {
  if (busy.value || !selected.value.length) return;
  preview.value = null;
  void run(async active => {
    const result = await req<Preview>('/api/data-quality/preview', { method: 'POST', body: JSON.stringify({ check: checkKey.value, ids: selected.value, fix: fix() }) });
    if (active()) preview.value = result;
  }, t('Не удалось подготовить исправление'));
}
function apply(): void {
  const proposal = preview.value;
  if (busy.value || !proposal || !token.value) return;
  void run(async active => {
    const confirmed = await confirmAction(t('Исправить ') + proposal.records.length + t(' записей?'), {
      effect: check.value?.fix === 'assignee' ? t('Выбранный сотрудник станет исполнителем отмеченных задач.')
        : check.value?.fix === 'due' ? t('У отмеченных задач без срока появится указанный срок.') : t('Связи отмеченных записей с контрагентами в корзине будут сняты.'),
      scope: t('Только записи, перечисленные в предпросмотре. Остальные не меняются. В ленте каждой записи останется отметка.'),
      undo: t('Измените исполнителя, срок или контрагента в карточке записи.'),
    });
    if (!confirmed || !active() || preview.value !== proposal) return;
    preview.value = null;
    const result = await req<{ changed: number }>('/api/data-quality/apply', { method: 'POST', body: JSON.stringify({ check: checkKey.value, ids: selected.value, fix: fix(), fingerprint: proposal.fingerprint }) });
    if (!active()) return;
    toast.success(t('Исправлено записей: ') + result.changed); await load();
  }, t('Не удалось применить исправление'));
}
function more(): void {
  if (!busy.value) void run(loadRecords, t('Не удалось загрузить записи'));
}
onMounted(load);
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-semibold">{{ t('Центр качества данных') }}</h3><Button variant="outline" size="sm" :disabled="busy" @click="load">{{ t('Перепроверить') }}</Button></div>
    <p class="text-sm text-muted-foreground">{{ t('Проверьте последствия переноса данных. Массовое исправление выполняется после выбора записей и предпросмотра.') }}</p>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-if="busy" role="status" class="text-sm text-muted-foreground">{{ t('Проверяем данные…') }}</p>
    <template v-if="summary">
      <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <Button
          v-for="item in summary.checks"
          :key="item.key"
          type="button"
          variant="outline"
          size="default"
          :selected="checkKey === item.key"
          :disabled="busy"
          :aria-pressed="checkKey === item.key"
          class="h-auto w-full flex-col items-start justify-start gap-1 whitespace-normal rounded-lg p-3 text-left font-normal"
          @click="choose(item.key)"
        >
          <span class="block text-sm">{{ item.label }}</span>
          <strong class="block text-xl font-bold tabular-nums">{{ item.count }}</strong>
        </Button>
        <div class="space-y-2 rounded-lg border p-3"><span class="block text-sm">{{ t('Возможные дубли') }}</span><strong class="block text-xl tabular-nums">{{ summary.duplicates.groups }}</strong>
          <p v-if="summary.duplicates.truncated" class="text-xs text-muted-foreground">{{ t('Проверено') }} {{ summary.duplicates.checked }} {{ t('карточек; результат неполный.') }}</p>
          <PossibleDuplicates @open-record="openRecord" @changed="load" />
        </div>
      </div>
      <div class="rounded-lg border p-3">
        <h4 class="mb-3 font-medium">{{ check?.label }} · {{ check?.count }}</h4>
        <p v-if="!records.length && !busy && !error" class="text-sm text-muted-foreground">{{ t('Таких записей нет.') }}</p>
        <template v-if="records.length">
          <div v-if="check?.fix" class="mb-3 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" :disabled="busy" @click="selected = records.slice(0, 200).map((record) => record.id)">{{ t('Выбрать первые') }} {{ Math.min(records.length, 200) }}</Button>
            <span class="text-sm text-muted-foreground">{{ t('Выбрано:') }} {{ selected.length }} {{ t('из') }} {{ records.length }} {{ t('загруженных') }}</span>
          </div>
          <ul class="max-h-80 space-y-1 overflow-auto"><li v-for="record in records" :key="record.id" class="flex items-start gap-2 rounded p-1 hover:bg-row-hover">
            <input v-if="check?.fix" v-model="selected" type="checkbox" :value="record.id" :disabled="busy || (!selected.includes(record.id) && selected.length >= 200)" :aria-label="t('Выбрать запись ') + record.id" class="mt-1" />
            <a :href="'/record/' + record.id" target="_blank" rel="noopener" class="text-sm text-primary underline">#{{ record.id }} {{ record.title || t('Без названия') }} <span class="text-muted-foreground">· {{ record.objectTypeName }}</span></a>
          </li></ul>
          <Button v-if="records.length < (check?.count ?? 0)" variant="outline" size="sm" class="mt-2" :disabled="busy" @click="more">{{ t('Показать ещё') }}</Button>
          <div v-if="check?.fix" class="mt-4 space-y-3 border-t pt-3">
            <div v-if="check.fix === 'assignee'" class="space-y-1 text-sm">
              <span>{{ t('Исполнитель') }}</span>
              <Select
                :model-value="assigneeId || EMPTY_ASSIGNEE"
                :disabled="busy"
                @update:model-value="(v) => { assigneeId = v === EMPTY_ASSIGNEE || v == null ? '' : String(v); }"
              >
                <SelectTrigger :aria-label="t('Исполнитель')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="EMPTY_ASSIGNEE">{{ t('Выберите сотрудника') }}</SelectItem>
                  <SelectItem v-for="user in users" :key="user.id" :value="String(user.id)">{{ user.name }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label v-if="check.fix === 'due'" class="block space-y-1 text-sm"><span>{{ t('Срок по времени этого устройства') }}</span><input v-model="dueAt" type="datetime-local" :disabled="busy" class="block h-9 rounded border bg-background px-2" /></label>
            <p v-if="check.fix === 'unlink'" class="text-sm text-muted-foreground">{{ t('У выбранных записей будет снята связь с контрагентом, находящимся в корзине.') }}</p>
            <Button variant="outline" :disabled="busy || !selected.length" @click="previewFix">{{ t('Проверить изменения') }}</Button>
            <div v-if="preview" class="space-y-2 rounded border bg-muted/40 p-3">
              <p class="font-medium">{{ t('Будет изменено') }} {{ preview.records.length }} {{ t('записей') }}</p>
              <ul class="max-h-40 overflow-auto text-sm"><li v-for="record in preview.records" :key="record.id">#{{ record.id }} {{ record.title }}</li></ul>
              <Button :disabled="busy" @click="apply">{{ t('Применить исправление') }}</Button>
            </div>
          </div>
        </template>
      </div>
    </template>
  </section>
</template>

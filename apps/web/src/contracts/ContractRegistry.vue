<script setup lang="ts">
// Реестр договоров: все выданные номера типовых договоров (партнёрский, NDA) —
// и созданные здесь, и внесённые из архива. У архивной строки карточки нет:
// она занимает номер, но открыть по ней нечего.
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { CONTRACT_KIND_KEYS, contractKindLabel, type ContractKindKey, type ContractRegisterRow, type ContractRegisterStatus, type ContractTemplateRevision } from '@avateam/shared';
import { ArrowLeft, Download, Plus, RefreshCw } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { currentUser } from '../auth';
import { downloadAttachment } from '../documents/api';
import { contractFilename, contractsApi, failureOf } from './contracts-api';
import { t as tr } from '@/i18n';

// Форма создания нужна не каждому, кто открыл реестр, — грузим по нажатию.
const ContractCreateDialog = defineAsyncComponent(() => import('./ContractCreateDialog.vue'));

const props = defineProps<{ /** Подпись кнопки возврата; без неё кнопки нет. */ backLabel?: string }>();
const emit = defineEmits<{ 'open-record': [id: number]; back: [] }>();

const PAGE = 50;
const rows = ref<ContractRegisterRow[]>([]);
const total = ref(0);
const statuses = ref<ContractRegisterStatus[]>([]);
/** Первый ответ ещё не пришёл: «договоров нет» говорить рано. */
const loaded = ref(false);
const loading = ref(false);
const error = ref('');
const downloadError = ref('');
const kind = ref<ContractKindKey | ''>('');
const status = ref('');
const ALL = '__all__';
const kindChoice = computed<string>({
  get: () => kind.value || ALL,
  set: (v) => { kind.value = v === ALL ? '' : (v as ContractKindKey); },
});
const statusChoice = computed<string>({
  get: () => status.value || ALL,
  set: (v) => { status.value = v === ALL ? '' : v; },
});
const search = ref('');
const createOpen = ref(false);
/** Диалог монтируется при первом открытии — до того его кода на странице нет. */
const createUsed = ref(false);
// Создавать договоры могут сотрудники; точное право проверит сервер, и отказ покажет сама форма.
const canCreate = computed(() => currentUser.value != null && currentUser.value.isStaff !== false);
const filtered = computed(() => !!kind.value || !!status.value || !!search.value.trim());

let generation = 0;
let controller: AbortController | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

async function load(append = false): Promise<void> {
  clearTimeout(timer);
  controller?.abort();
  const mine = ++generation;
  const request = new AbortController(); controller = request;
  loading.value = true; error.value = '';
  try {
    const page = await contractsApi.list({
      kind: kind.value || null, status: status.value || null, q: search.value, limit: PAGE, offset: append ? rows.value.length : 0,
    }, request.signal);
    if (mine !== generation) return;
    if (!append) downloadError.value = '';
    rows.value = append ? [...rows.value, ...page.rows.filter((row) => !rows.value.some((old) => old.id === row.id))] : page.rows;
    total.value = page.total;
    statuses.value = page.statuses;
    loaded.value = true;
  } catch (caught) {
    if (mine !== generation) return;
    // Ошибка — не «договоров нет»: старые строки под новыми фильтрами неверны,
    // поэтому убираем их и показываем причину, а не пустой список.
    if (!append) { rows.value = []; total.value = 0; }
    error.value = failureOf(caught).message;
  } finally {
    if (mine === generation) loading.value = false;
  }
}

watch([kind, status], () => { void load(); });
watch(search, () => {
  clearTimeout(timer);
  timer = setTimeout(() => { void load(); }, 300);
});
onMounted(() => { void load(); });
onBeforeUnmount(() => { clearTimeout(timer); generation++; controller?.abort(); });

function resetFilters(): void { kind.value = ''; status.value = ''; search.value = ''; }
function openCreate(): void { createUsed.value = true; createOpen.value = true; }
function open(row: ContractRegisterRow): void { if (row.recordId != null) emit('open-record', row.recordId); }
async function download(row: ContractRegisterRow): Promise<void> {
  if (row.attachmentId == null) return;
  downloadError.value = '';
  const mine = generation;
  try { await downloadAttachment(row.attachmentId, contractFilename(row.kindLabel, row.number)); }
  catch (caught) { if (mine === generation) downloadError.value = `№ ${row.number}: ${failureOf(caught).message}`; }
}
const dateText = (value: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
};
/** Подсказка к ячейке шаблона: полная редакция и, если формирований было несколько, вся история. */
const templateTitle = (row: ContractRegisterRow): string => {
  const line = (t: ContractTemplateRevision): string => tr('ред. {v0}: шаблон v{v1}, sha256 {v2}', { v0: t.edition, v1: t.version, v2: t.sha256 });
  return row.templateHistory.length > 1 ? row.templateHistory.map(line).join('\n') : row.template ? line(row.template) : '';
};


defineExpose({ reload: () => load() });
</script>

<template>
  <section class="flex h-full min-h-0 flex-col bg-background text-foreground" :aria-label="tr('Реестр договоров')">
    <header class="flex flex-wrap items-center gap-2 border-b bg-card px-4 py-3">
      <Button v-if="props.backLabel" type="button" variant="ghost" size="sm" @click="emit('back')"><ArrowLeft class="size-4" />{{ tr(props.backLabel) }}</Button>
      <h1 class="mr-auto text-base font-semibold">{{ tr('Реестр договоров') }}</h1>
      <Button v-if="canCreate" type="button" variant="default" size="sm" @click="openCreate"><Plus class="size-4" />{{ tr('Создать договор') }}</Button>
    </header>

    <div class="flex flex-wrap items-end gap-3 px-4 pt-3 text-sm">
      <div class="grid min-w-44 gap-1">
        <span>{{ tr('Вид') }}</span>
        <Select v-model="kindChoice" name="kind">
          <SelectTrigger class="w-full min-w-0" :aria-label="tr('Вид')">
            <SelectValue class="truncate" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="ALL">{{ tr('Все') }}</SelectItem>
            <SelectItem v-for="key in CONTRACT_KIND_KEYS" :key="key" :value="key">{{ contractKindLabel(key) }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div class="grid min-w-48 gap-1">
        <span>{{ tr('Статус') }}</span>
        <Select v-model="statusChoice" name="status">
          <SelectTrigger class="w-full min-w-0" :aria-label="tr('Статус')">
            <SelectValue class="truncate" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="ALL">{{ tr('Все') }}</SelectItem>
            <SelectItem v-for="item in statuses" :key="item.key" :value="item.key">{{ item.name }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <label class="grid min-w-52 flex-1 gap-1">{{ tr('Поиск') }} <Input v-model="search" name="q" type="search" maxlength="200" :placeholder="tr('Номер, контрагент или ИНН')" />
      </label>
      <Button v-if="filtered" type="button" variant="ghost" size="sm" @click="resetFilters">{{ tr('Сбросить фильтры') }}</Button>
    </div>

    <Banner v-if="error" tone="danger" class="mx-4 mt-3"> {{ tr('Реестр не загрузился:') }} {{ error }}
      <template #actions>
        <Button type="button" variant="destructive-soft" size="xs" :disabled="loading" @click="load()"><RefreshCw class="size-3" />{{ tr('Повторить') }}</Button>
      </template>
    </Banner>
    <Banner v-if="downloadError" tone="danger" class="mx-4 mt-3">{{ tr('Файл не скачался —') }} {{ downloadError }}</Banner>

    <div class="min-h-0 flex-1 overflow-auto px-4 py-3">
      <p v-if="loading && !rows.length" class="py-10 text-center text-sm text-muted-foreground" role="status">{{ tr('Загружаем реестр…') }}</p>
      <div v-else-if="loaded && !rows.length && !error" class="py-12 text-center text-sm text-muted-foreground" data-test="empty">
        <template v-if="filtered">
          <p>{{ tr('По этим условиям договоров не нашлось.') }}</p>
          <p class="mt-1">{{ tr('Измените поиск или') }} <Button type="button" variant="link" size="xs" class="h-auto min-h-6 border-0 p-0 text-sm font-normal" @click="resetFilters">{{ tr('сбросьте фильтры') }}</Button>.</p>
        </template>
        <template v-else>
          <p>{{ tr('В реестре пока нет договоров.') }}</p>
          <p v-if="canCreate" class="mt-1">{{ tr('Нажмите «Создать договор» — номер присвоится сам.') }}</p>
        </template>
      </div>
      <div v-else-if="rows.length" class="max-h-[70vh] overflow-auto rounded-md border bg-card">
        <table class="w-full text-sm">
          <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card text-left text-xs text-muted-foreground">
            <tr class="border-b border-border">
              <th class="p-2 font-medium">№</th><th class="p-2 font-medium">{{ tr('Дата') }}</th><th class="p-2 font-medium">{{ tr('Вид') }}</th>
              <th class="p-2 font-medium">{{ tr('Контрагент') }}</th><th class="p-2 font-medium">{{ tr('Сделка') }}</th><th class="p-2 font-medium">{{ tr('Статус') }}</th><th class="p-2 font-medium">{{ tr('Шаблон') }}</th>
              <th class="p-2 font-medium"><span class="sr-only">{{ tr('Файл') }}</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id" class="border-t" :class="row.recordId != null ? 'cursor-pointer hover:bg-row-hover' : ''"
              :data-historical="row.historical ? '' : undefined" :tabindex="row.recordId != null ? 0 : undefined"
              @keydown.enter.self.prevent="open(row)" @keydown.space.self.prevent="open(row)" @click="open(row)">
              <td class="whitespace-nowrap p-2 font-medium tabular-nums">
                <Button v-if="row.recordId != null" type="button" variant="link" size="xs" class="h-auto min-h-6 justify-start border-0 p-0 text-left text-sm font-medium tabular-nums"
                  :aria-label="tr('Открыть договор № {v0}', { v0: row.number })" @click.stop="open(row)">{{ row.number }}</Button>
                <span v-else :title="row.historical ? tr('Договор внесён из архива — карточки у него нет') : row.statusName">{{ row.number }}</span>
              </td>
              <td class="whitespace-nowrap p-2 tabular-nums">{{ dateText(row.docDate) }}</td>
              <td class="p-2">{{ tr(row.kindLabel) }}</td>
              <td class="p-2">
                <Button v-if="row.party.id != null" type="button" variant="link" size="xs" class="h-auto min-h-6 justify-start whitespace-normal break-words border-0 p-0 text-left text-sm font-normal"
                  @click.stop="emit('open-record', row.party.id)">{{ row.party.title ?? `#${row.party.id}` }}</Button>
                <span v-else class="break-words">{{ row.party.title ?? '—' }}</span>
                <span v-if="row.party.inn" class="block text-xs tabular-nums text-muted-foreground">{{ tr('ИНН') }} {{ row.party.inn }}</span>
              </td>
              <td class="p-2">
                <Button v-if="row.deal" type="button" variant="link" size="xs" class="h-auto min-h-6 justify-start whitespace-normal break-words border-0 p-0 text-left text-sm font-normal"
                  @click.stop="emit('open-record', row.deal.id)">{{ row.deal.title }}</Button>
                <span v-else class="text-muted-foreground">—</span>
                <details v-if="row.deals && row.deals.length > 1" @click.stop @keydown.stop>
                  <summary class="inline-flex min-h-6 cursor-pointer items-center">{{ tr('Ещё') }} {{ row.deals.length - 1 }}</summary>
                  <Button v-for="other in row.deals.slice(1)" :key="other.id" type="button" variant="link" size="xs" class="flex h-auto min-h-6 justify-start whitespace-normal break-words border-0 p-0 text-left text-sm font-normal"
                    @click="emit('open-record', other.id)">{{ other.title }}</Button>
                </details>
              </td>
              <td class="p-2">
                <Badge variant="outline" class="max-w-full whitespace-normal text-left">
                  <span v-if="row.statusColor" class="size-2 shrink-0 rounded-full" :style="{ background: row.statusColor }" aria-hidden="true" />{{ row.statusName }}
                </Badge>
              </td>
              <td class="whitespace-nowrap p-2 text-xs tabular-nums" data-test="template">
                <span v-if="row.template" :title="templateTitle(row)">v{{ row.template.version }} {{ tr('· ред.') }} {{ row.template.edition }}
                  <span class="block text-muted-foreground">{{ row.template.sha256.slice(0, 8) }}</span></span>
                <span v-else class="text-muted-foreground" :title="row.historical ? tr('Договор внесён из архива — по шаблону ERP не формировался') : tr('Документ ещё не формировался')">—</span>
              </td>
              <td class="p-2 text-right">
                <Button v-if="row.attachmentId != null" type="button" variant="ghost" size="icon-sm" :aria-label="tr('Скачать последнюю редакцию договора № {v0}', { v0: row.number })"
                  @click.stop="download(row)"><Download class="size-4" /><span class="sr-only">{{ tr('Скачать') }}</span></Button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="rows.length" class="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span>{{ tr('Показано') }} {{ rows.length }} {{ tr('из') }} {{ total }}</span>
        <Button v-if="rows.length < total" type="button" variant="outline" size="sm" :disabled="loading" @click="load(true)">{{ loading ? tr('Загружаем…') : tr('Показать ещё') }}</Button>
      </div>
    </div>

    <ContractCreateDialog v-if="createUsed" v-model:open="createOpen" @created="load()" @open-record="id => emit('open-record', id)" />
  </section>
</template>

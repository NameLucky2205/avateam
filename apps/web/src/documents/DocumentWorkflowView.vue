<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { DocumentWorkflowKind, WorkflowCaseDetail, WorkflowHomeQuery } from '@avateam/shared';
import { api } from '../api';
import { currentUser } from '../auth';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { calendarTimeZone, loadCalendarTimeZone } from '../calendar/calendar-timezone';
import { parsePositiveRecordId, readHash, writeHash } from '../records/view-hash';
import { useSectionNavigation } from '../records/use-section-navigation';
import WorkflowEditor from './WorkflowEditor.vue';
import CaseWindow from './CaseWindow.vue';
import WorkflowHome from './WorkflowHome.vue';
import { useDocumentWorkflows } from './use-document-workflows';
import { errorText } from './format';
import { workflowApi, type WorkflowNeighbors } from './api';
import './workflows.css';
import { t } from '@/i18n';

// Реестр договоров открывают реже списка сделок — его код грузится по нажатию.
const ContractRegistry = defineAsyncComponent(() => import('../contracts/ContractRegistry.vue'));

// teamId остаётся в интерфейсе раздела: App передаёт выбранную команду всем экранам.
defineProps<{ teamId?: number | null }>();
const emit = defineEmits<{ 'open-record': [id: number]; 'open-templates': [] }>();
const store = useDocumentWorkflows();
const { detail, selectedId, detailLoading, detailError } = store;
// Сначала список: сделка открывается из него, а «назад» возвращает к тем же фильтрам.
const mode = ref<'home' | 'case' | 'registry'>('home');
const selection = ref<WorkflowHomeQuery | null>(null);
const neighbors = ref<WorkflowNeighbors | null>(null);
let navigationController: AbortController | undefined;
let navigationVersion = 0;
/** Откуда открыли сделку: имя вида или «Выборка». Показывается рядом со счётчиком «2 из 4». */
const listContext = ref('');
const editOpen = ref(false);
const createOpen = ref(false);
const DEFAULT_DEAL_NEXT_ACTION = t('Связаться с клиентом и уточнить условия');
const createKind = ref<DocumentWorkflowKind>('deal');
const createTitle = ref('');
const createNextAction = ref(DEFAULT_DEAL_NEXT_ACTION);
const createBusy = ref(false);
const createError = ref('');
const status = ref('');
const root = ref<HTMLElement | null>(null);
const caseWindow = ref<InstanceType<typeof CaseWindow> | null>(null);
const home = ref<InstanceType<typeof WorkflowHome> | null>(null);
/** Список перечитывается при возврате, если в карточке что-то поменяли. */
let listStale = false;
// Администратор ведёт все сделки, а не только свои: иначе раздел открывается пустым.
const canSeeAll = computed(() => ['owner', 'admin'].includes(currentUser.value?.role ?? ''));
const version = __APP_VERSION__;
const position = computed(() => neighbors.value?.position ?? -1);
const total = computed(() => neighbors.value?.total ?? 0);

async function openCase(id: number, query: WorkflowHomeQuery | null = null, context = listContext.value): Promise<void> {
  selection.value = query;
  listContext.value = context;
  mode.value = 'case';
  editOpen.value = false;
  if (readHash('case') !== String(id)) writeHash('case', String(id));
  await Promise.all([store.select(id), loadNeighbors(id)]);
  await nextTick();
  if (selectedId.value === id) caseWindow.value?.focus();
}
function step(delta: number): void {
  const next = delta < 0 ? neighbors.value?.previousId : neighbors.value?.nextId;
  if (next != null) void openCase(next, selection.value, listContext.value);
}
async function loadNeighbors(id: number): Promise<void> {
  navigationController?.abort();
  const request = new AbortController(); navigationController = request;
  const version = ++navigationVersion;
  neighbors.value = null;
  if (!selection.value) {
    neighbors.value = { previousId: null, nextId: null, position: 0, total: 1 };
    return;
  }
  try {
    const result = await workflowApi.neighbors({ ...selection.value, offset: 0, caseId: id }, request.signal);
    if (version === navigationVersion && !request.signal.aborted) neighbors.value = result;
  } catch (caught) {
    if (version !== navigationVersion || request.signal.aborted) return;
    listStale = true;
    status.value = t('Выборка изменилась или недоступна. Вернитесь к списку, чтобы обновить переходы между карточками.');
  }
}
/** Реестр договоров — отдельный режим раздела; адрес помнит его, чтобы F5 не возвращал к списку сделок. */
function openRegistry(): void {
  mode.value = 'registry';
  writeHash('contracts', '1');
}
function closeRegistry(): void {
  mode.value = 'home';
  writeHash('contracts', null);
}
function leaveCase(): void {
  navigationVersion++; navigationController?.abort();
  editOpen.value = false;
  status.value = '';
  void store.select(null);
  if (listStale) { listStale = false; void home.value?.reload(); }
}
function backToList(): void {
  leaveCase();
  mode.value = 'home';
  writeHash('case', null);
}
useSectionNavigation('documents', () => {
  const id = parsePositiveRecordId(readHash('case'));
  if (createOpen.value && (id !== null || readHash('contracts'))) {
    createOpen.value = false;
    navigationVersion++;
  }
  if (id !== null) {
    if (readHash('contracts')) writeHash('contracts', null);
    if (id !== selectedId.value) {
      status.value = '';
      void openCase(id, null, '');
    }
    return;
  }
  if (mode.value === 'case') leaveCase();
  mode.value = readHash('contracts') ? 'registry' : 'home';
});
/** Перечитать окно сделки; деньги могли поменяться (привязали договор 1С) — список тоже перечитаем при возврате. */
function refreshCase(): void {
  if (!detail.value) return;
  listStale = true;
  void store.select(detail.value.record.id, true);
}
async function acceptDetail(value: WorkflowCaseDetail): Promise<void> {
  store.acceptDetail(value);
  status.value = t('Изменения сохранены.');
  listStale = true;
}
function startCreate(kind: DocumentWorkflowKind): void {
  createKind.value = kind;
  createError.value = '';
  createTitle.value = '';
  createNextAction.value = kind === 'deal' ? DEFAULT_DEAL_NEXT_ACTION : '';
  createOpen.value = true;
}
async function create(): Promise<void> {
  const title = createTitle.value.trim();
  const nextAction = createNextAction.value.trim();
  if (!title || createBusy.value) return;
  if (createKind.value === 'deal' && !nextAction) {
    createError.value = t('Укажите следующее действие по сделке');
    return;
  }
  const version = navigationVersion;
  createBusy.value = true; createError.value = '';
  try {
    const record = await api.createRecord({
      objectTypeKey: createKind.value,
      title,
      ...(createKind.value === 'deal' ? { data: { next_action: nextAction } } : {}),
    });
    // Пока создавали сделку, пользователь мог перейти по другой ссылке.
    if (version !== navigationVersion) {
      if (mode.value === 'home') void home.value?.reload();
      else listStale = true;
      return;
    }
    createOpen.value = false; createTitle.value = ''; createNextAction.value = DEFAULT_DEAL_NEXT_ACTION;
    listStale = true;
    await openCase(record.id);
    if (selectedId.value === record.id) editOpen.value = true;
  } catch (caught) {
    if (version === navigationVersion) createError.value = errorText(caught);
  }
  finally { createBusy.value = false; }
}
function isViewVisible(el: HTMLElement | null): boolean {
  if (!el?.isConnected) return false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.hidden || node.style.display === 'none' || node.style.visibility === 'hidden') return false;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
  }
  const hasLayout = document.documentElement.getBoundingClientRect().width > 0;
  if (hasLayout && el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
  return true;
}
function onCaseKey(event: KeyboardEvent): void {
  if (event.defaultPrevented || mode.value !== 'case' || editOpen.value || createOpen.value) return;
  if (!isViewVisible(root.value)) return;
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
  if (event.key === 'Escape') backToList();
  else if (event.altKey && event.key === 'ArrowDown') { event.preventDefault(); step(1); }
  else if (event.altKey && event.key === 'ArrowUp') { event.preventDefault(); step(-1); }
}
onMounted(() => {
  void loadCalendarTimeZone().catch(() => { status.value = t('Часовой пояс не удалось загрузить. Проверьте настройки профиля.'); });
  document.addEventListener('keydown', onCaseKey);
});
onBeforeUnmount(() => { store.dispose(); navigationVersion++; navigationController?.abort(); document.removeEventListener('keydown', onCaseKey); });
</script>

<template>
  <div ref="root" class="document-workflows">
    <WorkflowHome v-show="mode === 'home'" ref="home" :can-see-all="canSeeAll" :time-zone="calendarTimeZone" :version="version"
      @open-case="(id, query, context) => openCase(id, query, context)" @open-record="id => emit('open-record', id)" @create="startCreate" @open-registry="openRegistry" />
    <ContractRegistry v-if="mode === 'registry'" :back-label="t('Документооборот')" @back="closeRegistry" @open-record="id => emit('open-record', id)" />
    <template v-if="mode === 'case'">
      <div v-if="status" class="px-4 py-2 text-xs text-muted-foreground" role="status">{{ status }}</div>
      <CaseWindow :key="selectedId ?? undefined" ref="caseWindow" :detail="detail" :loading="detailLoading" :error="detailError" :context="listContext" :position="position" :total="total" :time-zone="calendarTimeZone"
        @back="backToList" @step="step" @edit="editOpen = true" @retry="selectedId && store.select(selectedId)" @refresh="refreshCase"
        @saved="acceptDetail" @open-record="id => emit('open-record', id)" @open-templates="emit('open-templates')" />
    </template>
    <WorkflowEditor v-if="detail" :key="`editor-${detail.record.id}`" v-model:open="editOpen" :detail="detail" @saved="acceptDetail" />
    <Dialog :open="createOpen" @update:open="value => { if (!createBusy) createOpen = value }"><DialogContent><DialogHeader><DialogTitle>{{ createKind === 'deal' ? t('Новая сделка') : t('Новый договор') }}</DialogTitle></DialogHeader><form class="dw-form" @submit.prevent="create"><label>{{ t('Название') }}<input v-model="createTitle" class="dw-input" required maxlength="500" autofocus :placeholder="createKind === 'deal' ? t('Что обсуждаем с клиентом') : t('Предмет договора')"></label><label v-if="createKind === 'deal'">{{ t('Следующее действие') }}<input v-model="createNextAction" class="dw-input" required maxlength="500" :placeholder="t('Например: позвонить клиенту, подготовить КП')"></label><p class="dw-muted">{{ t('После создания укажите условия и выберите контрагента в карточке.') }}</p><p v-if="createError" class="dw-error" role="alert">{{ createError }}</p><div class="dw-dialog-footer"><Button type="button" variant="outline" :disabled="createBusy" @click="createOpen = false">{{ t('Отмена') }}</Button><Button :disabled="createBusy || !createTitle.trim() || (createKind === 'deal' && !createNextAction.trim())">{{ createBusy ? t('Создаём…') : t('Создать') }}</Button></div></form></DialogContent></Dialog>
  </div>
</template>

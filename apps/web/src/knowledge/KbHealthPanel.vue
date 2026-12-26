<script setup lang="ts">
// Панель «Здоровье базы» (GitLab #309):
// просроченные проверки, бесхозные статьи (с массовым назначением владельца),
// статьи без просмотров, сироты без ссылок и открытые замечания «Устарело».
import { computed, onMounted, ref, watch } from 'vue';
import { api, type KbFreshnessStatus, type KbHealthPageItem, type KbHealthReport } from '../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Toolbar } from '@/components/ui/toolbar';
import { toast } from '@/components/ui/sonner';
import {
  Activity,
  CheckCircle2,
  Clock,
  EyeOff,
  Flag,
  Link2,
  Loader2,
  RefreshCw,
  UserCheck,
  UserX,
  X,
} from '@/components/icons';
import DevSelect from '../dev/DevSelect.vue';
import { dayWithYear } from '../dev/dev-dates';
import { t as tr } from '@/i18n';

const props = withDefaults(defineProps<{
  space?: 'wiki' | 'helpdesk' | 'all';
  projectId?: number | null;
  users?: ReadonlyArray<{ id: number; name: string }>;
}>(), {
  space: 'wiki',
  projectId: null,
  users: () => [],
});

const emit = defineEmits<{
  (e: 'open-page', pageId: number): void;
  (e: 'close'): void;
  (e: 'changed'): void;
}>();

type HealthTab = 'overdue' | 'ownerless' | 'zeroViews' | 'orphans' | 'openOutdatedFeedback';

const activeTab = ref<HealthTab>('overdue');
const loading = ref(false);
const error = ref('');
const report = ref<KbHealthReport | null>(null);
const busyKey = ref<string | null>(null);

// Массовое назначение владельца на вкладке «Без владельца».
const selectedOwnerlessIds = ref<number[]>([]);
const bulkOwnerId = ref<number | null>(null);
const bulkIntervalDays = ref<number | null>(90);

const INTERVAL_OPTIONS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: tr('Без срока пересмотра') },
  { value: 30, label: tr('Раз в 30 дней') },
  { value: 60, label: tr('Раз в 60 дней') },
  { value: 90, label: tr('Раз в 90 дней') },
  { value: 180, label: tr('Раз в 180 дней') },
  { value: 365, label: tr('Раз в год') },
];

const ownerOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: tr('Выберите владельца…') },
  ...props.users.map((u) => ({ value: u.id, label: u.name })),
]);

const TABS = computed(() => {
  const t = report.value?.totals;
  return [
    { key: 'overdue' as const, label: tr('Просрочено'), count: t?.overdueCount ?? 0, icon: Clock },
    { key: 'ownerless' as const, label: tr('Без владельца'), count: t?.ownerlessCount ?? 0, icon: UserX },
    { key: 'zeroViews' as const, label: tr('Без просмотров'), count: t?.zeroViewsCount ?? 0, icon: EyeOff },
    { key: 'orphans' as const, label: tr('Сироты'), count: t?.orphansCount ?? 0, icon: Link2 },
    { key: 'openOutdatedFeedback' as const, label: tr('Устарело (отзывы)'), count: t?.openOutdatedFeedbackCount ?? 0, icon: Flag },
  ];
});

const currentItems = computed<KbHealthPageItem[]>(() => {
  if (!report.value) return [];
  return report.value[activeTab.value] ?? [];
});

const allOwnerlessSelected = computed(() => {
  const list = report.value?.ownerless ?? [];
  return list.length > 0 && list.every((item) => selectedOwnerlessIds.value.includes(item.id));
});

function freshnessLabel(status: KbFreshnessStatus): string {
  switch (status) {
    case 'verified': return tr('Проверено');
    case 'review_due': return tr('Пора проверить');
    case 'stale': return tr('Устарело');
    case 'unverified': return tr('Не проверялось');
  }
}

function freshnessBadgeClass(status: KbFreshnessStatus): string {
  switch (status) {
    case 'verified':
      return 'border-status-success-border bg-status-success-bg text-status-success-fg';
    case 'review_due':
      return 'border-status-warning-border bg-status-warning-bg text-status-warning-fg';
    case 'stale':
      return 'border-status-danger-border bg-status-danger-bg text-status-danger-fg';
    case 'unverified':
      return 'border-border bg-muted text-muted-foreground';
  }
}

let loadGen = 0;

async function loadHealth(): Promise<void> {
  if (!api.kbHealth?.health) {
    report.value = null;
    return;
  }
  const gen = ++loadGen;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.kbHealth.health({
      space: props.space,
      projectId: props.projectId,
    });
    if (gen !== loadGen) return;
    report.value = res;
    const ownerlessIds = new Set(res.ownerless.map((p) => p.id));
    selectedOwnerlessIds.value = selectedOwnerlessIds.value.filter((id) => ownerlessIds.has(id));
  } catch (e) {
    if (gen === loadGen) {
      error.value = e instanceof Error ? e.message : tr('Не удалось загрузить состояние базы знаний');
    }
  } finally {
    if (gen === loadGen) loading.value = false;
  }
}

onMounted(() => {
  void loadHealth();
});

watch(
  () => [props.space, props.projectId],
  () => {
    selectedOwnerlessIds.value = [];
    void loadHealth();
  },
);

function toggleOwnerlessSelection(pageId: number, checked: boolean | 'indeterminate'): void {
  const on = checked === true;
  if (on && !selectedOwnerlessIds.value.includes(pageId)) {
    selectedOwnerlessIds.value = [...selectedOwnerlessIds.value, pageId];
  } else if (!on) {
    selectedOwnerlessIds.value = selectedOwnerlessIds.value.filter((id) => id !== pageId);
  }
}

function toggleSelectAllOwnerless(checked: boolean | 'indeterminate'): void {
  const list = report.value?.ownerless ?? [];
  selectedOwnerlessIds.value = checked === true ? list.map((i) => i.id) : [];
}

async function applyBulkAssign(): Promise<void> {
  if (!selectedOwnerlessIds.value.length || bulkOwnerId.value == null || busyKey.value) return;
  if (!api.kbHealth?.bulkAssignOwner) return;
  busyKey.value = 'bulk-assign';
  try {
    const res = await api.kbHealth.bulkAssignOwner({
      pageIds: selectedOwnerlessIds.value,
      ownerId: bulkOwnerId.value,
      reviewIntervalDays: bulkIntervalDays.value,
    });
    toast.success(tr('Назначен владелец ({v0}): {v1} стр.', { v0: res.ownerName, v1: res.updatedCount }));
    selectedOwnerlessIds.value = [];
    emit('changed');
    await loadHealth();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось назначить владельца'));
  } finally {
    busyKey.value = null;
  }
}

async function verifyItem(item: KbHealthPageItem): Promise<void> {
  if (busyKey.value || !api.kbHealth?.verifyPage) return;
  busyKey.value = `verify:${item.id}`;
  try {
    await api.kbHealth.verifyPage(item.id, {
      resolveOutdatedFeedback: activeTab.value === 'openOutdatedFeedback',
    });
    toast.success(tr('Актуальность «{v0}» подтверждена', { v0: item.title }));
    emit('changed');
    await loadHealth();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось подтвердить актуальность'));
  } finally {
    busyKey.value = null;
  }
}

function emptyTabMessage(tab: HealthTab): string {
  switch (tab) {
    case 'overdue': return tr('Просроченных проверок актуальности нет.');
    case 'ownerless': return tr('У всех доступных статей назначен владелец.');
    case 'zeroViews': return tr('Все статьи уже просматривали.');
    case 'orphans': return tr('Статей без связей (сирот) не найдено.');
    case 'openOutdatedFeedback': return tr('Открытых замечаний «Устарело» нет.');
  }
}
</script>

<template>
  <section
    class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card"
    :aria-label="tr('Здоровье базы знаний')"
    data-test="kb-health-panel"
  >
    <header class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
      <div class="flex items-center gap-2">
        <Activity class="size-4 text-primary" aria-hidden="true" />
        <h2 class="text-sm font-semibold text-foreground">{{ tr('Здоровье базы знаний') }}</h2>
        <span
          v-if="report"
          class="rounded-full border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground tabular-nums"
          data-test="kb-health-summary-pill"
        > {{ tr('Проверено') }} {{ report.totals.verifiedPages }} {{ tr('из') }} {{ report.totals.totalPages }}
        </span>
      </div>
      <div class="flex items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          :disabled="loading"
          :aria-label="tr('Обновить отчёт здоровья базы')"
          data-test="kb-health-refresh"
          @click="loadHealth"
        >
          <RefreshCw class="size-3.5" :class="loading ? 'animate-spin' : ''" aria-hidden="true" /> {{ tr('Обновить') }} </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          :aria-label="tr('Закрыть панель здоровья базы')"
          data-test="kb-health-close"
          @click="emit('close')"
        >
          <X class="size-4" aria-hidden="true" />
        </Button>
      </div>
    </header>

    <div v-if="loading && !report" class="flex items-center gap-2 px-4 py-8 text-xs text-muted-foreground">
      <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ tr('Собираем показатели базы знаний…') }} </div>

    <Banner v-else-if="error" tone="danger" class="m-4">
      {{ error }}
      <template #actions>
        <Button type="button" size="xs" variant="destructive-soft" @click="loadHealth"> {{ tr('Повторить') }} </Button>
      </template>
    </Banner>

    <template v-else-if="report">
      <!-- KPI-сводка по 5 категориям -->
      <div
        class="grid grid-cols-2 gap-2 border-b border-border bg-muted/20 px-4 py-3 sm:grid-cols-5"
        role="tablist"
        :aria-label="tr('Категории здоровья базы знаний')"
        data-test="kb-health-kpis"
      >
        <Button
          v-for="tab in TABS"
          :key="tab.key"
          type="button"
          variant="outline"
          size="default"
          role="tab"
          :selected="activeTab === tab.key"
          :aria-selected="activeTab === tab.key"
          :data-test="`kb-health-tab-${tab.key}`"
          class="flex h-auto min-h-14 flex-col items-stretch justify-between gap-1 rounded-md px-3 py-2 text-left shadow-none motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :class="activeTab === tab.key ? '' : 'text-muted-foreground hover:text-foreground'"
          @click="activeTab = tab.key"
        >
          <span class="flex w-full items-center justify-between gap-1 text-xs">
            <span class="truncate font-medium">{{ tab.label }}</span>
            <component :is="tab.icon" class="size-3.5 shrink-0" aria-hidden="true" />
          </span>
          <span
            class="mt-1 text-lg font-semibold tabular-nums"
            :class="tab.count > 0 && (tab.key === 'overdue' || tab.key === 'openOutdatedFeedback') ? 'text-destructive' : 'text-foreground'"
          >
            {{ tab.count }}
          </span>
        </Button>
      </div>

      <!-- Панель массового назначения владельца (только на вкладке «Без владельца» и при правах администратора) -->
      <Toolbar
        v-if="activeTab === 'ownerless' && report.canBulkAssign && currentItems.length > 0"
        :variant="selectedOwnerlessIds.length > 0 ? 'selection' : 'default'"
        :aria-label="tr('Массовое назначение владельца')"
        class="rounded-none border-x-0 border-t-0 px-4 py-2.5 text-xs"
        data-test="kb-health-bulk-bar"
      >
        <label class="inline-flex min-h-7 cursor-pointer items-center gap-2 text-foreground">
          <Checkbox
            :model-value="allOwnerlessSelected"
            :aria-label="tr('Выбрать все статьи без владельца')"
            data-test="kb-health-select-all"
            @update:model-value="toggleSelectAllOwnerless"
          />
          <span>{{ tr('Выбрано:') }} {{ selectedOwnerlessIds.length }}</span>
        </label>

        <div class="min-w-44 flex-1 sm:max-w-60">
          <DevSelect
            v-model="bulkOwnerId"
            :options="ownerOptions"
            :disabled="busyKey === 'bulk-assign'"
            :aria-label="tr('Владелец для массового назначения')"
            data-test="kb-health-bulk-owner-select"
            class="h-8 w-full border-control bg-background px-2 text-xs text-foreground shadow-none"
          />
        </div>

        <div class="w-44">
          <DevSelect
            v-model="bulkIntervalDays"
            :options="INTERVAL_OPTIONS"
            :disabled="busyKey === 'bulk-assign'"
            :aria-label="tr('Период пересмотра')"
            data-test="kb-health-bulk-interval-select"
            class="h-8 w-full border-control bg-background px-2 text-xs text-foreground shadow-none"
          />
        </div>

        <Button
          type="button"
          variant="default"
          size="sm"
          :disabled="busyKey === 'bulk-assign' || !selectedOwnerlessIds.length || bulkOwnerId == null"
          data-test="kb-health-bulk-submit"
          @click="applyBulkAssign"
        >
          <UserCheck class="size-3.5" aria-hidden="true" />
          {{ busyKey === 'bulk-assign' ? tr('Назначаем…') : tr('Назначить ({v0})', { v0: selectedOwnerlessIds.length }) }}
        </Button>
      </Toolbar>

      <!-- Список статей выбранной категории -->
      <div class="min-h-0 flex-1 overflow-y-auto p-3">
        <p
          v-if="!currentItems.length"
          class="rounded-md border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground"
          data-test="kb-health-empty"
        >
          {{ emptyTabMessage(activeTab) }}
        </p>

        <ul v-else class="divide-y divide-border rounded-md border border-border bg-background" data-test="kb-health-list">
          <li
            v-for="item in currentItems"
            :key="item.id"
            :data-test="`kb-health-row-${item.id}`"
            class="flex flex-wrap items-center gap-3 px-3 py-2.5 text-xs transition-colors hover:bg-muted/40"
          >
            <Checkbox
              v-if="activeTab === 'ownerless' && report.canBulkAssign"
              :model-value="selectedOwnerlessIds.includes(item.id)"
              :aria-label="tr('Выбрать статью {v0}', { v0: item.title })"
              :data-test="`kb-health-check-${item.id}`"
              @update:model-value="(val) => toggleOwnerlessSelection(item.id, val)"
            />

            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  class="h-auto min-h-6 max-w-full justify-start border-0 p-0 text-left text-sm font-medium"
                  :data-test="`kb-health-open-${item.id}`"
                  @click="emit('open-page', item.id)"
                >
                  <span class="truncate">{{ item.title }}</span>
                </Button>
                <span
                  class="shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium"
                  :class="freshnessBadgeClass(item.freshnessStatus)"
                >
                  {{ freshnessLabel(item.freshnessStatus) }}
                </span>
                <span
                  v-if="item.projectName"
                  class="shrink-0 rounded border border-border bg-muted/60 px-1.5 py-0.5 text-xs text-muted-foreground"
                >
                  {{ item.projectName }}
                </span>
              </div>

              <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span>{{ tr('Владелец:') }} {{ item.ownerName ?? tr('не назначен') }}</span>
                <span v-if="item.reviewDueAt">{{ tr('Пересмотр:') }} {{ dayWithYear(item.reviewDueAt) }}</span>
                <span>{{ tr('Просмотров:') }} {{ item.viewCount }}</span>
                <span>{{ tr('Обновлено:') }} {{ dayWithYear(item.updatedAt) }}</span>
                <span v-if="item.openOutdatedCount > 0" class="font-medium text-destructive"> {{ tr('Замечаний «Устарело»:') }} {{ item.openOutdatedCount }}
                </span>
              </div>

              <p
                v-if="activeTab === 'openOutdatedFeedback' && item.lastOutdatedComment"
                class="mt-1 rounded border border-status-warning-border bg-status-warning-bg px-2 py-1 text-xs text-status-warning-fg"
              >
                «{{ item.lastOutdatedComment }}»
              </p>
            </div>

            <Button
              v-if="item.canEdit"
              type="button"
              size="xs"
              variant="outline"
              class="shrink-0"
              :disabled="busyKey === `verify:${item.id}`"
              :data-test="`kb-health-verify-${item.id}`"
              @click="verifyItem(item)"
            >
              <CheckCircle2 class="size-3.5" aria-hidden="true" />
              {{ busyKey === `verify:${item.id}` ? tr('Сохраняем…') : tr('Проверено') }}
            </Button>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

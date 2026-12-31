<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { computed, nextTick, onMounted, ref } from 'vue';
import { api, type Dashboard, type DashboardItem } from '../api';
import DashboardChartCard from '../overview/DashboardChartCard.vue';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/sonner';
import {
  LayoutDashboard, Plus, Trash2, RefreshCw, Loader2,
  Maximize2, Minimize2, X, Pencil, Check,
} from '@/components/icons';
import { t } from '@/i18n';

const emit = defineEmits<{ (e: 'open-record', id: number): void }>();

// Дашборд — набор сохранённых отчётов на одном экране. Карточки ссылаются на
// отчёты, поэтому конфигурация приходит вместе со списком: второго запроса за
// каждым отчётом не нужно.
const dashboards = ref<Dashboard[]>([]);
const activeId = ref<number | null>(null);
const loading = ref(false);
const error = ref('');
const actionError = ref('');
const busy = ref(false);

const createOpen = ref(false);
const newName = ref('');
const createError = ref('');

const renamingId = ref<number | null>(null);
const renameValue = ref('');
const renameInput = ref<HTMLInputElement | null>(null);

const active = computed<Dashboard | null>(
  () => dashboards.value.find((d) => d.id === activeId.value) ?? null,
);

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  actionError.value = '';
  try {
    dashboards.value = await api.dashboards();
    // Держим выбор, если дашборд ещё существует; иначе — первый из списка.
    if (!dashboards.value.some((d) => d.id === activeId.value)) {
      activeId.value = dashboards.value[0]?.id ?? null;
    }
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : t('Не удалось загрузить дашборды');
    dashboards.value = [];
    activeId.value = null;
  } finally {
    loading.value = false;
  }
}

onMounted(load);
defineExpose({ reload: load });

async function create(): Promise<void> {
  const name = newName.value.trim();
  if (!name) {
    createError.value = t('Введите название.');
    return;
  }
  busy.value = true;
  createError.value = '';
  try {
    const created = await api.createDashboard(name);
    newName.value = '';
    createOpen.value = false;
    await load();
    activeId.value = created.id;
  } catch (e) {
    createError.value = e instanceof Error ? e.message : t('Не удалось создать дашборд');
  } finally {
    busy.value = false;
  }
}

async function removeBoard(d: Dashboard): Promise<void> {
  if (!(await confirmAction(
    t('Удалить дашборд «{v0}»?', { v0: d.name }),
    {
      effect: t('Дашборд и его раскладка будут удалены.'),
      scope: t('Выбранный дашборд; сами отчёты останутся.'),
      undo: t('Автоматической отмены нет. Дашборд можно собрать заново из отчётов.'),
    },
    { destructive: true, confirmLabel: t('Удалить') },
  ))) return;
  busy.value = true;
  actionError.value = '';
  try {
    await api.deleteDashboard(d.id);
    await load();
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : t('Не удалось удалить дашборд');
  } finally {
    busy.value = false;
  }
}

function startRename(d: Dashboard): void {
  renamingId.value = d.id;
  renameValue.value = d.name;
  void nextTick(() => {
    renameInput.value?.focus();
    renameInput.value?.select();
  });
}

function cancelRename(): void {
  renamingId.value = null;
  renameValue.value = '';
}

async function submitRename(d: Dashboard): Promise<void> {
  if (busy.value) return;
  const next = renameValue.value.trim();
  if (!next) {
    toast.error(t('Введите название дашборда.'));
    return;
  }
  if (next === d.name) {
    cancelRename();
    return;
  }
  busy.value = true;
  actionError.value = '';
  try {
    await api.renameDashboard(d.id, next);
    cancelRename();
    await load();
    toast.success(t('Дашборд переименован'));
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : t('Не удалось переименовать дашборд');
  } finally {
    busy.value = false;
  }
}

async function removeItem(item: DashboardItem): Promise<void> {
  if (!(await confirmAction(t('Убрать виджет «{v0}» с дашборда?', { v0: item.reportName }), {
    effect: t('Карточка исчезнет с текущего дашборда.'),
    scope: t('Только расположение на этом дашборде; сам сохранённый отчёт не удаляется.'),
    undo: t('Отчёт можно снова добавить на дашборд из списка отчётов.'),
  }, { confirmLabel: t('Убрать'), destructive: true }))) return;
  busy.value = true;
  actionError.value = '';
  try {
    await api.removeDashboardItem(item.id);
    await load();
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : t('Не удалось убрать карточку');
  } finally {
    busy.value = false;
  }
}

async function toggleWidth(item: DashboardItem): Promise<void> {
  busy.value = true;
  actionError.value = '';
  try {
    await api.setDashboardItemWidth(item.id, item.width === 2 ? 1 : 2);
    await load();
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : t('Не удалось изменить карточку');
  } finally {
    busy.value = false;
  }
}

function browseItem(item: DashboardItem): void {
  const objectType = item.config.objectTypeKey;
  const target = objectType ? `#view=type:${objectType}` : '#view=overview';
  if (window.location.hash === target) return;
  let popFired = false;
  const markPop = (): void => { popFired = true; };
  window.addEventListener('popstate', markPop, { once: true });
  window.location.hash = target;
  setTimeout(() => {
    window.removeEventListener('popstate', markPop);
    if (!popFired) {
      window.dispatchEvent(typeof PopStateEvent === 'function' ? new PopStateEvent('popstate') : new Event('popstate'));
    }
  }, 0);
}
</script>

<template>
  <div class="mx-auto max-w-6xl">
    <!-- Заголовок раздела рисует ReportsView — здесь только действия, иначе
         на экране оказывались бы два заголовка подряд. -->
    <header class="mb-4 flex items-center gap-2">
      <p class="min-w-0 flex-1 text-xs text-muted-foreground"> {{ t('Несколько сохранённых отчётов на одном экране') }} </p>
      <Button
        type="button"
        variant="outline"
        size="default"
        :disabled="loading"
        @click="load"
      >
        <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" /> {{ t('Обновить') }}
      </Button>
      <Button type="button" size="default" @click="createOpen = true">
        <Plus class="size-4" /> {{ t('Новый дашборд') }}
      </Button>
    </header>

    <Banner v-if="error" tone="danger" class="mb-4">
      {{ error }}
      <template #actions>
        <Button type="button" variant="outline" size="sm" @click="load">{{ t('Повторить') }}</Button>
      </template>
    </Banner>

    <div v-else-if="loading" class="grid gap-3 sm:grid-cols-2">
      <div v-for="i in 4" :key="i" class="h-56 animate-pulse rounded-xl bg-skeleton"></div>
    </div>

    <!-- пустое состояние -->
    <div
      v-else-if="dashboards.length === 0"
      class="grid place-items-center rounded-card border border-dashed border-border bg-card px-6 py-20 text-center"
    >
      <span class="mb-4 grid size-16 place-items-center rounded-2xl bg-primary/10 text-primary">
        <LayoutDashboard class="size-8" />
      </span>
      <p class="text-base font-semibold text-foreground">{{ t('Дашбордов пока нет') }}</p>
      <p class="mt-1.5 max-w-md text-sm text-muted-foreground"> {{ t('Создайте дашборд и добавьте на него сохранённые отчёты — из списка отчётов, кнопкой «На дашборд».') }} </p>
      <Button class="mt-5" @click="createOpen = true">
        <Plus class="size-4" /> {{ t('Создать дашборд') }} </Button>
    </div>

    <template v-else>
      <Banner v-if="actionError" tone="danger" class="mb-4">
        {{ actionError }}
      </Banner>
      <!-- переключатель дашбордов -->
      <div class="mb-4 flex flex-wrap items-center gap-1.5">
        <template v-for="d in dashboards" :key="d.id">
          <form
            v-if="renamingId === d.id"
            class="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-surface-card px-1.5 py-0.5"
            @submit.prevent="submitRename(d)"
          >
            <input
              ref="renameInput"
              v-model="renameValue"
              type="text"
              maxlength="120"
              :aria-label="t('Новое название дашборда')"
              class="h-7 w-44 bg-transparent px-1.5 text-sm text-foreground outline-none"
              :disabled="busy"
              @keydown.esc.prevent="cancelRename"
            />
            <Button
              type="submit"
              variant="ghost"
              size="icon-xs"
              class="text-primary"
              :disabled="busy"
              :title="t('Сохранить название')"
              :aria-label="t('Сохранить название')"
            >
              <Check class="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground"
              :disabled="busy"
              :title="t('Отменить переименование')"
              :aria-label="t('Отменить переименование')"
              @click="cancelRename"
            >
              <X class="size-3.5" />
            </Button>
          </form>
          <Button
            v-else
            type="button"
            variant="ghost"
            size="sm"
            :selected="d.id === activeId"
            :aria-pressed="d.id === activeId"
            :class="d.id === activeId ? 'font-medium' : 'text-muted-foreground'"
            @click="activeId = d.id; cancelRename()"
            @dblclick="activeId = d.id; startRename(d)"
          >
            {{ d.name }}
            <span class="ml-1 text-xs opacity-70">{{ d.items.length }}</span>
          </Button>
        </template>
        <div class="flex-1"></div>
        <Button
          v-if="active && renamingId !== active.id"
          type="button"
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground hover:text-foreground"
          :disabled="busy"
          :title="t('Переименовать дашборд')"
          :aria-label="t('Переименовать дашборд')"
          @click="startRename(active)"
        >
          <Pencil class="size-4" />
        </Button>
        <Button
          v-if="active && active.canDelete !== false"
          type="button"
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground hover:text-destructive"
          :disabled="busy"
          :title="t('Удалить дашборд')"
          :aria-label="t('Удалить дашборд')"
          @click="removeBoard(active)"
        >
          <Trash2 class="size-4" />
        </Button>
      </div>

      <!-- дашборд без карточек -->
      <div
        v-if="active && active.items.length === 0"
        class="rounded-card border border-dashed border-border bg-card px-6 py-16 text-center"
      >
        <p class="text-sm font-medium text-foreground">{{ t('На дашборде нет отчётов') }}</p>
        <p class="mt-1.5 text-sm text-muted-foreground"> {{ t('Откройте список отчётов и нажмите «На дашборд» у нужного.') }} </p>
      </div>

      <!-- карточки -->
      <div v-else-if="active" class="grid gap-3 sm:grid-cols-2">
        <div
          v-for="item in active.items"
          :key="item.id"
          class="group min-w-0"
          :class="item.width === 2 ? 'sm:col-span-2' : ''"
        >
          <DashboardChartCard
            :title="item.reportName"
            :config="item.config"
            source="dashboard"
            drillable
            @open-record="(id) => emit('open-record', id)"
            @browse="browseItem(item)"
          >
            <template #actions>
              <div class="flex items-center gap-1 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  class="text-muted-foreground hover:text-foreground"
                  :disabled="busy"
                  :title="item.width === 2 ? t('Сузить до половины') : t('Растянуть на всю ширину')"
                  :aria-label="item.width === 2 ? t('Сузить до половины') : t('Растянуть на всю ширину')"
                  @click="toggleWidth(item)"
                >
                  <Minimize2 v-if="item.width === 2" class="size-3.5" />
                  <Maximize2 v-else class="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  class="text-muted-foreground hover:text-destructive"
                  :disabled="busy"
                  :title="t('Убрать с дашборда')"
                  :aria-label="t('Убрать с дашборда')"
                  @click="removeItem(item)"
                >
                  <X class="size-3.5" />
                </Button>
              </div>
            </template>
          </DashboardChartCard>
        </div>
      </div>
    </template>

    <!-- ===== Новый дашборд ===== -->
    <Dialog v-model:open="createOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ t('Новый дашборд') }}</DialogTitle>
          <DialogDescription> {{ t('Пустой набор — отчёты добавляются из их списка кнопкой «На дашборд».') }} </DialogDescription>
        </DialogHeader>
        <div class="space-y-2 py-1">
          <Label for="dash-name" class="text-xs font-medium text-muted-foreground">{{ t('Название') }}</Label>
          <Input
            id="dash-name"
            v-model="newName"
            :placeholder="t('Например: Продажи за неделю')"
            @keydown.enter.prevent="create"
          />
          <p v-if="createError" class="text-xs text-destructive">{{ createError }}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" :disabled="busy" @click="createOpen = false">{{ t('Отмена') }}</Button>
          <Button :disabled="busy" @click="create">
            <Loader2 v-if="busy" class="size-4 animate-spin" />
            <Plus v-else class="size-4" /> {{ t('Создать') }} </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { Archive, ChevronDown, Plus, Search, Tag, Trash2 } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Toolbar, ToolbarGroup, ToolbarSeparator } from '@/components/ui/toolbar';
import { toast } from '@/components/ui/sonner';
import { formatMoney, t } from '@/i18n';

type DemoStatus = 'all' | 'active' | 'overdue';

interface DemoRow {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly owner: string;
  readonly amount: string;
  readonly status: 'active' | 'overdue' | 'done';
  readonly statusLabel: string;
  readonly badge: 'soft-info' | 'soft-danger' | 'soft-success';
}

const DEMO_ROWS: readonly DemoRow[] = [
  {
    id: 'r1',
    code: t('ДОГ-418'),
    title: t('Поставка лицензий Team ERP для филиалов'),
    owner: t('А. Смирнова'),
    amount: formatMoney(1_420_000, { fractionDigits: 0 }),
    status: 'active',
    statusLabel: t('В работе'),
    badge: 'soft-info',
  },
  {
    id: 'r2',
    code: t('СЧ-902'),
    title: t('Оплата хостинга и резервных каналов связи'),
    owner: t('Д. Ковалёв'),
    amount: formatMoney(185_400, { fractionDigits: 0 }),
    status: 'overdue',
    statusLabel: t('Просрочено'),
    badge: 'soft-danger',
  },
  {
    id: 'r3',
    code: t('АКТ-271'),
    title: t('Закрытие этапа внедрения документооборота'),
    owner: t('Е. Волкова'),
    amount: formatMoney(640_000, { fractionDigits: 0 }),
    status: 'done',
    statusLabel: t('Подписан'),
    badge: 'soft-success',
  },
  {
    id: 'r4',
    code: t('ДОГ-425'),
    title: t('Сопровождение корпоративной почты и интеграций'),
    owner: t('А. Смирнова'),
    amount: formatMoney(310_000, { fractionDigits: 0 }),
    status: 'overdue',
    statusLabel: t('Просрочено'),
    badge: 'soft-danger',
  },
];

const STATUS_OPTIONS: readonly SegmentedOption<DemoStatus>[] = [
  { value: 'all', label: t('Все'), badge: DEMO_ROWS.length },
  { value: 'active', label: t('В работе'), badge: 1 },
  { value: 'overdue', label: t('Просрочено'), badge: 2 },
];

const statusFilter = ref<DemoStatus>('all');
const query = ref('');
const selectedIds = ref<ReadonlySet<string>>(new Set());
const bannerVisible = ref(true);

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase();
  return DEMO_ROWS.filter((row) => {
    if (statusFilter.value !== 'all' && row.status !== statusFilter.value) return false;
    if (q && !`${row.code} ${row.title} ${row.owner}`.toLowerCase().includes(q)) return false;
    return true;
  });
});

const allSelected = computed(
  () => filteredRows.value.length > 0 && filteredRows.value.every((r) => selectedIds.value.has(r.id)),
);

function toggleRow(id: string): void {
  const next = new Set(selectedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedIds.value = next;
}

function toggleAll(): void {
  selectedIds.value = allSelected.value
    ? new Set()
    : new Set(filteredRows.value.map((r) => r.id));
}

function clearSelection(): void {
  selectedIds.value = new Set();
}

function runBulk(label: string): void {
  toast.success(t('{v0}: обработано записей — {v1}', { v0: label, v1: selectedIds.value.size }));
  clearSelection();
}
</script>

<template>
  <div class="space-y-3" data-test="ui-kit-erp-demo">
    <Toolbar :aria-label="t('Фильтры и действия демо-реестра')">
      <ToolbarGroup class="min-w-[14rem] flex-1">
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            v-model="query"
            :placeholder="t('Поиск по номеру, названию или ответственному…')"
            :aria-label="t('Поиск по демо-реестру')"
            class="h-8 pl-8 text-xs"
          />
        </div>
        <SegmentedControl
          v-model="statusFilter"
          :options="STATUS_OPTIONS"
          mode="tab"
          size="sm"
          :aria-label="t('Фильтр по статусу')"
        />
      </ToolbarGroup>

      <ToolbarSeparator />

      <ToolbarGroup align="end">
        <ButtonGroup :aria-label="t('Создание документа')">
          <Button type="button" size="sm" @click="toast.info(t('Открыта форма создания договора'))">
            <Plus class="size-4" /> {{ t('Создать') }} </Button>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button type="button" size="icon-sm" :aria-label="t('Другие типы документов')">
                <ChevronDown class="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem @select="toast.info(t('Новый счёт'))">{{ t('Счёт на оплату') }}</DropdownMenuItem>
              <DropdownMenuItem @select="toast.info(t('Новый акт'))">{{ t('Акт выполненных работ') }}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ButtonGroup>
      </ToolbarGroup>
    </Toolbar>

    <Banner
      v-if="bannerVisible"
      tone="warning"
      :title="t('2 документа требуют внимания')"
      dismissible
      @dismiss="bannerVisible = false"
    > {{ t('По документам СЧ-902 и ДОГ-425 истёк плановый срок согласования.') }} <template #actions>
        <Button
          type="button"
          variant="outline"
          size="xs"
          class="border-current/30 bg-transparent text-current hover:border-current/50 hover:bg-current/10"
          @click="statusFilter = 'overdue'"
        > {{ t('Показать просроченные') }} </Button>
      </template>
    </Banner>

    <Toolbar
      v-if="selectedIds.size > 0"
      variant="selection"
      :aria-label="t('Массовые действия по выбранным записям')"
      data-test="erp-demo-selection-toolbar"
    >
      <span class="text-xs font-semibold tabular-nums">{{ t('Выбрано:') }} {{ selectedIds.size }}</span>
      <ToolbarSeparator />
      <ToolbarGroup>
        <ButtonGroup :aria-label="t('Массовые операции')">
          <Button type="button" variant="outline" size="xs" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="runBulk(t('В архив'))">
            <Archive class="size-3.5" /> {{ t('В архив') }} </Button>
          <Button type="button" variant="outline" size="xs" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="runBulk(t('Назначить метку'))">
            <Tag class="size-3.5" /> {{ t('Метка') }} </Button>
        </ButtonGroup>
        <Button type="button" variant="destructive-soft" size="xs" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="runBulk(t('Удаление'))">
          <Trash2 class="size-3.5" /> {{ t('Удалить') }} </Button>
      </ToolbarGroup>
      <ToolbarGroup align="end">
        <Button type="button" variant="ghost" size="xs" @click="clearSelection">{{ t('Снять выбор') }}</Button>
      </ToolbarGroup>
    </Toolbar>

    <div class="border-t border-border" data-test="erp-demo-table-wrap">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead class="w-10">
              <Checkbox
                :model-value="allSelected"
                :aria-label="t('Выбрать все строки демо-реестра')"
                @update:model-value="toggleAll"
              />
            </TableHead>
            <TableHead>{{ t('Документ') }}</TableHead>
            <TableHead>{{ t('Ответственный') }}</TableHead>
            <TableHead>{{ t('Статус') }}</TableHead>
            <TableHead class="text-right">{{ t('Сумма') }}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="row in filteredRows" :key="row.id">
            <TableCell>
              <Checkbox
                :model-value="selectedIds.has(row.id)"
                :aria-label="t('Выбрать {v0}', { v0: row.code })"
                @update:model-value="toggleRow(row.id)"
              />
            </TableCell>
            <TableCell>
              <div class="font-medium text-foreground">{{ row.title }}</div>
              <div class="text-xs text-muted-foreground">{{ row.code }}</div>
            </TableCell>
            <TableCell class="text-muted-foreground">{{ row.owner }}</TableCell>
            <TableCell>
              <Badge :variant="row.badge">{{ row.statusLabel }}</Badge>
            </TableCell>
            <TableCell class="text-right font-medium tabular-nums">{{ row.amount }}</TableCell>
          </TableRow>
          <TableRow v-if="filteredRows.length === 0">
            <TableCell colspan="5" class="py-8 text-center text-xs text-muted-foreground"> {{ t('По условиям фильтра документов нет.') }} </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  </div>
</template>

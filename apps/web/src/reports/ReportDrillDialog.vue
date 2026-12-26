<script setup lang="ts">
import { ref, watch } from 'vue';
import { api, type ReportConfig, type ReportDrillRecord, type ReportRange } from '../api';
import type { DrillRequest } from './ReportGrid.vue';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader2, AlertTriangle, Inbox } from '@/components/icons';
import { formatDate } from '@/lib/format';
import { t } from '@/i18n';

// Записи под ячейкой сводной. Список приходит с сервера тем же кодом, что
// считал агрегат (buildBase + предикаты осей), поэтому число в ячейке и длина
// этого списка не расходятся.
const props = defineProps<{
  open: boolean;
  config: ReportConfig;
  request: DrillRequest | null;
  range?: ReportRange;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'open-record', id: number): void;
}>();

const rows = ref<ReportDrillRecord[]>([]);
const total = ref(0);
const page = ref(1);
const limit = 25;
const loading = ref(false);
const error = ref('');

// Гонка запросов: пока грузится один провал, пользователь может кликнуть
// другую ячейку — показываем ответ только на последний запрос.
let requestSeq = 0;

async function load(req: DrillRequest, target = 1): Promise<void> {
  const seq = ++requestSeq;
  page.value = target;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.drillReport(props.config, {
      rowKey: req.rowKey, colKey: req.colKey, page: target, limit,
    }, props.range);
    if (seq !== requestSeq) return;
    const last = Math.max(1, Math.ceil(res.total / limit));
    if (target > last) return load(req, last);
    rows.value = res.rows;
    total.value = res.total;
  } catch (e) {
    if (seq !== requestSeq) return;
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить записи');
    rows.value = [];
    total.value = 0;
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

watch(
  () => [props.open, props.request, props.range] as const,
  ([isOpen, req]) => {
    if (isOpen && req) void load(req);
    else requestSeq++;
  },
  { immediate: true },
);

const fmtDate = (iso: string | null): string => formatDate(iso);

function pick(id: number): void {
  emit('open-record', id);
  emit('update:open', false);
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{{ t('Записи под ячейкой') }}</DialogTitle>
        <DialogDescription>{{ request?.title || '—' }}</DialogDescription>
      </DialogHeader>

      <div v-if="loading" class="grid place-items-center py-12 text-sm text-muted-foreground">
        <Loader2 class="mb-2 size-6 animate-spin text-primary" /> {{ t('Загружаем записи…') }} </div>

      <div
        v-else-if="error"
        class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
      >
        <AlertTriangle class="mt-0.5 size-4 shrink-0" />
        <span>{{ error }}</span>
        <Button v-if="request" type="button" variant="link" size="xs" class="ml-auto h-auto px-0 py-0 text-destructive underline" @click="load(request, page)">{{ t('Повторить') }}</Button>
      </div>

      <div v-else-if="rows.length === 0" class="grid place-items-center py-12 text-center">
        <span class="mb-3 grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
          <Inbox class="size-6" />
        </span>
        <p class="text-sm font-medium text-foreground">{{ t('Записей нет') }}</p>
        <p class="mt-1 max-w-xs text-xs text-muted-foreground"> {{ t('Под это сочетание не подошла ни одна запись.') }} </p>
      </div>

      <template v-else>
        <ul class="max-h-[26rem] space-y-1 overflow-y-auto pr-1">
          <li v-for="r in rows" :key="r.id">
            <Button
              type="button"
              variant="ghost"
              class="h-auto w-full justify-start gap-2.5 px-2.5 py-2 text-left font-normal focus-visible:focus-ring-inset"
              @click="pick(r.id)"
            >
              <span
                class="size-2.5 shrink-0 rounded-full"
                :style="{ background: r.statusColor || 'var(--muted-foreground)' }"
                :title="r.statusName || t('Без статуса')"
              ></span>
              <span class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {{ r.title || t('Запись #{v0}', { v0: r.id }) }}
              </span>
              <Badge variant="secondary" class="shrink-0 font-normal">{{ r.objectTypeName }}</Badge>
              <span
                class="w-[5.5rem] shrink-0 text-right text-xs tabular-nums text-muted-foreground"
                :title="t('Срок')"
              >
                {{ fmtDate(r.dueAt) }}
              </span>
            </Button>
          </li>
        </ul>

        <nav class="flex items-center justify-between gap-2 text-sm" :aria-label="t('Страницы записей')">
          <Button
            v-if="request && total > limit" type="button" variant="outline" size="sm" :disabled="page === 1"
            @click="load(request, page - 1)"
          >{{ t('Назад') }}</Button>
          <span aria-live="polite" class="tabular-nums text-muted-foreground">
            <template v-if="total > limit">{{ t('{v0}–{v1} из {v2}', { v0: (page - 1) * limit + 1, v1: (page - 1) * limit + rows.length, v2: total }) }}</template>
            <template v-else>{{ t('Записей · {v0}', { v0: total }) }}</template>
          </span>
          <Button
            v-if="request && total > limit" type="button" variant="outline" size="sm" :disabled="page * limit >= total"
            @click="load(request, page + 1)"
          >{{ t('Далее') }}</Button>
        </nav>
      </template>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
// Кнопка-меню выгрузки вида «Разработки» или проекта целиком в XLSX/CSV (GitLab #347).
import { computed, ref } from 'vue';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Download, FileText, Loader2, Table } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { authHeader, clearAuth } from '../auth';
import { fileNameFromDisposition } from '../records/page-files';
import { t } from '@/i18n';

export type ExportQueryParams = Record<string, string | number | boolean | null | undefined>;

const props = withDefaults(defineProps<{
  endpoint: string;
  params?: ExportQueryParams;
  cards?: readonly { id: number }[];
  compact?: boolean;
  label?: string;
  fallbackName?: string;
  disabled?: boolean;
}>(), {
  params: () => ({}),
  fallbackName: 'export',
  disabled: false,
});

const resolvedLabel = computed(() => props.label ?? t('Выгрузить'));

const exporting = ref(false);
const filterError = computed(() => {
  const value = props.params.assigneeIds;
  if (value == null) return '';
  const ids = String(value).split(',');
  if (ids.length > 50) return t('Выберите не более 50 исполнителей для выгрузки');
  return ids.some(id => !/^[1-9]\d*$/.test(id.trim()) || !Number.isSafeInteger(Number(id)))
    ? t('Проверьте список исполнителей для выгрузки') : '';
});
const unavailable = computed(() => exporting.value || props.disabled || props.cards?.length === 0 || !!filterError.value);

function buildUrl(format: 'xlsx' | 'csv'): string {
  const query = new URLSearchParams();
  query.set('format', format);
  for (const [key, val] of Object.entries(props.params ?? {})) {
    if (val === undefined || val === null || val === '' || val === false) continue;
    query.set(key, val === true ? '1' : String(val));
  }
  const sep = props.endpoint.includes('?') ? '&' : '?';
  return `${props.endpoint}${sep}${query.toString()}`;
}

async function download(format: 'xlsx' | 'csv'): Promise<void> {
  if (unavailable.value) return;
  exporting.value = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const init: RequestInit = { headers: authHeader(), signal: controller.signal };
    if (props.cards !== undefined) {
      init.method = 'POST';
      init.headers = { ...init.headers, 'Content-Type': 'application/json' };
      init.body = JSON.stringify({ cardIds: [...new Set(props.cards.map(card => card.id))] });
    }
    const res = await fetch(buildUrl(format), init);
    if (res.status === 401) {
      clearAuth();
      throw new Error(t('Требуется вход'));
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(body.error || t('Не удалось выгрузить файл (HTTP {v0})', { v0: res.status }));
    }
    const blob = await res.blob();
    const filename = fileNameFromDisposition(res.headers.get('Content-Disposition'))
      ?? `${props.fallbackName}.${format}`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось выгрузить файл'));
  } finally {
    clearTimeout(timer);
    exporting.value = false;
  }
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button
        type="button"
        variant="ghost"
        :size="compact ? 'icon-xs' : 'xs'"
        data-test="dev-export-trigger"
        class="shrink-0 gap-1 rounded-md text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-muted-foreground active:bg-transparent enabled:hover:bg-muted enabled:hover:text-foreground enabled:active:bg-surface-selected disabled:pointer-events-auto disabled:cursor-default disabled:opacity-50 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :class="compact ? 'size-6 justify-center p-0' : 'h-auto px-2 py-1'"
        :disabled="unavailable"
        :title="filterError || resolvedLabel"
      >
        <Loader2 v-if="exporting" class="size-3.5 animate-spin" />
        <Download v-else class="size-3.5" />
        <span :class="{ 'sr-only': compact }">{{ filterError || resolvedLabel }}</span>
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="w-44">
      <DropdownMenuItem data-test="dev-export-xlsx" @select="download('xlsx')">
        <Table class="mr-2 size-3.5 text-muted-foreground" />
        Excel (.xlsx)
      </DropdownMenuItem>
      <DropdownMenuItem data-test="dev-export-csv" @select="download('csv')">
        <FileText class="mr-2 size-3.5 text-muted-foreground" />
        CSV (.csv)
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

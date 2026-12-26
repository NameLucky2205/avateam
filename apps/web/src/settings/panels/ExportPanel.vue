<script setup lang="ts">
// Экспорт данных: выгрузка записей любого типа в CSV (эндпоинт
// /api/records/export существует давно — это его интерфейс в настройках,
// по образцу «Экспорт данных» Планфикса). Файл с BOM — открывается в Excel.
import { onMounted, ref } from 'vue';
import { api, type ObjectTypeLite } from '../../api';
import { csvBlob } from '../../csv-file';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { Download, Loader2 } from '@/components/icons';
import { t as tr } from '@/i18n';

const types = ref<ObjectTypeLite[]>([]);
const busyKey = ref<string | null>(null);

async function load(): Promise<void> {
  try {
    types.value = await api.objectTypes();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось загрузить типы'));
  }
}

/** Скачать CSV типа: fetch с токеном → blob → ссылка на скачивание. */
async function download(t: ObjectTypeLite): Promise<void> {
  if (busyKey.value) return;
  busyKey.value = t.key;
  try {
    const { csv, rows, truncated } = await api.exportRecordsCsv(t.key);
    const blob = csvBlob(csv); // с BOM: Response.text() его срезает (GitLab #96)
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${t.name}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    // Обрезанную выгрузку называем обрезанной: иначе человек решит, что
    // записей столько и есть, и построит на этом отчёт.
    if (truncated) toast.warning(tr('Выгружены первые {v0} записей «{v1}» — это потолок выгрузки', { v0: rows, v1: t.name }));
    else toast.success(tr('Выгрузка «{v0}» скачана: {v1} записей', { v0: t.name, v1: rows }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось выгрузить'));
  } finally {
    busyKey.value = null;
  }
}

onMounted(load);
</script>

<template>
  <div class="flex flex-col gap-3">
    <p class="text-xs text-muted-foreground"> {{ tr('Выгрузка всех записей типа в CSV (границы видимости учитываются — участник получит только доступные ему записи). Для переноса в другую систему или Excel.') }} </p>
    <ul class="divide-y divide-border rounded-lg border border-border">
      <li v-for="t in types" :key="t.key" class="flex items-center gap-3 px-3 py-2 text-sm">
        <span class="min-w-0 flex-1 truncate font-medium">{{ t.name }}</span>
        <code class="shrink-0 text-xs text-muted-foreground">{{ t.key }}</code>
        <Button size="sm" variant="outline" class="gap-1.5" :disabled="busyKey !== null" @click="download(t)">
          <Loader2 v-if="busyKey === t.key" class="size-4 animate-spin" />
          <Download v-else class="size-4" /> CSV
        </Button>
      </li>
    </ul>
    <p v-if="types.length === 0" class="text-sm text-muted-foreground">{{ tr('Типы объектов не загружены.') }}</p>
  </div>
</template>

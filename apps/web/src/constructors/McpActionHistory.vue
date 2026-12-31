<script setup lang="ts">
import { ref, watch } from 'vue';
import { req } from '../http';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{ admin?: boolean; userId?: number; apiKeyId?: number }>();
const statuses = { ok: t('Выполнено'), dry_run: t('Проверка'), error: t('Ошибка') } as const;
interface LogEntry {
  id: number;
  userId: number | null;
  userName: string | null;
  apiKeyId: number | null;
  toolName: string;
  createdAt: string;
  status: keyof typeof statuses;
  recordId: number | null;
  source?: string | null;
  provider?: string | null;
  model?: string | null;
  proposalId?: number | null;
  decision?: string | null;
  aiAgentId?: number | null;
}

const pageSize = 20;
const entries = ref<LogEntry[]>([]);
const status = ref('all');
const loading = ref(false);
const failed = ref(false);
const hasMore = ref(false);
let generation = 0;

// Не выводим аргументы, пользовательские имена ключей, текст ошибок или содержимое записей.
function toolLabel(name: string): string {
  return /^[a-z][a-z0-9_]{0,119}$/.test(name) && !name.startsWith('mcp_') ? name : t('Инструмент MCP');
}

async function load(append = false): Promise<void> {
  const requestId = ++generation;
  const previous = append ? entries.value : [];
  entries.value = previous;
  const query = new URLSearchParams({ limit: String(pageSize + 1) });
  if (!props.admin) query.set('mine', 'true');
  else if (props.userId) query.set('userId', String(props.userId));
  if (props.apiKeyId) query.set('apiKeyId', String(props.apiKeyId));
  if (status.value !== 'all') query.set('status', status.value);
  const cursor = previous.at(-1)?.id;
  if (cursor) query.set('beforeId', String(cursor));
  loading.value = true;
  failed.value = false;
  try {
    const { items } = await req<{ items: LogEntry[] }>(`/api/mcp/action-log?${query}`);
    if (requestId !== generation) return;
    entries.value = [...previous, ...items.slice(0, pageSize)];
    hasMore.value = items.length > pageSize;
  } catch {
    if (requestId === generation) failed.value = true;
  } finally {
    if (requestId === generation) loading.value = false;
  }
}

watch([() => props.admin, () => props.userId, () => props.apiKeyId, status], () => { void load(); }, { immediate: true });
</script>

<template>
  <Card class="min-w-0">
    <CardHeader class="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
      <CardTitle class="text-base">{{ admin ? t('Действия агентов организации') : t('Действия моих агентов') }}</CardTitle>
      <div class="flex flex-wrap gap-2">
        <slot name="filters" />
        <Select v-model="status">
          <SelectTrigger class="h-8 w-40" :aria-label="t('Результат действия')">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{{ t('Все результаты') }}</SelectItem>
            <SelectItem v-for="(label, value) in statuses" :key="value" :value="value">{{ label }}</SelectItem>
          </SelectContent>
        </Select>
        <Button type="button" size="sm" variant="outline" :disabled="loading" @click="load()">{{ t('Обновить') }}</Button>
      </div>
    </CardHeader>
    <CardContent class="space-y-3" :aria-busy="loading">
      <ol v-if="entries.length" class="divide-y text-sm">
        <li v-for="entry in entries" :key="entry.id" class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
          <div class="min-w-0 flex-1 basis-52">
            <code class="break-all text-xs">{{ toolLabel(entry.toolName) }}</code>
            <span v-if="entry.recordId" class="text-xs"> {{ t('· Запись №') }}{{ entry.recordId }}</span>
            <p v-if="entry.source === 'assistant'" class="break-words text-xs text-muted-foreground" data-testid="assistant-log-meta">
              {{ t('Ассистент') }}<template v-if="entry.aiAgentId"> · {{ t('агент №') }}{{ entry.aiAgentId }}</template><template v-if="entry.provider"> · {{ entry.provider }}</template><template v-if="entry.model"> · {{ entry.model }}</template><template v-if="entry.proposalId"> · {{ t('предложение №') }}{{ entry.proposalId }}</template><template v-if="entry.decision"> · {{ entry.decision }}</template>
            </p>
            <p class="break-words text-xs text-muted-foreground">
              <template v-if="admin">{{ entry.userName || (entry.userId ? t('Пользователь №') + entry.userId : t('Агент')) }} · </template>
              <template v-if="entry.apiKeyId">{{ t('Ключ №') }}{{ entry.apiKeyId }} · </template>
              <time :datetime="entry.createdAt">{{ new Date(entry.createdAt).toLocaleString(intlLocale()) }}</time>
            </p>
          </div>
          <span :class="{ 'text-destructive': entry.status === 'error' }">{{ statuses[entry.status] }}</span>
        </li>
      </ol>
      <Banner v-if="failed" tone="danger"> {{ t('Не удалось загрузить журнал действий.') }} <template #actions>
          <Button type="button" size="xs" variant="outline" @click="load(entries.length > 0)">{{ t('Повторить') }}</Button>
        </template>
      </Banner>
      <p v-else-if="loading" role="status" class="text-sm text-muted-foreground">{{ t('Загружаем действия…') }}</p>
      <p v-else-if="!entries.length" role="status" class="text-sm text-muted-foreground">{{ t('Действий по этим условиям пока нет.') }}</p>
      <Button v-else-if="hasMore" type="button" variant="outline" size="sm" @click="load(true)">{{ t('Показать ещё') }}</Button>
    </CardContent>
  </Card>
</template>

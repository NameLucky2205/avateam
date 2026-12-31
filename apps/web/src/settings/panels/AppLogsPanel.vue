<script setup lang="ts">
// «Настройки → Журнал приложения» (задача #60722): записи журнала API из
// отдельной базы логов. Раньше они жили только в `docker logs` и пропадали при
// каждой выкладке. Только владелец и администратор — сервер проверяет роль сам.
import { onMounted, ref, watch } from 'vue';
import { req } from '../../http';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2, RotateCcw, ChevronRight, ChevronDown } from '@/components/icons';
import {
  EMPTY_FILTERS, LEVEL_OPTIONS, buildLogsQuery, formatLogTime, hasDetails, levelView,
  type AppLogItem, type AppLogsFilters, type AppLogsPage, type AppLogsStatus,
} from './app-logs';
import { t } from '@/i18n';

const PAGE = 100;
const SEARCH_DEBOUNCE_MS = 400;
const ALL_VALUE = '__all__';

const status = ref<AppLogsStatus | null>(null);
const modules = ref<string[]>([]);
const items = ref<AppLogItem[]>([]);
const nextCursor = ref<string | null>(null);
const filters = ref<AppLogsFilters>({ ...EMPTY_FILTERS });
const loading = ref(false);
const loadingMore = ref(false);
const error = ref('');
const expanded = ref<Set<number>>(new Set());

/** Номер последней загрузки: ответ на устаревшие фильтры не затирает свежий. */
let generation = 0;

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

async function loadStatus(): Promise<void> {
  try {
    status.value = await req<AppLogsStatus>('/api/app-logs/status');
    if (status.value.configured) {
      // Гасим намеренно: список модулей — только подсказка в фильтре («Все
      // модули» остаётся рабочим), а сам журнал грузится отдельным запросом и
      // свою ошибку покажет.
      modules.value = await req<string[]>('/api/app-logs/modules').catch(() => []);
    }
  } catch (e) {
    error.value = message(e);
  }
}

async function load(): Promise<void> {
  const mine = ++generation;
  loading.value = true;
  error.value = '';
  try {
    const page = await req<AppLogsPage>(`/api/app-logs?${buildLogsQuery(filters.value, null, PAGE)}`);
    if (mine !== generation) return;
    items.value = page.items;
    nextCursor.value = page.nextCursor;
    expanded.value = new Set();
  } catch (e) {
    if (mine === generation) error.value = message(e);
  } finally {
    if (mine === generation) loading.value = false;
  }
}

async function loadMore(): Promise<void> {
  if (!nextCursor.value || loadingMore.value) return;
  const mine = generation;
  loadingMore.value = true;
  try {
    const page = await req<AppLogsPage>(`/api/app-logs?${buildLogsQuery(filters.value, nextCursor.value, PAGE)}`);
    if (mine !== generation) return;
    items.value = [...items.value, ...page.items];
    nextCursor.value = page.nextCursor;
  } catch (e) {
    error.value = message(e);
  } finally {
    loadingMore.value = false;
  }
}

function toggle(item: AppLogItem): void {
  if (!hasDetails(item)) return;
  const next = new Set(expanded.value);
  if (next.has(item.id)) next.delete(item.id);
  else next.add(item.id);
  expanded.value = next;
}

/** Все записи одного запроса: клик по номеру запроса. */
function showRequest(reqId: string): void {
  filters.value = { ...EMPTY_FILTERS, reqId };
}

function resetFilters(): void {
  filters.value = { ...EMPTY_FILTERS };
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;
watch(filters, (now, before) => {
  if (!status.value?.configured) return;
  if (searchTimer) clearTimeout(searchTimer);
  // Текст печатают по букве — ждём паузы; остальные фильтры — сразу.
  const typing = now.q !== before.q || now.reqId !== before.reqId;
  searchTimer = setTimeout(() => { void load(); }, typing ? SEARCH_DEBOUNCE_MS : 0);
}, { deep: true });

function extraText(item: AppLogItem): string {
  return JSON.stringify(item.extra, null, 2);
}

onMounted(async () => {
  await loadStatus();
  if (status.value?.configured) await load();
});

const field = 'h-9 rounded-md border border-input bg-background px-2 text-sm';
</script>

<template>
  <div class="flex flex-col gap-3">
    <div v-if="status && !status.configured" class="rounded-lg border border-border bg-muted/40 p-4 text-sm"> {{ t('Журнал приложения не подключён: на сервере не задана переменная') }} <code>DATABASE_URL_LOGS</code>{{ t('. Пока её нет, записи пишутся только в вывод контейнера и пропадают при выкладке.') }} </div>

    <template v-else-if="status">
      <p class="text-xs text-muted-foreground"> {{ t('Хранятся') }} {{ status.retentionDays }} {{ t('дн., пишутся записи уровня «') }}{{ status.minLevel }}{{ t('» и выше.') }} <span v-if="status.failing" class="text-status-warning-fg"> {{ t('Сейчас база логов не принимает записи — свежие могут отсутствовать.') }} </span>
        <span v-if="status.dropped > 0">{{ t('Отброшено при перегрузке с последнего запуска:') }} {{ status.dropped }}.</span>
      </p>

      <!-- Фильтры -->
      <div class="flex flex-wrap items-end gap-2">
        <div class="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{{ t('Уровень') }}</span>
          <Select
            :model-value="filters.level || ALL_VALUE"
            @update:model-value="(v) => { filters.level = v === ALL_VALUE || v == null ? '' : String(v); }"
          >
            <SelectTrigger class="w-auto min-w-44 text-foreground" :aria-label="t('Уровень')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="o in LEVEL_OPTIONS" :key="o.value || ALL_VALUE" :value="o.value || ALL_VALUE">{{ t(o.label) }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{{ t('Модуль') }}</span>
          <Select
            :model-value="filters.module || ALL_VALUE"
            @update:model-value="(v) => { filters.module = v === ALL_VALUE || v == null ? '' : String(v); }"
          >
            <SelectTrigger class="w-auto min-w-36 max-w-48 text-foreground" :aria-label="t('Модуль')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="ALL_VALUE">{{ t('Все модули') }}</SelectItem>
              <SelectItem v-for="m in modules" :key="m" :value="m">{{ m }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label class="flex min-w-48 flex-1 flex-col gap-1 text-xs text-muted-foreground"> {{ t('Текст') }} <Input v-model="filters.q" :placeholder="t('Сообщение или текст ошибки')" maxlength="200" />
        </label>
        <label class="flex flex-col gap-1 text-xs text-muted-foreground"> {{ t('С') }} <input v-model="filters.from" type="datetime-local" :class="field">
        </label>
        <label class="flex flex-col gap-1 text-xs text-muted-foreground"> {{ t('По') }} <input v-model="filters.to" type="datetime-local" :class="field">
        </label>
        <Button type="button" variant="outline" size="sm" class="h-9" :title="t('Сбросить фильтры')" @click="resetFilters">
          <RotateCcw class="size-4" /> {{ t('Сбросить') }} </Button>
      </div>
      <p v-if="filters.reqId" class="text-xs text-muted-foreground"> {{ t('Показаны записи запроса') }} <code>{{ filters.reqId }}</code>.
        <Button type="button" variant="link" size="xs" class="h-auto p-0 align-baseline text-xs font-normal" @click="filters = { ...filters, reqId: '' }">{{ t('Показать все') }}</Button>
      </p>

      <p v-if="error" class="text-sm text-destructive">{{ error }}</p>

      <div v-if="loading" class="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка…') }} </div>
      <p v-else-if="items.length === 0 && !error" class="py-6 text-sm text-muted-foreground"> {{ t('Записей по этим условиям нет.') }} </p>

      <!-- Записи -->
      <div v-else-if="items.length > 0" class="overflow-x-auto rounded-lg border border-border">
        <div
          class="grid grid-cols-[1rem_10.5rem_6rem_8rem_minmax(16rem,1fr)] items-center gap-x-3 border-b border-border
                 bg-muted/50 px-3 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground"
        >
          <span /><span>{{ t('Когда') }}</span><span>{{ t('Уровень') }}</span><span>{{ t('Модуль') }}</span><span>{{ t('Сообщение') }}</span>
        </div>
        <div class="divide-y divide-border">
          <div v-for="item in items" :key="item.id">
            <!-- Строка с подробностями — кнопка: раскрывается и мышью, и с клавиатуры. -->
            <Button
              v-if="hasDetails(item)"
              type="button"
              variant="ghost"
              size="default"
              :aria-expanded="expanded.has(item.id)"
              class="grid h-auto w-full grid-cols-[1rem_10.5rem_6rem_8rem_minmax(16rem,1fr)] items-start justify-stretch gap-0 gap-x-3 whitespace-normal rounded-none border-0 px-3 py-1.5 text-left text-sm font-normal hover:bg-row-hover active:bg-row-hover focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
              @click="toggle(item)"
            >
              <component
                :is="expanded.has(item.id) ? ChevronDown : ChevronRight"
                class="mt-0.5 size-4 text-muted-foreground"
              />
              <span class="tabular-nums text-xs text-muted-foreground">{{ formatLogTime(item.ts) }}</span>
              <span>
                <span class="inline-block rounded-full px-2 py-0.5 text-xs font-medium" :class="levelView(item.level).cls">
                  {{ levelView(item.level).label }}
                </span>
              </span>
              <span class="truncate text-xs text-muted-foreground">{{ item.module ?? '—' }}</span>
              <span class="min-w-0 break-words">
                {{ item.msg || item.err?.message || '—' }}
                <span v-if="item.err?.message && item.msg && item.msg !== item.err.message" class="text-destructive">
                  — {{ item.err.message }}
                </span>
              </span>
            </Button>
            <div
              v-else
              class="grid w-full grid-cols-[1rem_10.5rem_6rem_8rem_minmax(16rem,1fr)] items-start gap-x-3 px-3 py-1.5 text-left text-sm"
            >
              <span />
              <span class="tabular-nums text-xs text-muted-foreground">{{ formatLogTime(item.ts) }}</span>
              <span>
                <span class="inline-block rounded-full px-2 py-0.5 text-xs font-medium" :class="levelView(item.level).cls">
                  {{ levelView(item.level).label }}
                </span>
              </span>
              <span class="truncate text-xs text-muted-foreground">{{ item.module ?? '—' }}</span>
              <span class="min-w-0 break-words">
                {{ item.msg || item.err?.message || '—' }}
                <span v-if="item.err?.message && item.msg && item.msg !== item.err.message" class="text-destructive">
                  — {{ item.err.message }}
                </span>
              </span>
            </div>
            <div v-if="expanded.has(item.id)" class="space-y-2 bg-muted/30 px-3 py-2 pl-10 text-xs">
              <div class="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                <span v-if="item.reqId"> {{ t('Запрос:') }} <Button type="button" variant="link" size="xs" class="h-auto p-0 align-baseline font-mono text-xs font-normal" @click.stop="showRequest(item.reqId)">
                    {{ item.reqId }}
                  </Button>
                </span>
                <span v-if="item.userId">{{ t('Пользователь №') }} {{ item.userId }}</span>
                <span v-if="item.accountId">{{ t('Аккаунт №') }} {{ item.accountId }}</span>
              </div>
              <pre
                v-if="item.err?.stack"
                class="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background p-2 font-mono"
              >{{ item.err.stack }}</pre>
              <pre
                v-if="Object.keys(item.extra).length"
                class="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background p-2 font-mono"
              >{{ extraText(item) }}</pre>
            </div>
          </div>
        </div>
      </div>

      <div v-if="nextCursor && !loading" class="flex justify-center">
        <Button type="button" variant="outline" size="sm" :disabled="loadingMore" @click="loadMore">
          <Loader2 v-if="loadingMore" class="size-4 animate-spin" /> {{ t('Показать ещё') }} </Button>
      </div>
    </template>

    <div v-else-if="error" class="text-sm text-destructive">{{ error }}</div>
    <div v-else class="flex items-center gap-2 py-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка…') }} </div>
  </div>
</template>

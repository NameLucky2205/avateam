<script setup lang="ts">
// Добавить в релиз задачу проекта продукта: поиск по номеру или названию (GitLab #386).
// Окно то же, что у «Добавить» в колонке доски; на доску задача не встаёт.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../api';
import type { ReleaseCandidate } from '../api/dev-product-releases';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { toast } from '@/components/ui/sonner';
import { Plus } from '@/components/icons';
import { createLatestGuard } from '../lib/latest';
import { taskKey } from './board-git';
import { t } from '@/i18n';

const props = defineProps<{ releaseId: number; releaseName: string; /** Релиз идёт: добавление — изменение плана, нужна причина (GitLab #392). */ running?: boolean }>();
const emit = defineEmits<{ (e: 'added'): void; /** Релиз успели запустить — карточку пора перечитать. */ (e: 'stale'): void }>();

const SEARCH_DEBOUNCE_MS = 250;
const MIN_QUERY = 2;

const open = ref(false);
const q = ref('');
const items = ref<ReleaseCandidate[]>([]);
const loading = ref(false);
const searchError = ref('');
const adding = ref<number | null>(null);
const reason = ref('');
const needsReason = computed(() => props.running === true && !reason.value.trim());
/** Ответы поиска приходят не по порядку: применяем только последний. */
const guard = createLatestGuard();
let timer: ReturnType<typeof setTimeout> | undefined;

watch(q, (value) => {
  clearTimeout(timer);
  const ticket = guard.begin();
  const term = value.trim();
  searchError.value = '';
  items.value = [];
  loading.value = term.length >= MIN_QUERY;
  if (!loading.value) return;
  timer = setTimeout(async () => {
    try {
      const found = await api.devProductReleases.candidates(props.releaseId, term);
      if (guard.isCurrent(ticket)) items.value = found.items;
    } catch (e) {
      if (guard.isCurrent(ticket)) searchError.value = e instanceof Error ? e.message : t('Не удалось найти задачи');
    } finally {
      if (guard.isCurrent(ticket)) loading.value = false;
    }
  }, SEARCH_DEBOUNCE_MS);
});
watch(open, (shown) => { if (!shown) { q.value = ''; reason.value = ''; } });
onBeforeUnmount(() => clearTimeout(timer));

async function add(task: ReleaseCandidate): Promise<void> {
  if (adding.value != null || needsReason.value) return;
  adding.value = task.id;
  try {
    await api.devProductReleases.setTasks([task.id], props.releaseId, { fromCard: true, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) });
    toast.success(t('Задача добавлена в релиз «{v0}»', { v0: props.releaseName }));
    items.value = items.value.filter((x) => x.id !== task.id);
    emit('added');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось добавить задачу в релиз'));
    if (!props.running) emit('stale');
  } finally {
    adding.value = null;
  }
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button type="button" size="sm" variant="outline" data-test="release-add-task"><Plus /> {{ t('Добавить задачу') }}</Button>
    </PopoverTrigger>
    <PopoverContent class="w-80 max-w-[calc(100vw-1rem)] p-0" align="end">
      <div class="border-b border-border p-2">
        <div v-if="running" class="mb-2">
          <label for="release-add-reason" class="mb-1 block text-xs font-medium">{{ t('Почему добавляем в идущий релиз') }}</label>
          <Input id="release-add-reason" v-model="reason" class="h-8 text-sm" maxlength="500" :placeholder="t('Например: срочно, ломает вход')" data-test="release-add-reason" />
        </div>
        <Input v-model="q" class="h-8 text-sm" :placeholder="t('Номер или часть названия')" :aria-label="t('Найти задачу проектов продукта')" data-test="release-add-query" />
      </div>
      <div class="max-h-72 overflow-y-auto p-1" data-test="release-add-list">
        <p v-if="searchError" role="alert" class="px-2 py-3 text-sm text-destructive">{{ searchError }}</p>
        <p v-else-if="q.trim().length < MIN_QUERY" class="px-2 py-3 text-sm text-muted-foreground">{{ t('Открытые задачи продукта и проектов в его составе.') }}</p>
        <p v-else-if="loading" role="status" class="px-2 py-3 text-sm text-muted-foreground">{{ t('Ищем…') }}</p>
        <p v-else-if="items.length === 0" class="px-2 py-3 text-sm text-muted-foreground">{{ t('Ничего не нашлось.') }}</p>
        <p v-else-if="needsReason" class="px-2 py-1.5 text-xs text-status-warning-fg" data-test="release-add-needs-reason">{{ t('Сначала напишите причину: она останется у задачи в релизе.') }}</p>
        <Button
          v-for="task in items" :key="task.id" type="button" variant="ghost" size="sm" :disabled="adding != null || needsReason" :data-test="`release-add-${task.id}`"
          class="block h-auto w-full rounded-md px-2 py-1.5 text-left font-normal hover:bg-accent/50 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
          @click="add(task)"
        >
          <span class="block truncate text-sm">{{ task.title }}</span>
          <span class="block truncate text-xs text-muted-foreground">{{ [taskKey(task.id, task.taskKey), task.projectName, task.statusName].filter(Boolean).join(' · ') }}</span>
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>

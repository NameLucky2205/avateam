<script setup lang="ts">
// Список одного шага на «Коде и выкладке» (GitLab #394): заголовок, первые строки,
// остальное — по кнопке. Что написать в строке, решает code-path.ts.
import { computed, ref } from 'vue';
import { Link2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TAG_TONE, type PathRow } from './code-path';
import { taskKey } from './board-git';
import DevTag from './DevTag.vue';
import { t } from '@/i18n';

const SHORT = 5;

const props = defineProps<{
  title: string;
  rows: PathRow[];
  /** Сколько всего на сервере: строк может прийти меньше. */
  total: number;
  hint?: string;
  empty: string;
}>();
const emit = defineEmits<{ (e: 'open-record', id: number): void; (e: 'bind', row: PathRow): void }>();

const open = ref(false);
const shown = computed(() => (open.value ? props.rows : props.rows.slice(0, SHORT)));
const cut = computed(() => props.total - props.rows.length);
</script>

<template>
  <Card class="@container overflow-hidden">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 bg-muted/50 px-4 py-2 text-[11px] text-muted-foreground">
      <h2 class="min-w-0 grow basis-full truncate font-semibold uppercase tracking-wide @md:basis-0">{{ title }} · {{ total }}</h2>
      <span v-if="hint">{{ hint }}</span>
    </div>
    <p v-if="!rows.length" class="px-4 py-3 text-sm text-muted-foreground">{{ empty }}</p>
    <ul v-else>
      <li
        v-for="row in shown" :key="row.key" data-test="code-row"
        class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-t border-border/60 px-4 py-2.5 text-sm first:border-t-0 @2xl:grid-cols-[minmax(0,1fr)_5.5rem_11rem_7.5rem]"
      >
        <div class="col-span-2 min-w-0 @2xl:col-span-1">
          <a
            v-if="row.href" :href="row.href" target="_blank" rel="noopener noreferrer"
            class="block truncate rounded font-medium hover:text-primary hover:underline focus-visible:focus-ring" :title="t('{v0} — открыть в GitLab', { v0: row.title })"
          >{{ row.title }}</a>
          <p v-else class="truncate font-medium" :title="row.title">{{ row.title }}</p>
          <p class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
            <template v-for="task in row.tasks.slice(0, 3)" :key="task.id">
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto max-w-full justify-start rounded p-0 text-left text-[11px] font-medium"
                :title="`${task.title}${task.statusName ? ` — ${task.statusName}` : ''}`"
                data-test="code-task"
                @click="emit('open-record', task.id)"
              ><span class="truncate">{{ row.href ? `${taskKey(task.id, task.taskKey)} ${task.title}` : taskKey(task.id, task.taskKey) }}</span></Button>
              <DevTag v-if="task.blockers" small tone="danger" :title="t('Её держат незакрытые задачи')">{{ t('заблокирована:') }} {{ task.blockers }}</DevTag>
            </template>
            <span v-if="row.tasks.length > 3" :title="row.tasks.slice(3).map((t) => `${taskKey(t.id, t.taskKey)} ${t.title}`).join('\n')">{{ t('и ещё') }} {{ row.tasks.length - 3 }}</span>
            <span v-if="row.note" class="min-w-0 break-words">{{ row.note }}</span>
          </p>
        </div>
        <span class="text-xs tabular-nums text-muted-foreground @2xl:text-right" :title="row.timeTitle">{{ row.time }}</span>
        <span class="min-w-0 max-w-full justify-self-end @2xl:justify-self-start">
          <DevTag v-if="row.pill" :tone="TAG_TONE[row.pill.tone]" :title="row.pill.label">{{ row.pill.label }}</DevTag>
        </span>
        <span class="col-span-2 flex justify-end empty:hidden @2xl:col-span-1">
          <Button v-if="row.bind" type="button" size="sm" variant="outline" data-test="code-bind" :aria-label="t('Привязать к задаче: {v0}', { v0: row.title })" @click="emit('bind', row)"><Link2 /> {{ t('Привязать') }}</Button>
          <Button v-else-if="row.tasks[0]" type="button" size="sm" variant="ghost" class="hidden @2xl:inline-flex" :aria-label="t('Открыть задачу {v0}', { v0: row.tasks[0].title })" @click="emit('open-record', row.tasks[0].id)">{{ t('Открыть') }}</Button>
        </span>
      </li>
    </ul>
    <div v-if="rows.length > SHORT || (open && cut > 0)" class="border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
      <Button
        type="button"
        variant="link"
        size="xs"
        class="h-auto rounded p-0 text-xs font-medium"
        :aria-expanded="open"
        @click="open = !open"
      >
        {{ open ? t('Свернуть') : t('Показать ещё {v0}', { v0: rows.length - SHORT }) }}
      </Button>
      <span v-if="open && cut > 0"> {{ t('· ещё') }} {{ cut }} {{ t('в список не поместились') }}</span>
    </div>
  </Card>
</template>

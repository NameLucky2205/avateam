<script setup lang="ts">
// «Код и выкладка» проекта (GitLab #394): где сейчас код, сколько он там стоит и какая
// задача за ним. Этапы после сборки — из схемы выкладки проекта, своих экран не знает.
//
// Настройки отсюда ушли в «Настройки проекта»: «Код и репозиторий», «Окружения и выкладка».
import { computed, onMounted, ref } from 'vue';
import { api, type ProjectAnalyticsDetail } from '../api';
import type { CodePath } from '../api/dev-code';
import { currentUser } from '../auth';
import { ChevronRight, Loader2, RefreshCw, Settings } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import DevTag from './DevTag.vue';
import CodeBindDialog from './CodeBindDialog.vue';
import CodePathList from './CodePathList.vue';
import {
  branchRow, buildRow, deploymentRow, elapsed, moment, mrRow, pathSteps, spanLabel, stageTaskRow, TAG_TONE, type PathRow,
} from './code-path';
import DevProjectCode from './DevProjectCode.vue';
import { t as tr } from '@/i18n';

const props = defineProps<{ projectId: number }>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'open-settings', section: 'code' | 'deploy'): void;
  (e: 'project-named', projectId: number, name: string): void;
}>();

const path = ref<CodePath | null>(null);
const loading = ref(true);
const error = ref('');
/** Время ответа: «3 дня» на всём экране считаются от одного момента. */
const now = ref(Date.now());
const binding = ref<PathRow | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    path.value = await api.devCode.read(props.projectId);
    now.value = Date.now();
    emit('project-named', props.projectId, path.value.name);
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : tr('Не удалось узнать, где сейчас код');
  } finally {
    loading.value = false;
  }
}
onMounted(load);
function onBound(): void {
  binding.value = null;
  void load();
}

// Журнал вебхука открыт владельцу и администратору, остальным ссылка привела бы в тупик.
const seesJournal = computed(() => ['owner', 'admin'].includes(currentUser.value?.role ?? ''));
const tasks = computed(() => new Map(path.value?.tasks.map((t) => [t.id, t])));
const steps = computed(() => (path.value ? pathSteps(path.value, now.value) : []));
const subtitle = computed(() => [
  path.value?.name, path.value?.repos.map((r) => r.name).join(', '),
  [tr('ветки'), tr('ревью'), tr('сборка'), ...(path.value?.stages.map((s) => s.name.toLowerCase()) ?? [])].join(' → '),
].filter(Boolean).join(' · '));

interface Section { key: string; title: string; rows: PathRow[]; total: number; hint?: string; empty: string }
const sections = computed<Section[]>(() => {
  const p = path.value;
  if (!p) return [];
  const out: Section[] = [
    { key: 'branches', title: tr('1 · Ветки в работе'), total: p.branches.total, rows: p.branches.items.map((b) => branchRow(b, p, tasks.value, now.value)),
      hint: tr('время с последнего push-а'), empty: tr('Веток без запроса на вливание нет.') },
    { key: 'review', title: tr('2 · На ревью'), total: p.mrs.total, rows: p.mrs.items.map((m) => mrRow(m, p, tasks.value, now.value)),
      hint: tr('сколько ждёт'), empty: tr('Открытых запросов на вливание нет.') },
    { key: 'builds', title: tr('3 · Сборка и очередь'), total: p.builds.total, rows: p.builds.items.map((b) => buildRow(b, p, tasks.value, now.value)),
      hint: tr('идут, ждут раннера и упали'), empty: tr('Ничего не собирается, упавших сборок нет.') },
  ];
  p.stages.forEach((s, i) => {
    const next = p.stages[i + 1]?.name ?? null;
    if (next) {
      out.push({
        key: `stage-${s.id}`, title: tr('{v0} · {v1}: ждут дальше', { v0: i + 4, v1: s.name }), total: s.tasksTotal, hint: tr('сколько стоит здесь'),
        rows: s.tasks.flatMap((t) => { const task = tasks.value.get(t.id); return task ? [stageTaskRow(task, t.at, next, now.value)] : []; }),
        empty: tr('Задач, чей код стоит здесь и не уехал дальше, нет.'),
      });
    }
    if (s.waiting?.total) {
      out.push({
        key: `waiting-${s.id}`, title: tr('{v0} · {v1}: влито, но не выложено', { v0: i + 4, v1: s.name }), total: s.waiting.total, hint: tr('время с вливания'),
        rows: s.waiting.items.map((m) => mrRow(m, p, tasks.value, now.value)), empty: '',
      });
    }
  });
  if (p.history) {
    out.push({
      key: 'history', title: tr('История выкладок'), total: p.history.total, rows: p.history.items.map((d) => deploymentRow(d, p, tasks.value, now.value)),
      hint: tr('с откатами и неудачными'), empty: tr('Выкладок ещё не было.'),
    });
  }
  return out;
});

/** Пустые состояния говорят, чего не хватает и где это исправить. */
const missing = computed(() => {
  const p = path.value;
  if (!p || p.repos.length) return null;
  if (p.codeMode === 'none') return { title: tr('У проекта нет кода'), text: tr('Так указано в настройках проекта.') };
  if (p.codeMode === 'external') return { title: tr('Код хранится снаружи'), text: tr('События из внешнего репозитория в ERP не приходят, поэтому путь кода показать нельзя.') };
  return { title: tr('Репозиторий не подключён'), text: tr('Отметьте репозитории проекта — и здесь появятся ветки, запросы на вливание, сборки и выкладки.') };
});
const external = computed(() => (/^https?:\/\/[^/@\s]+(\/\S*)?$/.test(path.value?.externalUrl ?? '') ? path.value!.externalUrl : null));

// Репозитории и последние коммиты по задачам — прежний блок экрана; читаем, когда раскрыли.
const staff = computed(() => currentUser.value != null && currentUser.value.isStaff !== false);
const repositories = ref<ProjectAnalyticsDetail['repositories'] | null>(null);
const repositoriesError = ref('');
async function loadRepositories(event: Event): Promise<void> {
  if (!(event.target as HTMLDetailsElement).open || repositories.value) return;
  repositoriesError.value = '';
  try {
    repositories.value = (await api.boards.projectDetail(props.projectId)).repositories;
  } catch (e) {
    repositoriesError.value = e instanceof Error && e.message ? e.message : tr('Не удалось загрузить коммиты');
  }
}

const sideTitle = 'text-[11px] font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto pb-6" data-test="dev-code">
    <header class="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div class="min-w-0 grow basis-full sm:basis-0">
        <h1 class="text-xl font-semibold">{{ tr('Код и выкладка') }}</h1>
        <p v-if="path" class="mt-0.5 break-words text-xs text-muted-foreground" data-test="code-subtitle">{{ subtitle }}</p>
      </div>
      <Button type="button" variant="ghost" size="sm" :disabled="loading" @click="load"><RefreshCw :class="loading ? 'animate-spin' : ''" /> {{ tr('Обновить') }}</Button>
      <Button v-if="path?.repos.length && path.history" type="button" size="sm" variant="outline" data-test="code-open-scheme" @click="emit('open-settings', 'deploy')"><Settings /> {{ tr('Схема выкладки') }}</Button>
    </header>

    <p v-if="error" role="alert" class="mt-4 flex flex-wrap items-center gap-2 rounded-card border border-status-danger-border bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">
      {{ error }}
      <Button type="button" variant="link" size="xs" class="h-auto p-0 text-sm font-medium text-status-danger-fg underline" @click="load">{{ tr('Повторить') }}</Button>
    </p>
    <div v-else-if="!path" class="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ tr('Смотрю, где сейчас код…') }}</div>

    <template v-if="path">
      <Card v-if="missing" class="mt-4 flex flex-col items-center gap-2 p-10 text-center" data-test="code-missing">
        <p class="font-medium">{{ missing.title }}</p>
        <p class="max-w-md text-sm text-muted-foreground">{{ missing.text }}</p>
        <a v-if="external" :href="external" target="_blank" rel="noopener noreferrer" class="break-all text-sm font-medium text-primary hover:underline">{{ external }}</a>
        <Button v-if="path.canManage" type="button" variant="default" class="mt-2" size="sm" @click="emit('open-settings', 'code')">{{ tr('Настройки: код и репозиторий') }}</Button>
      </Card>

      <template v-else>
        <ol class="mt-4 grid grid-cols-2 gap-2 lg:flex lg:items-stretch" :aria-label="tr('Путь кода')" data-test="code-steps">
          <li v-for="(s, i) in steps" :key="s.key" class="flex min-w-0 items-center gap-2 last:odd:col-span-2 lg:flex-1" :data-test="`code-step-${s.key}`">
            <ChevronRight v-if="i" class="hidden size-4 shrink-0 text-muted-foreground lg:block" aria-hidden="true" />
            <Card class="h-full min-w-0 flex-1 px-3 py-2 sm:px-4 sm:py-3">
              <p class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span class="min-w-0 truncate" :class="sideTitle" :title="s.title">{{ s.title }}</span>
                <DevTag :tone="TAG_TONE[s.state.tone]">{{ s.state.label }}</DevTag>
              </p>
              <p class="truncate text-base font-semibold sm:mt-1 sm:text-lg tabular-nums" :title="s.value">{{ s.value }}</p>
              <p class="text-xs text-muted-foreground">{{ s.note }}</p>
            </Card>
          </li>
        </ol>

        <Card v-if="path.scheme !== 'on'" class="mt-3 flex flex-wrap items-center gap-3 border-dashed p-4" data-test="code-no-scheme">
          <div class="min-w-0 grow basis-60">
            <p class="text-sm font-medium">{{ path.scheme === 'off' ? tr('Своя схема выкладки выключена') : tr('Своей схемы выкладки нет') }}</p>
            <p class="text-xs text-muted-foreground">{{ tr('Этапы после сборки — тест, предпрод, прод — появятся здесь, когда для них названы ветки и окружения.') }}</p>
          </div>
          <Button v-if="path.canManage" type="button" variant="default" size="sm" @click="emit('open-settings', 'deploy')">{{ tr('Настройки: окружения и выкладка') }}</Button>
          <p v-else class="text-xs text-muted-foreground">{{ tr('Настроить может тот, кто вправе менять проект.') }}</p>
        </Card>

        <div class="mt-4 grid items-start gap-4" :class="path.history ? 'xl:grid-cols-[minmax(0,1fr)_21rem] min-[2200px]:grid-cols-[minmax(0,1fr)_30rem]' : ''">
          <div class="grid min-w-0 gap-4">
            <CodePathList
              v-for="s in sections" :key="s.key" :title="s.title" :rows="s.rows" :total="s.total" :hint="s.hint" :empty="s.empty"
              :data-test="`code-${s.key}`" @open-record="(id) => emit('open-record', id)" @bind="(row) => binding = row"
            />
            <p v-if="path.journalSince" class="text-xs text-muted-foreground" data-test="code-journal-cut"> {{ tr('Событий в репозитории много: ветки и запросы на вливание показаны по событиям с') }} {{ moment(path.journalSince) }}.
            </p>
            <Card v-if="staff" class="px-4 py-3">
              <details @toggle="loadRepositories">
                <summary class="cursor-pointer rounded text-sm font-medium focus-visible:focus-ring">{{ tr('Репозитории и последние коммиты по задачам') }}</summary>
                <p v-if="repositoriesError" role="alert" class="mt-2 text-xs text-destructive">{{ repositoriesError }}</p>
                <DevProjectCode v-else-if="repositories" class="!px-0" :repositories="repositories" />
                <p v-else class="mt-2 text-xs text-muted-foreground">{{ tr('Загружаю…') }}</p>
              </details>
            </Card>
          </div>

          <aside v-if="path.history" class="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-1" :aria-label="tr('Схема, показатели и связь с GitLab')">
            <Card v-if="path.stages.length" class="p-4" data-test="code-scheme">
              <div class="flex items-center justify-between gap-2">
                <h2 :class="sideTitle">{{ tr('Схема выкладки') }}</h2>
                <Button
                  v-if="path.canManage"
                  type="button"
                  variant="link"
                  size="xs"
                  class="h-auto rounded p-0 text-[11px] font-medium"
                  @click="emit('open-settings', 'deploy')"
                >{{ path.schemeProduct ? tr('Настройки') : tr('Изменить') }}</Button>
              </div>
              <p v-if="path.schemeProduct" class="mt-1 break-words text-xs text-muted-foreground" data-test="code-scheme-product">{{ tr('Схема взята у продукта «') }}{{ path.schemeProduct.title }}».</p>
              <dl class="mt-2 grid gap-2 text-sm">
                <div v-for="s in path.stages" :key="s.id" class="min-w-0">
                  <dt class="font-medium">{{ s.name }}</dt>
                  <dd v-for="t in s.targets" :key="t.repoId" class="break-words text-xs text-muted-foreground">
                    <template v-if="path.repos.length > 1">{{ path.repos.find((r) => r.id === t.repoId)?.name }}: </template>{{ tr('ветка') }} {{ t.branch }} {{ tr('→ окружение') }} {{ t.environment }}
                  </dd>
                  <dd v-if="!s.targets.length" class="text-xs text-muted-foreground">{{ tr('ветка и окружение не указаны') }}</dd>
                </div>
              </dl>
            </Card>

            <Card v-if="path.stats" class="p-4" data-test="code-stats">
              <h2 :class="sideTitle">{{ tr('За') }} {{ path.stats.days }} {{ tr('дней') }}</h2>
              <dl class="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-sm">
                <dt class="text-muted-foreground">{{ tr('Выкладок на прод') }}</dt><dd class="text-right font-medium tabular-nums">{{ path.stats.deployments }}</dd>
                <dt class="text-muted-foreground">{{ tr('Из них откатов') }}</dt><dd class="text-right font-medium tabular-nums">{{ path.stats.rollbacks }}</dd>
                <dt class="text-muted-foreground">{{ tr('Не прошло') }}</dt><dd class="text-right font-medium tabular-nums">{{ path.stats.failed }}</dd>
                <dt class="text-muted-foreground" :title="tr('От первого кода задачи до её выкладки на последний этап')">{{ tr('До прода в среднем') }}</dt><dd class="text-right font-medium">{{ spanLabel(path.stats.toProdHours) }}</dd>
                <dt class="text-muted-foreground" :title="tr('От создания запроса на вливание до слияния')">{{ tr('До вливания в среднем') }}</dt><dd class="text-right font-medium">{{ spanLabel(path.stats.reviewHours) }}</dd>
              </dl>
            </Card>

            <Card v-if="path.link" class="p-4 text-sm" data-test="code-link">
              <h2 :class="sideTitle">{{ tr('Связь с GitLab') }}</h2>
              <p v-if="path.link.lastEventAt" class="mt-2" :title="moment(path.link.lastEventAt)">{{ tr('Последнее событие:') }} {{ elapsed(path.link.lastEventAt, now) }}<template v-if="elapsed(path.link.lastEventAt, now) !== tr('только что')">{{ ' ' }}{{ tr('назад') }}</template></p>
              <p v-else class="mt-2">{{ tr('Событий ещё не было. Проверьте вебхук репозитория.') }}</p>
              <p v-if="path.link.failed" class="mt-1 text-xs text-destructive">{{ tr('Не разобрано из-за ошибки:') }} {{ path.link.failed }}<template v-if="seesJournal"> · <a href="#view=settings&s=git-repos" class="font-medium underline" data-test="code-link-journal">{{ tr('Открыть журнал') }}</a></template></p>
              <p v-if="path.link.pending" class="mt-1 text-xs text-muted-foreground">{{ tr('Ждут разбора:') }} {{ path.link.pending }}</p>
              <p v-if="path.link.apiToken === false" class="mt-1 text-xs text-muted-foreground">{{ tr('Доступ к GitLab не задан: закрытая в ERP задача в GitLab сама не закроется.') }}</p>
              <ul class="mt-2 grid gap-1 border-t border-border/60 pt-2 text-xs">
                <li v-for="r in path.repos" :key="r.id"><a :href="r.url" target="_blank" rel="noopener noreferrer" class="break-all font-medium text-primary hover:underline">{{ r.name }}</a></li>
              </ul>
            </Card>
          </aside>
        </div>
      </template>
    </template>

    <CodeBindDialog :row="binding" @close="binding = null" @bound="onBound" />
  </div>
</template>

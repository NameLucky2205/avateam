<script setup lang="ts">
// Вкладка «Код» карточки проекта. Сверху — что о проекте объявлено явно
// (GitLab #358): продукт ли это, где его код, какие репозитории к нему
// относятся. Ниже — репозитории по фактическим связям задач с коммитами и MR.
import { computed, ref, watch } from 'vue';
import { api, type ProjectAnalyticsDetail } from '../api';
import { impactText } from './deploy-scheme';
import type { ProjectCodeInput, ProjectCodeMode, ProjectCodeSettings, ProjectIssueSync, ProjectKind } from '../api/boards';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from '@/components/ui/sonner';
import DevDeployScheme from './DevDeployScheme.vue';
import DevSelect from './DevSelect.vue';
import {
  CODE_MODE_OPTIONS, PROJECT_KIND_OPTIONS, childProjects, emptyCodeText, formProblem, normalizeTaskKey, parentOptions,
  payloadOf, sameInput, taskKeyProblem, toInput, type ProjectNode,
} from './project-code';
import { t } from '@/i18n';

const props = defineProps<{
  repositories: ProjectAnalyticsDetail['repositories'];
  /** Без номера проекта блок настроек не показывается — только фактические связи. */
  projectId?: number;
  /** Проекты, которые видит человек: из них выбирается родительский и собираются вложенные. */
  projects?: ProjectNode[];
  /**
   * Что показать: 'about' — тип, «входит в» и ключ задач; 'code' — где код и
   * репозитории, без схемы выкладки. Без значения — всё вместе, как на экране
   * «Код и выкладка». При заданном part отправляются только поля этого блока (#756).
   */
  part?: 'about' | 'code';
}>();
const emit = defineEmits<{ saved: [] }>();

// URL приходит от сервера, но внешние ссылки открываем только после проверки.
// Не принимаем относительные пути и формы, которые URL автоматически исправляет.
function safeLink(raw: string): string | null {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/?#@\s]+(?:[/?#]|$)/i.test(raw) || /[\s\\]/.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password || !parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

const settings = ref<ProjectCodeSettings | null>(null);
const form = ref<ProjectCodeInput>({
  kind: null, isProduct: false, taskKey: null, parentId: null, codeMode: null, externalUrl: '', repoIds: [],
});
const saving = ref(false);
// Перенос открытых задач GitLab из привязанных репозиториев в проект (GitLab #372).
const syncing = ref(false);
const syncResult = ref<ProjectIssueSync | null>(null);
/** Переносим по сохранённой привязке: несохранённые галочки сервер ещё не видит. */
const canSyncIssues = computed(() => !!settings.value?.canManage && (settings.value?.repos.length ?? 0) > 0 && !dirty.value);
async function syncIssues(): Promise<void> {
  if (props.projectId == null || syncing.value || !canSyncIssues.value) return;
  syncing.value = true;
  syncResult.value = null;
  try {
    syncResult.value = await api.boards.syncProjectIssues(props.projectId);
    toast.success(t('Задачи GitLab: {v0}, новых {v1}', { v0: syncResult.value.total, v1: syncResult.value.created }));
    emit('saved');
  } catch (e) {
    toast.error(e instanceof Error && e.message ? e.message : t('Не удалось перенести задачи из GitLab'));
  } finally {
    syncing.value = false;
  }
}
let request = 0;

async function load(id: number | undefined): Promise<void> {
  const current = ++request;
  settings.value = null;
  if (id == null) return;
  try {
    const result = await api.boards.projectCode(id);
    if (current !== request) return;
    settings.value = result;
    form.value = toInput(result);
  } catch {
    // Настройка — дополнение к вкладке: без неё фактические связи видны как раньше.
    if (current === request) settings.value = null;
  }
}
watch(() => props.projectId, (id) => { void load(id); }, { immediate: true });

const mode = computed<ProjectCodeMode | ''>({
  get: () => form.value.codeMode ?? '',
  set: (value) => { form.value.codeMode = value === '' ? null : value; },
});
/** Тип проекта: пустая строка в выборе — «не указано». */
const kind = computed<ProjectKind | ''>({
  get: () => form.value.kind ?? '',
  set: (value) => { form.value.kind = value === '' ? null : value; form.value.isProduct = value === 'internal'; },
});
/** Ключ задач в поле ввода: пустая строка — ключа нет. */
const taskKey = computed<string>({
  get: () => form.value.taskKey ?? '',
  set: (value) => { form.value.taskKey = value.toUpperCase().replace(/\s+/g, '') || null; },
});
/** Как будут выглядеть задачи проекта; с пустым или негодным ключом — общий AVA. */
const keyExample = computed(() => {
  const key = normalizeTaskKey(form.value.taskKey);
  return `${key && !taskKeyProblem(key) ? key : 'AVA'}-60408`;
});
/** Куда проект можно вложить. Родитель без задач в общий список не попадает — его строку добавляем. */
const parents = computed(() => (props.projectId == null ? [] : parentOptions(props.projectId, props.projects ?? [])));
const unlistedParent = computed(() =>
  form.value.parentId != null && !parents.value.some((p) => p.projectId === form.value.parentId));
const children = computed(() => (props.projectId == null ? [] : childProjects(props.projectId, props.projects ?? [])));
const parent = computed<number | ''>({
  get: () => form.value.parentId ?? '',
  set: (value) => { form.value.parentId = value === '' ? null : Number(value); },
});
const kindSelectOptions: ReadonlyArray<{ value: ProjectKind | ''; label: string }> = [
  { value: '', label: t('Не указано') },
  ...PROJECT_KIND_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) })),
];
const parentSelectOptions = computed<Array<{ value: number | ''; label: string }>>(() => {
  const list: Array<{ value: number | ''; label: string }> = [{ value: '', label: t('Ни в какой — верхний уровень') }];
  if (unlistedParent.value && form.value.parentId != null) {
    list.push({ value: form.value.parentId, label: t('Проект № {v0} (без задач)', { v0: form.value.parentId }) });
  }
  for (const p of parents.value) list.push({ value: p.projectId, label: p.name });
  return list;
});
const codeModeSelectOptions: ReadonlyArray<{ value: ProjectCodeMode | ''; label: string }> =
  CODE_MODE_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }));
const problem = computed(() => formProblem(form.value));
const dirty = computed(() => !!settings.value && !sameInput(payloadOf(form.value), toInput(settings.value)));
/** Кто начнёт или перестанет брать схему выкладки продукта после сохранения (GitLab #386). */
const impact = ref<string | null>(null);
let impactRequest = 0;
watch([() => form.value.parentId, () => form.value.isProductRoot, settings], async ([parentId, root, saved]) => {
  const current = ++impactRequest;
  impact.value = null;
  if (props.projectId == null || !saved?.canManage) return;
  const marked = root !== undefined && root !== saved.isProductRoot;
  if (!marked && parentId === saved.parentId) return;
  try {
    const found = await api.boards.deploySchemeImpact(props.projectId, marked && parentId === null ? undefined : parentId);
    if (current === impactRequest) impact.value = impactText(found, !marked || parentId !== null ? 'move' : root ? 'mark' : 'unmark');
  } catch { /* Предупреждение — дополнение: без него форма работает как раньше. */ }
});
const showRepos = computed(() => form.value.codeMode === 'gitlab' || form.value.codeMode === null);
const showExternal = computed(() => form.value.codeMode === 'external' || form.value.codeMode === null);

function toggleRepo(id: number, on: boolean): void {
  const rest = form.value.repoIds.filter((x) => x !== id);
  form.value.repoIds = on ? [...rest, id] : rest;
}

function submitPayload(): ProjectCodeInput {
  const full = payloadOf(form.value);
  if (props.part === 'about') {
    const patch: Partial<ProjectCodeInput> = {
      kind: full.kind,
      isProduct: full.isProduct,
      taskKey: full.taskKey,
      parentId: full.parentId,
      ...(full.isProductRoot === undefined ? {} : { isProductRoot: full.isProductRoot }),
    };
    return patch as ProjectCodeInput;
  }
  if (props.part === 'code') {
    const patch: Partial<ProjectCodeInput> = {
      codeMode: full.codeMode,
      externalUrl: full.externalUrl,
      repoIds: full.repoIds,
    };
    return patch as ProjectCodeInput;
  }
  return full;
}

async function save(): Promise<void> {
  if (props.projectId == null || !settings.value?.canManage || problem.value || saving.value) return;
  saving.value = true;
  try {
    const result = await api.boards.saveProjectCode(props.projectId, submitPayload());
    settings.value = result;
    form.value = toInput(result);
    toast.success(props.part === 'about' ? t('Настройки проекта сохранены') : t('Настройки кода проекта сохранены'));
    emit('saved');
  } catch (e) {
    toast.error(e instanceof Error && e.message ? e.message : t('Не удалось сохранить настройки кода'));
  } finally {
    saving.value = false;
  }
}

const declared = computed(() => (settings.value?.repos ?? []).flatMap((repo) => {
  const url = safeLink(repo.url);
  return url ? [{ name: repo.name, url }] : [];
}));
const externalLink = computed(() => safeLink(settings.value?.externalUrl ?? ''));

const visible = computed(() => (props.repositories ?? []).flatMap(repo => {
  const url = safeLink(repo.url);
  if (!url) return [];
  const latest = repo.latest.flatMap(item => {
    const href = safeLink(item.url);
    return href ? [{ ...item, url: href }] : [];
  });
  return [{ name: repo.name, url, latest }];
}));
// Объявленный репозиторий, по которому ещё нет связей задач, показываем отдельной строкой.
const declaredOnly = computed(() => declared.value.filter((d) => !visible.value.some((v) => v.url === d.url)));
const nothing = computed(() => !visible.value.length && !declaredOnly.value.length && !externalLink.value);
</script>

<template>
  <section class="space-y-3 p-3 text-xs">
    <form
      v-if="settings"
      data-test="project-code-settings"
      class="space-y-2 rounded-md border border-border bg-muted/25 p-2.5"
      @submit.prevent="save"
    >
      <h3 v-if="!part" class="font-medium">{{ t('Тип проекта и код') }}</h3>
      <template v-if="part !== 'code'">
      <div class="flex items-center gap-2">
        <label for="project-kind-select" class="w-20 shrink-0 text-muted-foreground">{{ t('Тип') }}</label>
        <DevSelect
          id="project-kind-select"
          v-model="kind"
          :options="kindSelectOptions"
          data-test="project-kind"
          :aria-label="t('Тип проекта')"
          class="h-7 min-w-0 flex-1 border-control bg-background px-2 text-xs shadow-none"
          :disabled="!settings.canManage"
          :title="PROJECT_KIND_OPTIONS.find((o) => o.value === form.kind)?.hint ? t(PROJECT_KIND_OPTIONS.find((o) => o.value === form.kind)!.hint) : undefined"
        />
      </div>
      <div class="flex items-center gap-2">
        <label for="project-parent-select" class="w-20 shrink-0 text-muted-foreground">{{ t('Входит в') }}</label>
        <DevSelect
          id="project-parent-select"
          v-model="parent"
          :options="parentSelectOptions"
          data-test="project-parent"
          :aria-label="t('Родительский проект')"
          class="h-7 min-w-0 flex-1 border-control bg-background px-2 text-xs shadow-none"
          :disabled="!settings.canManage"
          :title="t('Продукт или проект, частью которого является этот: например, пилот у заказчика входит в продукт')"
        />
      </div>
      <div v-if="form.isProductRoot !== undefined && (form.isProductRoot || form.parentId === null)" class="pl-[5.5rem]">
        <label class="inline-flex cursor-pointer items-center gap-1.5">
          <Checkbox
            :model-value="form.isProductRoot === true"
            :disabled="!settings.canManage"
            data-test="project-product-root"
            @update:model-value="form.isProductRoot = $event === true"
          />
          <span>{{ t('Сам продукт') }}</span>
        </label>
        <p class="text-xs text-muted-foreground">{{ t('Верхний проект, который выпускает релизы: в них входят задачи всех проектов в его составе. Нужен ответственный — его назначают в «Команде и ролях».') }}</p>
        <p v-if="settings.isProductRoot && settings.productGaps?.length" data-test="project-product-gaps" class="text-xs text-status-warning-fg"> {{ t('Не хватает:') }} {{ settings.productGaps.join(', ') }}{{ t('. Пока этого нет, новый релиз не завести.') }} </p>
      </div>
      <p v-if="impact" data-test="project-scheme-impact" class="pl-[5.5rem] text-xs text-status-warning-fg">{{ impact }}</p>
      <p v-if="children.length" data-test="project-children" class="pl-[5.5rem] text-xs text-muted-foreground"> {{ t('Вложенные проекты:') }} {{ children.map((c) => c.name).join(', ') }}
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <label class="flex min-w-0 flex-1 items-center gap-2">
          <span class="w-20 shrink-0 text-muted-foreground">{{ t('Ключ задач') }}</span>
          <input
            v-model="taskKey"
            data-test="project-task-key"
            maxlength="6"
            autocomplete="off"
            spellcheck="false"
            :placeholder="settings.suggestedTaskKey ?? 'AVA'"
            class="h-7 w-24 rounded border border-border bg-background px-2 font-mono text-xs uppercase outline-none transition-colors focus:border-primary"
            :disabled="!settings.canManage"
          />
        </label>
        <Button
          v-if="settings.canManage && settings.suggestedTaskKey && !form.taskKey"
          type="button"
          variant="outline"
          size="xs"
          data-test="project-task-key-suggest"
          class="h-auto min-h-6 rounded px-2 py-1 text-xs font-normal text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
          @click="taskKey = settings.suggestedTaskKey ?? ''"
        >{{ t('Взять') }} {{ settings.suggestedTaskKey }}</Button>
        <span class="w-full pl-[5.5rem] text-xs text-muted-foreground" data-test="project-task-key-hint"> {{ t('Задачи проекта:') }} {{ keyExample }}{{ t('. Старые ссылки AVA-… продолжают работать.') }} </span>
      </div>
      </template>
      <template v-if="part !== 'about'">
      <div class="flex items-center gap-2">
        <label for="project-code-mode-select" class="w-20 shrink-0 text-muted-foreground">{{ t('Где код') }}</label>
        <DevSelect
          id="project-code-mode-select"
          v-model="mode"
          :options="codeModeSelectOptions"
          data-test="project-code-mode"
          :aria-label="t('Где хранится код проекта')"
          class="h-7 min-w-0 flex-1 border-control bg-background px-2 text-xs shadow-none"
          :disabled="!settings.canManage"
        />
      </div>
      <fieldset v-if="showRepos && settings.repoOptions.length" class="space-y-1" data-test="project-repo-options">
        <legend class="text-muted-foreground">{{ t('Репозитории проекта') }}</legend>
        <label v-for="repo in settings.repoOptions" :key="repo.id" class="flex cursor-pointer items-center gap-1.5">
          <Checkbox
            :model-value="form.repoIds.includes(repo.id)"
            :disabled="!settings.canManage"
            @update:model-value="toggleRepo(repo.id, $event === true)"
          />
          <span class="min-w-0 break-all">{{ repo.name }}</span>
        </label>
      </fieldset>
      <p v-else-if="form.codeMode === 'gitlab'" class="text-muted-foreground"> {{ t('В аккаунте нет настроенных репозиториев — их добавляет администратор в настройках Git.') }} </p>
      <div v-if="showRepos && settings.canManage && settings.repos.length" class="space-y-1 rounded-md border border-dashed border-border p-2" data-test="project-issue-sync">
        <div class="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-test="project-issue-sync-run"
            class="h-7 rounded-md px-2.5 text-xs font-normal shadow-none disabled:pointer-events-auto"
            :disabled="!canSyncIssues || syncing"
            :title="dirty ? t('Сначала сохраните настройки') : t('Открытые задачи GitLab из отмеченных репозиториев появятся на доске проекта. Повторный запуск дублей не создаёт.')"
            @click="syncIssues"
          >{{ syncing ? t('Переношу задачи…') : t('Завести задачи из GitLab') }}</Button>
          <span class="text-muted-foreground">{{ t('Новые задачи из этих репозиториев попадают в проект сами.') }}</span>
        </div>
        <p v-if="syncResult" class="text-muted-foreground" data-test="project-issue-sync-result"> {{ t('Задач в GitLab:') }} {{ syncResult.total }} {{ t('· новых в ERP:') }} {{ syncResult.created }} {{ t('· уже были:') }} {{ syncResult.updated }} {{ t('· поставлено на доску:') }} {{ syncResult.placed }}<template v-if="syncResult.skipped"> {{ t('· пропущено:') }} {{ syncResult.skipped }}</template>
          <span v-if="syncResult.errors.length" class="text-destructive"> {{ t('· с ошибкой:') }} {{ syncResult.errors.length }} ({{ syncResult.errors.slice(0, 3).map((e) => e.issue).join(', ') }})</span>
        </p>
      </div>
      <label v-if="showExternal" class="flex items-center gap-2">
        <span class="w-20 shrink-0 text-muted-foreground">{{ t('Ссылка') }}</span>
        <input
          v-model="form.externalUrl"
          type="url"
          data-test="project-external-url"
          placeholder="https://…"
          class="h-7 min-w-0 flex-1 rounded border border-border bg-background px-2 text-xs outline-none transition-colors focus:border-primary"
          :disabled="!settings.canManage"
        />
      </label>
      </template>
      <p v-if="problem && dirty" class="text-destructive" data-test="project-code-problem">{{ problem }}</p>
      <div v-if="settings.canManage" class="flex justify-end">
        <Button
          type="submit"
          variant="default"
          size="xs"
          data-test="project-code-save"
          class="h-7 rounded-md px-3 text-xs"
          :disabled="!dirty || !!problem || saving"
        >{{ saving ? t('Сохраняю…') : t('Сохранить') }}</Button>
      </div>
      <p v-else class="text-muted-foreground">{{ t('Менять может тот, кто вправе править проект.') }}</p>
    </form>

    <!-- Схема опирается на сохранённые репозитории: сменили их — форма перечитывается. -->
    <DevDeployScheme
      v-if="!part && settings && projectId != null && settings.codeMode !== 'none'"
      :key="`${projectId}:${settings.repos.map((r) => r.id).join()}`"
      :project-id="projectId"
    />

    <template v-if="part !== 'about'">
    <h3 class="font-medium">{{ t('Репозитории проекта') }}</h3>
    <p v-if="nothing" class="text-muted-foreground" data-test="project-code-empty">{{ emptyCodeText(settings?.codeMode) }}</p>
    <p v-if="externalLink" data-test="project-external-link">
      <span class="text-muted-foreground">{{ t('Внешний репозиторий:') }} </span>
      <a :href="externalLink" target="_blank" rel="noopener noreferrer" class="break-all font-medium text-primary hover:underline">{{ externalLink }}</a>
    </p>
    <div v-for="repo in declaredOnly" :key="repo.url" class="space-y-1 border-b border-border pb-3 last:border-0" data-test="project-declared-repo">
      <a :href="repo.url" target="_blank" rel="noopener noreferrer" class="break-all font-medium text-primary hover:underline">
        {{ repo.name }}
      </a>
      <p class="text-muted-foreground">{{ t('Связей задач с коммитами и MR пока нет.') }}</p>
    </div>
    <div v-for="repo in visible" :key="repo.url" class="space-y-2 border-b border-border pb-3 last:border-0">
      <a :href="repo.url" target="_blank" rel="noopener noreferrer" class="break-all font-medium text-primary hover:underline">
        {{ repo.name }}
      </a>
      <template v-if="repo.latest.length">
        <h4 class="text-muted-foreground">{{ t('Последние коммиты и MR') }}</h4>
        <ul class="space-y-1">
          <li v-for="link in repo.latest" :key="link.url">
            <a :href="link.url" target="_blank" rel="noopener noreferrer" class="break-all text-primary hover:underline">
              {{ link.kind === 'mr' ? 'MR' : t('Коммит') }} <span class="font-mono">{{ link.ref }}</span>
            </a>
          </li>
        </ul>
      </template>
      <p v-else class="text-muted-foreground">{{ t('Нет доступных коммитов и MR.') }}</p>
    </div>
    </template>
  </section>
</template>

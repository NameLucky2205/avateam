<script setup lang="ts">
// Панель «Бэклога» (GitLab #380): чего задаче не хватает до спринта, планирование
// и куда её взять. Описание, связи и история — те же компоненты, что в карточке.
import { computed, ref, watch } from 'vue';
import { TASK_COMPONENTS, TASK_SEVERITY_OPTIONS } from '@avateam/shared';
import { api, type BacklogItem, type BacklogMilestone, type BacklogSprint, type BacklogVelocity, type RecordLink, type ReleaseHead } from '../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { Check, ChevronDown } from '@/components/icons';
import RecordHistory from '../records/RecordHistory.vue';
import RecordLinks from '../records/RecordLinks.vue';
import { sanitizeCommentHtml } from '../records/comment-html';
import { estimatePickerOptions, type EstimateScale } from './estimate-scale';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { severityTone, typeMark } from './dev-tones';
import { severityLabel, shortDate } from './intake-rows';
import {
  ddmm, defaultSprint, lyingFor, points, pointsText, readiness, sprintDates, sprintFit, sprintKey, intoSprint, type ReadinessKey,
} from './backlog-rows';
import { releaseOption } from './product-release';
import { t } from '@/i18n';

const props = defineProps<{
  item: BacklogItem;
  taskKey: string;
  /** Ключ родителя, если задача — подзадача не вехи. */
  parentKey: string | null;
  projectName: string;
  boardName: string | null;
  scale: EstimateScale;
  milestones: readonly BacklogMilestone[];
  /** Незакрытые релизы продукта (GitLab #386). */
  releases?: readonly ReleaseHead[];
  sprints: readonly BacklogSprint[];
  velocity: BacklogVelocity | null;
  busy: boolean;
  canCreateSprint: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'field', field: 'estimate' | 'severity' | 'component' | 'acceptance', value: string | number | null): void;
  (e: 'milestone', id: number | null): void;
  (e: 'pick-milestone'): void;
  (e: 'release', id: number | null): void;
  (e: 'take', sprint: BacklogSprint): void;
  (e: 'to-backlog'): void;
  (e: 'new-sprint'): void;
  (e: 'move', where: 'top' | 'up' | 'down'): void;
  (e: 'return'): void;
  (e: 'archive'): void;
  (e: 'reload'): void;
  (e: 'back-to-list'): void;
}>();

const tab = ref('plan');
const frozen = computed(() => props.busy || !props.item.canChange);
const type = computed(() => typeMark(props.item.labels));
const checks = computed(() => readiness(props.item));
const milestone = computed(() => props.milestones.find((m) => m.id === props.item.milestoneId) ?? null);
const currentSprint = computed(() => props.sprints.find((s) => s.source === 'sprint' && s.id === props.item.sprintId) ?? null);

function checkNote(key: ReadinessKey): string {
  if (key === 'estimate') return props.item.estimate != null ? pointsText(props.item.estimate) : t('не оценена');
  if (key === 'milestone') return milestone.value?.title ?? (props.item.milestoneId != null ? t('вам не видна') : t('не выбрана'));
  if (key === 'blockers') return props.item.blockers > 0 ? t('ждёт: {v0}', { v0: props.item.blockers }) : t('блокеров нет');
  if (key === 'description') return props.item.hasDescription ? t('есть') : t('пусто');
  return props.item.hasAcceptance ? t('есть') : '';
}

// --- Критерий приёмки ---
const acceptanceOpen = ref(false);
const acceptance = ref('');
function saveAcceptance(): void {
  const text = acceptance.value.trim();
  if (text) emit('field', 'acceptance', text);
}
watch(() => props.item.hasAcceptance, (has) => { if (has) acceptanceOpen.value = false; });

// --- Оценка ---
const estimateOptions = computed(() => estimatePickerOptions(props.scale));
const estimateChoices = computed(() => {
  const current = props.item.estimate;
  const known = estimateOptions.value.map((o) => ({ value: o.points as number | null, label: o.label }));
  return [{ value: null, label: t('Не оценена') },
    ...(current != null && !known.some((o) => o.value === current) ? [{ value: current, label: points(current) }] : []), ...known];
});
function onEstimate(e: Event): void {
  const el = e.target as HTMLInputElement;
  const raw = el.value.trim().replace(',', '.');
  const next = raw === '' ? null : Number(raw);
  if (next === props.item.estimate) return;
  if (next != null && (!Number.isFinite(next) || next < 0)) { el.value = props.item.estimate == null ? '' : String(props.item.estimate); return; }
  emit('field', 'estimate', next);
}
const milestoneChoices = computed<Array<{ value: number | 'new' | null; label: string }>>(() => [
  { value: null, label: t('Без вехи') },
  ...(props.item.milestoneId != null && !milestone.value ? [{ value: props.item.milestoneId, label: t('Веха вам не видна') }] : []),
  ...props.milestones.map((m) => ({ value: m.id, label: `${m.title}${m.dueAt ? t(' · до {v0}', { v0: ddmm(m.dueAt) }) : ''}` })),
  { value: 'new', label: t('Новая веха…') },
]);
function onMilestone(next: number | 'new' | null): void {
  if (next === 'new') emit('pick-milestone');
  else emit('milestone', next);
}
const release = computed(() => props.item.release ?? null);
const releaseChoices = computed(() => [
  { value: null as number | null, label: t('Не выбран') },
  ...(release.value && !props.releases?.some((r) => r.id === release.value!.id) ? [{ value: release.value.id, label: releaseOption(release.value) }] : []),
  ...(props.releases ?? []).map((r) => ({ value: r.id, label: releaseOption(r) })),
]);
const severityChoices = computed(() => {
  const current = props.item.severity || null;
  const known = TASK_SEVERITY_OPTIONS.map((o) => ({ value: o.value as string | null, label: severityLabel(o.value) ?? o.value }));
  return [{ value: null, label: t('Не указана') },
    ...(current && !known.some((o) => o.value === current) ? [{ value: current, label: severityLabel(current) ?? current }] : []), ...known];
});
function onComponent(e: Event): void {
  const next = (e.target as HTMLInputElement).value.trim() || null;
  if (next !== props.item.component) emit('field', 'component', next);
}

// --- Куда взять ---
const targetKey = ref('');
watch(() => [props.item.id, props.sprints] as const, ([id], was) => {
  const keep = was?.[0] === id && props.sprints.some((s) => sprintKey(s) === targetKey.value);
  const first = defaultSprint(props.item, props.sprints);
  if (!keep) targetKey.value = first ? sprintKey(first) : '';
}, { immediate: true });
/** Запланированные сверху: берут обычно в них, а идущий уже набран. */
const choices = computed(() => [...props.sprints].sort((a, b) => Number(a.state === 'active') - Number(b.state === 'active')));
const whenText = (s: BacklogSprint): string => (s.state === 'active'
  ? (s.endsOn ? t(' · идёт до {v0}', { v0: ddmm(s.endsOn) }) : t(' · идёт'))
  : sprintDates(s) ? ` · ${sprintDates(s)}` : '');
const target = computed(() => props.sprints.find((s) => sprintKey(s) === targetKey.value) ?? null);
const fit = (s: BacklogSprint) => sprintFit(s, props.velocity, props.item.estimate ?? 0);
const speedNote = computed(() => {
  if (!props.velocity) return t('Скорость команды появится после первого закрытого спринта с оценками.');
  const cap = Math.round(props.velocity.points);
  const s = target.value;
  const rest = s ? cap - s.points - (props.item.estimate ?? 0) : 0;
  const after = !s ? '' : rest >= 0 ? t(' После взятия в «{v0}» останется место на {v1}.', { v0: s.name, v1: points(rest) }) : t(' «{v0}» окажется перегружен на {v1}.', { v0: s.name, v1: points(-rest) });
  return t('Скорость команды — {v0} за спринт.{v1}', { v0: pointsText(cap), v1: after });
});

// --- Описание и связи: по одному запросу на открытую задачу ---
const description = ref<string | null>(null);
const criterion = ref('');
const textError = ref('');
const links = ref<RecordLink[] | null>(null);
function onLinksChanged(list: RecordLink[]): void {
  const id = props.item.id;
  emit('reload');
  // Защита от чужих связей (если ответ пришёл от записи-источника, #749):
  // перечитываем актуальный список текущей задачи.
  if (list.some((l) => l.fromId !== id && l.toId !== id)) {
    void api.recordLinks(id).then((fresh) => { if (id === props.item.id) links.value = fresh; }, () => {});
    return;
  }
  links.value = list;
}
async function loadText(id: number): Promise<void> {
  textError.value = '';
  try {
    const [page, record] = await Promise.all([api.recordPage(id), api.record(id)]);
    if (id !== props.item.id) return;
    description.value = sanitizeCommentHtml(page.content ?? '');
    const raw = (record.data as Record<string, unknown> | null)?.acceptance;
    criterion.value = typeof raw === 'string' ? raw : '';
  } catch (e) {
    if (id === props.item.id) textError.value = e instanceof Error ? e.message : t('Не удалось загрузить описание');
  }
}
watch([() => props.item.id, tab], ([id, name], was) => {
  if (was[0] !== id) {
    description.value = null;
    criterion.value = '';
    links.value = null;
    acceptanceOpen.value = false;
    acceptance.value = '';
    void api.recordLinks(id).then((list) => { if (id === props.item.id) links.value = list; }, () => { /* вкладка «Связи» скажет об ошибке сама */ });
  }
  if (name === 'text' && description.value === null) void loadText(id);
}, { immediate: true });

const headClass = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <aside
    data-test="backlog-panel"
    :aria-label="t('Планирование задачи')"
    class="flex min-h-0 flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-5"
  >
    <header class="flex flex-col gap-2">
      <Button type="button" variant="link" size="xs" class="h-auto self-start p-0 text-sm font-normal lg:hidden" data-test="backlog-back" @click="emit('back-to-list')">{{ t('К списку') }}</Button>
      <p class="text-xs text-muted-foreground">
        {{ taskKey }} · {{ lyingFor(item.since) }}<template v-if="item.triagedByName"> {{ t('· разбирал(а)') }} {{ item.triagedByName }}</template>
      </p>
      <Button
        type="button"
        variant="link"
        size="sm"
        class="block h-auto w-full whitespace-normal break-words [overflow-wrap:anywhere] p-0 text-left text-lg font-semibold leading-snug text-foreground"
        :title="t('Открыть карточку задачи')"
        @click="emit('open-record', item.id)"
      >
        {{ item.title }}
      </Button>
      <div class="flex flex-wrap items-center gap-1.5">
        <DevTag v-if="type" :tone="type.tone">{{ type.label }}</DevTag>
        <DevTag v-if="item.severity" v-bind="severityTone(item.severity)">{{ severityLabel(item.severity) }}</DevTag>
        <DevTag :tone="currentSprint ? 'info' : 'neutral'">{{ currentSprint ? t('в «{v0}»', { v0: currentSprint.name }) : t('в бэклоге') }}</DevTag>
      </div>
    </header>

    <Tabs v-model="tab">
      <TabsList class="w-full">
        <TabsTrigger value="plan" class="flex-1 px-2">{{ t('План') }}</TabsTrigger>
        <TabsTrigger value="text" class="flex-1 px-2" data-test="backlog-tab-text">{{ t('Описание') }}</TabsTrigger>
        <TabsTrigger value="links" class="flex-1 px-2" data-test="backlog-tab-links"> {{ t('Связи') }}<span v-if="links?.length" class="ml-1 text-muted-foreground">{{ links.length }}</span>
        </TabsTrigger>
        <TabsTrigger value="history" class="flex-1 px-2" data-test="backlog-tab-history">{{ t('История') }}</TabsTrigger>
      </TabsList>

      <TabsContent value="plan" class="mt-4 flex flex-col gap-4">
        <section class="flex flex-col gap-2">
          <h3 :class="headClass">{{ t('Готовность к спринту ·') }} {{ checks.filter((c) => c.ok).length }} {{ t('из') }} {{ checks.length }}</h3>
          <ul class="flex flex-col gap-1.5 text-sm">
            <li v-for="c in checks" :key="c.key" class="flex items-center gap-2" :data-test="`backlog-check-${c.key}`" :data-ok="c.ok">
              <span
                aria-hidden="true"
                class="flex size-4 shrink-0 items-center justify-center rounded border"
                :class="c.ok ? 'border-primary bg-primary text-primary-foreground' : 'border-control'"
              ><Check v-if="c.ok" class="size-3" /></span>
              <span class="min-w-0 flex-1">{{ c.label }}<span class="sr-only">: {{ c.ok ? t('да') : t('нет') }}</span></span>
              <Button
                v-if="c.key === 'acceptance' && !c.ok && item.canChange"
                type="button" variant="link" size="xs" class="h-auto p-0 text-sm font-normal" data-test="backlog-acceptance-add"
                :aria-expanded="acceptanceOpen" @click="acceptanceOpen = !acceptanceOpen"
              >{{ t('дописать') }}</Button>
              <Button
                v-else-if="c.key === 'blockers' && !c.ok"
                type="button" variant="link" size="xs" class="h-auto p-0 text-sm font-normal" @click="tab = 'links'"
              >{{ checkNote(c.key) }}</Button>
              <span v-else class="max-w-[50%] truncate text-xs text-muted-foreground">{{ checkNote(c.key) }}</span>
            </li>
          </ul>
          <div v-if="acceptanceOpen" class="flex flex-col gap-2">
            <Textarea
              v-model="acceptance" rows="2" maxlength="4000" :aria-label="t('Критерий приёмки')" data-test="backlog-acceptance"
              :placeholder="t('По чему поймём, что сделано: что открыть, что увидеть')" class="min-h-0"
            />
            <div><Button type="button" size="sm" variant="outline" data-test="backlog-acceptance-save" :disabled="frozen || !acceptance.trim()" @click="saveAcceptance">{{ t('Записать') }}</Button></div>
          </div>
        </section>

        <section class="flex flex-col gap-2">
          <h3 :class="headClass">{{ t('Планирование') }}</h3>
          <div class="grid grid-cols-[110px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm">
            <span class="text-muted-foreground">{{ t('Проект') }}</span>
            <span class="truncate px-2" :title="boardName ? t('Доска «{v0}»', { v0: boardName }) : undefined">
              {{ projectName }}<span v-if="boardName" class="text-muted-foreground"> · {{ boardName }}</span>
            </span>

            <label for="backlog-f-milestone" class="text-muted-foreground">{{ t('Веха') }}</label>
            <!-- Значение держит сервер: отказ оставит на месте прежнее. -->
            <DevSelect
              id="backlog-f-milestone" data-test="backlog-f-milestone" :options="milestoneChoices"
              :model-value="item.milestoneId" :disabled="frozen || parentKey != null" @update:model-value="onMilestone"
            />
            <p v-if="parentKey" class="col-start-2 text-xs text-muted-foreground" data-test="backlog-parent-note"> {{ t('Веху задаёт родительская задача') }} <Button type="button" variant="link" size="xs" class="inline h-auto p-0 text-xs font-normal text-current underline" @click="emit('open-record', item.parentId!)">{{ parentKey }}</Button>
            </p>

            <template v-if="release || releases?.length">
              <label for="backlog-f-release" class="text-muted-foreground">{{ t('Релиз') }}</label>
              <DevSelect
                id="backlog-f-release" data-test="backlog-f-release" :options="releaseChoices" :model-value="release?.id ?? null"
                :disabled="frozen || release?.viaBoard" :title="release?.viaBoard ? t('Задача стоит на доске релиза — убрать её можно там') : undefined"
                @update:model-value="(id) => emit('release', id)"
              />
            </template>

            <label for="backlog-f-estimate" class="text-muted-foreground">{{ t('Оценка') }}</label>
            <DevSelect
              v-if="estimateOptions.length" id="backlog-f-estimate" data-test="backlog-f-estimate" :options="estimateChoices"
              :model-value="item.estimate" :disabled="frozen" @update:model-value="(value) => emit('field', 'estimate', value)"
            />
            <Input
              v-else id="backlog-f-estimate" type="number" min="0" step="0.5" class="h-8" data-test="backlog-f-estimate"
              :placeholder="t('Очки')" :model-value="item.estimate ?? ''" :disabled="frozen" @change="onEstimate"
            />

            <label for="backlog-f-severity" class="text-muted-foreground">{{ t('Серьёзность') }}</label>
            <DevSelect
              id="backlog-f-severity" data-test="backlog-f-severity" :options="severityChoices" :model-value="item.severity || null" :disabled="frozen"
              @update:model-value="(value) => emit('field', 'severity', value)"
            />

            <label for="backlog-f-component" class="text-muted-foreground">{{ t('Компонент') }}</label>
            <Input
              id="backlog-f-component" type="text" maxlength="80" list="backlog-components" class="h-8"
              data-test="backlog-f-component" :placeholder="t('api, web, почта…')" :model-value="item.component ?? ''" :disabled="frozen" @change="onComponent"
            />
            <datalist id="backlog-components"><option v-for="c in TASK_COMPONENTS" :key="c" :value="c" /></datalist>
          </div>
        </section>

        <section v-if="!currentSprint" class="flex flex-col gap-2">
          <h3 :class="headClass">{{ t('Куда взять') }}</h3>
          <div class="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
            <label v-for="s in choices" :key="sprintKey(s)" class="flex cursor-pointer items-center gap-2">
              <input v-model="targetKey" type="radio" name="backlog-sprint" class="accent-primary" :value="sprintKey(s)" :data-test="`backlog-target-${s.id}`" />
              <span class="min-w-0 flex-1 truncate">{{ s.name }}{{ whenText(s) }}</span>
              <span class="shrink-0 text-xs" :class="fit(s).overload ? 'text-status-warning-fg' : 'text-muted-foreground'">
                {{ velocity ? t('{v0} из ~{v1} · {v2}', { v0: points(s.points), v1: Math.round(velocity.points), v2: fit(s).text }) : fit(s).text }}
              </span>
            </label>
            <p v-if="sprints.length === 0" class="text-muted-foreground"> {{ t('Открытых спринтов нет.') }} <Button v-if="canCreateSprint" type="button" variant="link" size="xs" class="inline h-auto p-0 text-sm font-normal" data-test="backlog-panel-new-sprint" @click="emit('new-sprint')">{{ t('Создать спринт') }}</Button>
              <template v-else>{{ t('Задачу возьмут с доски, когда до неё дойдёт очередь.') }}</template>
            </p>
            <p v-else class="text-xs text-muted-foreground">{{ speedNote }}</p>
          </div>
        </section>
      </TabsContent>

      <TabsContent value="text" class="mt-4 flex flex-col gap-3 text-sm">
        <p v-if="textError" role="alert" class="text-destructive">{{ textError }}</p>
        <p v-else-if="description === null" class="text-muted-foreground">{{ t('Загружаем описание…') }}</p>
        <!-- eslint-disable-next-line vue/no-v-html -- прошло sanitizeCommentHtml -->
        <div v-else-if="description" class="backlog-text break-words" data-test="backlog-description" v-html="description" />
        <p v-else class="text-muted-foreground">{{ t('Описания нет — откройте карточку, чтобы дополнить.') }}</p>
        <div v-if="criterion">
          <h3 :class="headClass">{{ t('Критерий приёмки') }}</h3>
          <p class="mt-1 whitespace-pre-line">{{ criterion }}</p>
        </div>
        <div><Button type="button" size="sm" variant="outline" @click="emit('open-record', item.id)">{{ t('Открыть карточку') }}</Button></div>
      </TabsContent>
      <TabsContent value="links" class="mt-4">
        <RecordLinks :record-id="item.id" @changed="onLinksChanged" />
      </TabsContent>
      <TabsContent value="history" class="mt-4">
        <RecordHistory :record-id="item.id" />
      </TabsContent>
    </Tabs>

    <footer class="flex flex-wrap items-center gap-2">
      <Button v-if="currentSprint" type="button" size="sm" variant="outline" data-test="backlog-panel-back" :disabled="frozen" @click="emit('to-backlog')">{{ t('В бэклог') }}</Button>
      <Button v-else-if="target" type="button" variant="default" size="sm" class="max-w-full" data-test="backlog-panel-take" :disabled="frozen" @click="emit('take', target)">
        <span class="truncate">{{ t('Взять') }} {{ intoSprint(target.name).replace(/^В/, 'в') }}</span>
      </Button>
      <Button
        type="button" size="sm" variant="outline" class="disabled:pointer-events-auto" data-test="backlog-panel-milestone" :disabled="frozen || parentKey != null"
        :title="parentKey ? t('Веху задаёт родительская задача {v0}', { v0: parentKey }) : undefined" @click="emit('pick-milestone')"
      >{{ item.milestoneId == null ? t('В веху') : t('Сменить веху') }}</Button>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button type="button" size="sm" variant="ghost" data-test="backlog-more">{{ t('Ещё') }} <ChevronDown /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem @select="emit('open-record', item.id)">{{ t('Открыть карточку') }}</DropdownMenuItem>
          <template v-if="!currentSprint">
            <DropdownMenuSeparator />
            <DropdownMenuItem :disabled="frozen || item.boardId == null" @select="emit('move', 'top')">{{ t('В начало группы') }}</DropdownMenuItem>
            <DropdownMenuItem :disabled="frozen || item.boardId == null" @select="emit('move', 'up')">{{ t('Выше') }}</DropdownMenuItem>
            <DropdownMenuItem :disabled="frozen || item.boardId == null" @select="emit('move', 'down')">{{ t('Ниже') }}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem data-test="backlog-return" :disabled="frozen" @select="emit('return')">{{ t('Вернуть в Разбор') }}</DropdownMenuItem>
            <DropdownMenuItem data-test="backlog-archive" :disabled="frozen" @select="emit('archive')">{{ t('В архив') }}</DropdownMenuItem>
          </template>
        </DropdownMenuContent>
      </DropdownMenu>
      <span class="ml-auto text-xs text-muted-foreground">{{ t('изменена') }} {{ shortDate(item.updatedAt) }}</span>
    </footer>
  </aside>
</template>

<style scoped>
.backlog-text :deep(p) { margin: 0.25rem 0; }
.backlog-text :deep(ul) { list-style: disc; padding-left: 1.3rem; }
.backlog-text :deep(ol) { list-style: decimal; padding-left: 1.3rem; }
.backlog-text :deep(a) { color: var(--primary); text-decoration: underline; }
</style>

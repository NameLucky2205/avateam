<script setup lang="ts">
// Экран «Релизы» (GitLab #392): слева релизы, справа карточка открытого — без досок и их фильтров.
// Прежний экран со шкалой, вехами и целями — рядом, вкладкой «Сроки и вехи».
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, type Board } from '../api';
import type { ReleaseList } from '../api/dev-product-releases';
import type { VersionKey } from '../api/dev-product-versions';
import { readHash, writeHashKeys } from '../records/view-hash';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from '@/components/icons';
import type { SettingsSection } from './project-settings';
import DevReleaseBuild from './DevReleaseBuild.vue';
import DevReleaseCard from './DevReleaseCard.vue';
import DevReleaseList from './DevReleaseList.vue';
import DevReleaseNew from './DevReleaseNew.vue';
import DevRoadmap from './DevRoadmap.vue';
import DevTermHint from './DevTermHint.vue';
import DevVersionPage from './DevVersionPage.vue';
import DevVersionsView from './DevVersionsView.vue';
import { parseLinkId } from './board-start';
import { PHONE_ROW } from './phone-row';
import { parseVersionKeyParam, VERSION_ID_KEY, VERSION_PRODUCT_KEY } from './product-versions';
import { parseReleaseLink, parseReleasesView, RELEASE_KEY, releaseGroups, RELEASES_VIEW_KEY, type ReleasesView } from './release-list';
import { t } from '@/i18n';

const props = defineProps<{
  /** Открытый проект; null — релизы всех продуктов. */
  projectId: number | null;
  /** Проекты выбранного продукта; null — все. */
  projectIds?: ReadonlySet<number> | null;
  boards: Board[];
  /** Запись изменили в панели рядом: числа могли сдвинуться. */
  changedAt?: unknown;
}>();
const emit = defineEmits<{
  'open-record': [id: number]; 'open-board': [id: number]; changed: [];
  'open-settings': [projectId: number, section: SettingsSection];
  'open-qa': [releaseId: number];
}>();

const data = ref<ReleaseList | null>(null);
const versionsCreatable = ref<ReleaseList['creatable']>([]);
const error = ref('');
let request = 0;
async function load(): Promise<void> {
  const current = ++request;
  error.value = '';
  try {
    const result = await api.devProductReleases.list(props.projectId);
    if (current === request) data.value = result;
  } catch (e) {
    if (current === request) error.value = e instanceof Error ? e.message : t('Не удалось загрузить релизы');
  }
}

/** На общем экране — только релизы выбранного продукта, внутри проекта — все релизы его продукта. */
const items = computed(() => (data.value?.items ?? []).filter((r) => props.projectId !== null || !props.projectIds || props.projectIds.has(r.productId)));
/** В минуты выкладки страница уже новая, а сервер ещё прежний и поля не шлёт: без запасного значения экран не рисовался вовсе. */
const creatable = computed(() => data.value?.creatable ?? versionsCreatable.value ?? []);
const plainBoards = computed(() => props.boards.filter((b) => b.kind === 'milestones' && !b.closedAt && !b.release
  && (!props.projectIds || (b.projectId !== null && props.projectIds.has(b.projectId)))));

/** Без отметки «Сам продукт» релиз завести негде: говорим об этом, а не предлагаем кнопку, которой нет. */
const noProduct = computed(() => data.value?.product == null && !items.value.length && !creatable.value.length
  && (props.projectId !== null || !props.boards.some((b) => b.projectIsProduct && (!props.projectIds || (b.projectId !== null && props.projectIds.has(b.projectId))))));
/** Где поставить отметку: открытый проект, а на общем экране — проект с доской вех; без права управлять кнопки нет. */
const candidate = computed(() => {
  const from = props.projectId === null ? plainBoards.value : props.boards;
  const found = from.find((b) => b.projectId !== null && b.canManage && (props.projectId === null || b.projectId === props.projectId));
  return found ? { id: found.projectId!, name: found.projectName ?? t('проекта') } : null;
});

// ——— Вид и открытый релиз — из адреса: ссылкой можно поделиться, «Назад» возвращает прежний.
const askedView = ref<ReleasesView | null>(null);
const askedBoard = ref<number | null>(null);
const askedVersionProduct = ref<number | null>(null);
const askedVersionKey = ref<VersionKey | null>(null);
function readAddress(): void {
  askedView.value = parseReleasesView(readHash(RELEASES_VIEW_KEY));
  askedBoard.value = parseReleaseLink(readHash(RELEASE_KEY));
  askedVersionProduct.value = parseLinkId(readHash(VERSION_PRODUCT_KEY));
  askedVersionKey.value = parseVersionKeyParam(readHash(VERSION_ID_KEY));
}
readAddress();
// avateam:navigation — адрес сменили из приложения: повторный щелчок по «Релизам» возвращает к списку.
const NAVIGATION = ['hashchange', 'avateam:navigation'] as const;
onMounted(() => NAVIGATION.forEach((name) => window.addEventListener(name, readAddress)));
onBeforeUnmount(() => NAVIGATION.forEach((name) => window.removeEventListener(name, readAddress)));
/**
 * На верхнем уровне («Релизы всех продуктов») по умолчанию открываем «Версии» (#393),
 * внутри проекта — список релизов (а если релизов нет — сразу шкалу сроков).
 */
const view = computed<ReleasesView>(() => {
  if (askedView.value === 'version' && askedVersionProduct.value !== null && askedVersionKey.value !== null) return 'version';
  if (askedView.value && askedView.value !== 'version') return askedView.value;
  if (props.projectId === null && askedBoard.value === null) return 'versions';
  return data.value && !items.value.length && askedBoard.value === null ? 'timeline' : 'list';
});
// На экране «Версии» и «Странице версии» сервер сам собирает сводку релизов — не дублируем list() и Монте-Карло.
const needsReleaseList = computed(() => view.value === 'list' || view.value === 'build'
  || (props.projectId !== null && askedView.value === null));
watch([() => props.projectId, () => props.changedAt, needsReleaseList], ([pid, , needed], prev) => {
  if (prev && pid !== prev[0]) data.value = null;
  if (needed) void load();
}, { immediate: true });
function show(next: ReleasesView): void {
  askedView.value = next;
  writeHashKeys({ [RELEASES_VIEW_KEY]: next, [VERSION_PRODUCT_KEY]: null, [VERSION_ID_KEY]: null }, { push: true });
}
/** Сборка и карточка — одного релиза: в адресе сразу и он, и вид. */
function open(boardId: number, next: ReleasesView): void {
  writeHashKeys({ [RELEASES_VIEW_KEY]: next, [RELEASE_KEY]: String(boardId), [VERSION_PRODUCT_KEY]: null, [VERSION_ID_KEY]: null }, { push: true });
  readAddress();
}
function openVersion(productId: number, versionKey: VersionKey): void {
  writeHashKeys({ [RELEASES_VIEW_KEY]: 'version', [VERSION_PRODUCT_KEY]: String(productId), [VERSION_ID_KEY]: versionKey }, { push: true });
  readAddress();
}
function pick(boardId: number | null): void {
  askedBoard.value = boardId;
  writeHashKeys({ [RELEASE_KEY]: boardId === null ? null : String(boardId) }, { push: true });
}
/** Со шкалы: релиз открываем карточкой, обычную доску вех — доской. */
function openFromTimeline(boardId: number): void {
  if (!props.boards.some((b) => b.id === boardId && b.release)) { emit('open-board', boardId); return; }
  open(boardId, 'list');
}
/** Ссылка на релиз главнее; без неё на широком экране открыт первый из списка. */
const selected = computed(() => askedBoard.value ?? releaseGroups(items.value)[0]?.items[0]?.boardId ?? null);
const board = computed(() => props.boards.find((b) => b.id === selected.value && b.release) ?? null);
const creating = ref(false);
/** Релиз только что завели: его доски ещё нет в списке, это не «не найден». */
const fresh = ref<number | null>(null);
function created(boardId: number): void {
  creating.value = false;
  fresh.value = boardId;
  changed();
  open(boardId, 'build');
}
const cardKey = computed(() => [props.changedAt]);

function changed(): void {
  void load();
  emit('changed');
}
/** Сборка — часть «Релизов», страница версии — часть «Версий». */
const tab = computed(() => (view.value === 'timeline' ? 'timeline' : view.value === 'versions' || view.value === 'version' ? 'versions' : 'list'));
const VIEWS = [
  { key: 'versions', label: t('Версии') },
  { key: 'list', label: t('Релизы') },
  { key: 'timeline', label: t('План по месяцам') },
] as const;
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <div class="flex flex-wrap items-center gap-2" :class="PHONE_ROW" role="group" :aria-label="t('Вид экрана')">
      <Button
        v-for="v in VIEWS" :key="v.key" type="button" variant="outline" size="sm"
        :selected="tab === v.key" :aria-pressed="tab === v.key" :data-test="`releases-view-${v.key}`"
        @click="show(v.key)"
      >{{ v.label }}</Button>
      <DevTermHint :term="tab === 'timeline' ? 'milestone' : 'release'" />
    </div>

    <DevVersionPage
      v-if="view === 'version' && askedVersionProduct !== null && askedVersionKey !== null"
      :product-id="askedVersionProduct"
      :version-key="askedVersionKey"
      :changed-at="changedAt"
      @back="show('versions')"
      @open-version="openVersion"
      @open-release="open($event, 'list')"
      @open-record="emit('open-record', $event)"
      @open-history="show('list')"
    />
    <DevVersionsView
      v-else-if="view === 'versions'"
      :project-id="projectId"
      :project-ids="projectIds"
      :changed-at="changedAt"
      :candidate="candidate"
      @open-version="openVersion"
      @open-release="open($event, 'list')"
      @open-history="show('list')"
      @create="creating = true"
      @creatable="versionsCreatable = $event"
      @open-settings="(id, section) => emit('open-settings', id, section)"
    />
    <DevRoadmap v-else-if="view === 'timeline'" :project-ids="projectIds" @open-record="emit('open-record', $event)" @open-board="openFromTimeline" />
    <DevReleaseBuild
      v-else-if="view === 'build' && board" :key="board.id" :board="board" :changed-at="changedAt"
      @changed="changed" @started="changed(); open(board.id, 'list')" @back="show('list')"
      @open-record="emit('open-record', $event)" @open-board="emit('open-board', board.id)"
    />
    <div v-else class="grid min-h-0 flex-1 content-start items-start gap-4 overflow-y-auto pb-5 lg:grid-cols-[20rem_minmax(0,1fr)] xl:grid-cols-[23rem_minmax(0,1fr)]">
      <p v-if="error" role="alert" class="col-span-full flex items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
        <span class="min-w-0 flex-1">{{ error }}</span>
        <Button size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
      </p>
      <p v-if="!data && !error" role="status" class="col-span-full py-8 text-center text-sm text-muted-foreground">{{ t('Загружаем релизы…') }}</p>
      <template v-if="data">
        <DevReleaseList
          :class="askedBoard !== null && 'max-lg:hidden'" :items="items" :product-name="data.product?.title ?? null" :selected="selected"
          :plain-boards="plainBoards" :can-create="creatable.length > 0" @create="creating = true" @pick="pick" @open-board="emit('open-board', $event)"
        />
        <div class="min-w-0" :class="askedBoard === null && selected !== null && 'max-lg:hidden'" data-test="release-pane">
          <Button v-if="selected !== null" size="sm" variant="ghost" class="mb-2 lg:hidden" data-test="release-back" @click="pick(null)"><ArrowLeft class="size-4" /> {{ t('К списку релизов') }}</Button>
          <DevReleaseCard
            v-if="board" :board="board" :cards="cardKey" :boards="boards" show-board @build="open(board.id, 'build')"
            @changed="changed" @closed="changed" @open-record="emit('open-record', $event)" @open-board="emit('open-board', board.id)"
            @open-version="openVersion" @open-qa="emit('open-qa', $event)"
          />
          <div v-else-if="noProduct && selected === null" class="flex flex-col items-center gap-3 rounded-lg border border-border px-4 py-8 text-center text-sm" data-test="releases-no-product">
            <p class="font-medium text-foreground">{{ projectId === null ? t('Релизы выпускает продукт, а продукт ещё не отмечен') : t('Проект не входит в продукт, а релизы выпускает продукт') }}</p>
            <p class="max-w-prose text-muted-foreground">{{ t('В настройках проекта, в разделе «Основное», включите «Сам продукт»') }}{{ projectId === null ? '' : t(' или укажите, в какой продукт он входит') }}{{ t('. У продукта должен быть ответственный — его назначают в «Команде и ролях». После этого здесь можно будет завести релиз.') }}</p>
            <Button v-if="candidate" size="sm" data-test="releases-mark-product" @click="emit('open-settings', candidate.id, 'about')">{{ t('Открыть настройки «') }}{{ candidate.name }}»</Button>
          </div>
          <p v-else class="rounded-lg border border-border px-4 py-8 text-center text-sm text-muted-foreground">
            <template v-if="selected !== null && selected === fresh">{{ t('Открываем новый релиз…') }}</template>
            <template v-else-if="selected !== null">{{ t('Релиз не найден: его убрали в архив, или вам не видна его доска.') }}</template>
            <template v-else-if="creatable.length">{{ t('Релизов пока нет. Нажмите «Новый релиз» — или откройте доску вех продукта и сделайте релизом её.') }}</template>
            <template v-else>{{ t('Релизов пока нет. Релизом становится доска вех продукта: откройте её и нажмите «Сделать релизом продукта».') }}</template>
          </p>
        </div>
      </template>
    </div>
    <DevReleaseNew v-if="creating && (data || versionsCreatable.length)" v-model:open="creating" :products="creatable" @created="created" />
  </div>
</template>

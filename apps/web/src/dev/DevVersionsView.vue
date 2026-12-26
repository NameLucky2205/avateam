<script setup lang="ts">
// Экран «Версии всех продуктов» (GitLab #393, Figma 456:4195):
// сверху — «только что вышло», ниже — таблица «продукт × на проде / на тесте / в работе / за 6 месяцев».
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import type {
  ProductVersionRow,
  ProductVersionsOverview,
  VersionKey,
  VersionStandSlot,
} from '../api/dev-product-versions';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { avatarColor } from './board-avatars';
import DevTag from './DevTag.vue';
import {
  cadenceBarHeights,
  cadenceSummary,
  envBadgeText,
  envTone,
  formatCheckedAt,
  ratingsLine,
  relativeWhen,
} from './product-versions';
import { forecastDay, releaseOutlook, shortDay } from './release-list';
import type { SettingsSection } from './project-settings';
import { t, tp } from '@/i18n';

const props = defineProps<{
  projectId: number | null;
  projectIds?: ReadonlySet<number> | null;
  changedAt?: unknown;
  /** Если ни один продукт не отмечен, кандидат для кнопки «Открыть настройки». */
  candidate?: { id: number; name: string } | null;
}>();

const emit = defineEmits<{
  'open-version': [productId: number, versionKey: VersionKey];
  'open-release': [boardId: number];
  'open-history': [];
  create: [];
  creatable: [products: ProductVersionsOverview['creatable']];
  'open-settings': [projectId: number, section: SettingsSection];
}>();

const data = ref<ProductVersionsOverview | null>(null);
const error = ref('');
const loading = ref(false);
const busySub = ref(false);
const filter = ref<'all' | 'external' | number>('all');

let request = 0;
async function load(): Promise<void> {
  const current = ++request;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devProductVersions.overview(props.projectId);
    if (current === request) {
      data.value = res;
      emit('creatable', res.creatable ?? []);
    }
  } catch (e) {
    if (current === request) error.value = e instanceof Error ? e.message : t('Не удалось загрузить версии продуктов');
  } finally {
    if (current === request) loading.value = false;
  }
}

watch([() => props.projectId, () => props.changedAt], () => {
  filter.value = 'all';
  void load();
}, { immediate: true });

const now = computed(() => (data.value ? new Date(data.value.checkedAt) : new Date()));

const scopedProducts = computed(() => {
  const list = data.value?.products ?? [];
  if (props.projectId !== null || !props.projectIds) return list;
  return list.filter((p) => props.projectIds!.has(p.productId));
});

const scopedExternal = computed(() => {
  const list = data.value?.externalGroups ?? [];
  if (props.projectId !== null || !props.projectIds) return list;
  return list.filter((g) => g.productId === null || props.projectIds!.has(g.productId));
});

watch([scopedProducts, scopedExternal], ([prods, ext]) => {
  if (typeof filter.value === 'number' && !prods.some((p) => p.productId === filter.value)) {
    filter.value = 'all';
  } else if (filter.value === 'external' && ext.length === 0) {
    filter.value = 'all';
  }
});

const visibleProducts = computed(() => {
  if (filter.value === 'external') return [];
  if (typeof filter.value === 'number') return scopedProducts.value.filter((p) => p.productId === filter.value);
  return scopedProducts.value;
});

const visibleExternal = computed(() => {
  if (typeof filter.value === 'number') return scopedExternal.value.filter((g) => g.productId === filter.value);
  return scopedExternal.value;
});

const recentCards = computed(() => {
  const all = data.value?.recent ?? [];
  const allowedIds = new Set(scopedProducts.value.map((p) => p.productId));
  return all.filter((c) => allowedIds.has(c.productId));
});

const totalCount = computed(() => scopedProducts.value.length + scopedExternal.value.length);
const allSubscribed = computed(() => scopedProducts.value.length > 0 && scopedProducts.value.every((p) => p.subscribed));

async function toggleAllSubscriptions(): Promise<void> {
  if (busySub.value || !scopedProducts.value.length) return;
  busySub.value = true;
  const next = !allSubscribed.value;
  try {
    const ids = scopedProducts.value.map((p) => p.productId);
    const res = await api.devProductVersions.setSubscriptions(ids, next);
    const subSet = new Set(res.subscribedProductIds);
    if (data.value) {
      data.value = {
        ...data.value,
        allSubscribed: next,
        products: data.value.products.map((p) => ({ ...p, subscribed: subSet.has(p.productId) })),
      };
    }
    toast.success(next ? t('Вы подписаны на выпуски продуктов') : t('Подписка на выпуски отключена'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить подписку'));
  } finally {
    busySub.value = false;
  }
}

async function toggleProductSubscription(row: ProductVersionRow): Promise<void> {
  if (busySub.value) return;
  busySub.value = true;
  const next = !row.subscribed;
  try {
    const res = await api.devProductVersions.setSubscriptions([row.productId], next);
    const subSet = new Set(res.subscribedProductIds);
    if (data.value) {
      data.value = {
        ...data.value,
        products: data.value.products.map((p) => ({ ...p, subscribed: subSet.has(p.productId) })),
      };
    }
    toast.success(next ? t('Подписка на выпуски «{v0}» включена', { v0: row.title }) : t('Подписка на «{v0}» отключена', { v0: row.title }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить подписку'));
  } finally {
    busySub.value = false;
  }
}

function openProductHistory(row: ProductVersionRow): void {
  const first = row.prod ?? row.test ?? row.latestVersions[0];
  if (first) emit('open-version', row.productId, first.versionKey);
  else if (row.inWork) emit('open-release', row.inWork.boardId);
  else emit('open-history');
}

function standMeta(slot: VersionStandSlot): string {
  const parts = [shortDay(slot.at, now.value), relativeWhen(slot.at, now.value)];
  return parts.filter(Boolean).join(' · ');
}

function inWorkMeta(row: ProductVersionRow): string {
  const r = row.inWork;
  if (!r) return '';
  const parts: string[] = [];
  if (r.total > 0) parts.push(t('{v0} из {v1} {v2}', { v0: r.closed, v1: r.total, v2: tp(r.total, ['задачи', 'задач', 'задач'], ['task', 'tasks']) }));
  else parts.push(t('задач пока нет'));
  if (r.endsOn) parts.push(t('срок {v0}', { v0: shortDay(r.endsOn, now.value) }));
  const fc = forecastDay(r.forecast, now.value);
  if (fc && r.state === 'active' && r.closed < r.total) parts.push(t('прогноз {v0}', { v0: fc }));
  return parts.join(' · ');
}

function inWorkOutlook(row: ProductVersionRow) {
  const r = row.inWork;
  if (!r) return { label: '', tone: 'neutral' as const };
  return releaseOutlook({ state: r.state, total: r.total, closed: r.closed, endsOn: r.endsOn, forecast: r.forecast }, now.value);
}

const filterPill = 'h-7 max-w-full rounded-full px-2.5 text-[13px] font-normal shadow-none motion-safe:active:translate-y-0';
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6" data-test="versions-view">
    <header class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div class="min-w-0 flex-1 basis-60">
        <h2 class="text-2xl font-semibold leading-8 tracking-tight text-foreground">{{ t('Версии и релизы') }}</h2>
        <p class="mt-0.5 text-[13px] text-muted-foreground" data-test="versions-subtitle"> {{ t('Что сейчас на проде и на тесте у каждого продукта, что в работе') }} <template v-if="data"> · {{ formatCheckedAt(data.checkedAt) }}</template>
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="ghost" data-test="versions-all-history" @click="emit('open-history')">{{ t('Вся история') }}</Button>
        <Button
          v-if="scopedProducts.length"
          type="button"
          size="sm"
          variant="outline"
          :disabled="busySub"
          data-test="versions-subscribe-all"
          @click="toggleAllSubscriptions"
        >
          {{ allSubscribed ? t('Вы подписаны на выпуски') : t('Подписаться на выпуски') }}
        </Button>
        <Button v-if="data?.creatable.length" type="button" variant="default" size="sm" data-test="versions-new-release" @click="emit('create')">{{ t('Новый релиз') }}</Button>
      </div>
    </header>

    <p v-if="error" role="alert" class="flex items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
    </p>

    <p v-if="loading && !data" role="status" class="py-8 text-center text-sm text-muted-foreground">{{ t('Загружаем версии продуктов…') }}</p>

    <template v-if="data">
      <!-- Блок «Только что вышло» -->
      <section v-if="recentCards.length" class="flex flex-col gap-2" :aria-label="t('Только что вышло')" data-test="versions-recent">
        <h3 class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{{ t('Только что вышло') }}</h3>
        <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Button
            v-for="card in recentCards"
            :key="`${card.productId}:${card.versionKey}`"
            type="button"
            variant="outline"
            size="default"
            class="flex h-auto w-full min-w-0 flex-col items-stretch justify-start gap-1.5 rounded-xl border-border bg-card px-3.5 py-3 text-left font-normal whitespace-normal shadow-none hover:border-primary/40 hover:bg-accent/40 motion-safe:active:translate-y-0"
            :data-test="`recent-card-${card.productId}-${card.versionKey}`"
            @click="emit('open-version', card.productId, card.versionKey)"
          >
            <span class="flex w-full items-center gap-2">
              <DevTag :tone="envTone(card.envKind, card.rollback)" small>
                {{ envBadgeText(card.envKind, card.envLabel, card.rollback) }}
              </DevTag>
              <span class="min-w-0 truncate text-lg font-semibold leading-6 tabular-nums text-foreground">{{ card.version }}</span>
              <span class="ml-auto shrink-0 text-xs text-muted-foreground">{{ relativeWhen(card.at, now) }}</span>
            </span>
            <span class="truncate text-[13px] text-foreground">{{ card.productName }}</span>
            <span class="truncate text-xs text-muted-foreground">{{ ratingsLine(card.ratings, true) }}</span>
          </Button>
        </div>
      </section>

      <!-- Фильтры по продуктам -->
      <div v-if="totalCount > 1" class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="t('Отбор по продукту')" data-test="versions-filters">
        <Button
          type="button"
          variant="outline"
          size="xs"
          :selected="filter === 'all'"
          :aria-pressed="filter === 'all'"
          :class="filterPill"
          data-test="versions-filter-all"
          @click="filter = 'all'"
        > {{ t('Все продукты ·') }} {{ totalCount }}
        </Button>
        <Button
          v-for="p in scopedProducts"
          :key="p.productId"
          type="button"
          variant="outline"
          size="xs"
          :selected="filter === p.productId"
          :aria-pressed="filter === p.productId"
          :class="filterPill"
          :data-test="`versions-filter-${p.productId}`"
          @click="filter = p.productId"
        >
          <span class="truncate">{{ p.title }}</span>
        </Button>
        <Button
          v-if="scopedExternal.length"
          type="button"
          variant="outline"
          size="xs"
          :selected="filter === 'external'"
          :aria-pressed="filter === 'external'"
          :class="filterPill"
          data-test="versions-filter-external"
          @click="filter = 'external'"
        > {{ t('У заказчиков') }} </Button>
      </div>

      <!-- Пустое состояние: продуктов нет -->
      <div
        v-if="!scopedProducts.length && !scopedExternal.length"
        class="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-4 py-10 text-center text-sm"
        data-test="versions-empty"
      >
        <p class="font-medium text-foreground">{{ t('Продукты с версиями пока не настроены') }}</p>
        <p class="max-w-prose text-muted-foreground"> {{ t('В настройках проекта включите отметку «Сам продукт» и схему выкладки — после этого здесь появятся версии на проде, на тесте и частота выпусков.') }} </p>
        <Button v-if="candidate" type="button" variant="default" size="sm" @click="emit('open-settings', candidate.id, 'about')"> {{ t('Открыть настройки «') }}{{ candidate.name }}»
        </Button>
      </div>

      <!-- Основная таблица продуктов -->
      <div v-else class="overflow-x-auto rounded-xl border border-border bg-card" data-test="versions-table">
        <table class="w-full min-w-[54rem] border-collapse text-left text-[13px]">
          <thead>
            <tr class="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <th class="w-[15rem] px-4 py-2.5">{{ t('Продукт') }}</th>
              <th class="w-[14rem] px-3 py-2.5">{{ t('На проде') }}</th>
              <th class="w-[15rem] px-3 py-2.5">{{ t('На тесте') }}</th>
              <th class="w-[16rem] px-3 py-2.5">{{ t('В работе') }}</th>
              <th class="w-[12rem] px-3 py-2.5">{{ t('За 6 месяцев') }}</th>
              <th class="px-4 py-2.5 text-right"><span class="sr-only">{{ t('Действия') }}</span></th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            <tr v-for="row in visibleProducts" :key="row.productId" class="align-top transition-colors hover:bg-muted/20" :data-test="`product-version-row-${row.productId}`">
              <!-- Продукт -->
              <td class="px-4 py-3.5">
                <div class="flex items-center gap-2">
                  <img v-if="row.logoUrl" :src="row.logoUrl" alt="" class="size-5 shrink-0 rounded object-contain" />
                  <span v-else class="size-2 shrink-0 rounded-full" :style="{ background: avatarColor(row.title) }" aria-hidden="true" />
                  <span class="font-medium text-foreground">{{ row.title }}</span>
                </div>
                <p class="mt-1 text-xs text-muted-foreground">
                  {{ row.projectsCount }} {{ tp(row.projectsCount, ['проект', 'проекта', 'проектов'], ['project', 'projects']) }}
                  <template v-if="row.schemeSummary"> {{ t('· схема:') }} {{ row.schemeSummary }}</template>
                  <template v-else> {{ t('· схема не задана') }}</template>
                </p>
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  class="mt-1 h-auto border-0 rounded p-0 text-xs font-normal text-muted-foreground underline-offset-2 hover:text-foreground"
                  :disabled="busySub"
                  :data-test="`product-sub-${row.productId}`"
                  @click="toggleProductSubscription(row)"
                >
                  {{ row.subscribed ? t('Подписан на выпуски') : t('Подписаться') }}
                </Button>
              </td>

              <!-- На проде -->
              <td class="px-3 py-3.5" :data-test="`product-prod-${row.productId}`">
                <template v-if="row.prod">
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    class="h-auto justify-start border-0 rounded p-0 text-left text-xl font-semibold leading-7 tabular-nums text-foreground hover:text-primary"
                    @click="emit('open-version', row.productId, row.prod.versionKey)"
                  >
                    {{ row.prod.version }}
                  </Button>
                  <p class="mt-0.5 text-xs text-muted-foreground">
                    {{ standMeta(row.prod) }} ·
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      class="inline h-auto border-0 rounded p-0 text-xs font-normal"
                      @click="emit('open-version', row.productId, row.prod.versionKey)"
                    >{{ t('что изменилось') }}</Button>
                  </p>
                  <p class="mt-0.5 text-xs text-muted-foreground">
                    {{ ratingsLine(row.prod.ratings) }}
                  </p>
                </template>
                <span v-else class="text-xs text-muted-foreground">{{ t('выкладок ещё не было') }}</span>
              </td>

              <!-- На тесте -->
              <td class="px-3 py-3.5" :data-test="`product-test-${row.productId}`">
                <template v-if="row.test">
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    class="h-auto justify-start border-0 rounded p-0 text-left text-xl font-semibold leading-7 tabular-nums text-foreground hover:text-primary"
                    @click="emit('open-version', row.productId, row.test.versionKey)"
                  >
                    {{ row.test.version }}
                  </Button>
                  <p class="mt-0.5 text-xs text-muted-foreground">
                    {{ standMeta(row.test) }} ·
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      class="inline h-auto border-0 rounded p-0 text-xs font-normal"
                      @click="emit('open-version', row.productId, row.test.versionKey)"
                    >{{ t('что изменилось') }}</Button>
                  </p>
                  <p v-if="row.test.preprodNote" class="mt-0.5 text-xs text-muted-foreground">{{ row.test.preprodNote }}</p>
                  <p v-else-if="row.test.tasksCount != null" class="mt-0.5 text-xs text-muted-foreground">
                    {{ row.test.tasksCount }} {{ tp(row.test.tasksCount, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }}
                    <template v-if="row.test.waitingReviewCount"> · {{ row.test.waitingReviewCount }} {{ t('ждут проверки') }}</template>
                  </p>
                </template>
                <span v-else-if="!row.hasTestEnv" class="text-xs text-muted-foreground">{{ t('нет тестового окружения') }}</span>
                <span v-else class="text-xs text-muted-foreground">{{ t('выкладок ещё не было') }}</span>
              </td>

              <!-- В работе -->
              <td class="px-3 py-3.5" :data-test="`product-inwork-${row.productId}`">
                <template v-if="row.inWork">
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto justify-start border-0 rounded p-0 text-left text-[13px] font-medium whitespace-normal text-foreground hover:text-primary"
                    @click="emit('open-release', row.inWork.boardId)"
                  >
                    {{ row.inWork.version && !row.inWork.name.includes(row.inWork.version) ? `${row.inWork.version} · ${row.inWork.name}` : row.inWork.name }}
                  </Button>
                  <p class="mt-0.5 text-xs text-muted-foreground">{{ inWorkMeta(row) }}</p>
                  <div class="mt-1.5">
                    <DevTag :tone="inWorkOutlook(row).tone" small>{{ inWorkOutlook(row).label }}</DevTag>
                  </div>
                </template>
                <span v-else class="text-xs text-muted-foreground">{{ t('открытого релиза нет') }}</span>
              </td>

              <!-- За 6 месяцев -->
              <td class="px-3 py-3.5">
                <div class="flex h-7 items-end gap-1" :title="row.cadence6m.months.map((m) => `${m.label}: ${m.count}`).join(' · ')">
                  <span
                    v-for="(h, idx) in cadenceBarHeights(row.cadence6m.months)"
                    :key="row.cadence6m.months[idx]?.month ?? idx"
                    class="w-2 rounded-[2px] transition-all"
                    :class="idx === row.cadence6m.months.length - 1 && (row.cadence6m.months[idx]?.count ?? 0) > 0 ? 'bg-status-warning-icon' : 'bg-border'"
                    :style="{ height: `${h}px` }"
                  />
                </div>
                <p class="mt-1 text-xs text-muted-foreground">{{ cadenceSummary(row.cadence6m) }}</p>
              </td>

              <!-- История -->
              <td class="px-4 py-3.5 text-right">
                <Button type="button" size="sm" variant="outline" :data-test="`product-history-${row.productId}`" @click="openProductHistory(row)">{{ t('История') }}</Button>
              </td>
            </tr>

            <!-- Внешние проекты у заказчиков -->
            <tr v-for="ext in visibleExternal" :key="`ext-${ext.productId ?? 'other'}`" class="align-top transition-colors hover:bg-muted/20" data-test="external-version-row">
              <td class="px-4 py-3.5">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-medium text-foreground">{{ ext.title }}</span>
                  <DevTag tone="info" small>{{ t('внешние') }}</DevTag>
                </div>
                <p class="mt-1 text-xs text-muted-foreground">
                  {{ ext.installationsCount }} {{ tp(ext.installationsCount, ['установка', 'установки', 'установок'], ['installation', 'installations']) }}
                </p>
              </td>
              <td class="px-3 py-3.5">
                <p class="text-xs text-foreground">{{ ext.projects.slice(0, 3).map((p) => p.title).join(', ') }}<template v-if="ext.projects.length > 3"> {{ t('и ещё') }} {{ ext.projects.length - 3 }}</template></p>
                <p class="mt-0.5 text-xs text-muted-foreground">{{ t('обновления по графику заказчиков') }}</p>
              </td>
              <td class="px-3 py-3.5">
                <span class="text-xs text-muted-foreground">{{ t('нет тестового окружения') }}</span>
              </td>
              <td class="px-3 py-3.5">
                <template v-if="ext.nextReleaseName">
                  <p class="font-medium text-foreground">{{ t('Обновление до') }} {{ ext.nextReleaseName }}</p>
                  <p class="mt-0.5 text-xs text-muted-foreground">{{ t('после выпуска') }} {{ ext.nextReleaseName }} {{ t('· по графику заказчиков') }}</p>
                  <div class="mt-1.5"><DevTag tone="neutral" small>{{ t('план') }}</DevTag></div>
                </template>
                <span v-else class="text-xs text-muted-foreground">{{ t('обновление не запланировано') }}</span>
              </td>
              <td class="px-3 py-3.5">
                <p class="text-xs text-muted-foreground">{{ ext.installationsCount }} {{ t('активных проектов') }}</p>
              </td>
              <td class="px-4 py-3.5 text-right">
                <Button type="button" size="sm" variant="outline" @click="emit('open-history')">{{ t('История') }}</Button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p class="text-xs leading-5 text-muted-foreground"> {{ t('Строка — продукт. «На проде» и «на тесте» ставит факт выкладки из GitLab, руками версию не вводят. «Что изменилось» открывает страницу версии: список изменений собран из закрытых задач. «План по месяцам» — прежняя шкала релизов, она остаётся вторым видом этого же экрана.') }} </p>
    </template>
  </div>
</template>

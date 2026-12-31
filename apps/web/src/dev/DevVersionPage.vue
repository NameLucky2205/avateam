<script setup lang="ts">
// Страница версии продукта (GitLab #393, Figma 456:4687):
// крупный номер и окружение, шкала выпусков точками, «что изменилось» (Новое / Исправлено),
// оценка команды «как работает сборка» с автосозданием задачи в «Разбор», обсуждение и сведения о сборке.
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import type { VersionKey, VersionPageData, VersionRatingValue } from '../api/dev-product-versions';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import DevTag from './DevTag.vue';
import {
  envBadgeText,
  envTone,
  formatDateTimeCompact,
  formatDeployedAt,
  heroVersionHeading,
  ratingText,
  ratingTone,
  safeExternalUrl,
} from './product-versions';
import { forecastDay, shortDay } from './release-list';
import { t, tp } from '@/i18n';

const props = defineProps<{
  productId: number;
  versionKey: VersionKey;
  changedAt?: unknown;
}>();

const emit = defineEmits<{
  back: [];
  'open-version': [productId: number, versionKey: VersionKey];
  'open-release': [boardId: number];
  'open-record': [id: number];
  'open-history': [];
}>();

const page = ref<VersionPageData | null>(null);
const loading = ref(false);
const error = ref('');

// Форма оценки сборки («Как работает сборка»)
const selectedRating = ref<VersionRatingValue | null>(null);
const ratingComment = ref('');
const ratingProjectId = ref<number | null>(null);
const savingRating = ref(false);

// Форма обсуждения («Обсуждение»)
const composerOpen = ref(false);
const commentDraft = ref('');
const savingComment = ref(false);

// Подписка
const busySub = ref(false);

let request = 0;
async function load(): Promise<void> {
  const current = ++request;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devProductVersions.page(props.productId, props.versionKey);
    if (current !== request) return;
    page.value = res.version;
    selectedRating.value = null;
    ratingComment.value = '';
    ratingProjectId.value = res.version.projects[0]?.id ?? res.version.productId;
  } catch (e) {
    if (current === request) error.value = e instanceof Error ? e.message : t('Не удалось загрузить страницу версии');
  } finally {
    if (current === request) loading.value = false;
  }
}

watch([() => props.productId, () => props.versionKey, () => props.changedAt], () => {
  composerOpen.value = false;
  commentDraft.value = '';
  void load();
}, { immediate: true });

const now = computed(() => new Date());
const commitUrl = computed(() => safeExternalUrl(page.value?.meta.commitUrl));

function pickRating(value: VersionRatingValue): void {
  if (selectedRating.value === value) {
    selectedRating.value = null;
    return;
  }
  selectedRating.value = value;
  const mine = page.value?.ratings.myRating;
  if (mine && mine.rating === value && mine.comment) ratingComment.value = mine.comment;
  else ratingComment.value = '';
}

const needsComment = computed(() => selectedRating.value === 'minor' || selectedRating.value === 'major');

async function submitRating(): Promise<void> {
  if (!page.value || !selectedRating.value || savingRating.value) return;
  const trimmed = ratingComment.value.trim();
  if (needsComment.value && !trimmed) {
    toast.error(t('Опишите проблему — по ней заведётся задача в «Разбор»'));
    return;
  }
  savingRating.value = true;
  try {
    const res = await api.devProductVersions.rate(page.value.productId, page.value.versionKey, {
      rating: selectedRating.value,
      comment: trimmed || null,
      projectId: ratingProjectId.value ?? page.value.productId,
    });
    const prevItems = page.value.ratings.items.filter((i) => i.userId !== res.myRating.userId);
    page.value = {
      ...page.value,
      ratings: {
        summary: res.summary,
        myRating: res.myRating,
        items: [res.myRating, ...prevItems],
      },
    };
    selectedRating.value = null;
    ratingComment.value = '';
    if (res.createdTask) {
      toast.success(t('Оценка сохранена · заведена задача {v0} в «Разбор»', { v0: res.createdTask.key }));
    } else {
      toast.success(t('Оценка сборки сохранена'));
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить оценку'));
  } finally {
    savingRating.value = false;
  }
}

async function submitComment(): Promise<void> {
  if (!page.value || savingComment.value) return;
  const body = commentDraft.value.trim();
  if (!body) return;
  savingComment.value = true;
  try {
    const res = await api.devProductVersions.addComment(page.value.productId, page.value.versionKey, body);
    page.value = {
      ...page.value,
      comments: [...page.value.comments, res.comment],
    };
    commentDraft.value = '';
    composerOpen.value = false;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отправить сообщение'));
  } finally {
    savingComment.value = false;
  }
}

async function toggleSubscription(): Promise<void> {
  if (!page.value || busySub.value) return;
  busySub.value = true;
  const next = !page.value.subscribed;
  try {
    const res = await api.devProductVersions.setSubscriptions([page.value.productId], next);
    page.value = { ...page.value, subscribed: res.subscribedProductIds.includes(page.value.productId) };
    toast.success(next ? t('Подписка на выпуски «{v0}» включена', { v0: page.value.productName }) : t('Подписка отключена'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить подписку'));
  } finally {
    busySub.value = false;
  }
}

function dotColorClass(envKind: VersionPageData['envKind'], rollback: boolean): string {
  if (rollback) return 'bg-status-danger-icon';
  if (envKind === 'prod') return 'bg-status-success-icon';
  if (envKind === 'preprod') return 'bg-status-info-icon';
  if (envKind === 'test') return 'bg-status-warning-icon';
  return 'bg-muted-foreground';
}

const sectionCard = 'overflow-hidden rounded-xl border border-border bg-card';
const sectionHead = 'flex items-center justify-between gap-2 bg-muted/50 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground';
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-8" data-test="version-page">
    <Banner v-if="error" tone="danger">
      {{ error }}
      <template #actions>
        <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
        <Button type="button" size="sm" variant="ghost" @click="emit('back')">{{ t('К версиям') }}</Button>
      </template>
    </Banner>

    <p v-if="loading && !page" role="status" class="py-10 text-center text-sm text-muted-foreground">{{ t('Загружаем страницу версии…') }}</p>

    <template v-if="page">
      <!-- Хлебные крошки -->
      <nav class="flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground" :aria-label="t('Навигация по версиям')" data-test="version-breadcrumbs">
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto border-0 rounded p-0 text-[13px] font-normal text-muted-foreground hover:text-foreground"
          data-test="version-back"
          @click="emit('back')"
        > {{ t('Версии') }} </Button>
        <span aria-hidden="true">/</span>
        <template v-if="page.release">
          <Button
            type="button"
            variant="link"
            size="xs"
            class="h-auto border-0 rounded p-0 text-left text-[13px] font-normal whitespace-normal text-muted-foreground hover:text-foreground"
            @click="emit('open-release', page.release.boardId)"
          >
            {{ page.release.version && !page.release.name.includes(page.release.version) ? `${page.release.version} · ${page.release.name}` : page.release.name }}
          </Button>
          <span aria-hidden="true">/</span>
        </template>
        <DevTag :tone="envTone(page.envKind, page.rollback)" small>
          {{ envBadgeText(page.envKind, page.envLabel, page.rollback) }}
        </DevTag>
        <span>{{ page.buildTypeLabel }}</span>
      </nav>

      <!-- Две колонки: основное + правая боковая -->
      <div class="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <!-- Левая колонка -->
        <div class="flex min-w-0 flex-col gap-4">
          <!-- Главная карточка версии -->
          <section :class="sectionCard" class="p-5" data-test="version-hero">
            <div class="flex flex-wrap items-start justify-between gap-4">
              <div class="flex min-w-0 flex-1 basis-64 flex-col gap-1.5">
                <div class="flex items-center gap-2">
                  <DevTag :tone="envTone(page.envKind, page.rollback)">
                    {{ envBadgeText(page.envKind, page.envLabel, page.rollback) }}
                  </DevTag>
                  <span class="text-[13px] font-medium text-foreground">{{ page.productName }}</span>
                </div>
                <h2 class="text-3xl font-semibold leading-tight tracking-tight tabular-nums text-foreground sm:text-4xl" data-test="version-heading">
                  {{ heroVersionHeading(page.version) }}
                </h2>
                <p class="text-[13px] text-muted-foreground">
                  {{ page.source === 'deploy' ? t('выложена на {v0}', { v0: page.stageName.toLowerCase() }) : t('выпущена') }}
                  {{ formatDeployedAt(page.at) }}
                  <template v-if="page.replaces"> {{ t('· заменяет') }} <Button
                      type="button"
                      variant="link"
                      size="xs"
                      class="inline h-auto border-0 rounded p-0 text-[13px] font-normal text-foreground underline-offset-2 hover:text-primary"
                      @click="emit('open-version', page.productId, page.replaces.versionKey)"
                    >{{ page.replaces.version }}</Button>
                  </template>
                  <template v-if="page.deployedBy"> {{ t('· выложил') }} {{ page.deployedBy }}</template>
                </p>
                <div v-if="page.currentProd" class="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground" data-test="version-current-prod">
                  <DevTag tone="success" small>{{ t('ПРОД') }}</DevTag>
                  <span> {{ t('сейчас на проде') }} <Button
                      type="button"
                      variant="link"
                      size="xs"
                      class="inline h-auto border-0 rounded p-0 text-[13px] font-medium text-foreground underline-offset-2 hover:text-primary"
                      @click="emit('open-version', page.productId, page.currentProd.versionKey)"
                    >{{ page.currentProd.version }}</Button>
                    ({{ shortDay(page.currentProd.at, now) }}{{ t(') · эта сборка пока не на проде') }} </span>
                </div>
              </div>

              <div class="flex flex-col items-stretch gap-2 sm:items-end">
                <Button v-if="page.release" type="button" variant="default" size="sm" data-test="version-open-release" @click="emit('open-release', page.release.boardId)"> {{ t('Открыть релиз') }} </Button>
                <Button type="button" size="sm" variant="outline" data-test="version-all-versions" @click="emit('back')"> {{ t('Вся история версий') }} </Button>
                <Button type="button" size="sm" variant="ghost" :disabled="busySub" data-test="version-subscribe" @click="toggleSubscription">
                  {{ page.subscribed ? t('Отписаться от выпусков') : t('Подписаться на выпуски') }}
                </Button>
              </div>
            </div>
          </section>

          <!-- Шкала выпусков точками -->
          <section :class="sectionCard" :aria-label="t('Последние выпуски')" data-test="version-timeline">
            <div :class="sectionHead">
              <span>{{ t('Последние выпуски') }} {{ page.productName }}</span>
              <span class="flex items-center gap-3 font-normal normal-case tracking-normal text-xs">
                <span class="inline-flex items-center gap-1"><span class="size-2 rounded-full bg-status-success-icon" />{{ t('прод') }}</span>
                <span class="inline-flex items-center gap-1"><span class="size-2 rounded-full bg-status-warning-icon" />{{ t('тест') }}</span>
                <span class="inline-flex items-center gap-1"><span class="size-2 rounded-full bg-status-danger-icon" />{{ t('откат') }}</span>
              </span>
            </div>

            <div class="relative h-24 px-6 py-4">
              <!-- Горизонтальная линия -->
              <div class="absolute inset-x-6 top-11 h-px bg-border" aria-hidden="true" />
              <!-- Риски и подписи месяцев -->
              <div
                v-for="tick in page.timeline.months"
                :key="tick.month"
                class="pointer-events-none absolute top-9"
                :style="{ left: `calc(1.5rem + (100% - 3rem) * ${tick.percent / 100})` }"
              >
                <div class="h-4 w-px bg-border" />
                <span class="mt-2 block text-xs text-muted-foreground">{{ tick.label }}</span>
              </div>
              <!-- Точки выпусков -->
              <Button
                v-for="pt in page.timeline.points"
                :key="pt.versionKey"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="group absolute top-11 inline-flex size-6 min-h-6 min-w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-0 bg-transparent p-0 hover:bg-transparent active:bg-transparent motion-safe:active:-translate-y-1/2"
                :class="pt.versionKey === page.versionKey ? 'z-10' : ''"
                :style="{ left: `calc(1.5rem + (100% - 3rem) * ${pt.percent / 100})` }"
                :aria-label="`${pt.label} · ${pt.envLabel} · ${shortDay(pt.at, now)}`"
                :aria-current="pt.versionKey === page.versionKey || undefined"
                :title="`${pt.label} (${pt.rollback ? t('откат') : pt.envLabel.toLowerCase()}) · ${shortDay(pt.at, now)}`"
                @click="emit('open-version', page.productId, pt.versionKey)"
              >
                <span
                  aria-hidden="true"
                  class="rounded-full transition-transform group-hover:scale-125"
                  :class="[
                    dotColorClass(pt.envKind, pt.rollback),
                    pt.versionKey === page.versionKey ? 'size-4 ring-4 ring-primary/25' : 'size-3',
                  ]"
                />
                <span
                  v-if="pt.versionKey === page.versionKey || pt.rollback"
                  class="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                >
                  {{ pt.rollback ? t('{v0} · откат', { v0: pt.label }) : pt.label }}
                </span>
              </Button>
            </div>

            <div v-if="page.recentChips.length" class="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2.5">
              <Button
                v-for="chip in page.recentChips"
                :key="chip.versionKey"
                type="button"
                variant="outline"
                size="xs"
                class="h-6 rounded-full border-border bg-muted/50 px-2.5 text-xs font-normal shadow-none hover:border-primary/40 hover:bg-accent motion-safe:active:translate-y-0"
                @click="emit('open-version', page.productId, chip.versionKey)"
              >
                {{ chip.version }} · {{ shortDay(chip.at, now) }} · {{ chip.rollback ? t('откат') : chip.envLabel.toLowerCase() }}
              </Button>
              <Button type="button" size="sm" variant="ghost" class="ml-auto h-6 px-2 text-xs" @click="emit('back')">{{ t('Все выпуски →') }}</Button>
            </div>
          </section>

          <!-- Что изменилось -->
          <section class="flex flex-col gap-3" data-test="version-changes">
            <div>
              <h3 class="text-xl font-semibold tracking-tight text-foreground">{{ t('Что изменилось в') }} {{ page.version }}</h3>
              <p class="mt-0.5 text-[13px] text-muted-foreground">
                <template v-if="page.changes.total">
                  {{ page.changes.total }} {{ tp(page.changes.total, ['изменение', 'изменения', 'изменений'], ['change', 'changes']) }}
                  · {{ page.changes.added.length }} {{ t('нового ·') }} {{ page.changes.fixed.length }} {{ tp(page.changes.fixed.length, ['исправление', 'исправления', 'исправлений'], ['fix', 'fixes']) }}
                  · {{ page.changes.sourceNote }}
                </template>
                <template v-else> {{ t('Связанных с этой сборкой задач пока не найдено — они появятся автоматически, когда коммиты или MR будут привязаны к задачам.') }} </template>
              </p>
            </div>

            <!-- Новое -->
            <div v-if="page.changes.added.length" :class="sectionCard" data-test="version-changes-added">
              <div :class="sectionHead"><span>{{ t('Новое ·') }} {{ page.changes.added.length }}</span></div>
              <ul class="divide-y divide-border">
                <li v-for="task in page.changes.added" :key="task.id" class="flex items-center gap-3 px-4 py-3">
                  <div class="min-w-0 flex-1">
                    <p class="text-[13px] text-foreground">{{ task.title }}</p>
                    <p class="mt-0.5 text-xs text-muted-foreground">
                      {{ task.key }}<template v-if="task.mrIids.length"> · {{ task.mrIids.map((n) => `MR ${n}`).join(', ') }}</template>
                    </p>
                  </div>
                  <DevTag v-if="task.waitingCheck" tone="neutral" small>{{ t('ждёт проверки') }}</DevTag>
                  <Button type="button" size="sm" variant="outline" @click="emit('open-record', task.id)">{{ t('Задача') }}</Button>
                </li>
              </ul>
            </div>

            <!-- Исправлено -->
            <div v-if="page.changes.fixed.length" :class="sectionCard" data-test="version-changes-fixed">
              <div :class="sectionHead"><span>{{ t('Исправлено ·') }} {{ page.changes.fixed.length }}</span></div>
              <ul class="divide-y divide-border">
                <li v-for="task in page.changes.fixed" :key="task.id" class="flex items-center gap-3 px-4 py-3">
                  <div class="min-w-0 flex-1">
                    <p class="text-[13px] text-foreground">{{ task.title }}</p>
                    <p class="mt-0.5 text-xs text-muted-foreground">
                      {{ task.key }}<template v-if="task.mrIids.length"> · {{ task.mrIids.map((n) => `MR ${n}`).join(', ') }}</template>
                    </p>
                  </div>
                  <DevTag v-if="task.waitingCheck" tone="neutral" small>{{ t('ждёт проверки') }}</DevTag>
                  <Button type="button" size="sm" variant="outline" @click="emit('open-record', task.id)">{{ t('Задача') }}</Button>
                </li>
              </ul>
            </div>
          </section>

          <!-- Как работает сборка -->
          <section class="overflow-hidden rounded-xl border border-status-success-icon/50 bg-card" data-test="version-rating-box">
            <div class="flex flex-col gap-3 p-4">
              <div>
                <h3 class="text-sm font-medium text-foreground">{{ t('Как работает сборка') }} {{ page.version }}?</h3>
                <p class="mt-0.5 text-xs text-muted-foreground">
                  {{ page.ratings.summary.total }} {{ tp(page.ratings.summary.total, ['оценка', 'оценки', 'оценок'], ['rating', 'ratings']) }} {{ t('от команды · оценка «проблема» сразу заводит задачу в «Разбор» со ссылкой на эту версию') }} </p>
              </div>

              <div class="grid gap-2 sm:grid-cols-3">
                <Button
                  type="button"
                  variant="outline"
                  size="default"
                  class="h-auto w-full justify-start px-3.5 py-2.5 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0"
                  :class="selectedRating === 'ok' || (!selectedRating && page.ratings.myRating?.rating === 'ok') ? 'border-status-success-icon bg-status-success-bg/40 hover:border-status-success-icon hover:bg-status-success-bg/50' : 'border-border bg-card hover:bg-muted/40'"
                  data-test="rate-btn-ok"
                  @click="pickRating('ok')"
                >
                  <DevTag tone="success">{{ t('Работает хорошо ·') }} {{ page.ratings.summary.ok }}</DevTag>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="default"
                  class="h-auto w-full justify-start px-3.5 py-2.5 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0"
                  :class="selectedRating === 'minor' || (!selectedRating && page.ratings.myRating?.rating === 'minor') ? 'border-status-warning-icon bg-status-warning-bg/40 hover:border-status-warning-icon hover:bg-status-warning-bg/50' : 'border-border bg-card hover:bg-muted/40'"
                  data-test="rate-btn-minor"
                  @click="pickRating('minor')"
                >
                  <DevTag tone="warning">{{ t('Мелкие проблемы ·') }} {{ page.ratings.summary.minor }}</DevTag>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="default"
                  class="h-auto w-full justify-start px-3.5 py-2.5 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0"
                  :class="selectedRating === 'major' || (!selectedRating && page.ratings.myRating?.rating === 'major') ? 'border-status-danger-icon bg-status-danger-bg/40 hover:border-status-danger-icon hover:bg-status-danger-bg/50' : 'border-border bg-card hover:bg-muted/40'"
                  data-test="rate-btn-major"
                  @click="pickRating('major')"
                >
                  <DevTag tone="danger">{{ t('Серьёзные проблемы ·') }} {{ page.ratings.summary.major }}</DevTag>
                </Button>
              </div>

              <!-- Форма подтверждения оценки -->
              <form v-if="selectedRating" class="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/30 p-3" data-test="rate-form" @submit.prevent="submitRating">
                <label class="text-xs font-medium text-foreground">
                  {{ needsComment ? t('Опишите проблему — заведём задачу в «Разбор»') : t('Комментарий к оценке (необязательно)') }}
                  <textarea
                    v-model="ratingComment"
                    rows="2"
                    :required="needsComment"
                    class="mt-1 block w-full rounded-md border border-control bg-background px-2.5 py-1.5 text-[13px] text-foreground outline-none focus:border-primary"
                    :placeholder="needsComment ? t('Например: на доске спринта фильтр сбрасывается после переноса карточки') : t('Что проверили и как прошло')"
                    data-test="rate-comment-input"
                  />
                </label>
                <div v-if="needsComment && page.projects.length > 1" class="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{{ t('Проект для «Разбора»:') }}</span>
                  <Select
                    :model-value="ratingProjectId != null ? String(ratingProjectId) : undefined"
                    @update:model-value="(v) => { if (v != null) ratingProjectId = Number(v); }"
                  >
                    <SelectTrigger class="h-7 w-auto min-w-40 text-xs text-foreground" :aria-label="t('Проект для «Разбора»:')" data-test="rate-project-select">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem v-for="p in page.projects" :key="p.id" :value="String(p.id)">{{ p.title }}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <Button type="submit" variant="default" size="sm" :disabled="savingRating" data-test="rate-submit">
                    {{ needsComment ? t('Отправить и завести задачу') : t('Сохранить оценку') }}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" @click="selectedRating = null">{{ t('Отмена') }}</Button>
                </div>
              </form>
            </div>

            <!-- Список оценок -->
            <ul v-if="page.ratings.items.length" class="divide-y divide-border border-t border-border" data-test="version-ratings-list">
              <li v-for="item in page.ratings.items" :key="item.id" class="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
                <div class="min-w-0 flex-1">
                  <p class="font-medium text-foreground">
                    {{ item.userName }} · <span class="font-normal text-muted-foreground">{{ ratingText(item.rating) }}</span>
                  </p>
                  <p v-if="item.comment" class="mt-0.5 text-muted-foreground">
                    {{ item.comment }}<template v-if="item.taskKey"> {{ t('→ заведена') }} {{ item.taskKey }} {{ t('в «Разбор»') }}</template>
                  </p>
                </div>
                <span class="shrink-0 text-xs text-muted-foreground">{{ shortDay(item.updatedAt, now) }}</span>
                <DevTag v-if="item.isAgent && item.rating === 'ok'" tone="success" small>{{ t('прогон') }}</DevTag>
                <template v-if="item.taskId !== null && item.taskKey">
                  <DevTag :tone="ratingTone(item.rating)" small>{{ item.taskKey }}</DevTag>
                  <Button type="button" size="sm" variant="outline" @click="emit('open-record', item.taskId)">{{ t('Открыть') }}</Button>
                </template>
              </li>
            </ul>
          </section>

          <!-- Обсуждение -->
          <section :class="sectionCard" data-test="version-comments">
            <div :class="sectionHead">
              <span>{{ t('Обсуждение ·') }} {{ page.comments.length }}</span>
              <Button type="button" size="sm" variant="ghost" class="h-6 px-2 text-xs normal-case" data-test="version-comment-open" @click="composerOpen = !composerOpen"> {{ t('Написать') }} </Button>
            </div>

            <form v-if="composerOpen" class="flex flex-col gap-2 border-t border-border p-4" data-test="version-comment-form" @submit.prevent="submitComment">
              <textarea
                v-model="commentDraft"
                rows="3"
                required
                class="block w-full rounded-md border border-control bg-background px-2.5 py-1.5 text-[13px] text-foreground outline-none focus:border-primary"
                :placeholder="t('Замечание к сборке, план следующей сборки или условие выпуска на прод…')"
                data-test="version-comment-input"
              />
              <div class="flex items-center gap-2">
                <Button type="submit" variant="default" size="sm" :disabled="savingComment" data-test="version-comment-submit">{{ t('Отправить') }}</Button>
                <Button type="button" size="sm" variant="ghost" @click="composerOpen = false">{{ t('Отмена') }}</Button>
              </div>
            </form>

            <ul v-if="page.comments.length" class="divide-y divide-border border-t border-border">
              <li v-for="c in page.comments" :key="c.id" class="flex items-start gap-3 px-4 py-3 text-[13px]">
                <div class="min-w-0 flex-1">
                  <p class="font-medium text-foreground">{{ c.authorName }}</p>
                  <p class="mt-0.5 whitespace-pre-line text-muted-foreground">{{ c.body }}</p>
                </div>
                <span class="shrink-0 text-xs text-muted-foreground">{{ shortDay(c.createdAt, now) }}</span>
              </li>
            </ul>
            <p v-else-if="!composerOpen" class="border-t border-border px-4 py-4 text-xs text-muted-foreground"> {{ t('Комментариев пока нет. Нажмите «Написать», чтобы оставить заметку команде.') }} </p>
          </section>
        </div>

        <!-- Правая боковая колонка -->
        <aside class="flex min-w-0 flex-col gap-4">
          <!-- Об этой сборке -->
          <section :class="sectionCard" data-test="version-meta">
            <div :class="sectionHead"><span>{{ t('Об этой сборке') }}</span></div>
            <dl class="divide-y divide-border text-[13px]">
              <div class="px-4 py-2.5">
                <dd class="font-medium text-foreground">{{ page.meta.productName }}</dd>
                <dt class="text-xs text-muted-foreground">{{ t('Продукт') }}</dt>
              </div>
              <div class="px-4 py-2.5">
                <dd class="font-medium tabular-nums text-foreground">{{ page.meta.version }}</dd>
                <dt class="text-xs text-muted-foreground">{{ t('Версия') }}</dt>
              </div>
              <div class="px-4 py-2.5">
                <dd class="text-foreground">{{ page.meta.buildType }}</dd>
                <dt class="text-xs text-muted-foreground">{{ t('Тип') }}</dt>
              </div>
              <div class="px-4 py-2.5">
                <dd class="tabular-nums text-foreground">{{ formatDateTimeCompact(page.meta.deployedAt) }}</dd>
                <dt class="text-xs text-muted-foreground">{{ page.source === 'deploy' ? t('Выложена') : t('Выпущена') }}</dt>
              </div>
              <div v-if="page.meta.releaseLabel && page.release" class="px-4 py-2.5">
                <dd>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto justify-start border-0 rounded p-0 text-left text-[13px] font-normal whitespace-normal"
                    @click="emit('open-release', page.release.boardId)"
                  >
                    {{ page.meta.releaseLabel }}
                  </Button>
                </dd>
                <dt class="text-xs text-muted-foreground">{{ t('Релиз') }}</dt>
              </div>
              <div class="px-4 py-2.5">
                <dd class="text-foreground">
                  {{ page.meta.tasksCount }} {{ tp(page.meta.tasksCount, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }}
                  <template v-if="page.meta.mrCount"> · {{ page.meta.mrCount }} {{ tp(page.meta.mrCount, ['запрос на вливание', 'запроса на вливание', 'запросов на вливание'], ['merge request', 'merge requests']) }}</template>
                </dd>
                <dt class="text-xs text-muted-foreground">{{ t('Состав') }}</dt>
              </div>
              <div v-if="page.meta.branch" class="px-4 py-2.5">
                <dd class="font-mono text-xs text-foreground">{{ page.meta.branch }}</dd>
                <dt class="text-xs text-muted-foreground">{{ t('Ветка / тег') }}</dt>
              </div>
              <div v-if="page.meta.sha" class="px-4 py-2.5">
                <dd class="font-mono text-xs text-foreground">
                  <a v-if="commitUrl" :href="commitUrl" target="_blank" rel="noopener noreferrer" class="text-primary hover:underline">
                    {{ page.meta.sha }}
                  </a>
                  <span v-else>{{ page.meta.sha }}</span>
                  <template v-if="page.meta.repoName"> · {{ page.meta.repoName }}</template>
                </dd>
                <dt class="text-xs text-muted-foreground">{{ t('Коммит') }}</dt>
              </div>
            </dl>
          </section>

          <!-- Что дальше -->
          <section v-if="page.next" :class="sectionCard" data-test="version-next">
            <div :class="sectionHead"><span>{{ t('Что дальше') }}</span></div>
            <dl class="divide-y divide-border text-[13px]">
              <div class="px-4 py-2.5">
                <dd>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto justify-start border-0 rounded p-0 text-left text-[13px] font-medium whitespace-normal text-foreground hover:text-primary"
                    @click="emit('open-release', page.next.releaseBoardId)"
                  >
                    {{ page.next.releaseVersion ? t('{v0} на прод', { v0: page.next.releaseVersion }) : page.next.releaseName }}
                  </Button>
                </dd>
                <dt class="text-xs text-muted-foreground"> {{ t('после закрытия релиза') }} <template v-if="forecastDay(page.next.forecast, now)"> {{ t('· прогноз') }} {{ forecastDay(page.next.forecast, now) }}</template>
                  <template v-if="page.next.endsOn"> {{ t('· срок') }} {{ shortDay(page.next.endsOn, now) }}</template>
                </dt>
              </div>
              <div class="px-4 py-2.5">
                <dd class="font-medium text-foreground">{{ t('До прода осталось') }}</dd>
                <dt class="text-xs text-muted-foreground">
                  {{ page.next.openTasks }} {{ tp(page.next.openTasks, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }} {{ t('из') }} {{ page.next.totalTasks }}
                  <template v-if="page.next.waitingReview"> · {{ page.next.waitingReview }} {{ t('ждут проверки') }}</template>
                </dt>
              </div>
            </dl>
          </section>

          <!-- Другие выпуски -->
          <section v-if="page.others.length" :class="sectionCard" data-test="version-others">
            <div :class="sectionHead">
              <span>{{ t('Другие выпуски') }} {{ page.productName }}</span>
              <Button type="button" size="sm" variant="ghost" class="h-6 px-2 text-xs normal-case" @click="emit('back')">{{ t('Все') }}</Button>
            </div>
            <ul class="divide-y divide-border">
              <li v-for="o in page.others" :key="o.versionKey">
                <Button
                  type="button"
                  variant="ghost"
                  size="default"
                  class="block h-auto w-full rounded-none border-0 px-4 py-2.5 text-left text-[13px] font-normal whitespace-normal hover:bg-muted/40 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                  @click="emit('open-version', page.productId, o.versionKey)"
                >
                  <span class="block font-medium text-foreground">{{ o.version }} · {{ o.rollback ? t('откат') : o.envLabel.toLowerCase() }}</span>
                  <span class="block text-xs text-muted-foreground">
                    {{ shortDay(o.at, now) }}<template v-if="o.subtitle"> · {{ o.subtitle }}</template>
                  </span>
                </Button>
              </li>
            </ul>
          </section>

          <!-- Связано -->
          <section :class="sectionCard" data-test="version-related">
            <div :class="sectionHead"><span>{{ t('Связано') }}</span></div>
            <ul class="divide-y divide-border text-[13px]">
              <li v-if="page.release" class="flex items-center justify-between gap-2 px-4 py-2.5">
                <div class="min-w-0">
                  <p class="font-medium text-foreground">{{ t('Карточка релиза') }}</p>
                  <p class="truncate text-xs text-muted-foreground">{{ page.release.name }}</p>
                </div>
                <Button type="button" size="sm" variant="outline" @click="emit('open-release', page.release.boardId)">{{ t('Открыть') }}</Button>
              </li>
              <li class="flex items-center justify-between gap-2 px-4 py-2.5">
                <div class="min-w-0">
                  <p class="font-medium text-foreground">{{ t('Все релизы продукта') }}</p>
                  <p class="truncate text-xs text-muted-foreground">{{ t('состав, прогноз и история') }}</p>
                </div>
                <Button type="button" size="sm" variant="outline" @click="emit('open-history')">{{ t('Открыть') }}</Button>
              </li>
            </ul>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

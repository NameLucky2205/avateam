<script setup lang="ts">
// Живая страница релиза в вики проекта (GitLab #398, Figma 461:6210):
// «Собирается сама из релиза»: KPI (Состояние / Срок / На тесте), «Зачем этот релиз»,
// «Что вошло» (эпики с прогресс-барами), «Технические изменения», «Что сломалось по дороге»,
// кнопка «Править» создаёт/открывает привязанную страницу dev_wiki_pages для правок и истории.
import { computed, ref, watch } from 'vue';
import { kbApi, type KbSpace, type WikiReleasePageData } from '../api/kb';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { AlertTriangle, History, Link2, Loader2, Lock, Pencil } from '@/components/icons';
import WikiComments from './WikiComments.vue';
import DevWikiRightRail from './DevWikiRightRail.vue';
import { shortWikiDate, type WikiHeadingItem } from './wiki-toc';

const props = defineProps<{
  boardId: number;
  projectName?: string | null;
}>();

const emit = defineEmits<{
  'open-record': [id: number];
  'open-release': [boardId: number];
  'open-version': [productId: number | null];
  'open-page': [pageId: number, mode?: 'view' | 'edit' | 'history' | 'access'];
  'open-backlink': [id: number, space: KbSpace];
  'open-root': [];
}>();

const data = ref<WikiReleasePageData | null>(null);
const loading = ref(true);
const error = ref('');
const ensuring = ref(false);
const activeHeading = ref<string | null>('rel-goal');
const bodyEl = ref<HTMLElement | null>(null);

const HEADINGS: WikiHeadingItem[] = [
  { id: 'rel-goal', level: 2, text: 'Зачем этот релиз', index: 0 },
  { id: 'rel-scope', level: 2, text: 'Что вошло', index: 1 },
  { id: 'rel-tech', level: 2, text: 'Технические изменения', index: 2 },
  { id: 'rel-incidents', level: 2, text: 'Что сломалось по дороге', index: 3 },
];

let seq = 0;
async function load(): Promise<void> {
  const cur = ++seq;
  loading.value = true;
  error.value = '';
  try {
    const res = await kbApi.releasePage(props.boardId);
    if (cur === seq) data.value = res;
  } catch (e) {
    if (cur === seq) error.value = e instanceof Error ? e.message : 'Не удалось загрузить страницу релиза';
  } finally {
    if (cur === seq) loading.value = false;
  }
}

watch(() => props.boardId, () => {
  data.value = null;
  activeHeading.value = 'rel-goal';
  void load();
}, { immediate: true });

const updatedLabel = computed(() => {
  if (!data.value) return '';
  const d = new Date(data.value.updatedAt);
  const when = Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const who = data.value.updatedByName ? ` · дописал ${data.value.updatedByName}` : '';
  return `Собирается сама из релиза${when ? ` · обновлена ${when}` : ''}${who}`;
});

async function openEditablePage(mode: 'view' | 'edit' | 'history' | 'access' = 'edit'): Promise<void> {
  if (loading.value || !data.value || ensuring.value) return;
  if (data.value.pageId != null) {
    emit('open-page', data.value.pageId, mode);
    return;
  }
  if (mode === 'history' || mode === 'access') return;
  const targetBoardId = props.boardId;
  ensuring.value = true;
  try {
    const res = await kbApi.ensureReleasePage(targetBoardId);
    if (props.boardId !== targetBoardId || !data.value) return;
    data.value = { ...data.value, pageId: res.pageId };
    emit('open-page', res.pageId, mode);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось создать страницу вики для релиза');
  } finally {
    ensuring.value = false;
  }
}

async function copyLink(): Promise<void> {
  const url = `${window.location.origin}${window.location.pathname}#view=dev&screen=roadmap&release=${props.boardId}`;
  try {
    await navigator.clipboard.writeText(url);
    toast.success('Ссылка на релиз скопирована');
  } catch {
    toast.error(`Не удалось скопировать — ссылка: ${url}`);
  }
}

function jumpToHeading(h: WikiHeadingItem): void {
  activeHeading.value = h.id;
  const el = bodyEl.value?.querySelector<HTMLElement>(`[data-heading-id="${h.id}"]`);
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6 xl:flex-row xl:items-start xl:gap-6" data-test="wiki-release-page">
    <div ref="bodyEl" class="flex min-w-0 flex-1 flex-col gap-4">
      <div v-if="loading && !data" class="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> Собираем страницу релиза…
      </div>

      <p v-else-if="error" role="alert" class="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
        <AlertTriangle class="size-4 shrink-0" />
        <span class="min-w-0 flex-1">{{ error }}</span>
        <Button size="sm" variant="outline" @click="load">Повторить</Button>
      </p>

      <template v-else-if="data">
        <!-- Хлебные крошки -->
        <nav aria-label="Путь к странице релиза" class="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto border-0 px-0 py-0 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0"
            @click="emit('open-root')"
          >Вики</Button>
          <span>/</span>
          <span>{{ projectName || data.productName }}</span>
          <span>/</span>
          <span class="text-foreground">Релизы</span>
        </nav>

        <!-- Шапка -->
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <h2 class="text-2xl font-semibold tracking-tight text-foreground">{{ data.title }}</h2>
            <p class="mt-0.5 text-xs text-muted-foreground">{{ updatedLabel }}</p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              class="h-7 px-2 text-xs"
              :disabled="ensuring || loading || data.pageId === null"
              :title="data.pageId === null ? 'Появится после сохранения страницы кнопкой «Править»' : 'История версий страницы'"
              @click="openEditablePage('history')"
            >
              <History class="size-3.5" /> История
            </Button>
            <Button size="sm" variant="ghost" class="h-7 px-2 text-xs" @click="copyLink">
              <Link2 class="size-3.5" /> Ссылка
            </Button>
            <Button
              size="sm"
              variant="ghost"
              class="h-7 px-2 text-xs"
              :disabled="ensuring || loading || data.pageId === null"
              :title="data.pageId === null ? 'Появится после сохранения страницы кнопкой «Править»' : 'Доступ к странице вики'"
              @click="openEditablePage('access')"
            >
              <Lock class="size-3.5" /> Доступ
            </Button>
            <Button
              v-if="data.canEdit !== false"
              size="sm"
              variant="outline"
              class="h-7 px-2.5 text-xs"
              :disabled="ensuring || loading"
              data-test="wiki-release-edit-btn"
              @click="openEditablePage('edit')"
            >
              <Pencil class="size-3.5" /> {{ ensuring ? 'Открываем…' : 'Править' }}
            </Button>
          </div>
        </div>

        <!-- 3 KPI карточки -->
        <div class="grid gap-3 sm:grid-cols-3" data-test="wiki-release-kpis">
          <div class="rounded-xl border border-border bg-card px-4 py-3.5">
            <div class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Состояние</div>
            <div class="mt-1 text-xl font-semibold text-foreground">{{ data.kpi.percent }}%</div>
            <div class="mt-0.5 text-xs text-muted-foreground">
              {{ data.kpi.pointsTotal > 0 ? `${data.kpi.pointsDone} из ${data.kpi.pointsTotal} очков` : `${data.kpi.closed} из ${data.kpi.total} задач` }}
            </div>
          </div>
          <div class="rounded-xl border border-border bg-card px-4 py-3.5">
            <div class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Срок</div>
            <div class="mt-1 text-xl font-semibold text-foreground">{{ shortWikiDate(data.kpi.endsOn) }}</div>
            <div class="mt-0.5 text-xs text-muted-foreground">
              {{ data.kpi.forecastDate ? `прогноз ${shortWikiDate(data.kpi.forecastDate)}` : 'срок релиза' }}
            </div>
          </div>
          <div class="rounded-xl border border-border bg-card px-4 py-3.5">
            <div class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">На тесте</div>
            <div class="mt-1 truncate text-xl font-semibold text-foreground">{{ data.kpi.testVersion || '—' }}</div>
            <div class="mt-0.5 text-xs text-muted-foreground">
              {{ data.kpi.testVersionAt ? `с ${shortWikiDate(data.kpi.testVersionAt)}` : 'выкладок на тест нет' }}
            </div>
          </div>
        </div>

        <!-- Основная карточка текста и эпиков -->
        <article class="overflow-hidden rounded-xl border border-border bg-card">
          <section data-heading-id="rel-goal" class="px-4 py-4">
            <h3 class="text-lg font-semibold text-foreground">Зачем этот релиз</h3>
            <p class="mt-2 whitespace-pre-line text-sm leading-relaxed text-foreground">{{ data.goal }}</p>
          </section>

          <section data-heading-id="rel-scope" class="border-t border-border">
            <div class="px-4 py-3.5">
              <h3 class="text-lg font-semibold text-foreground">Что вошло</h3>
              <p class="mt-0.5 text-xs text-muted-foreground">
                {{ data.kpi.closed }} из {{ data.kpi.total }} задач закрыто. Строка эпика открывает карточку.
              </p>
            </div>
            <div v-if="data.groups.length" class="border-t border-border">
              <template v-for="(g, idx) in data.groups" :key="g.epicId ?? `g-${idx}`">
                <Button
                  v-if="g.epicId != null"
                  type="button"
                  variant="ghost"
                  size="default"
                  class="flex h-auto w-full items-center justify-start gap-4 whitespace-normal rounded-none border-0 border-t border-border px-4 py-3 text-left text-sm font-normal first:border-t-0 hover:bg-muted/40 active:bg-muted/60 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                  @click="emit('open-record', g.epicId)"
                >
                  <div class="min-w-0 flex-1">
                    <div class="font-medium text-foreground">{{ g.title }}</div>
                    <div class="text-xs text-muted-foreground">{{ g.subtitle }}</div>
                  </div>
                  <div class="h-1.5 w-36 shrink-0 overflow-hidden rounded-full bg-muted max-sm:hidden">
                    <div class="h-full rounded-full bg-status-success-icon" :style="{ width: `${g.percent}%` }" />
                  </div>
                  <span class="w-16 shrink-0 text-right text-xs tabular-nums text-foreground">
                    {{ g.closed }} из {{ g.total }}
                  </span>
                </Button>
                <div
                  v-else
                  class="flex w-full items-center gap-4 border-t border-border px-4 py-3 text-left text-sm first:border-t-0"
                >
                  <div class="min-w-0 flex-1">
                    <div class="font-medium text-foreground">{{ g.title }}</div>
                    <div class="text-xs text-muted-foreground">{{ g.subtitle }}</div>
                  </div>
                  <div class="h-1.5 w-36 shrink-0 overflow-hidden rounded-full bg-muted max-sm:hidden">
                    <div class="h-full rounded-full bg-status-success-icon" :style="{ width: `${g.percent}%` }" />
                  </div>
                  <span class="w-16 shrink-0 text-right text-xs tabular-nums text-foreground">
                    {{ g.closed }} из {{ g.total }}
                  </span>
                </div>
              </template>
            </div>
            <p v-else class="border-t border-border px-4 py-3 text-xs text-muted-foreground">В этом релизе пока нет задач.</p>
          </section>

          <section data-heading-id="rel-tech" class="border-t border-border px-4 py-4">
            <h3 class="text-lg font-semibold text-foreground">Технические изменения</h3>
            <p class="mt-2 whitespace-pre-line text-sm leading-relaxed text-foreground">{{ data.technicalChanges }}</p>
          </section>

          <section data-heading-id="rel-incidents" class="border-t border-border px-4 py-4">
            <h3 class="text-lg font-semibold text-foreground">Что сломалось по дороге</h3>
            <p class="mt-2 whitespace-pre-line text-sm leading-relaxed text-foreground">{{ data.incidents }}</p>
          </section>
        </article>

        <!-- Комментарии -->
        <WikiComments v-if="data.pageId != null" :page-id="data.pageId" />
        <div v-else class="flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
          <span>Комментарии и история версий появятся, как только страница будет сохранена в вики.</span>
          <Button v-if="data.canEdit !== false" size="sm" variant="ghost" class="h-7 text-xs" :disabled="ensuring || loading" @click="openEditablePage('view')">Создать страницу</Button>
        </div>
      </template>
    </div>

    <DevWikiRightRail
      v-if="data"
      :headings="HEADINGS"
      :active-heading-id="activeHeading"
      :related="data.related"
      :page-id="data.pageId"
      @jump-heading="jumpToHeading"
      @open-release="emit('open-release', $event)"
      @open-version="emit('open-version', $event)"
      @open-record="emit('open-record', $event)"
      @open-backlink="(id, sp) => emit('open-backlink', id, sp)"
    />
  </div>
</template>

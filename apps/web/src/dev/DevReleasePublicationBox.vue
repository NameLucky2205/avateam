<script setup lang="ts">
// Пост-релизный блок «Что нового» и актуализация статей базы знаний (GitLab #419):
// генерация черновика из закрытых задач, ревью/редактирование, публикация в «Что нового»
// и чек-лист затронутых статей БЗ со статусом задач на их обновление.
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import type { ReleasePublicationView } from '../api/dev-publications';
import {
  BookOpen, CheckCircle2, Clock, Loader2, RefreshCw, Send, Sparkles,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { dayWithYear } from './dev-dates';
import { t } from '@/i18n';

const props = defineProps<{
  boardId: number;
  canEdit?: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
}>();

// Канонические ключи разделов CHANGE_SECTIONS на сервере — не переводятся (#750).
const SECTION_OPTIONS = computed(() => [
  { value: 'Разработка', label: t('Разработка') }, // i18n-ignore
  { value: 'Задачи и проекты', label: t('Задачи и проекты') }, // i18n-ignore
  { value: 'Обращения', label: t('Обращения') }, // i18n-ignore
  { value: 'Сделки и клиенты', label: t('Сделки и клиенты') }, // i18n-ignore
  { value: 'Договоры и документы', label: t('Договоры и документы') }, // i18n-ignore
  { value: 'Финансы', label: t('Финансы') }, // i18n-ignore
  { value: 'Почта', label: t('Почта') }, // i18n-ignore
  { value: 'Календарь', label: t('Календарь') }, // i18n-ignore
  { value: 'Отчёты', label: t('Отчёты') }, // i18n-ignore
  { value: 'Общее', label: t('Общее') }, // i18n-ignore
]);

const KIND_OPTIONS = computed<Array<{ value: 'new' | 'fix'; label: string }>>(() => [
  { value: 'new', label: t('Новое') },
  { value: 'fix', label: t('Исправлено') },
]);

const view = ref<ReleasePublicationView | null>(null);
const loading = ref(false);
const error = ref('');
const generating = ref(false);
const saving = ref(false);
const publishing = ref(false);

const draftTitle = ref('');
const draftBody = ref('');
const section = ref('Разработка'); // i18n-ignore — канонический ключ CHANGE_SECTIONS (#750)
const kind = ref<'new' | 'fix'>('new');

const canManage = computed(() => Boolean(props.canEdit || view.value?.canManage));

function syncDraftFields(next: ReleasePublicationView): void {
  draftTitle.value = next.publication?.draftTitle ?? '';
  draftBody.value = next.publication?.draftBody ?? '';
}

let reqGen = 0;
async function load(): Promise<void> {
  if (!api.devPublications?.getReleasePublication) {
    view.value = null;
    return;
  }
  const gen = ++reqGen;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devPublications.getReleasePublication(props.boardId);
    if (gen !== reqGen) return;
    view.value = res;
    syncDraftFields(res);
  } catch (e) {
    if (gen === reqGen) {
      error.value = e instanceof Error ? e.message : t('Не удалось загрузить публикацию релиза');
    }
  } finally {
    if (gen === reqGen) loading.value = false;
  }
}

watch(() => props.boardId, () => { void load(); }, { immediate: true });

async function generate(): Promise<void> {
  if (generating.value || !api.devPublications?.generateReleasePublication) return;
  generating.value = true;
  try {
    const res = await api.devPublications.generateReleasePublication(props.boardId);
    view.value = res;
    syncDraftFields(res);
    toast.success(t('Черновик «Что нового» и задачи обновления БЗ сформированы'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сформировать черновик'));
  } finally {
    generating.value = false;
  }
}

async function saveDraft(): Promise<void> {
  if (saving.value || !api.devPublications?.saveReleaseDraft) return;
  saving.value = true;
  try {
    const res = await api.devPublications.saveReleaseDraft(props.boardId, {
      draftTitle: draftTitle.value,
      draftBody: draftBody.value,
    });
    view.value = res;
    syncDraftFields(res);
    toast.success(t('Черновик сохранён'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить черновик'));
  } finally {
    saving.value = false;
  }
}

async function publish(): Promise<void> {
  if (publishing.value || !api.devPublications?.publishReleasePublication) return;
  const title = draftTitle.value.trim();
  const body = draftBody.value.trim();
  if (!title || !body) {
    toast.error(t('Заполните заголовок и текст перед публикацией'));
    return;
  }
  publishing.value = true;
  try {
    const res = await api.devPublications.publishReleasePublication(props.boardId, {
      draftTitle: title,
      draftBody: body,
      section: section.value,
      kind: kind.value,
    });
    view.value = res;
    syncDraftFields(res);
    toast.success(t('Опубликовано в «Что нового»'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось опубликовать в «Что нового»'));
  } finally {
    publishing.value = false;
  }
}

const statusTag = computed<{ label: string; tone: 'success' | 'warning' | 'neutral' }>(() => {
  if (view.value?.status === 'published') return { label: t('Опубликовано'), tone: 'success' };
  if (view.value?.status === 'draft') return { label: t('Черновик'), tone: 'warning' };
  return { label: t('Не сформировано'), tone: 'neutral' };
});
</script>

<template>
  <Card v-if="view || loading || error" class="overflow-hidden" data-test="release-publication-box">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
      <div class="flex min-w-0 items-center gap-2">
        <Sparkles class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h4 class="truncate text-xs font-semibold uppercase tracking-wide">{{ t('Что нового и база знаний') }}</h4>
        <DevTag v-if="view" small :tone="statusTag.tone" data-test="release-pub-status">
          {{ statusTag.label }}
        </DevTag>
        <DevTag
          v-if="view && view.kbStats.total > 0"
          small
          :tone="view.kbStats.pending + view.kbStats.unscheduled === 0 ? 'success' : 'warning'"
          data-test="release-pub-kb-badge"
        > {{ t('БЗ:') }} {{ view.kbStats.done }}/{{ view.kbStats.total }}
        </DevTag>
      </div>
      <Button
        v-if="view && canManage && view.status !== 'published'"
        type="button"
        size="sm"
        variant="outline"
        class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
        :disabled="generating"
        data-test="release-pub-generate-btn"
        @click="generate"
      >
        <RefreshCw :class="generating ? 'animate-spin' : ''" aria-hidden="true" />
        {{ view.status === 'none' ? t('Сформировать черновик и задачи БЗ') : t('Пересобрать из задач') }}
      </Button>
    </div>

    <p v-if="error" role="alert" class="flex items-center gap-3 px-4 py-3 text-xs text-destructive">
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
    </p>
    <div v-else-if="loading && !view" class="flex items-center gap-2 px-4 py-4 text-xs text-muted-foreground">
      <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ t('Загружаем статус публикации…') }} </div>

    <div v-else-if="view" class="grid gap-4 p-4 text-xs lg:grid-cols-2">
      <!-- Левая колонка: «Что нового» -->
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <h5 class="font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Запись в «Что нового»') }}</h5>
          <span v-if="view.publication?.publishedAt" class="text-muted-foreground" data-test="release-pub-meta">
            {{ dayWithYear(view.publication.publishedAt.slice(0, 10)) }}
            <template v-if="view.publication.publishedByName"> · {{ view.publication.publishedByName }}</template>
          </span>
        </div>

        <template v-if="view.status === 'published' && view.publication">
          <div class="rounded-md border border-status-success-border bg-status-success-bg/40 p-3" data-test="release-pub-published-preview">
            <p class="text-sm font-semibold text-foreground">{{ view.publication.draftTitle }}</p>
            <p class="mt-1.5 whitespace-pre-line break-words text-xs text-foreground">{{ view.publication.draftBody }}</p>
          </div>
        </template>

        <template v-else-if="view.status === 'draft' && canManage">
          <label class="grid gap-1 text-muted-foreground"> {{ t('Заголовок') }} <Input
              v-model="draftTitle"
              maxlength="300"
              :placeholder="t('Заголовок обновления')"
              class="text-sm text-foreground"
              data-test="release-pub-title-input"
            />
          </label>
          <label class="grid gap-1 text-muted-foreground"> {{ t('Описание изменений') }} <Textarea
              v-model="draftBody"
              rows="5"
              maxlength="10000"
              :placeholder="t('Что появилось и что исправлено в релизе…')"
              class="text-sm text-foreground"
              data-test="release-pub-body-input"
            />
          </label>
          <div class="grid gap-2 sm:grid-cols-2">
            <div class="grid gap-1 text-muted-foreground">
              <span>{{ t('Раздел') }}</span>
              <DevSelect
                v-model="section"
                :options="SECTION_OPTIONS"
                :aria-label="t('Раздел «Что нового»')"
                data-test="release-pub-section-select"
              />
            </div>
            <div class="grid gap-1 text-muted-foreground">
              <span>{{ t('Тип записи') }}</span>
              <DevSelect
                v-model="kind"
                :options="KIND_OPTIONS"
                :aria-label="t('Тип записи «Что нового»')"
                data-test="release-pub-kind-select"
              />
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              :disabled="saving || publishing"
              data-test="release-pub-save-btn"
              @click="saveDraft"
            >
              {{ saving ? t('Сохраняем…') : t('Сохранить черновик') }}
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :disabled="publishing || !draftTitle.trim() || !draftBody.trim()"
              data-test="release-pub-publish-btn"
              @click="publish"
            >
              <Send aria-hidden="true" />
              {{ publishing ? t('Публикуем…') : t('Опубликовать в «Что нового»') }}
            </Button>
          </div>
        </template>

        <div v-else-if="view.status === 'draft' && view.publication" class="rounded-md border border-border bg-muted/20 p-3">
          <p class="text-sm font-semibold text-foreground">{{ view.publication.draftTitle }}</p>
          <p class="mt-1 whitespace-pre-line break-words text-foreground">{{ view.publication.draftBody }}</p>
        </div>

        <p v-else class="text-muted-foreground" data-test="release-pub-empty"> {{ t('Черновик «Что нового» формируется автоматически при закрытии релиза или вручную кнопкой выше.') }} </p>
      </div>

      <!-- Правая колонка: чек-лист затронутых статей базы знаний -->
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <h5 class="flex items-center gap-1.5 font-semibold uppercase tracking-wide text-muted-foreground">
            <BookOpen class="size-3.5" aria-hidden="true" /> {{ t('Статьи базы знаний к обновлению (') }}{{ view.kbStats.done }}/{{ view.kbStats.total }})
          </h5>
        </div>

        <ul v-if="view.kbImpacts.length" class="divide-y divide-border rounded-md border border-border bg-card" data-test="release-kb-list">
          <li
            v-for="kb in view.kbImpacts"
            :key="kb.wikiPageId"
            class="flex flex-wrap items-start justify-between gap-2 px-3 py-2"
            :data-test="`release-kb-item-${kb.wikiPageId}`"
          >
            <div class="min-w-0 flex-1 basis-48">
              <div class="flex flex-wrap items-center gap-1.5">
                <CheckCircle2 v-if="kb.status === 'done'" class="size-4 shrink-0 text-status-success-fg" aria-hidden="true" />
                <Clock v-else class="size-4 shrink-0 text-status-warning-fg" aria-hidden="true" />
                <span class="font-medium text-foreground">{{ kb.title }}</span>
                <DevTag small tone="neutral">{{ kb.space === 'helpdesk' ? t('БЗ') : t('Вики') }}</DevTag>
              </div>
              <p class="mt-0.5 text-muted-foreground">
                <template v-if="kb.ownerName">{{ t('Автор:') }} {{ kb.ownerName }} · </template> {{ t('Затронуто задачами:') }} {{ kb.tasks.map((t) => t.key).join(', ') }}
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <Button
                v-if="kb.updateTask"
                type="button"
                variant="outline"
                size="xs"
                class="h-auto min-h-6 gap-1 rounded-full bg-muted/40 px-2 py-0.5 text-xs shadow-none hover:border-primary hover:text-primary motion-safe:active:translate-y-0"
                :data-test="`release-kb-task-${kb.updateTask.id}`"
                @click="emit('open-record', kb.updateTask.id)"
              >
                <span class="tabular-nums">{{ kb.updateTask.key }}</span>
                <span>· {{ kb.status === 'done' ? t('Обновлено') : (kb.updateTask.statusName || t('Ждёт обновления')) }}</span>
              </Button>
              <DevTag v-else small tone="neutral">{{ t('Задача не создана') }}</DevTag>
            </div>
          </li>
        </ul>
        <p v-else class="rounded-md border border-dashed border-border px-3 py-3 text-muted-foreground" data-test="release-kb-empty"> {{ t('В задачах этого релиза не отмечено затронутых статей вики или базы знаний. Отметьте статью в карточке задачи — после релиза автоматически создастся задача её автору.') }} </p>
      </div>
    </div>
  </Card>
</template>

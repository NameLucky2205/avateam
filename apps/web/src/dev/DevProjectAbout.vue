<script setup lang="ts">
// «О проекте» внизу «Обзора» (GitLab #390): всё, что раньше было карточкой проекта, —
// описание, документы, апдейты, история со снимками плана, доски, команда и цифры.
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { api, type Board, type ProjectAnalyticsDetail, type ProjectAnalyticsRow, type ProjectAnalyticsWeek } from '../api';
import { Bot, User } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { recordPath } from '../records/record-link';
import DevExportMenu from './DevExportMenu.vue';
import DevProjectBoards from './DevProjectBoards.vue';
import DevProjectHeader from './DevProjectHeader.vue';
import DevProjectHistoryPanel from './DevProjectHistoryPanel.vue';
import DevProjectUpdatesPanel from './DevProjectUpdatesPanel.vue';
import ProjectDocuments from './ProjectDocuments.vue';
import { t as tr } from '@/i18n';
const DevWiki = defineAsyncComponent(() => import('./DevWiki.vue'));
import type { ProjectActions } from './DevProjects.vue';
import { compactDayWithYear, dayWithYear } from './dev-dates';
import { PHONE_ROW } from './phone-row';
import { projectFamily } from './project-code';
import { performersEmptyText, unsortedTitle } from './project-list';

const props = defineProps<{
  detail: ProjectAnalyticsDetail;
  boards: readonly Board[];
  actions: ProjectActions | null;
  /** С последнего апдейта больше недели или его не было. */
  updateOverdue: boolean;
}>();
const emit = defineEmits<{
  (e: 'open-board', boardId: number): void;
  (e: 'open-project', projectId: number): void;
  (e: 'open-release', boardId: number): void;
  (e: 'open-version', productId: number | null): void;
  (e: 'manage', action: keyof ProjectActions): void;
  (e: 'saved'): void;
  (e: 'updated'): void;
}>();

const TABS = [
  ['documents', tr('Документы')], ['wiki', tr('Вики')], ['updates', tr('Апдейты')], ['history', tr('История и план')],
  ['boards', tr('Доски и спринты')], ['team', tr('Команда')], ['numbers', tr('Цифры')],
] as const;
type Tab = (typeof TABS)[number][0];
const tab = ref<Tab>('documents');
const ROLE = new Map([['assignee', tr('Ответственный')], ['participant', tr('Участник')], ['auditor', tr('Наблюдатель')]]);

function openWikiRecord(id: number): void {
  window.open(recordPath(id), '_blank', 'noopener,noreferrer');
}

function navigateTabs(event: KeyboardEvent): void {
  const index = TABS.findIndex(([key]) => key === tab.value);
  const next = new Map([
    ['ArrowRight', (index + 1) % TABS.length], ['ArrowLeft', (index + TABS.length - 1) % TABS.length], ['Home', 0], ['End', TABS.length - 1],
  ]).get(event.key);
  if (next === undefined) return;
  event.preventDefault();
  tab.value = TABS[next]![0];
  (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
}

/** Все видимые проекты: из них складываются «в составе» и «Состав». Без них карточка работает. */
const rows = ref<ProjectAnalyticsRow[]>([]);
async function loadRows(): Promise<void> {
  try { rows.value = await api.boards.projectAnalytics(); } catch { rows.value = []; }
}
onMounted(loadRows);
watch(() => props.detail, (now, before) => { if (now.projectId !== before.projectId) void loadRows(); });
const family = computed(() => projectFamily(props.detail.projectId, rows.value));

function saved(): void {
  void loadRows();
  emit('saved');
}

const root = ref<HTMLElement | null>(null);
/** Открыть вкладку снаружи: метка здоровья в шапке экрана ведёт к апдейтам. */
function show(next: Tab): void {
  tab.value = next;
  root.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
defineExpose({ show });

const hours = (minutes: number): string =>
  (minutes <= 0 ? '—' : minutes < 60 ? tr('{v0} мин', { v0: minutes }) : tr('{v0} ч', { v0: (minutes / 60).toFixed(minutes < 600 ? 1 : 0).replace('.', ',') }));
const tokens = (n: number): string =>
  (n <= 0 ? '—' : n >= 1_000_000 ? tr('{v0} млн', { v0: (n / 1_000_000).toFixed(1).replace('.', ',') }) : n >= 1000 ? tr('{v0} тыс', { v0: Math.round(n / 1000) }) : String(n));
const weekMax = computed(() => Math.max(1, ...props.detail.weeks.flatMap((w) => [w.created, w.closed])));
const barHeight = (w: ProjectAnalyticsWeek, key: 'created' | 'closed'): string => `${Math.round((w[key] / weekMax.value) * 100)}%`;

const counters = computed(() => {
  const t = props.detail.tasks;
  return [
    { label: tr('Всего'), value: t.total }, { label: tr('Открыто'), value: t.open }, { label: tr('Закрыто'), value: t.closed },
    ...(t.overdue ? [{ label: tr('Просрочено'), value: t.overdue, bad: true }] : []),
    ...(t.unsorted ? [{ label: tr('Не разобрано'), value: t.unsorted, hint: unsortedTitle(t) }] : []),
  ];
});
const manageLinks = computed(() => [
  { key: 'visibility' as const, label: tr('Видимость'), shown: props.actions?.visibility },
  { key: 'rename' as const, label: tr('Переименовать'), shown: props.actions?.rename },
  { key: 'archive' as const, label: tr('В архив'), shown: props.actions?.archive, danger: true, hint: tr('Закрыть доски проекта и убрать его в архив; вернуть можно из раздела «Архив»') },
  // Удалить можно только пустой проект: с задачами — только в архив. Проверяет и сервер.
  { key: 'remove' as const, label: tr('Удалить'), shown: props.actions?.remove && props.detail.tasks.total === 0, danger: true, hint: tr('Проект без задач можно удалить: он уйдёт в Корзину на 30 дней') },
].filter((a) => a.shown));
</script>

<template>
  <section ref="root" class="scroll-mt-2" aria-labelledby="overview-about">
    <Card class="overflow-hidden" data-test="overview-about">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
        <h2 id="overview-about" class="min-w-0 grow text-xs font-semibold uppercase tracking-wide">{{ tr('О проекте') }}</h2>
        <Button
          v-for="a in manageLinks"
          :key="a.key"
          type="button"
          variant="link"
          size="xs"
          :title="a.hint"
          :data-test="`project-manage-${a.key}`"
          class="h-auto min-h-6 rounded p-0 text-xs font-normal text-muted-foreground"
          :class="a.danger ? 'hover:text-destructive' : 'hover:text-foreground'"
          @click="emit('manage', a.key)"
        >{{ a.label }}</Button>
        <DevExportMenu :label="tr('Выгрузить проект целиком')" :endpoint="`/api/dev/export/project/${detail.projectId}`" :fallback-name="tr('Проект {v0}', { v0: detail.name })" />
      </div>
      <DevProjectHeader class="px-4 pt-3" :project-id="detail.projectId" :name="detail.name" :code="detail.code" :projects="rows" @saved="saved" />

      <div class="mx-3 mt-3 flex flex-wrap items-center gap-1" :class="PHONE_ROW" role="tablist" :aria-label="tr('О проекте')" data-test="project-detail-tabs">
        <Button
          v-for="[key, label] in TABS"
          :id="`about-tab-${key}`"
          :key="key"
          type="button"
          variant="ghost"
          size="xs"
          role="tab"
          :selected="tab === key"
          :aria-selected="tab === key"
          aria-controls="about-panel"
          :tabindex="tab === key ? 0 : -1"
          :data-test="`project-tab-${key}`"
          class="h-auto min-h-6 gap-1.5 rounded-full px-3 py-1 text-xs motion-safe:active:translate-y-0"
          :class="tab === key ? 'font-medium' : 'font-normal text-muted-foreground hover:bg-muted hover:text-foreground'"
          @keydown="navigateTabs"
          @click="tab = key"
        >
          {{ label }}<span v-if="key === 'updates' && updateOverdue" class="inline-block size-1.5 rounded-full bg-status-warning-icon align-middle" role="img" :aria-label="tr('Нужен еженедельный апдейт')" :title="tr('Нужен еженедельный апдейт')" />
        </Button>
      </div>

      <div id="about-panel" role="tabpanel" :aria-labelledby="`about-tab-${tab}`" tabindex="0" class="px-1 pb-2 pt-1 focus-visible:focus-ring">
        <ProjectDocuments v-if="tab === 'documents'" class="!border-b-0" :key="detail.projectId" :project-id="detail.projectId" :can-create="detail.canCreateDocument" />
        <div v-else-if="tab === 'wiki'" class="flex h-[680px] min-h-[480px] flex-col p-2" data-test="project-wiki-panel">
          <DevWiki
            :key="`project-wiki-${detail.projectId}`"
            :boards="[...boards]"
            :project-id="detail.projectId"
            :project-name="detail.name"
            :project-scoped="true"
            @open-record="openWikiRecord"
            @open-release="(bid) => emit('open-release', bid)"
            @open-version="(pid) => emit('open-version', pid)"
          />
        </div>
        <DevProjectUpdatesPanel v-else-if="tab === 'updates'" :key="detail.projectId" :project-id="detail.projectId" @updated="emit('updated')" />
        <DevProjectHistoryPanel v-else-if="tab === 'history'" :key="detail.projectId" :project-id="detail.projectId" />
        <DevProjectBoards v-else-if="tab === 'boards'" :key="detail.projectId" :project-id="detail.projectId" :boards="boards" @open-board="(id) => emit('open-board', id)" />

        <template v-else>
          <section v-if="tab === 'team'" class="p-3">
            <h3 class="text-xs font-medium">{{ tr('Участники проекта') }}</h3>
            <p v-if="!detail.members?.length" class="mt-2 text-xs text-muted-foreground">{{ tr('Нет доступных участников проекта.') }}</p>
            <ul v-else class="mt-2 grid gap-2 text-sm sm:grid-cols-2">
              <li v-for="m in detail.members" :key="`${m.userId}-${m.role}`" class="flex min-w-0 items-center gap-2">
                <User class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="min-w-0 truncate" :title="m.name">{{ m.name }}</span>
                <span class="shrink-0 text-xs text-muted-foreground">{{ ROLE.get(m.role) ?? tr('Участник') }}</span>
              </li>
            </ul>
          </section>

          <template v-else>
            <dl class="flex flex-wrap gap-x-8 gap-y-2 p-3">
              <div v-for="c in counters" :key="c.label" :title="c.hint">
                <dt class="text-xs text-muted-foreground">{{ c.label }}</dt>
                <dd class="text-lg font-semibold tabular-nums" :class="c.bad && 'text-destructive'">{{ c.value }}</dd>
              </div>
            </dl>
            <section class="p-3">
              <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <h3 class="font-medium">{{ tr('По неделям') }}</h3>
                <span class="flex items-center gap-3 text-muted-foreground">
                  <span class="flex items-center gap-1"><span class="size-2 rounded-sm bg-primary/70" />{{ tr('создано') }}</span>
                  <span class="flex items-center gap-1"><span class="size-2 rounded-sm bg-status-success-icon" />{{ tr('закрыто') }}</span>
                </span>
              </div>
              <div class="flex items-end gap-1 sm:gap-2">
                <div
                  v-for="w in detail.weeks" :key="w.week" class="flex min-w-0 flex-1 flex-col items-center gap-1"
                  :title="tr('Неделя с {v0}: создано {v1}, закрыто {v2}, {v3} мин, токенов {v4}', { v0: dayWithYear(w.week), v1: w.created, v2: w.closed, v3: w.minutes, v4: w.tokens })"
                >
                  <div class="flex h-20 w-full items-end justify-center gap-0.5">
                    <span class="w-1/2 max-w-4 rounded-t-sm bg-primary/70" :style="{ height: barHeight(w, 'created') }" />
                    <span class="w-1/2 max-w-4 rounded-t-sm bg-status-success-icon" :style="{ height: barHeight(w, 'closed') }" />
                  </div>
                  <span class="truncate text-xs text-muted-foreground max-sm:[writing-mode:vertical-rl]">{{ compactDayWithYear(w.week) }}</span>
                </div>
              </div>
              <p class="mt-2 text-xs text-muted-foreground"> {{ tr('Закрытие считается по переводу задачи в неактивный статус. У задач, перенесённых из старых систем, таких событий нет: они видны в «Закрыто» сверху, но не по неделям.') }} </p>
            </section>

            <section v-if="family" class="overflow-x-auto p-3" data-test="project-family">
              <h3 class="mb-2 text-xs font-medium">{{ tr('Состав: проект и вложенные') }}</h3>
              <table class="w-full text-xs">
                <thead>
                  <tr class="text-left text-xs text-muted-foreground">
                    <th class="py-1 font-normal">{{ tr('Проект') }}</th>
                    <th v-for="h in [tr('Открыто'), tr('Закрыто'), tr('Просрочено')]" :key="h" class="py-1 pl-3 text-right font-normal">{{ h }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="m in family.members" :key="m.projectId" class="border-t border-border/50" data-test="project-family-row">
                    <td class="py-1.5" :style="{ paddingLeft: `${Math.min(m.depth, 4) * 12}px` }">
                      <span v-if="m.projectId === detail.projectId" class="font-medium">{{ m.name }}</span>
                      <Button
                        v-else
                        type="button"
                        variant="link"
                        size="xs"
                        class="h-auto min-h-6 max-w-full justify-start whitespace-normal rounded p-0 text-left text-xs font-normal"
                        @click="emit('open-project', m.projectId)"
                      >{{ m.name }}</Button>
                    </td>
                    <td class="py-1.5 pl-3 text-right tabular-nums">{{ m.tasks.open }}</td>
                    <td class="py-1.5 pl-3 text-right tabular-nums">{{ m.tasks.closed }}</td>
                    <td class="py-1.5 pl-3 text-right tabular-nums" :class="m.tasks.overdue ? 'text-destructive' : ''">{{ m.tasks.overdue }}</td>
                  </tr>
                </tbody>
                <tfoot>
                  <tr class="border-t border-border font-medium" data-test="project-family-total">
                    <td class="py-1.5">{{ tr('Всего вместе с вложенными') }}</td>
                    <td class="py-1.5 pl-3 text-right tabular-nums">{{ family.total.open }}</td>
                    <td class="py-1.5 pl-3 text-right tabular-nums">{{ family.total.closed }}</td>
                    <td class="py-1.5 pl-3 text-right tabular-nums" :class="family.total.overdue ? 'text-destructive' : ''">{{ family.total.overdue }}</td>
                  </tr>
                </tfoot>
              </table>
              <p class="mt-1 text-xs text-muted-foreground">{{ tr('Считаются проекты, которые вам видны. Счётчики выше — только по самому проекту.') }}</p>
            </section>
          </template>

          <section class="p-3" data-test="project-performers">
            <h3 class="mb-2 text-xs font-medium">{{ tr('Исполнители задач') }}</h3>
            <p v-if="!detail.performers.length" class="text-xs text-muted-foreground">{{ performersEmptyText(detail.tasks) }}</p>
            <ul v-else class="space-y-1.5">
              <li v-for="p in detail.performers" :key="p.userId" class="flex items-center gap-2 text-xs">
                <component :is="p.isAgent ? Bot : User" class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate" :title="p.login">{{ p.name }}</span>
                <span class="shrink-0 tabular-nums text-muted-foreground">{{ p.closed }}/{{ p.assigned }}</span>
                <span class="w-14 shrink-0 text-right tabular-nums">{{ hours(p.minutes) }}</span>
                <span class="w-16 shrink-0 text-right tabular-nums text-muted-foreground">{{ tokens(p.tokensIn + p.tokensOut + p.tokensCached) }}</span>
              </li>
            </ul>
            <p class="mt-2 text-xs text-muted-foreground"> {{ tr('Справа закрытые и назначенные задачи, время и токены. Если у задачи два исполнителя, она учитывается у обоих.') }} </p>
          </section>
        </template>
      </div>
    </Card>
  </section>
</template>

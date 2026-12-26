<script setup lang="ts">
// «Настройки проекта» — все правила проекта на одном экране (GitLab #397).
//
// Было: настройки доски — в одном окне, автоматизация — в другом, тип и ключ —
// на вкладке «Код», видимость и архив — ссылками в карточке, дежурные — в
// «Разборе». Где что искать, надо было помнить. Стало: слева разделы, справа —
// те же самые формы. Прежние окна и кнопки остались и работают: форма у них
// общая (SettingsFrame), поэтому настройка не может разойтись в двух местах.
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ProjectVisibilityInfo } from '@avateam/shared';
import { api, type Board, type Person } from '../api';
import type { ProjectAnalyticsDetail, ProjectAnalyticsRow } from '../api/boards';
import { currentUser } from '../auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Archive, Loader2, Plus, RotateCcw } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { recordPath } from '../records/record-link';
import { readHash, writeHashKeys } from '../records/view-hash';
import { mayManageBoards } from './board-groups';
import DevBoardAutomation from './DevBoardAutomation.vue';
import DevBoardColumns from './DevBoardColumns.vue';
import DevBoardSettings from './DevBoardSettings.vue';
import DevDeployScheme from './DevDeployScheme.vue';
import DevIntakeDutyDialog from './DevIntakeDutyDialog.vue';
import DevProjectCode from './DevProjectCode.vue';
import DevProjectDialog from './DevProjectDialog.vue';
import DevProjectHeader from './DevProjectHeader.vue';
import DevProjectHistoryPanel from './DevProjectHistoryPanel.vue';
import DevProjectTeam from './DevProjectTeam.vue';
import { PHONE_ROW } from './phone-row';
import { parseSettingsSection, SETTINGS_SECTION_KEY, settingsSections, type SettingsSection } from './project-settings';
import { t } from '@/i18n';

const ProjectRules = defineAsyncComponent(() => import('../workflows/ProjectRules.vue'));

const props = defineProps<{
  projectId: number;
  /** Все доски раздела: свои показываем, остальные не нужны. */
  boards: Board[];
  /** Доска, открытая в разделе, — с неё и начинаем, если она этого проекта. */
  activeBoardId: number | null;
  users: Person[];
  /** Проекты, в которые можно перенести доску. */
  projectOptions: Array<{ id: number; name: string }>;
  canCreateBoard: boolean;
  /** Что смотрящий вправе сделать с проектом — те же проверки, что в карточке. */
  actions: { archive: boolean; remove: boolean };
}>();
const emit = defineEmits<{
  /** Настройка сохранена: перечитать доски; cards — переехали и карточки. */
  (e: 'changed', cards: boolean): void;
  (e: 'board-deleted', boardId: number): void;
  (e: 'create-board'): void;
  (e: 'unarchive', boardIds: number[]): void;
  (e: 'manage', action: 'archive' | 'remove', projectId: number): void;
  (e: 'project-named', projectId: number, name: string): void;
}>();

// ——— Раздел — из адреса: ссылкой на него можно поделиться, «Назад» возвращает прежний.
const asked = ref<SettingsSection>(parseSettingsSection(readHash(SETTINGS_SECTION_KEY)));
function onHash(): void { asked.value = parseSettingsSection(readHash(SETTINGS_SECTION_KEY)); }
onMounted(() => window.addEventListener('hashchange', onHash));
onBeforeUnmount(() => window.removeEventListener('hashchange', onHash));
function open(key: SettingsSection): void {
  if (key === asked.value) return;
  asked.value = key;
  writeHashKeys({ [SETTINGS_SECTION_KEY]: key === 'about' ? null : key }, { push: true });
}

// ——— Сам проект
const detail = ref<ProjectAnalyticsDetail | null>(null);
const nodes = ref<ProjectAnalyticsRow[]>([]);
const visibility = ref<ProjectVisibilityInfo | null>(null);
const canEdit = ref(false);
const error = ref('');
let request = 0;
async function load(): Promise<void> {
  const current = ++request;
  error.value = '';
  // Список проектов и видимость — дополнение: без них экран работает, поэтому
  // их сбой не закрывает остальные настройки.
  const [project, rows, record, code] = await Promise.allSettled([
    api.boards.projectDetail(props.projectId), api.boards.projectAnalytics(), api.record(props.projectId),
    api.boards.projectCode(props.projectId),
  ]);
  if (current !== request) return;
  if (project.status === 'rejected') {
    error.value = project.reason instanceof Error && project.reason.message ? project.reason.message : t('Не удалось загрузить проект');
    return;
  }
  detail.value = project.value;
  name.value = project.value.name;
  emit('project-named', props.projectId, project.value.name);
  if (rows.status === 'fulfilled') nodes.value = rows.value;
  visibility.value = record.status === 'fulfilled' ? record.value.projectVisibility ?? null : null;
  canEdit.value = code.status === 'fulfilled' && code.value.canManage;
}
void load();
/** Сохранили настройку проекта: имя, ключ и тип видны и вне этого экрана. */
function onProjectSaved(): void {
  void load();
  emit('changed', false);
}

const sections = computed(() => settingsSections(detail.value?.code?.codeMode));
const section = computed(() => sections.value.find((s) => s.key === asked.value) ?? sections.value[0]!);

// На узком экране разделы — полоса: текущий подводим в видимую часть. Двигаем
// саму полосу: scrollIntoView сдвинул бы и страницу.
const strip = ref<HTMLElement | null>(null);
watch([() => section.value.key, strip], () => {
  const box = strip.value;
  const tab = box?.querySelector<HTMLElement>('[aria-current="page"]');
  if (box && tab) box.scrollLeft = tab.offsetLeft - box.offsetLeft - 8;
}, { flush: 'post' });

const name = ref('');
const renaming = ref(false);
async function rename(): Promise<void> {
  const title = name.value.trim();
  if (!title || !detail.value || title === detail.value.name || renaming.value) return;
  renaming.value = true;
  try {
    await api.updateRecord(props.projectId, { title });
    toast.success(t('Проект переименован'));
    onProjectSaved();
  } catch (e) {
    toast.error(e instanceof Error && e.message ? e.message : t('Не удалось переименовать проект'));
  } finally {
    renaming.value = false;
  }
}
const VISIBILITY_TEXT = { all: t('всем сотрудникам'), private: t('только создателю'), selected: t('выбранным людям') } as const;

// ——— Доски проекта
const mine = computed(() => props.boards.filter((b) => b.projectId === props.projectId));
const openBoards = computed(() => mine.value.filter((b) => !b.closedAt));
const closedBoards = computed(() => mine.value.filter((b) => b.closedAt));
const picked = ref<number | null>(props.activeBoardId);
const board = computed<Board | null>(() => openBoards.value.find((b) => b.id === picked.value) ?? openBoards.value[0] ?? null);
const canManageBoard = computed(() => board.value != null && mayManageBoards([board.value]));
// Новую доску открываем сразу: её и собирались настраивать.
const creating = ref(false);
function createBoard(): void { creating.value = true; emit('create-board'); }
watch(openBoards, (now, before) => {
  const added = creating.value ? now.find((b) => !before.some((old) => old.id === b.id)) : undefined;
  if (added) { picked.value = added.id; creating.value = false; }
});

/** Правила проекта и журнал: их ведут владелец и администратор, как и в окне «Автоматизация». */
const managesRules = computed(() => {
  const user = currentUser.value;
  return !!user?.isStaff && (user.role === 'owner' || user.role === 'admin');
});
const card = 'rounded-card border border-border bg-card p-3 sm:p-4';
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3 md:flex-row" data-test="project-settings">
    <!-- На телефоне и планшете в портрете разделы — полосой, которая прокручивается вбок. -->
    <nav :aria-label="t('Разделы настроек')" class="shrink-0 md:w-56 md:overflow-y-auto lg:w-60">
      <div ref="strip" class="flex gap-1.5 overflow-x-auto p-0.5 [scrollbar-width:none] md:flex-col md:gap-0.5 md:rounded-card md:border md:border-border md:bg-card md:p-2 [&::-webkit-scrollbar]:hidden">
        <p class="hidden px-2 pb-1 pt-1 text-xs font-medium uppercase tracking-wide text-muted-foreground md:block">{{ t('Настройки') }}</p>
        <Button
          v-for="s in sections"
          :key="s.key"
          type="button"
          variant="ghost"
          size="xs"
          :selected="s.key === section.key"
          :title="s.hint"
          :data-test="`settings-${s.key}`"
          :aria-current="s.key === section.key ? 'page' : undefined"
          class="h-auto min-h-7 shrink-0 justify-start rounded-full border px-2.5 py-1 text-left text-xs font-medium motion-safe:active:translate-y-0 md:rounded-md md:border-transparent md:py-1.5 md:text-sm"
          :class="s.key === section.key ? '' : 'border-border text-foreground hover:bg-muted'"
          @click="open(s.key)"
        >{{ s.label }}</Button>
      </div>
    </nav>

    <section class="min-h-0 min-w-0 flex-1 space-y-3 md:overflow-y-auto" :aria-label="section.label">
      <header>
        <h2 class="text-base font-semibold">{{ section.label }}</h2>
        <p class="text-xs text-muted-foreground">{{ section.hint }}</p>
      </header>

      <div v-if="error" role="alert" :class="card" class="flex flex-wrap items-center gap-2 text-sm text-destructive">
        {{ error }} <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
      </div>
      <p v-else-if="!detail" role="status" class="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ t('Загружаем настройки…') }}</p>

      <template v-else>
        <!-- Основное -->
        <template v-if="section.key === 'about'">
          <form :class="card" class="space-y-1.5" @submit.prevent="rename">
            <label for="ps-name" class="text-sm font-medium">{{ t('Название') }}</label>
            <div class="flex flex-wrap gap-2">
              <Input id="ps-name" v-model="name" class="min-w-0 flex-1 basis-56" :disabled="!canEdit" data-test="settings-name" />
              <Button v-if="canEdit" type="submit" variant="default" size="default" :disabled="!name.trim() || name.trim() === detail.name || renaming" data-test="settings-name-save">{{ t('Сохранить') }}</Button>
            </div>
          </form>
          <div :class="card">
            <h3 class="mb-2 text-sm font-medium">{{ t('Описание, заказчик и логотип') }}</h3>
            <DevProjectHeader :project-id="projectId" :name="detail.name" :code="detail.code" :projects="nodes" @saved="onProjectSaved" />
          </div>
          <div :class="card">
            <h3 class="text-sm font-medium">{{ t('Тип, вложенность и ключ задач') }}</h3>
            <DevProjectCode class="!px-0 !pb-0" part="about" :project-id="projectId" :repositories="[]" :projects="nodes" @saved="onProjectSaved" />
          </div>
          <div :class="card" data-test="settings-visibility">
            <h3 class="mb-2 text-sm font-medium">{{ t('Видимость') }}</h3>
            <DevProjectDialog v-if="visibility?.canManage" open inline :project-id="projectId" @saved="onProjectSaved" />
            <p v-else-if="visibility" class="text-xs text-muted-foreground">{{ t('Проект открыт') }} {{ VISIBILITY_TEXT[visibility.mode] }}{{ t('. Менять видимость может его создатель.') }}</p>
            <p v-else class="text-xs text-muted-foreground">{{ t('Не удалось узнать, кому открыт проект. Обновите страницу.') }}</p>
          </div>
        </template>

        <div v-else-if="section.key === 'team'" :class="card">
          <DevProjectTeam :project-id="projectId" :users="users" :visibility="visibility" @changed="emit('changed', false)" />
        </div>

        <!-- Доска и автоматизация: доска выбирается одинаково -->
        <template v-else-if="section.key === 'board' || section.key === 'automation'">
          <div v-if="openBoards.length || (section.key === 'board' && canCreateBoard)" class="flex flex-wrap items-center gap-1.5" :class="PHONE_ROW" role="group" :aria-label="t('Доска проекта')">
            <Button
              v-for="b in openBoards"
              :key="b.id"
              type="button"
              variant="outline"
              size="xs"
              :selected="b.id === board?.id"
              :aria-pressed="b.id === board?.id"
              data-test="settings-pick-board"
              class="h-auto min-h-7 max-w-full rounded-full px-2.5 py-1 text-xs font-medium shadow-none motion-safe:active:translate-y-0"
              @click="picked = b.id"
            ><span class="truncate">{{ b.name }}</span></Button>
            <Button
              v-if="section.key === 'board' && canCreateBoard"
              type="button"
              variant="outline"
              size="xs"
              data-test="settings-board-create"
              class="h-auto min-h-7 gap-1 rounded-full border-dashed bg-transparent px-2.5 py-1 text-xs font-normal text-muted-foreground shadow-none hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
              @click="createBoard"
            ><Plus class="size-3.5" /> {{ t('Доска') }}</Button>
          </div>
          <p v-if="!board" :class="card" class="text-sm text-muted-foreground" data-test="settings-no-board"> {{ t('У проекта нет открытых досок.') }}{{ closedBoards.length ? t(' Закрытые — в разделе «Архив проекта».') : '' }}
          </p>
          <template v-else-if="section.key === 'board'">
            <div :class="card">
              <DevBoardColumns :key="board.id" :board="board" :can-manage="canManageBoard" @changed="(moved) => emit('changed', moved)" />
            </div>
            <div :class="card">
              <h3 class="mb-3 text-sm font-medium">{{ t('Параметры доски') }}</h3>
              <div v-if="canManageBoard" class="max-w-2xl">
                <DevBoardSettings
                  open inline :board="board" :projects="projectOptions"
                  @updated="emit('changed', false)" @deleted="(id) => emit('board-deleted', id)"
                />
              </div>
              <p v-else class="text-xs text-muted-foreground">{{ t('Менять доску может администратор, её создатель или создатель проекта.') }}</p>
            </div>
          </template>
          <div v-else :class="card">
            <h3 class="mb-2 text-sm font-medium">{{ t('Правила доски «') }}{{ board.name }}»</h3>
            <DevBoardAutomation v-if="canManageBoard" open inline class="max-w-2xl" :board="board" @updated="emit('changed', true)" />
            <p v-else class="text-xs text-muted-foreground">{{ t('Менять правила может администратор, создатель доски или создатель проекта.') }}</p>
          </div>
          <div v-if="section.key === 'automation'" :class="card" data-test="settings-project-rules">
            <h3 class="mb-2 text-sm font-medium">{{ t('Правила проекта и журнал') }}</h3>
            <ProjectRules v-if="managesRules" :key="projectId" :project-id="projectId" />
            <p v-else class="text-xs text-muted-foreground">{{ t('Правила проекта ведут владелец и администратор аккаунта.') }}</p>
          </div>
        </template>

        <div v-else-if="section.key === 'intake'" :class="card">
          <h3 class="mb-2 text-sm font-medium">{{ t('Дежурные по разбору (по кругу)') }}</h3>
          <DevIntakeDutyDialog open inline class="max-w-xl" :project-id="projectId" :users="users" />
        </div>

        <div v-else-if="section.key === 'code'" :class="card">
          <DevProjectCode class="!p-0" part="code" :project-id="projectId" :repositories="detail.repositories" :projects="nodes" @saved="onProjectSaved" />
        </div>

        <div v-else-if="section.key === 'deploy'" :class="card">
          <!-- Схема опирается на репозитории проекта: сменили их — форма перечитывается. -->
          <DevDeployScheme :key="(detail.code?.repos ?? []).map((r) => r.id).join()" :project-id="projectId" />
        </div>

        <div v-else-if="section.key === 'history'" :class="card" class="space-y-3">
          <DevProjectHistoryPanel :project-id="projectId" />
          <p class="text-xs text-muted-foreground"> {{ t('Кто менял команду и роли — в ленте') }} <a :href="recordPath(projectId)" target="_blank" rel="noopener noreferrer" class="text-primary hover:underline">{{ t('карточки проекта') }}</a>.
          </p>
        </div>

        <template v-else>
          <div :class="card" class="space-y-2 text-sm" data-test="settings-archive">
            <h3 class="font-medium">{{ t('Убрать проект в архив') }}</h3>
            <p class="text-xs text-muted-foreground">{{ t('Доски проекта закроются, открытые задачи сменят статус. Ничего не удаляется: доски вернутся отсюда же, а отменённые архивацией задачи получат прежний статус.') }}</p>
            <Button v-if="actions.archive" type="button" size="sm" variant="outline" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" data-test="settings-archive-run" @click="emit('manage', 'archive', projectId)"><Archive class="size-3.5" /> {{ t('В архив') }}</Button>
            <p v-else class="text-xs text-muted-foreground">
              {{ openBoards.length ? t('Архивировать может администратор, создатель досок или создатель проекта.') : t('Открытых досок нет — проект уже в архиве или досок у него не было.') }}
            </p>
          </div>
          <div v-if="closedBoards.length" :class="card" class="space-y-2 text-sm">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="font-medium">{{ t('Доски в архиве ·') }} {{ closedBoards.length }}</h3>
              <Button v-if="closedBoards.length > 1 && mayManageBoards(closedBoards)" type="button" size="sm" variant="outline" data-test="settings-unarchive-all" @click="emit('unarchive', closedBoards.map((b) => b.id))">{{ t('Вернуть все') }}</Button>
            </div>
            <ul class="divide-y divide-border">
              <li v-for="b in closedBoards" :key="b.id" class="flex items-center gap-2 py-1.5">
                <span class="min-w-0 flex-1 truncate">{{ b.name }}</span>
                <Button v-if="mayManageBoards([b])" type="button" size="sm" variant="ghost" class="h-7 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5" data-test="settings-unarchive" @click="emit('unarchive', [b.id])"><RotateCcw class="size-3.5" /> {{ t('Вернуть') }}</Button>
              </li>
            </ul>
          </div>
          <div v-if="actions.remove" :class="card" class="space-y-2 text-sm">
            <h3 class="font-medium">{{ t('Удалить пустой проект') }}</h3>
            <p class="text-xs text-muted-foreground">
              {{ detail.tasks.total === 0
                ? t('Проект без задач можно удалить: он уйдёт в Корзину на 30 дней.')
                : t('В проекте есть задачи ({v0}) — удалить его нельзя, только убрать в архив.', { v0: detail.tasks.total }) }}
            </p>
            <Button v-if="detail.tasks.total === 0" type="button" size="sm" variant="outline" class="text-destructive hover:text-destructive" data-test="settings-remove" @click="emit('manage', 'remove', projectId)">{{ t('Удалить проект') }}</Button>
          </div>
        </template>
      </template>
    </section>
  </div>
</template>

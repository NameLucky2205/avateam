<script setup lang="ts">
// Строка проекта на экране «Проекты» (GitLab #389): команда, разбор, бэклог, ход спринта,
// доля в релизе и состояние с причиной. Каждая ячейка ведёт туда, где с этим работают;
// нажатие мимо ячеек открывает обзор. На узком экране строка складывается в карточку.
import { computed } from 'vue';
import type { OverviewProject } from '../api/dev-projects';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MoreHorizontal, Star } from '@/components/icons';
import DevTag from './DevTag.vue';
import DevToneBar from './DevToneBar.vue';
import type { ProjectActions } from './DevProjects.vue';
import DevProjectLogo from './DevProjectLogo.vue';
import { dayWithYear } from './dev-dates';
import type { DevTone } from './dev-tones';
import { doneText, RELEASE_SCOPE_NOTE } from './product-release';
import { codeModeBadge } from './project-code';
import { unsortedTitle } from './project-list';
import { sprintPace, type OverviewRow, type StateTarget } from './projects-overview';
import { t, tp } from '@/i18n';

export type RowTarget = StateTarget | 'intake' | 'backlog' | 'team' | 'settings' | 'side';

const props = defineProps<{ row: OverviewRow; fav: boolean; actions: ProjectActions; indent: boolean }>();
const emit = defineEmits<{
  (e: 'go', target: RowTarget, project: OverviewProject): void;
  (e: 'manage', action: keyof ProjectActions, projectId: number): void;
  (e: 'toggle-fav', projectId: number): void;
}>();

const p = computed(() => props.row.project);
const go = (target: RowTarget): void => emit('go', target, p.value);

/** Вторая строка: кому принадлежит и где код. */
const place = computed(() => {
  const own = p.value.isProductRoot ? t('сам продукт')
    : props.row.parentTitle && props.row.parentTitle !== p.value.product?.title ? t('↳ в составе «{v0}»', { v0: props.row.parentTitle })
      : p.value.product?.title ?? (p.value.kind === 'internal' ? t('внутренний') : '');
  const repo = p.value.repo ? `${p.value.repo}${p.value.repos > 1 ? ` +${p.value.repos - 1}` : ''}` : codeModeBadge(p.value.codeMode) ?? '';
  return [own, repo].filter(Boolean).join(' · ') || t('репозиторий не указан');
});
const team = computed(() => p.value.people + p.value.agents);
const teamHint = computed(() => [
  `${p.value.people} ${tp(p.value.people, ['человек', 'человека', 'человек'], ['person', 'people'])}`,
  p.value.agents ? `${p.value.agents} ${tp(p.value.agents, ['агент', 'агента', 'агентов'], ['agent', 'agents'])}` : '', p.value.hasOwner ? '' : t('ответственный не назначен'),
].filter(Boolean).join(', '));

interface Bar { text: string; hint: string; percent: number | null; tone: DevTone }
const sprint = computed<Bar>(() => {
  const s = p.value.sprint;
  if (s) {
    const pace = sprintPace(s);
    return {
      text: pace.text, percent: pace.percent, tone: pace.tone,
      hint: [s.name, s.endsOn ? t('до {v0}', { v0: dayWithYear(s.endsOn) }) : t('срок не задан'), p.value.activeSprints > 1 ? t('идёт спринтов: {v0}', { v0: p.value.activeSprints }) : ''].filter(Boolean).join(' · '),
    };
  }
  const flow = p.value.flow;
  if (!flow) return { text: t('досок нет'), percent: null, tone: 'neutral', hint: t('У проекта нет открытых рабочих досок') };
  const over = flow.limit !== null && flow.inWork > flow.limit;
  const name = flow.usesSprints ? t('спринт не идёт') : t('поток');
  return {
    text: flow.limit !== null
      ? t('{v0} · в работе {v1} из {v2}', { v0: name, v1: flow.inWork, v2: flow.limit })
      : t('{v0} · в работе {v1}', { v0: name, v1: flow.inWork }),
    percent: flow.limit ? Math.min(100, Math.round((100 * flow.inWork) / flow.limit)) : null, tone: over ? 'warning' : 'success',
    hint: flow.limit !== null ? t('Карточек в колонках «В работе» — {v0}, предел — {v1}', { v0: flow.inWork, v1: flow.limit }) : t('Карточек в колонках «В работе»; предел у колонок не задан'),
  };
});
const release = computed<Bar>(() => {
  const r = p.value.release;
  if (r) {
    const name = r.version && !r.name.includes(r.version) ? `${r.name} · ${r.version}` : r.name;
    if (!r.total) return { text: t('в релизе задач нет'), percent: null, tone: 'neutral', hint: t('Ближайший релиз — {v0}', { v0: name }) };
    const reason = [props.row.state, ...props.row.state.rest].find((x) => x.target === 'release');
    return { text: doneText(r), percent: r.percent, tone: reason?.tone ?? 'success', hint: t('{v0}: закрыто {v1} из {v2}, {v3}', { v0: name, v1: r.closed, v2: r.total, v3: t(RELEASE_SCOPE_NOTE) }) };
  }
  return p.value.product
    ? { text: t('открытого релиза нет'), percent: null, tone: 'neutral', hint: t('У продукта «{v0}» нет открытого релиза', { v0: p.value.product.title }) }
    : { text: p.value.kind === 'external' ? t('в релизы не входит') : t('релиза нет: нет продукта'), percent: null, tone: 'neutral', hint: t('В релизы попадают проекты, которые входят в продукт') };
});
const releaseTarget = computed<RowTarget>(() => (p.value.product ? 'release' : 'assign'));

const note = computed(() => {
  if (props.row.state.text) return props.row.state.text + (props.row.state.rest.length ? t(' и ещё {v0}', { v0: props.row.state.rest.length }) : '');
  return p.value.health?.updateOverdue && !p.value.finished ? t('нужен апдейт') : '';
});
const stateHint = computed(() => {
  const h = p.value.health;
  return [
    ...[props.row.state, ...props.row.state.rest].map((r) => (r.text ? `${r.label}: ${r.text}` : r.label)),
    h?.summary ? (h.updatedAt ? t('Апдейт {v0}: {v1}', { v0: dayWithYear(h.updatedAt), v1: h.summary }) : t('Апдейт: {v0}', { v0: h.summary })) : '',
    h?.updateOverdue ? t('Нужен свежий апдейт') : '', h?.dueShiftsCount ? t('Сроки сдвигали: {v0}', { v0: h.dueShiftsCount }) : '',
    p.value.tasks.unsorted ? unsortedTitle(p.value.tasks) : '', p.value.status ? t('Статус проекта: {v0}', { v0: p.value.status }) : '',
  ].filter(Boolean).join('\n');
});

const cell = 'relative z-10 h-auto min-h-6 rounded p-0 text-left text-[13px] font-normal text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0';
const number = `${cell} gap-0 justify-start tabular-nums hover:underline`;
const caption = '@5xl:hidden mr-1 text-xs text-muted-foreground';
</script>

<template>
  <li
    class="group/row relative grid grid-cols-6 items-center gap-x-3 gap-y-3 border-t border-border-card px-4 py-3 transition-colors first:border-t-0 hover:bg-muted/50 @5xl:grid-cols-(--cols)"
    :data-test="`project-${p.id}`"
  >
    <div class="col-span-6 flex min-w-0 items-start gap-2.5 @max-5xl:pr-9 @5xl:col-span-1" :style="indent && row.depth > 1 ? { paddingLeft: `${Math.min(row.depth - 1, 3) * 16}px` } : undefined">
      <DevProjectLogo :name="p.title" :logo-url="p.logoUrl" variant="dot" img-class="mt-px" fallback-class="mt-1.5 @5xl:mx-1.5" />
      <div class="min-w-0">
        <div class="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto min-h-6 min-w-0 max-w-full justify-start rounded p-0 text-left text-sm font-normal text-foreground hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0 after:absolute after:inset-0"
            :title="p.title"
            data-test="open-project"
            @click="go('overview')"
          ><span class="truncate">{{ p.title }}</span></Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="relative z-10 size-6 shrink-0 rounded hover:bg-transparent active:bg-transparent focus-visible:opacity-100 enabled:aria-[pressed=true]:border-transparent enabled:aria-[pressed=true]:bg-transparent enabled:aria-[pressed=true]:text-status-warning-icon motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :class="fav ? 'text-status-warning-icon' : 'text-muted-foreground opacity-0 hover:text-foreground group-hover/row:opacity-100 pointer-coarse:opacity-60'"
            :aria-pressed="fav"
            :aria-label="fav ? t('Убрать из избранных') : t('В избранные')"
            :title="fav ? t('Убрать из избранных') : t('В избранные')"
            data-test="toggle-fav"
            @click="emit('toggle-fav', p.id)"
          ><Star class="size-3.5" :class="fav && 'fill-current'" /></Button>
        </div>
        <p class="mt-0.5 truncate text-[13px] text-muted-foreground" :title="place">
          <Button
            v-if="!p.hasOwner && !p.finished"
            type="button"
            variant="link"
            size="xs"
            class="relative z-10 h-auto min-h-6 rounded p-0 text-[13px] font-normal text-status-warning-fg"
            data-test="no-owner"
            @click="go('team')"
          >{{ t('нет ответственного') }}</Button><template v-if="!p.hasOwner && !p.finished"> · </template>{{ place }}
        </p>
      </div>
    </div>

    <Button type="button" variant="ghost" size="xs" :class="[number, '@max-5xl:order-3 @max-5xl:col-span-2']" :title="teamHint" :aria-label="t('Команда: {v0}', { v0: teamHint })" @click="go('team')">
      <span :class="caption">{{ t('Команда') }} </span>{{ team || '—' }}
    </Button>
    <Button type="button" variant="ghost" size="xs" :class="[number, '@max-5xl:order-3 @max-5xl:col-span-2']" :aria-label="t('Ждёт разбора: {v0}', { v0: p.intake })" :title="t('Ждут разбора')" data-test="cell-intake" @click="go('intake')">
      <span :class="caption">{{ t('Разбор') }} </span>{{ p.intake }}
    </Button>
    <Button type="button" variant="ghost" size="xs" :class="[number, '@max-5xl:order-3 @max-5xl:col-span-2']" :aria-label="t('В бэклоге: {v0}', { v0: p.backlog })" :title="t('Очередь принятых задач')" data-test="cell-backlog" @click="go('backlog')">
      <span :class="caption">{{ t('Бэклог') }} </span>{{ p.backlog }}
    </Button>

    <Button type="button" variant="ghost" size="xs" :class="[cell, 'grid min-w-0 grid-cols-1 content-center justify-stretch gap-1.5 @max-5xl:order-4 @max-5xl:col-span-3 @max-5xl:self-start']" :title="sprint.hint" data-test="cell-sprint" @click="go('board')">
      <span class="order-2 truncate"><span v-if="p.sprint" :class="caption">{{ t('Спринт') }} </span>{{ sprint.text }}</span>
      <DevToneBar v-if="sprint.percent !== null" :percent="sprint.percent" :tone="sprint.tone" :label="sprint.text" />
    </Button>
    <Button type="button" variant="ghost" size="xs" :class="[cell, 'grid min-w-0 grid-cols-1 content-center justify-stretch gap-1.5 @max-5xl:order-4 @max-5xl:col-span-3 @max-5xl:self-start']" :title="release.hint" data-test="cell-release" @click="go(releaseTarget)">
      <span class="order-2 truncate"><span v-if="release.percent !== null" :class="caption">{{ t('Релиз') }} </span>{{ release.text }}</span>
      <DevToneBar v-if="release.percent !== null" :percent="release.percent" :tone="release.tone" :label="release.text" />
    </Button>

    <Button type="button" variant="ghost" size="xs" :class="[cell, 'block min-w-0 justify-start whitespace-normal @max-5xl:order-2 @max-5xl:col-span-6 @max-5xl:flex @max-5xl:items-center @max-5xl:gap-2']" :title="stateHint" data-test="cell-state" @click="go(row.state.target)">
      <DevTag :tone="row.state.tone">{{ row.state.label }}</DevTag>
      <span v-if="note" class="block min-w-0 text-xs leading-4 @5xl:mt-1 @5xl:line-clamp-2">{{ note }}</span>
    </Button>

    <div class="relative z-10 flex items-center justify-end gap-1 @max-5xl:absolute @max-5xl:right-2 @max-5xl:top-2">
      <Button v-if="row.state.target === 'assign'" type="button" variant="outline" size="sm" class="@max-5xl:hidden" data-test="assign" @click="go('assign')">{{ t('Указать') }}</Button>
      <Button v-else type="button" variant="outline" size="sm" class="@max-5xl:hidden" tabindex="-1" @click="go('overview')">{{ t('Открыть') }}</Button>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button type="button" variant="ghost" size="icon-sm" :aria-label="t('Действия с проектом «{v0}»', { v0: p.title })" data-test="row-menu"><MoreHorizontal /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="w-56">
          <DropdownMenuItem @select="go('overview')">{{ t('Открыть проект') }}</DropdownMenuItem>
          <DropdownMenuItem @select="go('side')">{{ t('Карточка рядом') }}</DropdownMenuItem>
          <DropdownMenuItem v-if="!p.isProductRoot" @select="go('assign')">{{ p.product ? t('Сменить продукт') : t('Указать продукт') }}</DropdownMenuItem>
          <DropdownMenuItem @select="go('settings')">{{ t('Настройки проекта') }}</DropdownMenuItem>
          <template v-if="actions.visibility || actions.rename || actions.archive || actions.remove">
            <DropdownMenuSeparator />
            <DropdownMenuItem v-if="actions.visibility" @select="emit('manage', 'visibility', p.id)">{{ t('Кто видит проект') }}</DropdownMenuItem>
            <DropdownMenuItem v-if="actions.rename" @select="emit('manage', 'rename', p.id)">{{ t('Переименовать') }}</DropdownMenuItem>
            <DropdownMenuItem v-if="actions.archive" @select="emit('manage', 'archive', p.id)">{{ t('В архив') }}</DropdownMenuItem>
            <DropdownMenuItem v-if="actions.remove && p.tasks.total === 0" class="text-destructive" @select="emit('manage', 'remove', p.id)">{{ t('Удалить пустой проект') }}</DropdownMenuItem>
          </template>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </li>
</template>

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
import { plural } from './intake-rows';
import { doneText, RELEASE_SCOPE_NOTE } from './product-release';
import { codeModeBadge } from './project-code';
import { unsortedTitle } from './project-list';
import { sprintPace, type OverviewRow, type StateTarget } from './projects-overview';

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
  const own = p.value.isProductRoot ? 'сам продукт'
    : props.row.parentTitle && props.row.parentTitle !== p.value.product?.title ? `↳ в составе «${props.row.parentTitle}»`
      : p.value.product?.title ?? (p.value.kind === 'internal' ? 'внутренний' : '');
  const repo = p.value.repo ? `${p.value.repo}${p.value.repos > 1 ? ` +${p.value.repos - 1}` : ''}` : codeModeBadge(p.value.codeMode) ?? '';
  return [own, repo].filter(Boolean).join(' · ') || 'репозиторий не указан';
});
const team = computed(() => p.value.people + p.value.agents);
const teamHint = computed(() => [
  `${p.value.people} ${plural(p.value.people, 'человек', 'человека', 'человек')}`,
  p.value.agents ? `${p.value.agents} ${plural(p.value.agents, 'агент', 'агента', 'агентов')}` : '', p.value.hasOwner ? '' : 'ответственный не назначен',
].filter(Boolean).join(', '));

interface Bar { text: string; hint: string; percent: number | null; tone: DevTone }
const sprint = computed<Bar>(() => {
  const s = p.value.sprint;
  if (s) {
    const pace = sprintPace(s);
    return {
      text: pace.text, percent: pace.percent, tone: pace.tone,
      hint: [s.name, s.endsOn ? `до ${dayWithYear(s.endsOn)}` : 'срок не задан', p.value.activeSprints > 1 ? `идёт спринтов: ${p.value.activeSprints}` : ''].filter(Boolean).join(' · '),
    };
  }
  const flow = p.value.flow;
  if (!flow) return { text: 'досок нет', percent: null, tone: 'neutral', hint: 'У проекта нет открытых рабочих досок' };
  const over = flow.limit !== null && flow.inWork > flow.limit;
  const name = flow.usesSprints ? 'спринт не идёт' : 'поток';
  return {
    text: `${name} · в работе ${flow.inWork}${flow.limit !== null ? ` из ${flow.limit}` : ''}`,
    percent: flow.limit ? Math.min(100, Math.round((100 * flow.inWork) / flow.limit)) : null, tone: over ? 'warning' : 'success',
    hint: flow.limit !== null ? `Карточек в колонках «В работе» — ${flow.inWork}, предел — ${flow.limit}` : 'Карточек в колонках «В работе»; предел у колонок не задан',
  };
});
const release = computed<Bar>(() => {
  const r = p.value.release;
  if (r) {
    const name = r.version && !r.name.includes(r.version) ? `${r.name} · ${r.version}` : r.name;
    if (!r.total) return { text: 'в релизе задач нет', percent: null, tone: 'neutral', hint: `Ближайший релиз — ${name}` };
    const reason = [props.row.state, ...props.row.state.rest].find((x) => x.target === 'release');
    return { text: doneText(r), percent: r.percent, tone: reason?.tone ?? 'success', hint: `${name}: закрыто ${r.closed} из ${r.total}, ${RELEASE_SCOPE_NOTE}` };
  }
  return p.value.product
    ? { text: 'открытого релиза нет', percent: null, tone: 'neutral', hint: `У продукта «${p.value.product.title}» нет открытого релиза` }
    : { text: p.value.kind === 'external' ? 'в релизы не входит' : 'релиза нет: нет продукта', percent: null, tone: 'neutral', hint: 'В релизы попадают проекты, которые входят в продукт' };
});
const releaseTarget = computed<RowTarget>(() => (p.value.product ? 'release' : 'assign'));

const note = computed(() => {
  if (props.row.state.text) return props.row.state.text + (props.row.state.rest.length ? ` и ещё ${props.row.state.rest.length}` : '');
  return p.value.health?.updateOverdue && !p.value.finished ? 'нужен апдейт' : '';
});
const stateHint = computed(() => {
  const h = p.value.health;
  return [
    ...[props.row.state, ...props.row.state.rest].map((r) => (r.text ? `${r.label}: ${r.text}` : r.label)),
    h?.summary ? `Апдейт${h.updatedAt ? ` ${dayWithYear(h.updatedAt)}` : ''}: ${h.summary}` : '',
    h?.updateOverdue ? 'Нужен свежий апдейт' : '', h?.dueShiftsCount ? `Сроки сдвигали: ${h.dueShiftsCount}` : '',
    p.value.tasks.unsorted ? unsortedTitle(p.value.tasks) : '', p.value.status ? `Статус проекта: ${p.value.status}` : '',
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
            :aria-label="fav ? 'Убрать из избранных' : 'В избранные'"
            :title="fav ? 'Убрать из избранных' : 'В избранные'"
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
          >нет ответственного</Button><template v-if="!p.hasOwner && !p.finished"> · </template>{{ place }}
        </p>
      </div>
    </div>

    <Button type="button" variant="ghost" size="xs" :class="[number, '@max-5xl:order-3 @max-5xl:col-span-2']" :title="teamHint" :aria-label="`Команда: ${teamHint}`" @click="go('team')">
      <span :class="caption">Команда </span>{{ team || '—' }}
    </Button>
    <Button type="button" variant="ghost" size="xs" :class="[number, '@max-5xl:order-3 @max-5xl:col-span-2']" :aria-label="`Ждёт разбора: ${p.intake}`" title="Ждут разбора" data-test="cell-intake" @click="go('intake')">
      <span :class="caption">Разбор </span>{{ p.intake }}
    </Button>
    <Button type="button" variant="ghost" size="xs" :class="[number, '@max-5xl:order-3 @max-5xl:col-span-2']" :aria-label="`В бэклоге: ${p.backlog}`" title="Очередь принятых задач" data-test="cell-backlog" @click="go('backlog')">
      <span :class="caption">Бэклог </span>{{ p.backlog }}
    </Button>

    <Button type="button" variant="ghost" size="xs" :class="[cell, 'grid min-w-0 grid-cols-1 content-center justify-stretch gap-1.5 @max-5xl:order-4 @max-5xl:col-span-3 @max-5xl:self-start']" :title="sprint.hint" data-test="cell-sprint" @click="go('board')">
      <span class="order-2 truncate"><span v-if="p.sprint" :class="caption">Спринт </span>{{ sprint.text }}</span>
      <DevToneBar v-if="sprint.percent !== null" :percent="sprint.percent" :tone="sprint.tone" :label="sprint.text" />
    </Button>
    <Button type="button" variant="ghost" size="xs" :class="[cell, 'grid min-w-0 grid-cols-1 content-center justify-stretch gap-1.5 @max-5xl:order-4 @max-5xl:col-span-3 @max-5xl:self-start']" :title="release.hint" data-test="cell-release" @click="go(releaseTarget)">
      <span class="order-2 truncate"><span v-if="release.percent !== null" :class="caption">Релиз </span>{{ release.text }}</span>
      <DevToneBar v-if="release.percent !== null" :percent="release.percent" :tone="release.tone" :label="release.text" />
    </Button>

    <Button type="button" variant="ghost" size="xs" :class="[cell, 'block min-w-0 justify-start whitespace-normal @max-5xl:order-2 @max-5xl:col-span-6 @max-5xl:flex @max-5xl:items-center @max-5xl:gap-2']" :title="stateHint" data-test="cell-state" @click="go(row.state.target)">
      <DevTag :tone="row.state.tone">{{ row.state.label }}</DevTag>
      <span v-if="note" class="block min-w-0 text-xs leading-4 @5xl:mt-1 @5xl:line-clamp-2">{{ note }}</span>
    </Button>

    <div class="relative z-10 flex items-center justify-end gap-1 @max-5xl:absolute @max-5xl:right-2 @max-5xl:top-2">
      <Button v-if="row.state.target === 'assign'" type="button" variant="outline" size="sm" class="@max-5xl:hidden" data-test="assign" @click="go('assign')">Указать</Button>
      <Button v-else type="button" variant="outline" size="sm" class="@max-5xl:hidden" tabindex="-1" @click="go('overview')">Открыть</Button>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button type="button" variant="ghost" size="icon-sm" :aria-label="`Действия с проектом «${p.title}»`" data-test="row-menu"><MoreHorizontal /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="w-56">
          <DropdownMenuItem @select="go('overview')">Открыть проект</DropdownMenuItem>
          <DropdownMenuItem @select="go('side')">Карточка рядом</DropdownMenuItem>
          <DropdownMenuItem v-if="!p.isProductRoot" @select="go('assign')">{{ p.product ? 'Сменить продукт' : 'Указать продукт' }}</DropdownMenuItem>
          <DropdownMenuItem @select="go('settings')">Настройки проекта</DropdownMenuItem>
          <template v-if="actions.visibility || actions.rename || actions.archive || actions.remove">
            <DropdownMenuSeparator />
            <DropdownMenuItem v-if="actions.visibility" @select="emit('manage', 'visibility', p.id)">Кто видит проект</DropdownMenuItem>
            <DropdownMenuItem v-if="actions.rename" @select="emit('manage', 'rename', p.id)">Переименовать</DropdownMenuItem>
            <DropdownMenuItem v-if="actions.archive" @select="emit('manage', 'archive', p.id)">В архив</DropdownMenuItem>
            <DropdownMenuItem v-if="actions.remove && p.tasks.total === 0" class="text-destructive" @select="emit('manage', 'remove', p.id)">Удалить пустой проект</DropdownMenuItem>
          </template>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </li>
</template>

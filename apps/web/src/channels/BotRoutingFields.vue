<script setup lang="ts">
/**
 * Куда попадают новые обращения бота: команда, проект и операторы линии.
 *
 * Операторы раньше назначались исполнителями каждого обращения сразу. Теперь
 * обращение падает в общую очередь: операторы получают уведомление и берут его
 * сами, а при автораспределении одного из них выбирает система (решение
 * владельца 12.10.2026, настройка «Обращения»).
 */
import { computed } from 'vue';
import type { TeamRow } from '../api';
import type { Person } from '@/lib/people';
import type { BotRouting } from './channel-bots';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { t } from '@/i18n';

const DEFAULT_TEAM = '__default__';
const NO_PROJECT = '__none__';

const props = defineProps<{
  modelValue: BotRouting;
  teams: TeamRow[];
  projects: Array<{ id: number; title: string }>;
  people: Person[];
}>();
const emit = defineEmits<{ (e: 'update:modelValue', value: BotRouting): void }>();

const set = (patch: Partial<BotRouting>) => emit('update:modelValue', { ...props.modelValue, ...patch });
const toggle = (id: number) => set({
  assigneeIds: props.modelValue.assigneeIds.includes(id)
    ? props.modelValue.assigneeIds.filter((x) => x !== id)
    : [...props.modelValue.assigneeIds, id],
});

const teamValue = computed<string>(() => (props.modelValue.teamId != null ? String(props.modelValue.teamId) : DEFAULT_TEAM));
const projectValue = computed<string>(() => (props.modelValue.projectId != null ? String(props.modelValue.projectId) : NO_PROJECT));

function onTeamChange(value: unknown): void {
  const next = value == null ? DEFAULT_TEAM : String(value);
  set({ teamId: next === DEFAULT_TEAM ? null : Number(next) });
}
function onProjectChange(value: unknown): void {
  const next = value == null ? NO_PROJECT : String(value);
  set({ projectId: next === NO_PROJECT ? null : Number(next) });
}
</script>

<template>
  <div class="grid gap-2 sm:grid-cols-2">
    <Select :model-value="teamValue" @update:model-value="onTeamChange">
      <SelectTrigger :aria-label="t('Команда для новых обращений')" class="h-9 w-full">
        <SelectValue :placeholder="t('Команда по умолчанию')" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem :value="DEFAULT_TEAM">{{ t('Команда по умолчанию') }}</SelectItem>
        <SelectItem v-for="team in teams" :key="team.id" :value="String(team.id)">{{ t('Команда «') }}{{ team.name }}»</SelectItem>
      </SelectContent>
    </Select>
    <Select :model-value="projectValue" @update:model-value="onProjectChange">
      <SelectTrigger :aria-label="t('Проект новых обращений')" class="h-9 w-full">
        <SelectValue :placeholder="t('Без проекта')" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem :value="NO_PROJECT">{{ t('Без проекта') }}</SelectItem>
        <SelectItem v-for="p in projects" :key="p.id" :value="String(p.id)">{{ t('Проект «') }}{{ p.title }}»</SelectItem>
      </SelectContent>
    </Select>
    <fieldset class="sm:col-span-2">
      <legend class="mb-1 text-xs text-muted-foreground"> {{ t('Операторы линии — получают уведомление о новом обращении и берут его в работу; никого не выбрали — вся команда') }} </legend>
      <div class="flex flex-wrap gap-1.5">
        <Button
          v-for="person in people"
          :key="person.id"
          type="button"
          variant="outline"
          size="xs"
          :selected="modelValue.assigneeIds.includes(person.id)"
          :aria-pressed="modelValue.assigneeIds.includes(person.id)"
          class="h-auto min-h-6 rounded-full px-2.5 py-1 text-xs shadow-none"
          :class="modelValue.assigneeIds.includes(person.id) ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
          @click="toggle(person.id)"
        >{{ person.name }}</Button>
      </div>
    </fieldset>
  </div>
</template>

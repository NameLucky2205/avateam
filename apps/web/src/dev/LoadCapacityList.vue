<script setup lang="ts">
// «Ёмкость и отпуска»: нормы всех сотрудников и агентов одним списком (GitLab #395).
import { computed } from 'vue';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { LoadPerson } from '../api';
import { points } from './backlog-rows';
import { vacationNote } from './people-load';
import PersonAvatar from './PersonAvatar.vue';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{ people: readonly LoadPerson[] }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ (e: 'edit', person: LoadPerson): void }>();

const list = computed(() => props.people.filter((p) => p.capacity)
  .sort((a, b) => Number(a.kind === 'agent') - Number(b.kind === 'agent') || a.name.localeCompare(b.name, intlLocale())));

function note(p: LoadPerson): string {
  const c = p.capacity!;
  const vacation = vacationNote(c.vacationFrom, c.vacationTo);
  return [
    c.mode === 'hours' ? t('{v0} ч в неделю', { v0: points(c.weeklyHours) }) : t('{v0} зад. в неделю', { v0: points(c.weeklyTasks) }),
    ...(c.dutyHoursPerWeek ? [t('дежурства {v0} ч', { v0: points(c.dutyHoursPerWeek) })] : []),
    ...(vacation ? [vacation] : []),
  ].join(' · ');
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-xl" :description="t('Недельная норма, дежурства и отпуска')">
      <DialogHeader>
        <DialogTitle>{{ t('Ёмкость и отпуска') }}</DialogTitle>
        <p class="text-sm text-muted-foreground">{{ t('Отпуск и дежурства уменьшают место человека в спринте. Свои нормы меняет каждый сам, чужие — руководитель.') }}</p>
      </DialogHeader>
      <ul class="divide-y divide-border/60">
        <li v-for="p in list" :key="p.userId" class="flex items-center gap-3 py-2">
          <PersonAvatar :name="p.name" :kind="p.kind === 'agent' ? 'agent' : 'person'" class="size-8 text-xs" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm">{{ p.name }}</p>
            <p class="text-xs text-muted-foreground">{{ note(p) }}</p>
          </div>
          <Button v-if="p.canEditCapacity" size="sm" variant="outline" :data-test="`capacity-${p.userId}`" @click="emit('edit', p)">{{ t('Изменить') }}</Button>
        </li>
      </ul>
    </DialogContent>
  </Dialog>
</template>

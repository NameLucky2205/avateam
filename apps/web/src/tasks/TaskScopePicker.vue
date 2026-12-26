<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, type Person } from '../api';
import { currentUser } from '../auth';
import { taskViewScope, setTaskViewScope } from './task-view-scope';
import { UserRound, Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t, intlLocale } from '@/i18n';

const privileged = computed(() => ['owner', 'admin'].includes(currentUser.value?.role ?? ''));
/** «Мои / Все» — любому сотруднику; задачи конкретного коллеги — администратору (жучки №76, №78). */
const staff = computed(() => currentUser.value != null && currentUser.value.isStaff !== false);
const choosing = ref(false);
const people = ref<Person[]>([]);
const loading = ref(false);
const error = ref('');
const mode = computed(() => choosing.value ? 'user' : taskViewScope.value.mode);
const employee = computed(() => taskViewScope.value.mode === 'user' ? String(taskViewScope.value.userId) : '');

async function loadPeople(): Promise<void> {
  if (loading.value || !privileged.value) return;
  loading.value = true; error.value = '';
  try {
    people.value = (await api.users()).filter((person) => person.kind !== 'client' && person.status !== 'deleted')
      .sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить сотрудников. Повторите.');
  } finally { loading.value = false; }
}
function chooseMode(raw: unknown): void {
  const value = String(raw ?? '');
  choosing.value = value === 'user';
  if (value === 'mine' || value === 'all' || value === 'created' || value === 'watching') setTaskViewScope({ mode: value });
  else if (value === 'user' && !people.value.length) void loadPeople();
}
function chooseEmployee(raw: unknown): void {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  setTaskViewScope({ mode: 'user', userId: id }); choosing.value = false;
}
watch(mode, (value) => {
  if (value === 'user' && !people.value.length) void loadPeople();
}, { immediate: true });
</script>

<template>
  <div class="relative flex min-w-0 items-center gap-1.5" data-task-scope-picker>
    <span class="hidden shrink-0 lg:inline-flex"><UserRound class="size-4 text-muted-foreground" aria-hidden="true" /></span>
    <Select v-if="staff" :model-value="mode" @update:model-value="chooseMode">
      <SelectTrigger
        :aria-label="t('Показывать задачи')"
        class="h-8 w-auto max-w-44 gap-2 px-2.5 py-0 text-xs"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value="mine">{{ t('Мои задачи') }}</SelectItem>
        <SelectItem value="created">{{ t('Я постановщик') }}</SelectItem>
        <SelectItem value="watching">{{ t('Наблюдаю') }}</SelectItem>
        <SelectItem value="all">{{ t('Все задачи') }}</SelectItem>
        <SelectItem v-if="privileged" value="user">{{ t('Задачи сотрудника') }}</SelectItem>
      </SelectContent>
    </Select>
    <span v-else class="text-xs text-muted-foreground">{{ t('Мои задачи') }}</span>
    <template v-if="privileged && mode === 'user'">
      <Loader2 v-if="loading" class="size-4 shrink-0 animate-spin text-muted-foreground" :aria-label="t('Загружаем сотрудников')" />
      <Select v-else :model-value="employee || undefined" :disabled="!!error" @update:model-value="chooseEmployee">
        <SelectTrigger
          :aria-label="t('Исполнитель задач')"
          class="h-8 w-auto min-w-36 max-w-44 gap-2 px-2.5 py-0 text-xs"
        >
          <SelectValue :placeholder="t('Выберите сотрудника')" />
        </SelectTrigger>
        <SelectContent align="end">
          <SelectItem v-for="person in people" :key="person.id" :value="String(person.id)">
            {{ person.name || person.login }}
          </SelectItem>
        </SelectContent>
      </Select>
      <div v-if="error" class="absolute right-0 top-10 z-50 w-64 rounded-md border border-destructive/30 bg-background p-3 text-xs shadow-md" role="alert">
        <p>{{ error }}</p><Button type="button" variant="link" size="xs" class="mt-2 h-auto px-0 py-0 text-xs underline" @click="loadPeople">{{ t('Повторить') }}</Button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { toast } from '@/components/ui/sonner';
import { computed, onMounted, ref } from 'vue';
import { api, type TeamMember, type TeamRow } from '../api';
import { cn } from '@/lib/utils';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Pencil, Trash2, UserPlus, X } from '@/components/icons';
import { t as tr } from '@/i18n';

/** Учётка в списке кандидатов в команду; type отделяет человека от группы. */
interface UserLite { id: number; name: string; type: string; kind?: string; status?: string }

const teams = ref<TeamRow[]>([]);
const users = ref<UserLite[]>([]);
const selectedId = ref<number | null>(null);
const members = ref<TeamMember[]>([]);
const newTeamName = ref('');
const addUserId = ref<string>('');
const error = ref('');
const loading = ref(false);

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

const selectedTeam = computed(() => teams.value.find((t) => t.id === selectedId.value) ?? null);
// активные сотрудники (без клиентов и отключённых), которых ещё нет в выбранной команде
const addableUsers = computed(() => {
  const inTeam = new Set(members.value.map((m) => m.id));
  return users.value.filter(
    (u) => u.type === 'user' && u.kind !== 'client' && (u.status == null || u.status === 'active') && !inTeam.has(u.id),
  );
});

// прокси значения селекта добавления участника для reka Select (строка; '' = ничего)
const addUserValue = computed(() => (addUserId.value === '' ? undefined : addUserId.value));
function setAddUser(v: unknown): void {
  addUserId.value = v == null ? '' : String(v);
}

async function loadTeams(): Promise<void> {
  loading.value = true; error.value = '';
  try {
    [teams.value, users.value] = await Promise.all([api.teams(), api.users()]);
    if (!selectedId.value && teams.value[0]) selectedId.value = teams.value[0].id;
    if (selectedId.value) await loadMembers();
  } catch (e) { error.value = message(e); }
  finally { loading.value = false; }
}

async function loadMembers(): Promise<void> {
  if (selectedId.value == null) { members.value = []; return; }
  // Без catch список упавшего запроса выглядел «В команде пока никого».
  try {
    members.value = await api.teamMembers(selectedId.value);
  } catch (e) {
    members.value = [];
    error.value = tr('Участников команды загрузить не удалось: {v0}', { v0: message(e) });
  }
}

async function selectTeam(id: number): Promise<void> {
  selectedId.value = id;
  await loadMembers();
}

async function createTeam(): Promise<void> {
  const name = newTeamName.value.trim();
  if (!name) return;
  try {
    const t = await api.createTeam(name);
    newTeamName.value = '';
    await loadTeams();
    await selectTeam(t.id);
  } catch (e) { toast.error(message(e)); }
}

async function renameTeam(): Promise<void> {
  if (!selectedTeam.value) return;
  const raw = await openPromptDialog({
    title: tr('Переименовать команду'),
    message: tr('Новое название команды:'),
    defaultValue: selectedTeam.value.name,
    required: true,
    confirmLabel: tr('Сохранить'),
  });
  const name = raw?.trim();
  if (!name || name === selectedTeam.value.name) return;
  try { await api.renameTeam(selectedTeam.value.id, name); await loadTeams(); }
  catch (e) { toast.error(message(e)); }
}

async function deleteTeam(): Promise<void> {
  if (!selectedTeam.value || selectedTeam.value.isDefault) return;
  if (!(await confirmAction(tr('Удалить команду «{v0}»?', { v0: selectedTeam.value.name }), {'effect': tr('Команда будет удалена.'), 'scope': tr('Её записи перейдут в команду по умолчанию и станут доступны её участникам.'), 'undo': tr('Команду и назначения придётся настроить заново.')}))) return;
  try {
    await api.deleteTeam(selectedTeam.value.id);
    selectedId.value = null;
    await loadTeams();
  } catch (e) { toast.error(message(e)); }
}

async function addMember(): Promise<void> {
  if (selectedId.value == null || !addUserId.value) return;
  try {
    await api.addTeamMember(selectedId.value, Number(addUserId.value));
    addUserId.value = '';
    await Promise.all([loadMembers(), loadTeams()]);
  } catch (e) { toast.error(message(e)); }
}

async function removeMember(member: TeamMember): Promise<void> {
  if (selectedId.value == null) return;
  const teamName = selectedTeam.value?.name ? ` «${selectedTeam.value.name}»` : '';
  const ok = await confirmAction(
    tr('Убрать «{v0}» из команды{v1}?', { v0: member.name, v1: teamName }),
    {
      effect: tr('Сотрудник потеряет доступ к записям, ограниченным этой командой.'),
      scope: tr('Участие «{v0}» в выбранной команде.', { v0: member.name }),
      undo: tr('Участника можно снова добавить в команду в любой момент.'),
    },
    { destructive: true, confirmLabel: tr('Убрать') },
  );
  if (!ok) return;
  try {
    await api.removeTeamMember(selectedId.value, member.id);
    await Promise.all([loadMembers(), loadTeams()]);
  } catch (e) { toast.error(message(e)); }
}

function teamRowClass(isActive: boolean): string {
  return cn(
    'flex items-center gap-2 rounded-lg px-3 py-2 cursor-pointer transition-colors',
    isActive ? 'bg-primary/10 ring-1 ring-primary/30' : 'hover:bg-muted',
  );
}

onMounted(loadTeams);
</script>

<template>
  <Banner v-if="error" tone="danger">{{ error }}</Banner>

  <div v-else class="grid items-start gap-4 md:grid-cols-[300px_1fr]">
    <!-- список команд -->
    <Card>
      <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle class="text-base">{{ tr('Команды (отделы)') }}</CardTitle>
        <Badge variant="secondary">{{ teams.length }}</Badge>
      </CardHeader>
      <CardContent class="flex flex-col gap-3">
        <ul class="flex flex-col gap-1">
          <li
            v-for="t in teams" :key="t.id"
            :class="teamRowClass(t.id === selectedId)"
            role="button"
            tabindex="0"
            @keydown.enter.self.prevent="selectTeam(t.id)"
            @keydown.space.self.prevent="selectTeam(t.id)"
            :aria-pressed="t.id === selectedId"
            @click="selectTeam(t.id)"
          >
            <span class="flex-1 truncate text-sm" :class="t.id === selectedId ? 'font-medium text-foreground' : 'text-foreground'">{{ t.name }}</span>
            <Badge v-if="t.isDefault" variant="secondary" class="font-normal">{{ tr('по умолчанию') }}</Badge>
            <span class="min-w-5 text-right text-xs text-muted-foreground">{{ t.memberCount }}</span>
          </li>
        </ul>

        <div class="flex gap-2 border-t pt-3">
          <Input v-model="newTeamName" :aria-label="tr('Название новой команды')" :placeholder="tr('Новая команда')" class="h-9" @keyup.enter="createTeam" />
          <Button size="default" class="shrink-0" :disabled="!newTeamName.trim()" @click="createTeam">
            <Plus class="size-4" /> {{ tr('Создать') }}
          </Button>
        </div>
      </CardContent>
    </Card>

    <!-- участники выбранной команды -->
    <Card>
      <template v-if="selectedTeam">
        <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
          <div class="flex min-w-0 items-center gap-2">
            <CardTitle class="truncate text-base">{{ selectedTeam.name }}</CardTitle>
            <Badge v-if="selectedTeam.isDefault" variant="secondary" class="font-normal">{{ tr('по умолчанию') }}</Badge>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <Button variant="outline" size="sm" @click="renameTeam">
              <Pencil class="size-4" /> {{ tr('Переименовать') }} </Button>
            <Button v-if="!selectedTeam.isDefault" variant="destructive" size="sm" @click="deleteTeam">
              <Trash2 class="size-4" /> {{ tr('Удалить') }} </Button>
          </div>
        </CardHeader>
        <CardContent class="flex flex-col gap-4">
          <div class="flex gap-2">
            <Select :model-value="addUserValue" @update:model-value="setAddUser">
              <SelectTrigger class="h-9 flex-1">
                <SelectValue :placeholder="tr('— добавить участника —')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="u in addableUsers" :key="u.id" :value="String(u.id)">{{ u.name }}</SelectItem>
              </SelectContent>
            </Select>
            <Button size="default" class="shrink-0" :disabled="!addUserId" @click="addMember">
              <UserPlus class="size-4" /> {{ tr('Добавить') }}
            </Button>
          </div>

          <ul class="flex flex-col divide-y">
            <li v-for="m in members" :key="m.id" class="flex items-center gap-2 py-2.5">
              <span class="flex-1 text-sm text-foreground">{{ m.name }}</span>
              <Button variant="ghost" size="sm" class="text-muted-foreground hover:text-destructive" @click="removeMember(m)">
                <X class="size-4" /> {{ tr('Убрать') }}
              </Button>
            </li>
            <li v-if="!members.length" class="py-8 text-center text-sm text-muted-foreground">{{ tr('В команде пока никого') }}</li>
          </ul>
        </CardContent>
      </template>
      <CardContent v-else class="py-16 text-center text-sm text-muted-foreground"> {{ tr('Выберите команду слева') }} </CardContent>
    </Card>
  </div>
</template>

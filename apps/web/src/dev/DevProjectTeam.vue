<script setup lang="ts">
// Команда проекта и роли (GitLab #397).
//
// У человека два разных свойства, и путать их нельзя. «Отношение» (ответственный,
// участник, наблюдатель) было всегда, от него зависит доступ. «Роли»
// (разработчик, тимлид…) говорят, чем человек занят именно в этом проекте: ролей
// может быть несколько, на доступ и права они не влияют.
import { computed, ref, watch } from 'vue';
import { PROJECT_ROLES, projectRoleLabel, sortProjectRoles, type ProjectRole, type ProjectVisibilityInfo } from '@avateam/shared';
import { api, type Person } from '../api';
import type { ProjectMember } from '../api/boards';
import { confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Check, ChevronDown, Loader2, X } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { canBeAssigned } from '../lib/people';
import AssigneePicker from './AssigneePicker.vue';
import DevSelect from './DevSelect.vue';
import PersonAvatar from './PersonAvatar.vue';
import { mainMembership, membersWithoutAccess, MEMBERSHIP_OPTIONS, type Membership } from './project-settings';
import { t } from '@/i18n';

const props = defineProps<{ projectId: number; users: Person[]; visibility: ProjectVisibilityInfo | null }>();
const emit = defineEmits<{ (e: 'changed'): void }>();

const members = ref<ProjectMember[] | null>(null);
const canManage = ref(false);
const error = ref('');
const busy = ref(false);
let request = 0;

async function load(): Promise<void> {
  const current = ++request;
  error.value = '';
  try {
    const result = await api.boards.projectMembers(props.projectId);
    if (current !== request) return;
    members.value = result.members;
    canManage.value = result.canManage;
  } catch (e) {
    if (current === request) error.value = e instanceof Error && e.message ? e.message : t('Не удалось загрузить команду');
  }
}
watch(() => props.projectId, () => { members.value = null; void load(); }, { immediate: true });

async function run(action: () => Promise<unknown>, failure: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await action();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error && e.message ? e.message : failure);
  } finally {
    // Состав меняется двумя запросами: после обрыва показываем то, что осталось на сервере.
    await load();
    busy.value = false;
  }
}

const blind = computed(() => membersWithoutAccess(members.value ?? [], props.visibility));
const candidates = computed(() => props.users.filter((u) =>
  canBeAssigned(u) && u.kind !== 'client' && !(members.value ?? []).some((m) => m.userId === u.id)));
const addAs = ref<Membership>('participant');
function add(userId: number): void {
  void run(() => api.addAssignee(props.projectId, userId, addAs.value), t('Не удалось добавить в команду'));
}

async function toggleRole(member: ProjectMember, role: ProjectRole): Promise<void> {
  if (busy.value) return;
  const next = member.roles.includes(role) ? member.roles.filter((r) => r !== role) : sortProjectRoles([...member.roles, role]);
  busy.value = true;
  try {
    members.value = (await api.boards.saveMemberRoles(props.projectId, member.userId, next)).members;
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error && e.message ? e.message : t('Не удалось сохранить роли'));
  } finally {
    busy.value = false;
  }
}

/** Сначала добавляем новое отношение, потом снимаем прежнее: человек ни на миг не выпадает из проекта. */
async function setMembership(member: ProjectMember, next: Membership): Promise<void> {
  if (next === mainMembership(member.membership)) return;
  await run(async () => {
    await api.addAssignee(props.projectId, member.userId, next);
    // Отметку наблюдателя сервер снимает сам, когда человек становится участником.
    for (const old of member.membership) {
      if (old !== next && old !== 'auditor') await api.removeAssignee(props.projectId, member.userId, old);
    }
  }, t('Не удалось изменить отношение к проекту'));
}
/** Участника наблюдателем не делают: он молча потерял бы право менять проект. */
const membershipOptionsFor = (member: ProjectMember) =>
  MEMBERSHIP_OPTIONS.map((o) => ({
    value: o.value,
    label: t(o.label),
    disabled: o.value === 'auditor' && !member.membership.includes('auditor'),
  }));

async function remove(member: ProjectMember): Promise<void> {
  const ok = await confirmAction(t('Убрать из команды: {v0}?', { v0: member.name }), {
    effect: t('Человек перестанет быть участником проекта. Если доступ давало только участие, проект пропадёт из его списков.'),
    scope: t('Только состав команды. Задачи и назначения на них не меняются.'),
    undo: t('Добавьте человека снова — его роли в проекте вернутся.'),
  });
  if (ok) await run(() => api.removeAssignee(props.projectId, member.userId), t('Не удалось убрать из команды'));
}
</script>

<template>
  <div class="space-y-3 text-xs" data-test="project-team">
    <div v-if="error" role="alert" class="flex flex-wrap items-center gap-2 text-destructive">
      {{ error }} <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
    </div>
    <p v-else-if="!members" role="status" class="flex items-center gap-2 text-muted-foreground"><Loader2 class="size-4 animate-spin" /> {{ t('Загружаем команду…') }}</p>
    <template v-if="members">
      <div v-if="canManage" class="flex flex-wrap items-center gap-2">
        <AssigneePicker :people="candidates" :selected="[]" :placeholder="t('+ Добавить в команду')" :aria-label="t('Добавить в команду')" data-test="team-add" @toggle="add" />
        <div class="flex items-center gap-1.5 text-muted-foreground">
          <span>{{ t('как') }}</span>
          <DevSelect
            v-model="addAs" :options="MEMBERSHIP_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))" :aria-label="t('Отношение при добавлении в команду')"
            data-test="team-add-as"
            class="h-7 w-auto min-w-32 border-control bg-background px-2 text-xs text-foreground shadow-none"
          />
        </div>
      </div>
      <p v-if="!members.length" class="rounded-md border border-dashed border-border p-4 text-center text-muted-foreground" data-test="team-empty"> {{ t('В команде пока никого.') }}{{ canManage ? t(' Добавьте людей и укажите, чем каждый занят.') : '' }}
      </p>
      <ul v-else class="divide-y divide-border border-y border-border">
        <li v-for="m in members" :key="m.userId" class="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5" data-test="team-member">
          <PersonAvatar :name="m.name" :kind="m.isAgent ? 'agent' : 'person'" class="size-7 text-[10px]" aria-hidden="true" />
          <div class="min-w-0 flex-1 basis-40">
            <p class="truncate text-sm font-medium">{{ m.name }}<span v-if="m.isAgent" class="font-normal text-muted-foreground"> {{ t('· агент') }}</span></p>
            <p v-if="m.blocked" class="text-muted-foreground">{{ t('учётная запись заблокирована') }}</p>
            <p v-else-if="blind.has(m.userId)" class="text-status-warning-fg" data-test="team-blind">{{ t('не видит проект: откройте доступ в «Основном»') }}</p>
          </div>
          <div class="flex min-w-0 flex-wrap items-center gap-1" data-test="team-roles">
            <span v-for="role in m.roles" :key="role" class="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">{{ projectRoleLabel(role) }}</span>
            <span v-if="!m.roles.length" class="text-muted-foreground">{{ t('роль не указана') }}</span>
          </div>
          <DropdownMenu v-if="canManage">
            <DropdownMenuTrigger as-child>
              <Button type="button" size="sm" variant="outline" class="h-7 px-2 text-xs [&_svg:not(.v5b-glass-icon)]:size-3" :disabled="busy" :aria-label="t('Роли: {v0}', { v0: m.name })" data-test="team-roles-edit">{{ t('Роли') }} <ChevronDown class="size-3" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-56">
              <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">{{ t('Можно несколько. Доступ не меняется') }}</DropdownMenuLabel>
              <DropdownMenuItem
                v-for="role in PROJECT_ROLES" :key="role.key" class="gap-2" role="menuitemcheckbox" :aria-checked="m.roles.includes(role.key)"
                @select.prevent="toggleRole(m, role.key)"
              ><Check class="size-3.5" :class="m.roles.includes(role.key) ? 'opacity-100' : 'opacity-0'" /> {{ role.label }}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DevSelect
            v-if="canManage"
            :model-value="mainMembership(m.membership)"
            :options="membershipOptionsFor(m)"
            :disabled="busy"
            :aria-label="t('Отношение к проекту: {v0}', { v0: m.name })"
            data-test="team-membership"
            class="h-7 w-auto min-w-32 border-control bg-background px-2 text-xs shadow-none"
            @update:model-value="(next) => setMembership(m, next)"
          />
          <span v-else class="text-muted-foreground">{{ t(MEMBERSHIP_OPTIONS.find((o) => o.value === mainMembership(m.membership))?.label ?? '') }}</span>
          <Button
            v-if="canManage"
            type="button"
            variant="ghost"
            size="icon-xs"
            :disabled="busy"
            :aria-label="t('Убрать из команды: {v0}', { v0: m.name })"
            :title="t('Убрать из команды')"
            data-test="team-remove"
            class="rounded text-muted-foreground hover:bg-muted hover:text-destructive disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="remove(m)"
          ><X class="size-3.5" /></Button>
        </li>
      </ul>
      <p class="text-muted-foreground"> {{ t('Доступ к проекту дают его видимость и отношение: ответственный и участник работают с проектом, наблюдатель только смотрит. Роль говорит, чем человек занят, и прав не добавляет.') }} </p>
      <p v-if="!canManage" class="text-muted-foreground" data-test="team-readonly">{{ t('Менять команду и роли может тот, кто вправе править проект.') }}</p>
    </template>
  </div>
</template>

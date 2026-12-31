<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api, type ObjectTypeLite } from '../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { permissionRolesApi, type NamedPermissionRole, type NamedPermissionRule, type PermissionAuditItem, type PermissionRoleUser } from './permission-roles-api';
import { t, intlLocale } from '@/i18n';

const BASE_ROLE = '__base__';
const roles = ref<NamedPermissionRole[]>([]);
const users = ref<PermissionRoleUser[]>([]);
const types = ref<ObjectTypeLite[]>([]);
const audit = ref<PermissionAuditItem[]>([]);
const selectedId = ref<number | null>(null);
const draft = ref<NamedPermissionRole | null>(null);
const newName = ref('');
const newKind = ref<'custom' | 'agent'>('custom');
const busy = ref(false);
const error = ref('');
const actions = [{ key: 'canView', name: t('Просмотр') }, { key: 'canCreate', name: t('Создание') }, { key: 'canEdit', name: t('Правка') }, { key: 'canDelete', name: t('Удаление') }] as const;

function normalizeRule(objectTypeId: number, rule?: Partial<NamedPermissionRule>): NamedPermissionRule {
  return {
    objectTypeId,
    canView: rule?.canView ?? false,
    canCreate: rule?.canCreate ?? false,
    canEdit: rule?.canEdit ?? false,
    canDelete: rule?.canDelete ?? false,
    rowScope: rule?.rowScope ?? 'own',
  };
}
function choose(): void {
  const selected = roles.value.find((role) => role.id === selectedId.value);
  draft.value = selected ? { ...selected, rules: types.value.map((type): NamedPermissionRule => normalizeRule(
    type.id,
    selected.rules.find((rule) => rule.objectTypeId === type.id),
  )) } : null;
}
watch(selectedId, choose);
const dirty = computed(() => {
  const selected = roles.value.find((role) => role.id === selectedId.value);
  if (!selected || !draft.value) return false;
  return JSON.stringify({ ...selected, rules: draft.value.rules.map((rule) => normalizeRule(
    rule.objectTypeId,
    selected.rules.find((item) => item.objectTypeId === rule.objectTypeId),
  )) }) !== JSON.stringify(draft.value);
});
async function load(): Promise<void> {
  busy.value = true; error.value = '';
  try {
    const [loadedRoles, loadedUsers, loadedTypes, loadedAudit] = await Promise.all([permissionRolesApi.list(), permissionRolesApi.users(), api.objectTypes(), permissionRolesApi.audit()]);
    roles.value = loadedRoles; users.value = loadedUsers; types.value = loadedTypes; audit.value = loadedAudit;
    selectedId.value ??= loadedRoles[0]?.id ?? null;
    choose();
  } catch (cause) { error.value = cause instanceof Error ? cause.message : t('Не удалось загрузить роли'); }
  finally { busy.value = false; }
}
async function create(): Promise<void> {
  if (!newName.value.trim() || busy.value) return;
  busy.value = true;
  try { const role = await permissionRolesApi.create(newName.value.trim(), newKind.value); roles.value = [...roles.value, role]; selectedId.value = role.id; newName.value = ''; toast.success(t('Роль создана. Укажите разрешённые действия.')); }
  catch (cause) { toast.error(cause instanceof Error ? cause.message : t('Не удалось создать роль')); }
  finally { busy.value = false; }
}
async function save(): Promise<void> {
  if (!draft.value || busy.value) return;
  busy.value = true;
  try { await permissionRolesApi.save(draft.value); await load(); toast.success(t('Матрица роли сохранена')); }
  catch (cause) { toast.error(cause instanceof Error ? cause.message : t('Не удалось сохранить роль')); }
  finally { busy.value = false; }
}
async function assign(user: PermissionRoleUser, value: unknown): Promise<void> {
  const roleId = value == null || value === BASE_ROLE || value === '' ? null : Number(value);
  if (roleId === (user.permissionRoleId ?? null)) return;
  if (!(await confirmAction(t('Изменить роль пользователя «') + user.name + '»?', {
    effect: roleId === null ? t('Дополнительное ограничение снимается; действуют базовые права пользователя.') : t('Доступ ограничится выбранной матрицей в пределах базовых прав пользователя.'),
    scope: t('Только эта учётная запись. Открытые запросы завершатся с прежними правами, следующие используют новые.'),
    undo: t('Выберите прежнюю роль в этом списке.'),
  }))) return;
  busy.value = true;
  try { await permissionRolesApi.assign(user.id, roleId); await load(); toast.success(t('Роль назначена')); }
  catch (cause) { toast.error(cause instanceof Error ? cause.message : t('Не удалось назначить роль')); }
  finally { busy.value = false; }
}
onMounted(load);
</script>

<template>
  <section class="mt-6 space-y-4 rounded-card border bg-card p-4">
    <h3 class="font-semibold">{{ t('Настраиваемые роли и аудит') }}</h3>
    <p class="text-sm text-muted-foreground">{{ t('Матрица ограничивает базовые права. Неуказанный тип объекта закрыт. Роль «ИИ-агент» назначается учёткам агентов.') }}</p>
    <Banner v-if="error" tone="danger">
      {{ error }}
      <template #actions>
        <Button type="button" variant="outline" size="xs" @click="load">{{ t('Повторить') }}</Button>
      </template>
    </Banner>
    <template v-else>
      <div class="flex flex-wrap gap-2">
        <input v-model="newName" :aria-label="t('Название новой роли')" :placeholder="t('Название новой роли')" maxlength="100" class="h-9 min-w-40 flex-1 rounded border bg-background px-2 text-sm" :disabled="busy" />
        <Select
          :model-value="newKind"
          :disabled="busy"
          @update:model-value="(v) => { if (v === 'custom' || v === 'agent') newKind = v; }"
        >
          <SelectTrigger class="h-9 w-auto min-w-36" :aria-label="t('Вид новой роли')">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="custom">{{ t('Сотрудники') }}</SelectItem>
            <SelectItem value="agent">{{ t('ИИ-агенты') }}</SelectItem>
          </SelectContent>
        </Select>
        <Button type="button" variant="outline" size="sm" :disabled="busy || !newName.trim()" @click="create">{{ t('Создать роль') }}</Button>
      </div>
      <Select
        :model-value="selectedId != null ? String(selectedId) : undefined"
        :disabled="busy"
        @update:model-value="(v) => { if (v != null) selectedId = Number(v); }"
      >
        <SelectTrigger class="h-9 w-full" :aria-label="t('Настраиваемая роль')">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="role in roles" :key="role.id" :value="String(role.id)">{{ role.name }}{{ role.active ? '' : t(' (выключена)') }}</SelectItem>
        </SelectContent>
      </Select>
      <template v-if="draft">
        <div class="flex flex-wrap items-center gap-3">
          <input v-model="draft.name" :aria-label="t('Название роли')" maxlength="100" class="h-9 flex-1 rounded border bg-background px-2 text-sm" :disabled="busy" />
          <label class="flex items-center gap-2 text-sm"><input v-model="draft.active" type="checkbox" :disabled="busy" />{{ t('Активна') }}</label>
        </div>
        <div class="overflow-x-auto"><table class="w-full text-sm">
          <thead><tr><th class="p-2 text-left">{{ t('Тип объекта') }}</th><th v-for="action in actions" :key="action.key" class="p-2">{{ action.name }}</th><th class="p-2 text-left">{{ t('Записи') }}</th></tr></thead>
          <tbody><tr v-for="rule in draft.rules" :key="rule.objectTypeId" class="border-t">
            <td class="p-2">{{ types.find((type) => type.id === rule.objectTypeId)?.name }}</td>
            <td v-for="action in actions" :key="action.key" class="p-2 text-center"><input v-model="rule[action.key]" type="checkbox" :aria-label="types.find((type) => type.id === rule.objectTypeId)?.name + ' — ' + action.name" :disabled="busy || (action.key !== 'canView' && !rule.canView)" /></td>
            <td class="p-2">
              <Select
                :model-value="rule.rowScope"
                :disabled="busy"
                @update:model-value="(v) => { if (v === 'own' || v === 'team' || v === 'all') rule.rowScope = v; }"
              >
                <SelectTrigger class="h-8 w-auto min-w-36" :aria-label="t('Видимость записей типа ') + rule.objectTypeId">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="own">{{ t('Свои') }}</SelectItem>
                  <SelectItem value="team">{{ t('Команды') }}</SelectItem>
                  <SelectItem value="all">{{ t('Все доступные') }}</SelectItem>
                </SelectContent>
              </Select>
            </td>
          </tr></tbody>
        </table></div>
        <Button type="button" variant="default" size="default" :disabled="busy || !dirty || !draft.name.trim()" @click="save">{{ t('Сохранить роль') }}</Button>
      </template>
      <details class="border-t pt-3"><summary class="cursor-pointer font-medium">{{ t('Назначение ролей пользователям') }}</summary>
        <div class="mt-3 space-y-2"><div v-for="user in users" :key="user.id" class="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{{ user.name }} <span class="text-muted-foreground">{{ user.kind === 'agent' ? t('· агент') : '' }} · {{ user.role }}</span></span>
          <Select
            :model-value="user.permissionRoleId != null ? String(user.permissionRoleId) : BASE_ROLE"
            :disabled="busy || user.role === 'owner'"
            @update:model-value="(v) => assign(user, v)"
          >
            <SelectTrigger class="h-8 w-auto min-w-44 max-w-full" :aria-label="t('Роль пользователя ') + user.name">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="BASE_ROLE">{{ t('Базовые права') }}</SelectItem>
              <SelectItem
                v-for="role in roles.filter((role) => (role.active || role.id === user.permissionRoleId) && (role.kind !== 'agent' || user.kind === 'agent'))"
                :key="role.id"
                :value="String(role.id)"
              >{{ role.name }}</SelectItem>
            </SelectContent>
          </Select>
        </div></div>
      </details>
      <details class="border-t pt-3"><summary class="cursor-pointer font-medium">{{ t('Журнал изменений настроек и прав') }}</summary>
        <p v-if="!audit.length" class="mt-2 text-sm text-muted-foreground">{{ t('Изменений пока нет.') }}</p>
        <ol v-else class="mt-3 space-y-3 text-sm"><li v-for="item in audit" :key="item.id" class="rounded border p-2">
          <p>{{ new Date(item.createdAt).toLocaleString(intlLocale()) }} · {{ item.actorName ?? t('Система') }} · {{ item.event }} · {{ item.target }}</p>
          <details><summary class="cursor-pointer text-xs text-muted-foreground">{{ t('Что изменилось') }}</summary><pre class="max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs">{{ JSON.stringify({ было: item.before, стало: item.after }, null, 2) }}</pre></details>
        </li></ol>
      </details>
    </template>
  </section>
</template>

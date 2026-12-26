<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import {
  api,
  type ObjectPermission,
  type FieldPermission,
  type FieldRow,
  type RowScope,
} from '../api';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { Shield, Lock, Save, Eye, ListFilter } from '@/components/icons';
import { nextFieldCell } from './field-permission-cell';
import { t } from '@/i18n';
const PermissionRolesPanel = defineAsyncComponent(() => import('./PermissionRolesPanel.vue'));

// --- props ---
const props = defineProps<{ objectTypeKey: string }>();

// --- роли и действия (порядок строк/колонок таблицы) ---
type Role = ObjectPermission['role'];
type Action = 'canView' | 'canCreate' | 'canEdit' | 'canDelete';

const ROLE_LABELS: Record<Role, string> = {
  admin: t('Администратор'),
  member: t('Участник'),
};
const ADMIN_LOCK_NOTE = t('Администратор всегда видит все записи и поля; настройка действует для роли «Сотрудник»');
const ROLE_ORDER: Role[] = ['admin', 'member'];
const ACTIONS: { key: Action; label: string }[] = [
  { key: 'canView', label: t('Просмотр') },
  { key: 'canCreate', label: t('Создание') },
  { key: 'canEdit', label: t('Редактирование') },
  { key: 'canDelete', label: t('Удаление') },
];

// Видимость записей (row-level).
const ROW_SCOPE_LABELS: Record<RowScope, string> = {
  all: t('Все записи'),
  own: t('Только свои'),
  team: t('Своей команды'),
};
const ROW_SCOPE_ORDER: RowScope[] = ['all', 'own', 'team'];

// --- состояние ---
const perms = ref<ObjectPermission[]>([]);
const fields = ref<FieldRow[]>([]);
const fieldPerms = ref<FieldPermission[]>([]);
const loading = ref(false);
const saving = ref(false);
const error = ref('');

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

function emptyPermission(role: Role): ObjectPermission {
  return { role, canView: false, canCreate: false, canEdit: false, canDelete: false, rowScope: 'all' };
}

// Гарантируем наличие строки для каждой роли в стабильном порядке.
function normalize(rows: ObjectPermission[]): ObjectPermission[] {
  return ROLE_ORDER.map((role) => {
    const found = rows.find((r) => r.role === role);
    return found ? { ...found } : emptyPermission(role);
  });
}

// Field-права: дефолт «разрешено» (как на сервере при отсутствии строки).
function fieldRule(fieldKey: string, role: Role): FieldPermission {
  const found = fieldPerms.value.find((p) => p.fieldKey === fieldKey && p.role === role);
  return found ?? { fieldKey, role, canView: true, canEdit: true };
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const [rows, ot, fperms] = await Promise.all([
      api.objectPermissions(props.objectTypeKey),
      api.objectType(props.objectTypeKey),
      api.fieldPermissions(props.objectTypeKey),
    ]);
    perms.value = normalize(rows);
    fields.value = ot.fields ?? [];
    fieldPerms.value = fperms;
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
watch(() => props.objectTypeKey, load, { immediate: true });

const rows = computed<ObjectPermission[]>(() => perms.value);

// Чекбокс может прислать 'indeterminate'; приводим к boolean и обновляем иммутабельно.
function setCell(role: Role, action: Action, value: boolean | 'indeterminate'): void {
  const next = value === true;
  perms.value = perms.value.map((p) => (p.role === role ? { ...p, [action]: next } : p));
}

function setRowScope(role: Role, value: string): void {
  if (role === 'admin') return;
  const scope = (ROW_SCOPE_ORDER as string[]).includes(value) ? (value as RowScope) : 'all';
  perms.value = perms.value.map((p) => (p.role === role ? { ...p, rowScope: scope } : p));
}

// Иммутабельно меняем field-право; при отсутствии строки создаём из дефолта.
// Просмотр и Ред. связаны: без просмотра правки нет (nextFieldCell, жучок №237).
function setFieldCell(
  fieldKey: string, role: Role, action: 'canView' | 'canEdit', value: boolean | 'indeterminate'
): void {
  if (role === 'admin') return;
  const next = value === true;
  const idx = fieldPerms.value.findIndex((p) => p.fieldKey === fieldKey && p.role === role);
  if (idx === -1) {
    const base = fieldRule(fieldKey, role);
    fieldPerms.value = [...fieldPerms.value, nextFieldCell(base, action, next)];
  } else {
    fieldPerms.value = fieldPerms.value.map((p, i) =>
      i === idx ? nextFieldCell(p, action, next) : p
    );
  }
}

// Для сохранения отправляем явную строку для каждой пары (поле × управляемая роль).
function buildFieldPayload(): FieldPermission[] {
  const out: FieldPermission[] = [];
  for (const f of fields.value) {
    for (const role of ROLE_ORDER) {
      out.push(role === 'admin' ? { fieldKey: f.key, role: 'admin', canView: true, canEdit: true } : fieldRule(f.key, role));
    }
  }
  return out;
}

async function save(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    // Объектные права + row_scope сохраняем единым роутом row-scopes,
    // затем field-права. Перечитываем объектные права для согласованности.
    const rowPayload = perms.value.map((p) => (p.role === 'admin' ? { ...p, rowScope: 'all' as RowScope } : p));
    const updated = await api.setRowScopes(props.objectTypeKey, rowPayload);
    perms.value = normalize(updated);
    fieldPerms.value = await api.setFieldPermissions(props.objectTypeKey, buildFieldPayload());
    toast.success(t('Права доступа сохранены'));
  } catch (e) {
    toast.error(message(e));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="mb-4 flex items-center gap-3">
    <h3 class="flex items-center gap-2 text-lg font-semibold text-foreground">
      <Shield class="size-5 text-primary" /> {{ t('Права доступа ·') }} {{ objectTypeKey }}
    </h3>
    <div class="flex-1"></div>
    <Button size="sm" :disabled="loading || saving" @click="save">
      <Save class="size-4" />
      {{ saving ? t('Сохранение…') : t('Сохранить') }}
    </Button>
  </div>

  <p class="mb-4 text-xs text-muted-foreground"> {{ t('Владелец (owner) имеет полный доступ всегда. Здесь настраиваются права для ролей Администратор и Участник.') }} </p>

  <div
    v-if="error"
    class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
  >
    {{ error }}
  </div>

  <template v-else>
    <!-- Объектные права: матрица роль × действие -->
    <div class="rounded-card border bg-card shadow-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead class="w-48">{{ t('Роль') }}</TableHead>
            <TableHead v-for="a in ACTIONS" :key="a.key" class="text-center">{{ a.label }}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <!-- Owner — наглядная read-only строка с полным доступом -->
          <TableRow class="bg-muted/30">
            <TableCell>
              <span class="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Lock class="size-4 text-muted-foreground" /> {{ t('Владелец') }} <span class="text-xs font-normal text-muted-foreground">{{ t('полный доступ') }}</span>
              </span>
            </TableCell>
            <TableCell v-for="a in ACTIONS" :key="a.key" class="text-center">
              <Checkbox :model-value="true" disabled />
            </TableCell>
          </TableRow>

          <TableRow v-for="p in rows" :key="p.role">
            <TableCell>
              <span class="text-sm font-medium text-foreground">{{ ROLE_LABELS[p.role] }}</span>
            </TableCell>
            <TableCell v-for="a in ACTIONS" :key="a.key" class="text-center">
              <div class="flex justify-center">
                <Checkbox
                  :model-value="p[a.key]"
                  :aria-label="`${ROLE_LABELS[p.role]}: ${a.label}`"
                  @update:model-value="setCell(p.role, a.key, $event)"
                />
              </div>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>

    <!-- Row-level: видимость записей per роль -->
    <h4 class="mb-3 mt-6 flex items-center gap-2 text-sm font-semibold text-foreground">
      <ListFilter class="size-4 text-primary" /> {{ t('Видимость записей') }} </h4>
    <p class="mb-3 text-xs text-muted-foreground"> {{ t('Какие записи типа видит роль: все, только свои (автор/исполнитель) или записи своих команд.') }} {{ ADMIN_LOCK_NOTE }}{{ t('. Для роли Участник по умолчанию «Все записи» сохраняет текущее поведение (команда + авторство/исполнительство).') }} </p>
    <div class="rounded-card border bg-card shadow-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead class="w-48">{{ t('Роль') }}</TableHead>
            <TableHead>{{ t('Видимость записей') }}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow class="bg-muted/30">
            <TableCell>
              <span class="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Lock class="size-4 text-muted-foreground" /> {{ t('Владелец') }} </span>
            </TableCell>
            <TableCell>
              <span class="text-sm text-muted-foreground">{{ t('Все записи (полный доступ)') }}</span>
            </TableCell>
          </TableRow>
          <TableRow
            v-for="p in rows"
            :key="`scope-${p.role}`"
            :class="p.role === 'admin' ? 'bg-muted/30' : undefined"
          >
            <TableCell>
              <span class="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Lock v-if="p.role === 'admin'" class="size-4 text-muted-foreground" />
                {{ ROLE_LABELS[p.role] }}
              </span>
            </TableCell>
            <TableCell>
              <div v-if="p.role === 'admin'" class="flex flex-wrap items-center gap-2">
                <Select model-value="all" disabled>
                  <SelectTrigger
                    class="h-9 w-56"
                    :aria-label="t('Администратор: видимость записей (всегда все записи)')"
                    :title="ADMIN_LOCK_NOTE"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{{ ROW_SCOPE_LABELS.all }}</SelectItem>
                  </SelectContent>
                </Select>
                <span class="text-xs text-muted-foreground">{{ ADMIN_LOCK_NOTE }}</span>
              </div>
              <Select
                v-else
                :model-value="p.rowScope"
                @update:model-value="setRowScope(p.role, String($event))"
              >
                <SelectTrigger class="h-9 w-56" :aria-label="t('{v0}: видимость записей', { v0: ROLE_LABELS[p.role] })">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="s in ROW_SCOPE_ORDER" :key="s" :value="s">
                    {{ ROW_SCOPE_LABELS[s] }}
                  </SelectItem>
                </SelectContent>
              </Select>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>

    <!-- Field-level: матрица поле × роль (просмотр/редактирование) -->
    <h4 class="mb-3 mt-6 flex items-center gap-2 text-sm font-semibold text-foreground">
      <Eye class="size-4 text-primary" /> {{ t('Права на поля') }} </h4>
    <p class="mb-3 text-xs text-muted-foreground"> {{ t('Видимость и редактируемость отдельных полей. Если флаг снят, поле скрывается из ответа (Просмотр) либо его запись отклоняется (Редактирование).') }} {{ ADMIN_LOCK_NOTE }}{{ t('. По умолчанию всё разрешено.') }} </p>
    <div v-if="fields.length" class="rounded-card border bg-card shadow-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead class="w-64">{{ t('Поле') }}</TableHead>
            <TableHead
              v-for="role in ROLE_ORDER"
              :key="`fh-${role}`"
              class="text-center"
              :class="role === 'admin' ? 'bg-muted/30' : undefined"
              :title="role === 'admin' ? ADMIN_LOCK_NOTE : undefined"
            >
              <span class="inline-flex items-center justify-center gap-1.5">
                <Lock v-if="role === 'admin'" class="size-3.5 text-muted-foreground" />
                {{ ROLE_LABELS[role] }}
              </span>
              <span v-if="role === 'admin'" class="block text-xs font-normal text-muted-foreground"> {{ t('всегда все поля') }} </span>
            </TableHead>
          </TableRow>
          <TableRow>
            <TableHead></TableHead>
            <TableHead
              v-for="role in ROLE_ORDER"
              :key="`fh2-${role}`"
              class="text-center text-xs font-normal text-muted-foreground"
              :class="role === 'admin' ? 'bg-muted/30' : undefined"
            >
              <span class="inline-flex gap-6">
                <span>{{ t('Просмотр') }}</span>
                <span>{{ t('Ред.') }}</span>
              </span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="f in fields" :key="f.key">
            <TableCell>
              <span class="text-sm font-medium text-foreground">{{ f.name }}</span>
              <span class="ml-1 text-xs text-muted-foreground">({{ f.key }})</span>
            </TableCell>
            <TableCell
              v-for="role in ROLE_ORDER"
              :key="`fc-${f.key}-${role}`"
              class="text-center"
              :class="role === 'admin' ? 'bg-muted/30' : undefined"
            >
              <div v-if="role === 'admin'" class="flex justify-center gap-6">
                <Checkbox
                  :model-value="true"
                  disabled
                  :title="ADMIN_LOCK_NOTE"
                  :aria-label="t('{v0} · {v1}: просмотр (всегда разрешено)', { v0: f.name, v1: ROLE_LABELS[role] })"
                />
                <Checkbox
                  :model-value="true"
                  disabled
                  :title="ADMIN_LOCK_NOTE"
                  :aria-label="t('{v0} · {v1}: редактирование (всегда разрешено)', { v0: f.name, v1: ROLE_LABELS[role] })"
                />
              </div>
              <div v-else class="flex justify-center gap-6">
                <Checkbox
                  :model-value="fieldRule(f.key, role).canView"
                  :aria-label="t('{v0} · {v1}: просмотр', { v0: f.name, v1: ROLE_LABELS[role] })"
                  @update:model-value="setFieldCell(f.key, role, 'canView', $event)"
                />
                <Checkbox
                  :model-value="fieldRule(f.key, role).canEdit"
                  :title="fieldRule(f.key, role).canView ? undefined : t('Без просмотра поле не редактируется')"
                  :aria-label="t('{v0} · {v1}: редактирование', { v0: f.name, v1: ROLE_LABELS[role] })"
                  @update:model-value="setFieldCell(f.key, role, 'canEdit', $event)"
                />
              </div>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
    <p v-else class="text-sm text-muted-foreground">{{ t('У типа нет полей для настройки.') }}</p>
    <PermissionRolesPanel />
  </template>
</template>

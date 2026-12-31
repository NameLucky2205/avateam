<script setup lang="ts">
import { suggestMailbox } from './mailbox-suggest';
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
// Раздел «Администрирование платформы»: управление пользователями и обзор
// почтовых ящиков. Самодостаточный компонент (дефолтный экспорт, без props) —
// App-оркестратор просто рендерит <AdminView /> в main по special='admin'.
// Все запросы идут через authed req из '@/http'. Чистый TS, иммутабельность.
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue';
import { req } from '../http';
import { currentUser } from '@/auth';
import { hasCapability } from '@/edition';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Badge, type BadgeVariants } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Toolbar } from '@/components/ui/toolbar';
import {
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty,
} from '@/components/ui/table';
import { toast } from '@/components/ui/sonner';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  ShieldCheck, Users, Mail, Plus, Pencil, KeyRound, Trash2, Search, Loader2, MailPlus,
  UserPlus, UserX, UserCheck, Check, X, Bug, Bot,
} from '@/components/icons';
import type { Role } from '@/auth';
import type { AdminUser, AdminMailbox, SignupRequest, UserKind } from './admin-types';
import UserForm from './UserForm.vue';
import UserAvatar from '../profile/UserAvatar.vue';
import BugConsole from './BugConsole.vue';
import { activityDate, presenceText, PRESENCE_HINT, type UserPresence } from './activity-types';
import { t as tr, intlLocale } from '@/i18n';
const UserActivityDialog = defineAsyncComponent(() => import('./UserActivityDialog.vue'));
const emit = defineEmits<{ openRecord: [id: number] }>();
const activityUser = ref<AdminUser | null>(null);
const presence = ref<Record<number, UserPresence>>({});
const presenceError = ref('');
let presenceTimer: ReturnType<typeof setInterval> | undefined;
let presenceBusy = false;
async function loadPresence() {
  if (!hasCapability('security.activity_audit')) return;
  if (presenceBusy || document.visibilityState !== 'visible') return;
  presenceBusy = true;
  try {
    const rows = await req<UserPresence[]>('/api/admin/users/presence');
    presence.value = Object.fromEntries(rows.map(row => [row.userId, row]));
    presenceError.value = '';
  } catch { presence.value = {}; presenceError.value = tr('Не удалось обновить присутствие. Повторим автоматически.'); }
  finally { presenceBusy = false; }
}
function resumePresence() { void loadPresence(); }
function openActivityRecord(id: number) { activityUser.value = null; emit('openRecord', id); }


type AdminTab = 'users' | 'requests' | 'bugs' | 'mailboxes';
const MIN_PASSWORD = 10;

const ROLE_LABEL: Readonly<Record<Role, string>> = {
  owner: tr('Владелец'),
  admin: tr('Администратор'),
  member: tr('Участник'),
};
const ROLE_VARIANT: Readonly<Record<Role, BadgeVariants['variant']>> = {
  owner: 'default',
  admin: 'secondary',
  member: 'outline',
};

/**
 * С какой вкладки открыть. Уведомление о багрепорте прежде вело в никуда:
 * записи у него нет, и клик не делал ничего. Теперь оно открывает раздел сразу
 * на нужной вкладке.
 */
const props = defineProps<{ initialTab?: AdminTab }>();
const tab = ref<AdminTab>(props.initialTab ?? 'users');
const users = ref<AdminUser[]>([]);
const mailboxes = ref<AdminMailbox[]>([]);
const search = ref('');
const loading = ref(false);
const error = ref('');
// Открытая форма: undefined → закрыта, null → создание, number → редактирование.
const formUserId = ref<number | null | undefined>(undefined);
// id строки, по которой выполняется действие (блокировка кнопок).
const pendingId = ref<number | null>(null);

const tabs: readonly { key: AdminTab; label: string; icon: typeof Users }[] = [
  { key: 'users', label: tr('Пользователи'), icon: Users },
  { key: 'requests', label: tr('Заявки'), icon: UserPlus },
  { key: 'bugs', label: tr('Баги'), icon: Bug },
  { key: 'mailboxes', label: tr('Почтовые ящики'), icon: Mail },
];

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

/** Отбор по типу учётки: люди и программы вперемешку плохо читаются. */
const kindFilter = ref<'all' | 'staff' | 'client' | 'agent'>('all');

const KIND_TABS = [
  { value: 'all', label: tr('Все') },
  { value: 'staff', label: tr('Сотрудники') },
  { value: 'agent', label: tr('Агенты') },
  { value: 'client', label: tr('Клиенты') },
] as const;

/** Сколько учёток каждого типа — счётчик рядом с вкладкой. */
function countOfKind(kind: 'all' | 'staff' | 'client' | 'agent'): number {
  return kind === 'all' ? users.value.length : users.value.filter((u) => u.kind === kind).length;
}

const kindOptions = computed<SegmentedOption<'all' | 'staff' | 'client' | 'agent'>[]>(() =>
  KIND_TABS.map((t) => ({
    value: t.value,
    label: t.label,
    badge: countOfKind(t.value),
  })),
);

const filteredUsers = computed<AdminUser[]>(() => {
  const q = search.value.trim().toLowerCase();
  const byKind = kindFilter.value === 'all'
    ? users.value
    : users.value.filter((u) => u.kind === kindFilter.value);
  if (!q) return byKind;
  return byKind.filter((u) => {
    const haystack = [u.login, u.name, u.surname, u.email ?? '', u.mailbox ?? '', u.description ?? '']
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
});

const ownerCount = computed<number>(() => users.value.filter((u) => u.role === 'owner').length);

function roleVariant(role: Role): BadgeVariants['variant'] {
  return ROLE_VARIANT[role];
}

function fullName(u: AdminUser): string {
  return [u.name, u.surname].map((s) => s.trim()).filter(Boolean).join(' ') || '—';
}

async function loadUsers(silent = false): Promise<void> {
  if (!silent) {
    loading.value = true;
    error.value = '';
  }
  try {
    users.value = await req<AdminUser[]>('/api/admin/users');
  } catch (e) {
    if (!silent) error.value = message(e);
  } finally {
    if (!silent) loading.value = false;
  }
}

async function loadMailboxes(): Promise<void> {
  try {
    mailboxes.value = await req<AdminMailbox[]>('/api/admin/mailboxes');
  } catch (e) {
    toast.error(message(e));
  }
}

/*
 * Ящики перечитываются при каждом заходе на вкладку.
 *
 * Раньше список грузился только пустым и потом жил своей жизнью: удалённый
 * пользователь исчезал из «Пользователей», а его ящик оставался в списке до
 * перезагрузки страницы. Одного запроса на переключение вкладки дешевле, чем
 * показывать то, чего уже нет.
 */
async function switchTab(next: AdminTab): Promise<void> {
  tab.value = next;
  if (next === 'mailboxes') await loadMailboxes();
  if (next === 'requests') await loadRequests();
}

// ── Заявки на регистрацию ────────────────────────────────────────────────────
// Открытая регистрация закрыта: доступ появляется только после одобрения здесь.
// Роль и тип учётки назначаются прямо в строке заявки перед одобрением.
const requests = ref<SignupRequest[]>([]);
const requestsLoading = ref(false);
// Черновики решений по строкам: роль/тип для «Одобрить».
const requestRole = ref<Record<number, Role>>({});
const requestKind = ref<Record<number, UserKind>>({});

const pendingRequests = computed<SignupRequest[]>(
  () => requests.value.filter((r) => r.status === 'pending'),
);

async function loadRequests(): Promise<void> {
  requestsLoading.value = true;
  try {
    requests.value = await req<SignupRequest[]>('/api/admin/signup-requests?status=pending');
  } catch (e) {
    toast.error(message(e));
  } finally {
    requestsLoading.value = false;
  }
}

function onRequestKindChange(id: number, kind: UserKind): void {
  requestKind.value[id] = kind;
  if (kind === 'client' && requestRole.value[id] === 'admin') {
    requestRole.value[id] = 'member';
  }
}

async function approveRequest(r: SignupRequest): Promise<void> {
  pendingId.value = r.id;
  try {
    const kind = requestKind.value[r.id] ?? 'client';
    const role = kind === 'client' ? 'member' : (requestRole.value[r.id] ?? 'member');
    await req<AdminUser>(`/api/admin/signup-requests/${r.id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ role, kind }),
    });
    toast.success(tr('Доступ для «{v0}» выдан', { v0: r.login }));
    await Promise.all([loadRequests(), loadUsers()]);
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

async function rejectRequest(r: SignupRequest): Promise<void> {
  const reason = await openPromptDialog({
    title: tr('Отклонить заявку «{v0}»?', { v0: r.login }),
    message: tr('Укажите причину отклонения (необязательно):'),
    placeholder: tr('Причина…'),
    confirmLabel: tr('Отклонить'),
  });
  if (reason == null) return;
  pendingId.value = r.id;
  try {
    await req<SignupRequest>(`/api/admin/signup-requests/${r.id}/reject`, {
      method: 'POST',
      body: JSON.stringify(reason.trim() ? { reason: reason.trim() } : {}),
    });
    toast.success(tr('Заявка «{v0}» отклонена', { v0: r.login }));
    await loadRequests();
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

/** «12.08.2026 17:40» — админу важно видеть, сколько заявка ждёт. */
function requestDate(iso: string): string {
  return new Date(iso).toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function openCreate(): void {
  formUserId.value = null;
}
function openEdit(id: number): void {
  formUserId.value = id;
}
function closeForm(): void {
  formUserId.value = undefined;
}

async function onFormSaved(): Promise<void> {
  closeForm();
  await Promise.all([loadUsers(), loadMailboxes()]);
}

async function onFormChanged(): Promise<void> {
  await Promise.all([loadUsers(true), loadMailboxes()]);
}

function isSelf(id: number): boolean {
  return currentUser.value?.id === id;
}

function mayManage(u: AdminUser): boolean {
  return currentUser.value?.role === 'owner' || (currentUser.value?.role === 'admin' && u.role !== 'owner');
}

/*
 * Сброс пароля — в окне приложения, а не в окне браузера.
 *
 * window.prompt показывает пароль открытым текстом (за спиной видно, в записи
 * экрана остаётся), не умеет ни скрывать ввод, ни проверять его по ходу, а
 * браузеры глушат его при нескольких подряд. Здесь поле со звёздочками,
 * кнопка «показать» для себя и генератор — чтобы не придумывать пароль руками.
 */
const passwordFor = ref<AdminUser | null>(null);
const newPassword = ref('');
const showPassword = ref(false);

function askPassword(u: AdminUser): void {
  passwordFor.value = u;
  newPassword.value = '';
  showPassword.value = false;
}

/** Пароль из букв, цифр и знаков — читаемой длины, без похожих символов. */
function generatePassword(): void {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!?%*-_';
  const bytes = new Uint32Array(16);
  crypto.getRandomValues(bytes);
  newPassword.value = [...bytes].map((n) => alphabet[n % alphabet.length]).join('');
  showPassword.value = true;
}

async function submitPassword(): Promise<void> {
  const u = passwordFor.value;
  const pwd = newPassword.value;
  if (!u) return;
  if (pwd.length < MIN_PASSWORD) {
    toast.error(tr('Пароль должен содержать минимум {v0} символов', { v0: MIN_PASSWORD }));
    return;
  }
  pendingId.value = u.id;
  try {
    await req<AdminUser>(`/api/admin/users/${u.id}/password`, {
      method: 'POST',
      body: JSON.stringify({ password: pwd }),
    });
    toast.success(tr('Пароль для «{v0}» обновлён', { v0: u.login }));
    passwordFor.value = null;
    newPassword.value = '';
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

async function createMailbox(u: AdminUser): Promise<void> {
  // Логин-почта давала «a@b.c@avateam.ru» (жучок №234): тогда предлагаем user<id>@.
  const suggested = suggestMailbox(u.login, 'avateam.ru') || `user${u.id}@avateam.ru`;
  const address = await openPromptDialog({
    title: tr('Почтовый ящик для «{v0}»', { v0: u.login }),
    message: tr('Введите адрес почтового ящика:'),
    defaultValue: suggested,
    confirmLabel: tr('Создать'),
  });
  if (address == null) return;
  const trimmed = address.trim();
  pendingId.value = u.id;
  try {
    await req<unknown>(`/api/admin/users/${u.id}/mailbox`, {
      method: 'POST',
      body: JSON.stringify(trimmed ? { address: trimmed } : {}),
    });
    toast.success(tr('Почтовый ящик для «{v0}» заведён', { v0: u.login }));
    await Promise.all([loadUsers(), loadMailboxes()]);
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

function statusLabel(status: string): string {
  if (status === 'active') return tr('Разрешён');
  if (status === 'disabled') return tr('Деактивирован');
  if (status === 'blocked') return tr('Заблокирован');
  return status;
}

async function toggleUserStatus(u: AdminUser): Promise<void> {
  const isActive = u.status === 'active';
  if (isActive) {
    const confirmed = await confirmAction(
      tr('Отключить доступ для «{v0}»?', { v0: u.login }),
      {
        effect: tr('Пользователь больше не сможет войти в систему, а активные сессии перестанут работать.'),
        scope: tr('Только выбранная учётная запись. Все созданные записи, комментарии и история сохранятся.'),
        undo: tr('Доступ можно вернуть в любой момент кнопкой «Разблокировать» в списке или карточке пользователя.'),
      },
      { confirmLabel: tr('Деактивировать'), destructive: true },
    );
    if (!confirmed) return;
  }
  const nextStatus = isActive ? 'disabled' : 'active';
  pendingId.value = u.id;
  try {
    await req<AdminUser>(`/api/admin/users/${u.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    toast.success(isActive ? tr('Пользователь «{v0}» деактивирован', { v0: u.login }) : tr('Доступ для «{v0}» восстановлен', { v0: u.login }));
    await loadUsers();
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

async function removeUser(u: AdminUser): Promise<void> {
  if (!(await confirmAction(tr('Удалить пользователя «{v0}»?', { v0: u.login }), {'effect': tr('Учётная запись будет удалена.'), 'scope': tr('Выбранный пользователь; при наличии записей, действий или назначений удаление запрещено.'), 'undo': tr('Восстановления нет. Для временного запрета входа деактивируйте пользователя.')}))) return;
  pendingId.value = u.id;
  try {
    await req<{ ok: boolean }>(`/api/admin/users/${u.id}`, { method: 'DELETE' });
    toast.success(tr('Пользователь «{v0}» удалён', { v0: u.login }));
    await Promise.all([loadUsers(), loadMailboxes()]);
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

// Заявки грузим сразу: счётчик на вкладке должен быть виден без клика по ней.
onMounted(() => {
  void loadUsers(); void loadRequests(); void loadPresence();
  presenceTimer = setInterval(() => { void loadPresence(); }, 30_000);
  document.addEventListener('visibilitychange', resumePresence);
});
onUnmounted(() => { clearInterval(presenceTimer); document.removeEventListener('visibilitychange', resumePresence); });
</script>

<template>
  <div class="flex flex-col gap-5">
    <!-- Заголовок -->
    <header class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <ShieldCheck class="size-5" />
        </span>
        <div>
          <h1 class="text-xl font-semibold text-foreground">{{ tr('Администрирование платформы') }}</h1>
          <p class="text-sm text-muted-foreground">{{ tr('Пользователи, доступы и почтовые ящики') }}</p>
        </div>
      </div>
    </header>

    <!-- Вкладки -->
    <nav :aria-label="tr('Разделы администрирования')" class="flex flex-wrap items-center gap-1.5">
      <Button
        v-for="t in tabs"
        :key="t.key"
        type="button"
        variant="ghost"
        size="sm"
        :selected="tab === t.key"
        :aria-current="tab === t.key ? 'page' : undefined"
        class="rounded-full px-4 text-sm"
        :class="tab === t.key ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
        @click="switchTab(t.key)"
      >
        <component :is="t.icon" class="size-4" />
        {{ t.label }}
        <span
          v-if="t.key === 'requests' && pendingRequests.length > 0"
          class="grid h-5 min-w-5 place-items-center rounded-full bg-primary/15 px-1.5 text-xs font-semibold tabular-nums text-primary"
        >{{ pendingRequests.length }}</span>
      </Button>
    </nav>

    <!-- Ошибка загрузки -->
    <Banner v-if="error" tone="danger">
      {{ error }}
    </Banner>

    <!-- ── Вкладка «Пользователи» ── -->
    <template v-else-if="tab === 'users'">
      <Toolbar variant="plain" :aria-label="tr('Фильтры пользователей')" class="justify-between gap-3">
        <SegmentedControl
          v-model="kindFilter"
          :options="kindOptions"
          mode="radio"
          size="default"
          :aria-label="tr('Тип учётной записи')"
        />
        <div class="relative w-full max-w-xs">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input v-model="search" :placeholder="tr('Поиск по логину, имени, email…')" class="pl-8" />
        </div>
        <Button type="button" variant="default" size="sm" @click="openCreate">
          <Plus class="size-4" /> {{ tr('Создать пользователя') }} </Button>
      </Toolbar>

      <Card>
        <CardContent class="p-0">
          <div v-if="loading" class="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 class="size-4 animate-spin" /> {{ tr('Загрузка…') }} </div>
          <Table v-else>
            <TableHeader>
              <TableRow>
                <TableHead>{{ tr('Логин') }}</TableHead>
                <TableHead>{{ tr('Имя') }}</TableHead>
                <!-- Два разных адреса (репорт №14): e-mail — для входа и
                     уведомлений, ящик — внутренняя почта в системе. В одной
                     колонке их путали. -->
                <TableHead>E-mail</TableHead>
                <TableHead>{{ tr('Ящик') }}</TableHead>
                <TableHead>{{ tr('Роль') }}</TableHead>
                <TableHead>{{ tr('Тип') }}</TableHead>
                <TableHead>{{ tr('Доступ') }}</TableHead>
                <TableHead>{{ tr('Активность') }}</TableHead>
                <TableHead class="text-right">{{ tr('Действия') }}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableEmpty v-if="filteredUsers.length === 0" :colspan="9">
                {{ search.trim() ? tr('Ничего не найдено') : tr('Пользователей пока нет') }}
              </TableEmpty>
              <TableRow v-for="u in filteredUsers" :key="u.id">
                <TableCell class="font-medium text-foreground">{{ u.login }}</TableCell>
                <TableCell>
                  <div class="flex items-center gap-2">
                    <UserAvatar :user-id="u.id" :name="fullName(u)" :avatar-url="u.avatarUrl" :avatar-version="u.avatarVersion" class="size-8" />
                    <span>{{ fullName(u) }}</span>
                  </div>
                </TableCell>
                <TableCell class="text-muted-foreground">{{ u.email || '—' }}</TableCell>
                <TableCell class="text-muted-foreground">
                  <span v-if="u.mailbox" class="inline-flex items-center gap-1.5">
                    <Mail class="size-3.5 text-primary" /> {{ u.mailbox }}
                  </span>
                  <template v-else>—</template>
                </TableCell>
                <TableCell>
                  <Badge :variant="roleVariant(u.role)" class="font-normal">{{ ROLE_LABEL[u.role] }}</Badge>
                </TableCell>
                <TableCell>
                  <!-- Клиента подсвечиваем: перепутать его с сотрудником — значит
                       показать ему внутреннюю переписку. -->
                  <Badge
                    v-if="u.kind === 'client'"
                    class="gap-1 border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] font-normal text-[var(--tone-warning-fg)]"
                  >{{ tr('Клиент') }}</Badge>
                  <!-- Агента тоже подсвечиваем: спросить с программы нельзя,
                       спрашивают с её ответственного. -->
                  <Badge
                    v-else-if="u.kind === 'agent'"
                    class="gap-1 border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] font-normal text-[var(--tone-info-fg)]"
                    :title="u.agent?.ownerName ? tr('Отвечает: {v0}', { v0: u.agent.ownerName }) : tr('Ответственный не назначен')"
                  ><Bot class="size-3" /> {{ tr('Агент') }}</Badge>
                  <span v-else class="text-sm text-muted-foreground">{{ tr('Сотрудник') }}</span>
                </TableCell>
                <TableCell>
                  <Badge
                    v-if="u.status !== 'active'"
                    class="border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] font-normal text-[var(--tone-danger-fg)]"
                  >{{ statusLabel(u.status) }}</Badge>
                  <span v-else class="text-sm text-muted-foreground">{{ statusLabel(u.status) }}</span>
                </TableCell>
                <TableCell>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    class="block h-auto min-w-44 whitespace-normal rounded-md px-1.5 py-1 text-left text-xs font-normal hover:underline motion-safe:active:translate-y-0"
                    :aria-label="tr('Активность пользователя {v0}', { v0: u.login })"
                    @click="activityUser = u"
                  >
                    <span class="flex items-center gap-1.5 font-medium" :class="presence[u.id]?.online ? 'text-primary' : 'text-muted-foreground'" :title="tr(PRESENCE_HINT)">
                      <span class="size-2 rounded-full" :class="presence[u.id]?.online ? 'bg-primary' : 'bg-muted-foreground/40'" />
                      {{ presenceText(presence[u.id]) }}
                    </span>
                    <span class="mt-1 block text-muted-foreground">{{ tr('Активность:') }} {{ activityDate(presence[u.id]?.lastActiveAt) }}</span>
                    <span class="block text-muted-foreground">{{ tr('Вход:') }} {{ activityDate(presence[u.id]?.lastLoginAt) }}</span>
                    <span v-if="u.kind === 'agent' && presence[u.id]?.lastApiAt" class="block text-muted-foreground">API: {{ activityDate(presence[u.id]?.lastApiAt) }}</span>
                  </Button>
                </TableCell>
                <TableCell>
                  <div class="flex items-center justify-end gap-1">
                    <Button
                      type="button" variant="ghost" size="icon-sm" class="disabled:pointer-events-auto" :title="tr('Редактировать')" :aria-label="tr('Редактировать')"
                      :disabled="pendingId === u.id || !mayManage(u)" @click="openEdit(u.id)"
                    >
                      <Pencil class="size-4" />
                    </Button>
                    <Button
                      type="button" variant="ghost" size="icon-sm" class="disabled:pointer-events-auto" :title="tr('Сбросить пароль')" :aria-label="tr('Сбросить пароль')"
                      :disabled="pendingId === u.id || !mayManage(u)" @click="askPassword(u)"
                    >
                      <KeyRound class="size-4" />
                    </Button>
                    <Button
                      v-if="!u.mailbox"
                      type="button" variant="ghost" size="icon-sm" class="text-primary disabled:pointer-events-auto" :title="tr('Завести ящик')" :aria-label="tr('Завести ящик')"
                      :disabled="pendingId === u.id || !mayManage(u)" @click="createMailbox(u)"
                    >
                      <MailPlus class="size-4" />
                    </Button>
                    <Button
                      type="button" variant="ghost" size="icon-sm"
                      class="disabled:pointer-events-auto"
                      :class="u.status === 'active'
                        ? 'text-muted-foreground hover:text-[var(--tone-warning-fg)]'
                        : 'text-[var(--tone-success-fg)] hover:opacity-80'"
                      :title="u.status === 'active' ? tr('Деактивировать (запретить вход)') : tr('Разблокировать (разрешить вход)')"
                      :aria-label="u.status === 'active' ? tr('Деактивировать пользователя {v0}', { v0: u.login }) : tr('Разблокировать пользователя {v0}', { v0: u.login })"
                      :disabled="pendingId === u.id || !mayManage(u) || isSelf(u.id) || (u.role === 'owner' && ownerCount <= 1)"
                      @click="toggleUserStatus(u)"
                    >
                      <UserX v-if="u.status === 'active'" class="size-4" />
                      <UserCheck v-else class="size-4" />
                    </Button>
                    <Button
                      type="button" variant="ghost" size="icon-sm"
                      class="text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] disabled:pointer-events-auto"
                      :title="tr('Удалить')"
                      :aria-label="tr('Удалить')"
                      :disabled="pendingId === u.id || !mayManage(u) || isSelf(u.id) || (u.role === 'owner' && ownerCount <= 1)"
                      @click="removeUser(u)"
                    >
                      <Loader2 v-if="pendingId === u.id" class="size-4 animate-spin" />
                      <Trash2 v-else class="size-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </template>

    <!-- ── Вкладка «Заявки на регистрацию» ── -->
    <template v-else-if="tab === 'requests'">
      <Card>
        <CardContent class="p-0">
          <div v-if="requestsLoading" class="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 class="size-4 animate-spin" /> {{ tr('Загрузка…') }} </div>
          <Table v-else>
            <TableHeader>
              <TableRow>
                <TableHead>{{ tr('Подана') }}</TableHead>
                <TableHead>{{ tr('Логин') }}</TableHead>
                <TableHead>{{ tr('Имя') }}</TableHead>
                <TableHead>E-mail</TableHead>
                <TableHead>{{ tr('Комментарий') }}</TableHead>
                <TableHead>{{ tr('Роль') }}</TableHead>
                <TableHead>{{ tr('Тип') }}</TableHead>
                <TableHead class="text-right">{{ tr('Решение') }}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableEmpty v-if="pendingRequests.length === 0" :colspan="8"> {{ tr('Заявок на рассмотрении нет') }} </TableEmpty>
              <TableRow v-for="r in pendingRequests" :key="r.id">
                <TableCell class="whitespace-nowrap text-muted-foreground">{{ requestDate(r.createdAt) }}</TableCell>
                <TableCell class="font-medium text-foreground">{{ r.login }}</TableCell>
                <TableCell>{{ [r.name, r.surname].filter(Boolean).join(' ') }}</TableCell>
                <TableCell class="text-muted-foreground">{{ r.email || '—' }}</TableCell>
                <TableCell class="max-w-56">
                  <span class="block truncate text-muted-foreground" :title="r.comment ?? ''">{{ r.comment || '—' }}</span>
                </TableCell>
                <TableCell>
                  <Select
                    :model-value="requestRole[r.id] ?? 'member'"
                    @update:model-value="requestRole[r.id] = $event === 'admin' ? 'admin' : 'member'"
                  >
                    <SelectTrigger class="h-8 w-36 text-sm" :aria-label="tr('Роль при одобрении')">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="member">{{ tr('Участник') }}</SelectItem>
                      <SelectItem value="admin" :disabled="(requestKind[r.id] ?? 'client') === 'client'">{{ tr('Администратор') }}</SelectItem>
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell>
                  <Select
                    :model-value="requestKind[r.id] ?? 'client'"
                    @update:model-value="onRequestKindChange(r.id, $event === 'staff' ? 'staff' : 'client')"
                  >
                    <SelectTrigger class="h-8 w-32 text-sm" :aria-label="tr('Тип учётной записи')">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="client">{{ tr('Клиент') }}</SelectItem>
                      <SelectItem value="staff">{{ tr('Сотрудник') }}</SelectItem>
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell>
                  <div class="flex items-center justify-end gap-1.5">
                    <Button
                      type="button" variant="default" size="sm" class="gap-1.5"
                      :disabled="pendingId === r.id"
                      @click="approveRequest(r)"
                    >
                      <Loader2 v-if="pendingId === r.id" class="size-4 animate-spin" />
                      <Check v-else class="size-4" /> {{ tr('Одобрить') }} </Button>
                    <Button
                      type="button" variant="destructive-soft" size="sm"
                      class="gap-1.5"
                      :disabled="pendingId === r.id"
                      @click="rejectRequest(r)"
                    >
                      <X class="size-4" /> {{ tr('Отклонить') }} </Button>
                  </div>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </template>

    <!-- ── Вкладка «Баги» (консоль репортов жучка) ── -->
    <template v-else-if="tab === 'bugs'">
      <BugConsole />
    </template>

    <!-- ── Вкладка «Почтовые ящики» ── -->
    <template v-else>
      <Card>
        <CardContent class="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{{ tr('Пользователь') }}</TableHead>
                <TableHead>{{ tr('Адрес ящика') }}</TableHead>
                <TableHead>{{ tr('Отображаемое имя') }}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableEmpty v-if="mailboxes.length === 0" :colspan="3"> {{ tr('Почтовых ящиков пока нет') }} </TableEmpty>
              <TableRow v-for="m in mailboxes" :key="m.id">
                <TableCell class="font-medium text-foreground">{{ m.userName }}</TableCell>
                <TableCell>
                  <span class="inline-flex items-center gap-1.5 text-primary">
                    <Mail class="size-3.5" /> {{ m.email }}
                  </span>
                </TableCell>
                <TableCell class="text-muted-foreground">{{ m.displayName || '—' }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </template>

    <p v-if="presenceError" role="status" class="text-sm text-destructive">{{ presenceError }}</p>
    <UserActivityDialog v-if="activityUser" :key="activityUser.id" :user-id="activityUser.id" :login="activityUser.login" :presence="presence[activityUser.id]" @close="activityUser = null" @open-record="openActivityRecord" />

    <!-- Форма создания/редактирования -->
    <UserForm
      v-if="formUserId !== undefined"
      :user-id="formUserId"
      @saved="onFormSaved"
      @changed="onFormChanged"
      @close="closeForm"
    />

    <!-- Смена пароля: поле скрыто звёздочками, показать можно намеренно. -->
    <Dialog :open="passwordFor !== null" @update:open="(v) => { if (!v) passwordFor = null; }">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ tr('Новый пароль для «') }}{{ passwordFor?.login }}»</DialogTitle>
        </DialogHeader>
        <form class="space-y-3" @submit.prevent="submitPassword">
          <div class="flex gap-2">
            <Input
              v-model="newPassword"
              :type="showPassword ? 'text' : 'password'"
              autocomplete="new-password"
              :placeholder="tr('Минимум {v0} символов', { v0: MIN_PASSWORD })"
              class="flex-1"
            />
            <Button type="button" variant="outline" size="default" @click="showPassword = !showPassword">
              {{ showPassword ? tr('Скрыть') : tr('Показать') }}
            </Button>
          </div>
          <div class="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" size="sm" @click="generatePassword"> {{ tr('Придумать пароль') }} </Button>
            <span v-if="newPassword && newPassword.length < MIN_PASSWORD" class="text-xs text-destructive"> {{ tr('Коротко: нужно не меньше') }} {{ MIN_PASSWORD }} {{ tr('символов') }} </span>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="default" @click="passwordFor = null">{{ tr('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="newPassword.length < MIN_PASSWORD || pendingId === passwordFor?.id"> {{ tr('Сменить пароль') }} </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>

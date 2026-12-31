<script setup lang="ts">
// Диалог создания/редактирования пользователя платформы.
// Создание: POST /api/admin/users (логин/пароль/роль + опц. почтовый ящик одним
// действием). Редактирование: PATCH /api/admin/users/:id; новый пароль — тем же
// PATCH (поле password опционально). Чистый TS, точечные иммутабельные обновления.
import { loginUnfitForMailbox, suggestMailbox as suggestFromLogin } from './mailbox-suggest';
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { req } from '../http';
import { SECTIONS, i18n, normalizeSections, sectionLabel } from '@avateam/shared';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { UserPlus, Pencil, Mail, Loader2, Bot, UserX, UserCheck, Sparkles } from '@/components/icons';
import { permissionRolesApi, type NamedPermissionRole } from '@/constructors/permission-roles-api';
import KeyTtlPicker from '../constructors/KeyTtlPicker.vue';
import {
  DEFAULT_KEY_TTL, expiryClass, expiryLabel, formatKeyDate, ttlBody, type KeyTtlChoice,
} from '../constructors/key-expiry';
import { currentUser, type Role } from '@/auth';
import AvatarEditor from '../profile/AvatarEditor.vue';
import type { AvatarProfile } from '../profile/user-avatar-state';
import type {
  AdminUser, AdminTeam, AgentKey, CreateUserBody, UpdateUserBody, UserKind,
} from './admin-types';
import { t, intlLocale } from '@/i18n';

const MAIL_DOMAIN = 'avateam.ru';
const MIN_PASSWORD = 10;

const props = defineProps<{ userId: number | null }>();
const emit = defineEmits<{ (e: 'saved'): void; (e: 'changed'): void; (e: 'close'): void }>();

// Если POST /api/admin/users прошёл, а назначение роли прав доступа упало,
// запоминаем созданного пользователя, чтобы повторное сохранение не создавало
// дубль, а назначало роль уже созданному id (#682).
const createdUser = ref<AdminUser | null>(null);
const createdUserSnapshot = ref<string | null>(null);
const effectiveUserId = computed<number | null>(() => props.userId ?? createdUser.value?.id ?? null);
const isEdit = computed<boolean>(() => effectiveUserId.value != null);
const dialogTitle = computed<string>(() =>
  isEdit.value ? t('Редактировать пользователя') : t('Создать пользователя'),
);

// ── состояние формы (плоский reactive, обновляем поля точечно) ──
/**
 * Ограничение по разделам. Закрытый раздел отдаёт 403 на своих маршрутах, а не
 * просто прячется в меню, — поэтому здесь это настоящая настройка доступа.
 * Если флажок включён и ни один раздел не выбран — отправляем [] (ни одного
 * дополнительного раздела), а не null («без ограничений»).
 */
const limitSections = ref(false);
const chosenSections = ref<Set<string>>(new Set());
const sectionsTouched = ref(false);
// Персональный доступ к финансам через карточку сотрудника не выдаётся.
const editableSections = computed(() =>
  SECTIONS.filter((s) => s.key !== 'finance').map((s) => ({ ...s, label: sectionLabel(s.key) })),
);

const NO_PERMISSION_ROLE = '__none__';
const NO_AGENT_OWNER = '__none__';

interface RoleSectionPreset {
  key: 'dev-role' | 'support-l1' | 'support-l2' | 'sales-role';
  names: readonly string[];
  sections: readonly string[];
}

const ROLE_SECTION_PRESETS: readonly RoleSectionPreset[] = [
  {
    key: 'dev-role',
    names: [i18n('Разработчик'), 'Developer'],
    sections: ['overview', 'dev', 'calendar', 'assistant'],
  },
  {
    key: 'support-l1',
    names: [i18n('Техподдержка · 1-я линия'), i18n('Техподдержка (1-я линия)'), 'Support · Tier 1', 'Support (Tier 1)'],
    sections: ['overview', 'channels', 'mail'],
  },
  {
    key: 'support-l2',
    names: [i18n('Техподдержка · 2-я линия'), i18n('Техподдержка (2-я линия)'), 'Support · Tier 2', 'Support (Tier 2)'],
    sections: ['overview', 'channels', 'mail', 'dev'],
  },
  {
    key: 'sales-role',
    names: [i18n('Менеджер продаж'), 'Sales Manager'],
    sections: ['overview', 'documents', 'mail', 'calendar', 'reports'],
  },
];

function presetForRole(role: NamedPermissionRole | null | undefined): RoleSectionPreset | null {
  if (!role) return null;
  if (role.key) {
    const byKey = ROLE_SECTION_PRESETS.find((p) => p.key === role.key);
    if (byKey) return byKey;
  }
  const normalizedName = role.name.trim().toLowerCase();
  return ROLE_SECTION_PRESETS.find((p) =>
    p.names.some((n) => n.toLowerCase() === normalizedName || t(n).toLowerCase() === normalizedName),
  ) ?? null;
}

function setLimitSections(checked: boolean): void {
  sectionsTouched.value = true;
  limitSections.value = checked;
}

function toggleSection(key: string): void {
  sectionsTouched.value = true;
  const next = new Set(chosenSections.value);
  // Снимаем устаревшую отметку только при явной правке списка. При сохранении
  // других полей старый набор из одного ключа нельзя превращать в доступ ко всему.
  next.delete('finance');
  if (next.has(key)) next.delete(key);
  else next.add(key);
  chosenSections.value = next;
}

/** Набор для отправки: null — ограничений нет; [] — ни одного доп. раздела. */
function sectionsPayload(): string[] | null {
  if (!limitSections.value) return null;
  const chosen = [...chosenSections.value];
  return chosen.length > 0 ? normalizeSections(chosen) : [];
}

interface UserFormState {
  login: string;
  name: string;
  surname: string;
  email: string;
  phone: string;
  jobTitle: string;
  department: string;
  role: Role;
  kind: UserKind;
  password: string;
  createMailbox: boolean;
  mailboxAddress: string;
  teamId: string; // строка для reka Select; '' = команда не выбрана
  description: string;
  /** Настройки агента; у человека не показываются и не отправляются. */
  agentOwnerId: string; // строка для reka Select; '' = ответственный не назначен
  agentHost: string;
  agentModel: string;
}

function emptyForm(): UserFormState {
  return {
    login: '',
    name: '',
    surname: '',
    email: '',
    phone: '',
    jobTitle: '',
    department: '',
    role: 'member',
    kind: 'staff',
    password: '',
    createMailbox: true,
    mailboxAddress: '',
    teamId: '',
    description: '',
    agentOwnerId: '',
    agentHost: '',
    agentModel: '',
  };
}

const form = reactive<UserFormState>(emptyForm());

const teams = ref<AdminTeam[]>([]);
const people = ref<AdminUser[]>([]);
const agentKeys = ref<AgentKey[]>([]);
const permissionRoles = ref<NamedPermissionRole[]>([]);
const canManagePermissionRoles = ref(false);
const selectedPermissionRoleId = ref<number | null>(null);
const initialPermissionRoleId = ref<number | null>(null);
const busy = ref(false);
const statusBusy = ref(false);
const loading = ref(false);
const loadError = ref('');
const loadedUser = ref<AdminUser | null>(null);
const avatarBusy = ref(false);
const avatarPending = ref(false);
let loadGeneration = 0;
let rolesLoadGeneration = 0;
onBeforeUnmount(() => { loadGeneration++; rolesLoadGeneration++; });
const mayEditUser = computed(() => !isEdit.value || currentUser.value?.role === 'owner' ||
  (currentUser.value?.role === 'admin' && loadedUser.value?.role !== 'owner'));
const displayName = computed(() => [form.name, form.surname].map((s) => s.trim()).filter(Boolean).join(' ') || form.login);
function avatarChanged(profile: AvatarProfile) {
  if (loadedUser.value?.id === profile.userId) {
    loadedUser.value = { ...loadedUser.value, avatarUrl: profile.avatarUrl, avatarVersion: profile.avatarVersion };
    emit('changed');
  }
}
// Адрес ящика трогали вручную → перестаём автозаполнять из логина.
const mailboxTouched = ref(false);
// У существующего пользователя уже есть ящик → блок «создать ящик» не показываем.
const existingMailbox = ref<string | null>(null);

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

// ── автозаполнение адреса ящика из логина (логин-почта не годится, жучок №234) ──
function suggestMailbox(login: string): string {
  return suggestFromLogin(login, MAIL_DOMAIN);
}

watch(
  () => form.login,
  (login) => {
    if (!isEdit.value && !mailboxTouched.value) {
      form.mailboxAddress = suggestMailbox(login);
    }
  },
);

function onMailboxInput(value: string): void {
  mailboxTouched.value = true;
  form.mailboxAddress = value;
}

// ── загрузка данных при открытии ──
async function loadTeams(): Promise<void> {
  try {
    teams.value = await req<AdminTeam[]>('/api/teams');
  } catch {
    teams.value = [];
  }
}

/** Люди аккаунта — чтобы выбрать, кто отвечает за агента. */
async function loadPeople(): Promise<void> {
  try {
    people.value = await req<AdminUser[]>('/api/admin/users');
  } catch {
    people.value = [];
  }
}

/**
 * Роли прав доступа (и текущее назначение пользователя при редактировании).
 * Для ограниченного администратора API отвечает 403 — перехватываем тихо,
 * чтобы карточка пользователя продолжала работать без поля доп. роли.
 */
async function loadPermissionRoles(editUserId: number | null): Promise<void> {
  const generation = ++rolesLoadGeneration;
  try {
    const [roles, roleUsers] = await Promise.all([
      permissionRolesApi.list(),
      editUserId != null ? permissionRolesApi.users().catch(() => null) : Promise.resolve(null),
    ]);
    if (generation !== rolesLoadGeneration || props.userId !== editUserId) return;
    if (!Array.isArray(roles)) {
      canManagePermissionRoles.value = false;
      permissionRoles.value = [];
      return;
    }
    permissionRoles.value = roles;
    canManagePermissionRoles.value = true;
    if (editUserId != null && Array.isArray(roleUsers)) {
      const assigned = roleUsers.find((u) => u.id === editUserId)?.permissionRoleId ?? null;
      initialPermissionRoleId.value = assigned;
      selectedPermissionRoleId.value = assigned;
    }
  } catch {
    if (generation !== rolesLoadGeneration) return;
    canManagePermissionRoles.value = false;
    permissionRoles.value = [];
  }
}

/**
 * Ключи агента и когда ими пользовались. Это и есть его «последняя активность»:
 * отдельного журнала входов у программы нет, работа идёт по ключу.
 */
async function loadAgentKeys(id: number): Promise<void> {
  try {
    const keys = await req<AgentKey[]>(`/api/admin/users/${id}/keys`);
    if (props.userId === id) agentKeys.value = keys;
  } catch {
    if (props.userId === id) agentKeys.value = [];
  }
}

function fillFromUser(user: AdminUser): void {
  loadedUser.value = user;
  form.login = user.login;
  form.name = user.name;
  form.surname = user.surname;
  form.email = user.email ?? '';
  form.phone = user.phone ?? '';
  form.jobTitle = user.jobTitle ?? '';
  form.department = user.department ?? '';
  form.role = user.role;
  form.kind = user.kind === 'client' || user.kind === 'agent' ? user.kind : 'staff';
  form.description = user.description ?? '';
  form.agentOwnerId = user.agent?.ownerId != null ? String(user.agent.ownerId) : '';
  form.agentHost = user.agent?.host ?? '';
  form.agentModel = user.agent?.model ?? '';
  form.password = '';
  form.createMailbox = false;
  form.mailboxAddress = '';
  form.teamId = '';
  const allowed = user.sections;
  limitSections.value = Array.isArray(allowed);
  chosenSections.value = new Set(Array.isArray(allowed) ? allowed : editableSections.value.map((s) => s.key));
  const fromUserRole = (user as AdminUser & { permissionRoleId?: number | null }).permissionRoleId;
  if (fromUserRole !== undefined && initialPermissionRoleId.value === null && selectedPermissionRoleId.value === null) {
    initialPermissionRoleId.value = fromUserRole ?? null;
    selectedPermissionRoleId.value = fromUserRole ?? null;
  }
  existingMailbox.value = user.mailbox;
  // Адрес ящика правится прямо здесь (репорт №14): раньше форма меняла только
  // e-mail, а в списке был виден ящик — и казалось, что «почта не меняется».
  form.mailboxAddress = user.mailbox ?? '';
}

async function loadUser(id: number): Promise<void> {
  const generation = ++loadGeneration;
  loading.value = true;
  loadError.value = '';
  try {
    const users = await req<AdminUser[]>('/api/admin/users');
    if (generation !== loadGeneration || props.userId !== id) return;
    const found = users.find((u) => u.id === id);
    if (found) fillFromUser(found);
    else loadError.value = t('Пользователь не найден. Обновите список и откройте карточку снова.');
  } catch (e) {
    if (generation === loadGeneration && props.userId === id) loadError.value = message(e);
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
}

function resetForm(): void {
  loadGeneration++;
  rolesLoadGeneration++;
  createdUser.value = null;
  createdUserSnapshot.value = null;
  loadedUser.value = null;
  loading.value = false;
  loadError.value = '';
  avatarBusy.value = false;
  avatarPending.value = false;
  Object.assign(form, emptyForm());
  limitSections.value = false;
  chosenSections.value = new Set();
  sectionsTouched.value = false;
  selectedPermissionRoleId.value = null;
  initialPermissionRoleId.value = null;
  mailboxTouched.value = false;
  existingMailbox.value = null;
}

// Открытие/смена userId → перезагрузить контекст формы.
watch(
  () => props.userId,
  (id) => {
    resetForm();
    void loadTeams();
    void loadPeople();
    void loadPermissionRoles(id);
    agentKeys.value = [];
    if (id != null) {
      void loadUser(id);
      void loadAgentKeys(id);
    }
  },
  { immediate: true },
);

// ── валидация на границе ──
const passwordErrorEl = ref<HTMLElement | null>(null);
const passwordValid = computed<boolean>(() => {
  if (isEdit.value) return form.password.length === 0 || form.password.length >= MIN_PASSWORD;
  return form.password.length >= MIN_PASSWORD;
});
function revealPasswordError(): void {
  if (passwordValid.value) return;
  void nextTick(() => {
    passwordErrorEl.value?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  });
}
watch(
  () => [form.password, passwordValid.value] as const,
  ([pwd, valid]) => {
    if (!valid && pwd.length > 0) revealPasswordError();
  },
);
const loginValid = computed<boolean>(() => isEdit.value || form.login.trim().length > 0);
const nameValid = computed<boolean>(() => form.name.trim().length > 0);
const existingMailboxValid = computed<boolean>(() =>
  !isEdit.value || !existingMailbox.value || form.mailboxAddress.trim().length > 0,
);
const showMailboxBlock = computed<boolean>(() => !isAgent.value && (!isEdit.value || existingMailbox.value == null));

const canSubmit = computed<boolean>(() =>
  loginValid.value && nameValid.value && passwordValid.value && existingMailboxValid.value && !busy.value && !avatarBusy.value && !avatarPending.value && !loading.value && !loadError.value && mayEditUser.value,
);

// прокси команды для reka Select (строка; '' → undefined)
const teamValue = computed<string | undefined>(() => (form.teamId === '' ? undefined : form.teamId));
function setTeam(v: unknown): void {
  form.teamId = v == null ? '' : String(v);
}
function setRole(v: unknown): void {
  // Владельца из интерфейса не назначают и не снимают: это делается сменой
  // владельца аккаунта, а не выпадающим списком в карточке сотрудника.
  if (form.role === 'owner') return;
  form.role = v === 'admin' ? 'admin' : 'member';
}

/** Правим владельца: роль и разделы к нему неприменимы. */
const editingOwner = computed<boolean>(() => loadedUser.value?.role === 'owner');
const isSelfUser = computed<boolean>(() => loadedUser.value != null && loadedUser.value.id === currentUser.value?.id);
const isUserActive = computed<boolean>(() => loadedUser.value?.status === 'active');
const userStatusLabel = computed<string>(() => {
  const s = loadedUser.value?.status;
  if (s === 'active') return t('Вход разрешён');
  if (s === 'disabled') return t('Деактивирован');
  if (s === 'blocked') return t('Вход заблокирован');
  return s ?? '';
});

async function toggleUserStatus(): Promise<void> {
  const u = loadedUser.value;
  if (!u || !mayEditUser.value || editingOwner.value || isSelfUser.value || busy.value || statusBusy.value) return;
  const isActive = u.status === 'active';
  if (isActive) {
    const confirmed = await confirmAction(
      t('Отключить доступ для «{v0}»?', { v0: u.login }),
      {
        effect: t('Пользователь больше не сможет войти в систему, а активные сессии перестанут работать.'),
        scope: t('Только выбранная учётная запись. Все созданные записи, комментарии и история сохранятся.'),
        undo: t('Доступ можно вернуть в любой момент кнопкой «Разблокировать» в этой карточке или списке пользователей.'),
      },
      { confirmLabel: t('Деактивировать'), destructive: true },
    );
    if (!confirmed) return;
  }
  const nextStatus = isActive ? 'disabled' : 'active';
  statusBusy.value = true;
  try {
    const updated = await req<AdminUser>(`/api/admin/users/${u.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    const nextUser = updated ?? { ...u, status: nextStatus };
    loadedUser.value = nextUser;
    people.value = people.value.map((p) => (p.id === nextUser.id ? nextUser : p));
    toast.success(isActive ? t('Пользователь «{v0}» деактивирован', { v0: u.login }) : t('Доступ для «{v0}» восстановлен', { v0: u.login }));
    // Статус сохраняется отдельно — обновляем список за диалогом, не закрывая
    // карточку, чтобы не потерять несохранённые правки полей (#680).
    emit('changed');
  } catch (e) {
    toast.error(message(e));
  } finally {
    statusBusy.value = false;
  }
}

function setKind(v: unknown): void {
  if (editingOwner.value) return;
  form.kind = v === 'client' || v === 'agent' ? v : 'staff';
  // Клиенту доступна только роль участника — то же запрещают API и CHECK в базе.
  // Сбрасываем здесь, чтобы человек увидел это сразу, а не после отказа формы.
  if (form.kind === 'client') form.role = 'member';
  // Агенту почтовый ящик не нужен: писем он не читает.
  if (form.kind === 'agent') form.createMailbox = false;
  // Роль вида 'agent' назначается только учёткам-агентам — снимаем её при смене вида.
  if (form.kind !== 'agent') {
    const currentRole = permissionRoles.value.find((r) => r.id === selectedPermissionRoleId.value);
    if (currentRole?.kind === 'agent') selectedPermissionRoleId.value = null;
  }
}

const assignablePermissionRoles = computed<NamedPermissionRole[]>(() =>
  permissionRoles.value.filter(
    (r) =>
      (r.active || r.id === selectedPermissionRoleId.value) &&
      (r.kind !== 'agent' || form.kind === 'agent'),
  ),
);

const permissionRoleSelectValue = computed<string>(() =>
  selectedPermissionRoleId.value == null ? NO_PERMISSION_ROLE : String(selectedPermissionRoleId.value),
);

const selectedPermissionRole = computed<NamedPermissionRole | null>(() =>
  permissionRoles.value.find((r) => r.id === selectedPermissionRoleId.value) ?? null,
);

const selectedRolePreset = computed<RoleSectionPreset | null>(() =>
  presetForRole(selectedPermissionRole.value),
);

const presetSectionLabels = computed<string>(() =>
  selectedRolePreset.value
    ? selectedRolePreset.value.sections.map((k) => sectionLabel(k)).join(', ')
    : '',
);

const presetSectionsApplied = computed<boolean>(() => {
  const preset = selectedRolePreset.value;
  if (!preset || !limitSections.value) return false;
  if (chosenSections.value.size !== preset.sections.length) return false;
  return preset.sections.every((k) => chosenSections.value.has(k));
});

function setPermissionRole(v: unknown): void {
  if (editingOwner.value) return;
  const raw = v == null ? NO_PERMISSION_ROLE : String(v);
  const parsed = raw === '' || raw === NO_PERMISSION_ROLE ? null : Number(raw);
  selectedPermissionRoleId.value = parsed != null && Number.isFinite(parsed) ? parsed : null;
  // При создании нового пользователя автоматически предлагаем рекомендуемые разделы,
  // пока администратор не правил список разделов вручную.
  if (!isEdit.value && !sectionsTouched.value) {
    const preset = presetForRole(selectedPermissionRole.value);
    if (preset) {
      limitSections.value = true;
      chosenSections.value = new Set(preset.sections);
    } else {
      limitSections.value = false;
      chosenSections.value = new Set();
    }
  }
}

function applyRoleSectionPreset(): void {
  const preset = selectedRolePreset.value;
  if (!preset || editingOwner.value) return;
  limitSections.value = true;
  chosenSections.value = new Set(preset.sections);
}

const isAgent = computed<boolean>(() => form.kind === 'agent');

const ROLE_HINTS = computed<Record<Role, string>>(() => ({
  member: t('Базовый доступ (по умолчанию): работа с записями и проектами без настроек платформы.'),
  admin: t('Управление пользователями, правами доступа и настройками платформы.'),
  owner: t('Полный доступ ко всем разделам и управлению аккаунтом.'),
}));
const roleHint = computed<string>(() => ROLE_HINTS.value[form.role]);

const KIND_HINTS = computed<Record<UserKind, string>>(() => ({
  staff: t('Сотрудник компании: видит внутреннюю переписку команды.'),
  client: t('Внешний клиент: не видит внутренние комментарии. Только роль «Участник».'),
  agent: t('Программа, работающая по ключу доступа. Видит внутреннюю переписку, ящик ей не заводится.'),
}));
const kindHint = computed<string>(() => KIND_HINTS.value[form.kind]);

const agentOwnerSelectValue = computed<string>(() =>
  form.agentOwnerId === '' ? NO_AGENT_OWNER : form.agentOwnerId,
);

function setAgentOwner(v: unknown): void {
  const raw = v == null ? NO_AGENT_OWNER : String(v);
  form.agentOwnerId = raw === '' || raw === NO_AGENT_OWNER ? '' : raw;
}

/**
 * Когда ключом пользовались в последний раз. У программы нет «последнего
 * входа»: она работает по ключу, и это единственный честный признак жизни.
 */
function lastUsedLabel(key: AgentKey): string {
  if (!key.lastUsedAt) return t('ни разу не использован');
  const then = new Date(key.lastUsedAt);
  const days = Math.floor((Date.now() - then.getTime()) / 86_400_000);
  if (days === 0) return t('работал сегодня');
  if (days === 1) return t('работал вчера');
  return t('работал {v0}', { v0: then.toLocaleDateString(intlLocale()) });
}

// Продление ключа агента администратором (№60679): агент в интерфейс не
// ходит, предупреждение о конце срока приходит администраторам — продлевают здесь.
const extendingKeyId = ref<number | null>(null);
const extendKeyTtl = ref<KeyTtlChoice>(DEFAULT_KEY_TTL);
const extendKeyDate = ref('');
const extendingKey = ref(false);
const extendKeyBody = computed(() => ttlBody(extendKeyTtl.value, extendKeyDate.value));

function startExtendKey(key: AgentKey): void {
  extendingKeyId.value = key.id;
  extendKeyTtl.value = DEFAULT_KEY_TTL;
  extendKeyDate.value = '';
}

async function extendAgentKey(key: AgentKey): Promise<void> {
  const ttl = extendKeyBody.value;
  const userId = effectiveUserId.value;
  if (!ttl || extendingKey.value || userId == null) return;
  extendingKey.value = true;
  try {
    const updated = await req<AgentKey>(`/api/admin/users/${userId}/keys/${key.id}/extend`, {
      method: 'POST',
      body: JSON.stringify(ttl),
    });
    agentKeys.value = agentKeys.value.map((k) => (k.id === updated.id ? updated : k));
    extendingKeyId.value = null;
    toast.success(t('Ключ «{v0}» действует до {v1}', { v0: updated.name, v1: formatKeyDate(updated.expiresAt) }));
  } catch (e) {
    toast.error(message(e));
  } finally {
    extendingKey.value = false;
  }
}

/** Кандидаты в ответственные — активные сотрудники (не агенты и не клиенты). */
const ownerCandidates = computed(() =>
  people.value.filter((u) => u.kind !== 'agent' && u.kind !== 'client' && u.status === 'active'),
);

/** Настройки агента для запроса; у человека их не отправляем вовсе. */
function agentPayload(): { ownerId: number | null; host: string; model: string } | undefined {
  if (!isAgent.value) return undefined;
  const parsed = form.agentOwnerId === '' ? null : Number(form.agentOwnerId);
  return {
    ownerId: parsed != null && Number.isFinite(parsed) ? parsed : null,
    host: form.agentHost.trim(),
    model: form.agentModel.trim(),
  };
}

function emptyToUndef(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildUpdateBody(): UpdateUserBody {
  const body: UpdateUserBody = {
    name: form.name.trim(),
    surname: form.surname.trim(),
    email: emptyToUndef(form.email) ?? null,
    phone: form.phone.trim(),
    jobTitle: form.jobTitle.trim(),
    department: form.department.trim(),
    role: form.role,
    kind: form.kind,
    sections: sectionsPayload(),
    description: form.description.trim(),
    agent: agentPayload(),
  };
  if (form.password.length >= MIN_PASSWORD) body.password = form.password;
  return body;
}

async function submitCreate(): Promise<boolean> {
  const wantsMailbox = form.createMailbox;
  const body: CreateUserBody = {
    login: form.login.trim(),
    password: form.password,
    name: form.name.trim(),
    surname: emptyToUndef(form.surname),
    email: emptyToUndef(form.email),
    phone: form.phone.trim(),
    jobTitle: form.jobTitle.trim(),
    department: form.department.trim(),
    role: form.role,
    kind: form.kind,
    createMailbox: wantsMailbox,
    mailboxAddress: wantsMailbox ? emptyToUndef(form.mailboxAddress) : undefined,
    teamId: form.teamId === '' ? undefined : Number(form.teamId),
    sections: sectionsPayload(),
    description: form.description.trim(),
    agent: agentPayload(),
  };
  const created = await req<AdminUser>('/api/admin/users', { method: 'POST', body: JSON.stringify(body) });
  if (
    canManagePermissionRoles.value &&
    form.role !== 'owner' &&
    selectedPermissionRoleId.value != null &&
    created?.id != null
  ) {
    try {
      await permissionRolesApi.assign(created.id, selectedPermissionRoleId.value);
    } catch (e) {
      createdUser.value = created;
      loadedUser.value = created;
      existingMailbox.value = created.mailbox ?? null;
      form.mailboxAddress = created.mailbox ?? '';
      form.createMailbox = false;
      form.password = '';
      createdUserSnapshot.value = JSON.stringify(buildUpdateBody());
      emit('changed');
      toast.error(t('Пользователь «{v0}» создан, но роль прав доступа не назначена: {v1}', { v0: body.login, v1: message(e) }));
      return false;
    }
  }
  toast.success(
    wantsMailbox
      ? t('Пользователь «{v0}» создан вместе с почтовым ящиком', { v0: body.login })
      : t('Пользователь «{v0}» создан', { v0: body.login }),
  );
  return true;
}

async function submitEdit(): Promise<void> {
  const id = effectiveUserId.value;
  if (id == null) return;
  const nextMailbox = form.mailboxAddress.trim();
  if (existingMailbox.value && !nextMailbox) {
    throw new Error(t('Адрес почтового ящика не может быть пустым.'));
  }
  const body = buildUpdateBody();
  const serializedBody = JSON.stringify(body);
  const isCreateRetry = props.userId == null && createdUser.value != null;
  let didPatch = false;
  if (!isCreateRetry || serializedBody !== createdUserSnapshot.value) {
    await req<AdminUser>(`/api/admin/users/${id}`, { method: 'PATCH', body: serializedBody });
    didPatch = true;
    if (isCreateRetry) createdUserSnapshot.value = serializedBody;
  }
  try {
    if (
      canManagePermissionRoles.value &&
      !editingOwner.value &&
      selectedPermissionRoleId.value !== initialPermissionRoleId.value
    ) {
      await permissionRolesApi.assign(id, selectedPermissionRoleId.value);
      initialPermissionRoleId.value = selectedPermissionRoleId.value;
    }
    // Ящик — отдельная сущность: свой запрос, и только если адрес правда поменяли.
    if (existingMailbox.value && nextMailbox !== existingMailbox.value) {
      const renamed = await req<{ email: string }>(`/api/admin/users/${id}/mailbox`, {
        method: 'PATCH', body: JSON.stringify({ address: nextMailbox }),
      });
      existingMailbox.value = renamed.email;
      toast.success(t('Адрес ящика изменён на {v0}', { v0: renamed.email }));
    } else if (!existingMailbox.value && form.createMailbox && !isAgent.value) {
      const created = await req<{ email: string }>(`/api/admin/users/${id}/mailbox`, {
        method: 'POST', body: JSON.stringify(nextMailbox ? { address: nextMailbox } : {}),
      });
      existingMailbox.value = created.email;
      form.mailboxAddress = created.email;
      form.createMailbox = false;
    }
  } catch (e) {
    if (didPatch) emit('changed');
    throw e;
  }
  createdUser.value = null;
  createdUserSnapshot.value = null;
  toast.success(t('Пользователь обновлён'));
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  busy.value = true;
  try {
    const ok = isEdit.value ? (await submitEdit(), true) : await submitCreate();
    if (ok) emit('saved');
  } catch (e) {
    toast.error(message(e));
  } finally {
    busy.value = false;
  }
}

function onOpenChange(open: boolean): void {
  if (busy.value || avatarBusy.value) return;
  if (!open) emit('close');
}
</script>

<template>
  <Dialog :open="true" @update:open="onOpenChange">
    <DialogContent class="flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl" :description="dialogTitle">
      <DialogHeader class="shrink-0 border-b px-6 py-5 pr-12">
        <DialogTitle class="flex items-center gap-2">
          <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Pencil v-if="isEdit" class="size-4" />
            <UserPlus v-else class="size-4" />
          </span>
          {{ dialogTitle }}
        </DialogTitle>
        <DialogDescription>
          {{ isAgent ? t('Профиль программы, ответственный человек и доступ к платформе.') : t('Личные данные, фото, контакты и права доступа к платформе.') }}
        </DialogDescription>
      </DialogHeader>

      <div v-if="loading" class="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground" role="status"><Loader2 class="size-4 animate-spin" /> {{ t('Загружаем пользователя…') }}</div>
      <div v-else-if="loadError" class="space-y-3 p-6" role="alert">
        <p class="text-sm text-destructive">{{ loadError }}</p>
        <Button v-if="userId != null" variant="outline" size="sm" @click="loadUser(userId)">{{ t('Повторить загрузку') }}</Button>
      </div>
      <div v-else class="min-h-0 flex-1 overflow-y-auto p-4 pb-6 sm:p-6 sm:pb-8">
        <p v-if="!mayEditUser" class="mb-4 rounded-md border border-border bg-muted/30 p-3 text-sm">{{ t('Карточку владельца может изменять только владелец аккаунта.') }}</p>
        <fieldset :disabled="!mayEditUser || busy || avatarBusy" class="min-w-0 space-y-4 border-0 p-0">
        <section class="space-y-4 rounded-lg border border-border p-4">
          <h3 class="text-sm font-semibold">{{ t('Профиль') }}</h3>
          <div class="flex flex-wrap items-start justify-between gap-3">
            <AvatarEditor v-if="loadedUser" :key="loadedUser.id" :user-id="loadedUser.id" :name="displayName" :avatar-url="loadedUser.avatarUrl" :avatar-version="loadedUser.avatarVersion" :disabled="!mayEditUser || busy" @busy="avatarBusy = $event" @pending="avatarPending = $event" @changed="avatarChanged" />
            <p v-else class="text-xs text-muted-foreground">{{ t('Фото можно добавить после создания пользователя.') }}</p>
            <span
              v-if="loadedUser"
              class="rounded-full px-2.5 py-1 text-xs"
              :class="isUserActive ? 'bg-muted text-muted-foreground' : 'bg-status-danger-bg text-status-danger-fg'"
            >{{ userStatusLabel }}</span>
          </div>
          <!-- Имя / Фамилия -->
        <div class="grid gap-3 sm:grid-cols-2">
          <div class="space-y-1.5">
            <Label for="uf-name" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Имя') }} </Label>
            <Input id="uf-name" v-model="form.name" :placeholder="t('Иван')" />
            <p v-if="!nameValid" class="text-xs text-destructive">{{ t('Имя обязательно.') }}</p>
          </div>
          <div class="space-y-1.5">
            <Label for="uf-surname" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Фамилия') }} </Label>
            <Input id="uf-surname" v-model="form.surname" :placeholder="t('Петров')" />
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div class="space-y-1.5">
            <Label for="uf-job-title" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Должность') }}</Label>
            <Input id="uf-job-title" v-model="form.jobTitle" maxlength="200" autocomplete="organization-title" :placeholder="t('Руководитель проекта')" />
          </div>
          <div class="space-y-1.5">
            <Label for="uf-department" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Отдел') }}</Label>
            <Input id="uf-department" v-model="form.department" maxlength="200" :placeholder="t('Отдел разработки')" />
          </div>
        </div>

        <!-- Логин -->
        <div class="space-y-1.5">
          <Label for="uf-login" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Логин') }} </Label>
          <Input
            id="uf-login"
            v-model="form.login"
            :disabled="isEdit"
            placeholder="ivan.petrov"
            autocomplete="off"
          />
          <p v-if="!isEdit && !loginValid" class="text-xs text-destructive">{{ t('Логин обязателен.') }}</p>
        </div>

        <p v-if="isEdit" class="text-xs text-muted-foreground">{{ t('Логин задаётся при создании и не меняется.') }}</p>
          <!-- Описание -->
        <div class="space-y-1.5">
          <Label for="uf-description" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {{ isAgent ? t('Что делает агент') : t('Описание (необязательно)') }}
          </Label>
          <textarea
            id="uf-description"
            v-model="form.description"
            rows="3"
            maxlength="2000"
            class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm
                   ring-offset-background placeholder:text-muted-foreground
                   focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :placeholder="isAgent
              ? t('Пишет код по задачам раздела «Разработка», правки отправляет на проверку')
              : t('Чем занимается, за что отвечает')"
          />
        </div>


        </section>
        <section class="space-y-4 rounded-lg border border-border p-4">
          <h3 class="text-sm font-semibold">{{ t('Контакты') }}</h3>
        <div class="space-y-1.5">
          <Label for="uf-phone" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Рабочий телефон') }}</Label>
          <Input id="uf-phone" v-model="form.phone" type="tel" maxlength="50" autocomplete="tel" :placeholder="t('+7 …, доб. …')" />
        </div>

        <!-- Email -->
        <div class="space-y-1.5">
          <Label for="uf-email" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('E-mail для входа и уведомлений (необязательно)') }} </Label>
          <Input id="uf-email" v-model="form.email" type="email" placeholder="name@example.com" />
          <p class="text-xs text-muted-foreground"> {{ t('Это личный адрес сотрудника. Внутренний почтовый ящик в системе — ниже, это другой адрес.') }} </p>
        </div>

        <!-- Почтовый ящик -->
        <div
          v-if="showMailboxBlock"
          class="space-y-2 rounded-lg border border-border bg-muted/30 p-3"
        >
          <label class="flex cursor-pointer items-center gap-2.5">
            <Checkbox
              :model-value="form.createMailbox"
              @update:model-value="form.createMailbox = $event === true"
            />
            <span class="flex items-center gap-1.5 text-sm font-medium">
              <Mail class="size-4 text-muted-foreground" /> {{ t('Создать почтовый ящик') }} </span>
          </label>
          <div v-if="form.createMailbox" class="space-y-1.5 pl-7">
            <Label for="uf-mailbox" class="text-xs text-muted-foreground">{{ t('Адрес ящика') }}</Label>
            <Input
              id="uf-mailbox"
              :model-value="form.mailboxAddress"
              placeholder="ivan.petrov@avateam.ru"
              @update:model-value="onMailboxInput(String($event))"
            />
            <p v-if="!form.mailboxAddress.trim() && loginUnfitForMailbox(form.login)" class="text-xs text-muted-foreground"> {{ t('Логин не годится для адреса — ящик получит адрес вида user<номер>@') }}{{ MAIL_DOMAIN }}{{ t(', или введите свой.') }} </p>
            <p v-else class="text-xs text-muted-foreground"> {{ t('Адрес подставляется из логина — можно изменить вручную.') }} </p>
          </div>
        </div>
        <div
          v-else-if="isEdit && existingMailbox"
          class="space-y-1.5 rounded-lg border border-border bg-muted/30 p-3"
        >
          <Label for="uf-mailbox-edit" class="flex items-center gap-1.5 text-sm font-medium">
            <Mail class="size-4 text-muted-foreground" /> {{ t('Почтовый ящик в системе') }} </Label>
          <Input
            id="uf-mailbox-edit"
            v-model="form.mailboxAddress"
            :aria-invalid="!existingMailboxValid || undefined"
            :aria-describedby="!existingMailboxValid ? 'uf-mailbox-edit-error' : undefined"
            placeholder="ivan.petrov@avateam.ru"
          />
          <p v-if="!existingMailboxValid" id="uf-mailbox-edit-error" role="alert" class="text-xs text-destructive">
            {{ t('Адрес почтового ящика не может быть пустым.') }}
          </p>
          <p class="text-xs text-muted-foreground"> {{ t('Внутренний адрес, на который приходит почта в Team ERP. Сейчас:') }} {{ existingMailbox }}{{ t('. Смена адреса не трогает e-mail для входа и не теряет письма.') }} </p>
        </div>

        </section>
        <section class="space-y-4 rounded-lg border border-border p-4">
          <h3 class="text-sm font-semibold">{{ t('Доступ и безопасность') }}</h3>
          <!-- Роль / Команда -->
        <div class="grid gap-3 sm:grid-cols-2">
          <div class="space-y-1.5">
            <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Роль') }}</Label>
            <Select :model-value="form.role" :disabled="editingOwner" @update:model-value="setRole">
              <SelectTrigger class="h-9 w-full">
                <SelectValue :placeholder="t('Роль')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-if="editingOwner" value="owner" disabled>{{ t('Владелец') }}</SelectItem>
                <SelectItem value="member" :disabled="editingOwner">{{ t('Участник') }}</SelectItem>
                <SelectItem value="admin" :disabled="editingOwner || form.kind === 'client'"> {{ t('Администратор') }} </SelectItem>
              </SelectContent>
            </Select>
            <p class="text-xs text-muted-foreground">
              {{ roleHint }}
            </p>
          </div>
          <div class="space-y-1.5">
            <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Тип учётной записи') }} </Label>
            <Select :model-value="form.kind" :disabled="editingOwner" @update:model-value="setKind">
              <SelectTrigger class="h-9 w-full">
                <SelectValue :placeholder="t('Тип')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="staff">{{ t('Сотрудник') }}</SelectItem>
                <SelectItem value="client">{{ t('Клиент (внешний)') }}</SelectItem>
                <SelectItem value="agent">{{ t('Агент (программа)') }}</SelectItem>
              </SelectContent>
            </Select>
            <p class="text-xs text-muted-foreground">
              {{ kindHint }}
            </p>
          </div>
          <div v-if="!isEdit" class="space-y-1.5">
            <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Команда (необязательно)') }} </Label>
            <Select :model-value="teamValue" @update:model-value="setTeam">
              <SelectTrigger class="h-9 w-full">
                <SelectValue :placeholder="t('— без команды —')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="t in teams" :key="t.id" :value="String(t.id)">{{ t.name }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <p v-if="editingOwner" class="text-xs text-muted-foreground">{{ t('Роль и тип владельца в этой карточке не меняются. Ограничения по разделам к нему не применяются.') }}</p>

        <!-- Роль прав доступа (настраиваемая матрица прав по типам объектов) -->
        <div v-if="!editingOwner && canManagePermissionRoles" class="space-y-1.5">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Роль прав доступа') }} </Label>
          <Select :model-value="permissionRoleSelectValue" @update:model-value="setPermissionRole">
            <SelectTrigger class="h-9 w-full" :aria-label="t('Роль прав доступа')">
              <SelectValue :placeholder="t('По умолчанию (без доп. роли)')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="NO_PERMISSION_ROLE">{{ t('По умолчанию (без доп. роли)') }}</SelectItem>
              <SelectItem
                v-for="r in assignablePermissionRoles"
                :key="r.id"
                :value="String(r.id)"
              >
                {{ r.name }}{{ r.active ? '' : t(' (выключена)') }}
              </SelectItem>
            </SelectContent>
          </Select>
          <p class="text-xs text-muted-foreground"> {{ t('Дополнительная матрица прав ограничивает доступные типы записей поверх базовой роли.') }} </p>
          <div
            v-if="selectedRolePreset"
            class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-3 py-2 text-xs text-[var(--tone-info-fg)]"
          >
            <span class="min-w-0 flex-1">
              <template v-if="presetSectionsApplied"> {{ t('Применены рекомендуемые разделы:') }} {{ presetSectionLabels }}.
              </template>
              <template v-else> {{ t('Рекомендуемые разделы для роли:') }} {{ presetSectionLabels }}.
              </template>
            </span>
            <Button
              v-if="!presetSectionsApplied"
              type="button"
              variant="outline"
              size="sm"
              class="h-7 shrink-0 text-xs"
              data-apply-role-preset
              @click="applyRoleSectionPreset"
            >
              <Sparkles class="size-3.5" /> {{ t('Применить разделы') }} </Button>
          </div>
        </div>

          <!-- Разделы -->
        <div class="space-y-2">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Доступные разделы') }} </Label>
          <label class="flex cursor-pointer items-center gap-2 text-sm text-foreground">
            <Checkbox
              :model-value="limitSections"
              :disabled="editingOwner"
              :aria-label="t('Ограничить набором разделов')"
              @update:model-value="setLimitSections($event === true)"
            /> {{ t('Ограничить набором разделов') }} </label>
          <div v-if="limitSections" class="grid gap-1.5 rounded-lg border border-border p-3 sm:grid-cols-2">
            <label
              v-for="sec in editableSections"
              :key="sec.key"
              class="flex cursor-pointer items-center gap-2 text-sm text-foreground"
            >
              <Checkbox
                :model-value="chosenSections.has(sec.key)"
                :aria-label="sectionLabel(sec.key)"
                @update:model-value="toggleSection(sec.key)"
              />
              {{ sectionLabel(sec.key) }}
            </label>
          </div>
          <p v-if="limitSections && chosenSections.size === 0" class="text-xs text-[var(--tone-warning-fg)]"> {{ t('Ни один дополнительный раздел не выбран — пользователю будут доступны только разрешённые типы записей.') }} </p>
          <p class="text-xs text-muted-foreground"> {{ t('Закрытый раздел не просто исчезает из меню — его запросы отклоняются сервером. Владельца ограничения не касаются.') }} </p>
          <!-- Почему в списке нет «Задачи», «Сделки» и прочих типов: их
               видимость задают права по типу объекта. Без этой строки список
               выглядит неполным — на это и жаловались. -->
          <p class="text-xs text-muted-foreground"> {{ t('Вкладок типов записей («Задача», «Сделка», «Договор» и других) здесь нет намеренно: их видимость задаётся правами по типу объекта — Настройки → Типы объектов → нужный тип → Права → Просмотр. Две ручки для одного и того же расходились бы, и было бы непонятно, какая главнее.') }} </p>
        </div>

        <!-- Статус доступа (деактивация / разблокировка) -->
        <div
          v-if="isEdit && loadedUser"
          class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3"
        >
          <div class="min-w-0 flex-1 space-y-0.5">
            <div class="text-sm font-medium text-foreground"> {{ t('Статус входа:') }} <span :class="isUserActive ? 'text-[var(--tone-success-fg)]' : 'text-[var(--tone-danger-fg)]'">
                {{ userStatusLabel }}
              </span>
            </div>
            <p class="text-xs text-muted-foreground"> {{ t('При деактивации вход в систему запрещается, но все задачи, комментарии и история пользователя сохраняются.') }} </p>
          </div>
          <Button
            v-if="!editingOwner && !isSelfUser"
            type="button"
            :variant="isUserActive ? 'outline' : 'default'"
            size="sm"
            :disabled="!mayEditUser || busy || statusBusy"
            @click="toggleUserStatus"
          >
            <Loader2 v-if="statusBusy" class="size-4 animate-spin" />
            <UserX v-else-if="isUserActive" class="size-4" />
            <UserCheck v-else class="size-4" />
            {{ isUserActive ? t('Деактивировать') : t('Разблокировать') }}
          </Button>
        </div>

        <!-- Пароль -->
        <div class="space-y-1.5">
          <Label for="uf-password" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {{ isEdit ? t('Новый пароль (необязательно)') : t('Пароль') }}
          </Label>
          <Input
            id="uf-password"
            v-model="form.password"
            type="password"
            :minlength="MIN_PASSWORD"
            :aria-invalid="!passwordValid || undefined"
            :aria-describedby="!passwordValid ? 'uf-password-error' : undefined"
            :placeholder="isEdit ? t('Оставьте пустым, чтобы не менять') : t('Минимум {v0} символов', { v0: MIN_PASSWORD })"
            autocomplete="new-password"
            @blur="revealPasswordError"
          />
          <p v-if="!passwordValid" id="uf-password-error" ref="passwordErrorEl" role="alert" class="text-xs text-destructive"> {{ t('Пароль должен содержать минимум') }} {{ MIN_PASSWORD }} {{ t('символов.') }} </p>
        </div>


        </section>
          <!-- Настройки агента -->
        <div v-if="isAgent" class="space-y-3 rounded-md border border-border bg-muted/30 p-3">
          <div class="flex items-center gap-2">
            <Bot class="h-4 w-4 text-muted-foreground" />
            <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Настройки агента') }} </span>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <div class="space-y-1.5">
              <Label class="text-xs text-muted-foreground">{{ t('Ответственный человек') }}</Label>
              <Select :model-value="agentOwnerSelectValue" @update:model-value="setAgentOwner">
                <SelectTrigger id="uf-agent-owner" class="h-9 w-full" :aria-label="t('Ответственный за агента')">
                  <SelectValue :placeholder="t('— не назначен —')" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NO_AGENT_OWNER">{{ t('— не назначен —') }}</SelectItem>
                  <SelectItem v-for="u in ownerCandidates" :key="u.id" :value="String(u.id)">
                    {{ u.name }} {{ u.surname }} ({{ u.login }})
                  </SelectItem>
                </SelectContent>
              </Select>
              <p class="text-xs text-muted-foreground">{{ t('С кого спрашивать за действия агента.') }}</p>
            </div>
            <div class="space-y-1.5">
              <Label for="uf-agent-model" class="text-xs text-muted-foreground">{{ t('На чём работает') }}</Label>
              <Input id="uf-agent-model" v-model="form.agentModel" placeholder="Claude Code, Opus" />
            </div>
          </div>

          <div class="space-y-1.5">
            <Label for="uf-agent-host" class="text-xs text-muted-foreground">{{ t('Где живёт') }}</Label>
            <Input id="uf-agent-host" v-model="form.agentHost" :placeholder="t('Mac mini Виктора')" />
            <p class="text-xs text-muted-foreground"> {{ t('Машина, с которой агент работает: по ней понятно, откуда пришла правка.') }} </p>
          </div>

          <!-- Сводка активности: у программы нет входов, есть работа по ключу -->
          <div v-if="isEdit" class="space-y-1.5 border-t border-border pt-3">
            <span class="text-xs text-muted-foreground">{{ t('Ключи доступа') }}</span>
            <p v-if="agentKeys.length === 0" class="text-sm text-muted-foreground"> {{ t('Ключей нет — агент пока не может подключиться.') }} </p>
            <ul v-else class="space-y-1">
              <li v-for="k in agentKeys" :key="k.id" class="flex flex-col gap-1.5 text-sm">
                <div class="flex items-baseline justify-between gap-3">
                  <span class="truncate text-foreground">{{ k.name }}</span>
                  <span class="shrink-0 text-xs text-muted-foreground">{{ lastUsedLabel(k) }}</span>
                </div>
                <div class="flex items-center justify-between gap-3">
                  <span class="text-xs" :class="expiryClass(k.expiryState)">{{ expiryLabel(k.expiresAt, k.expiryState) }}</span>
                  <Button
                    v-if="extendingKeyId !== k.id"
                    type="button" variant="ghost" size="sm" class="h-7 px-2 text-xs"
                    @click="startExtendKey(k)"
                  > {{ t('Продлить') }} </Button>
                </div>
                <div v-if="extendingKeyId === k.id" class="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2">
                  <span class="text-xs text-muted-foreground">{{ t('С сегодняшнего дня на') }}</span>
                  <KeyTtlPicker v-model:choice="extendKeyTtl" v-model:date="extendKeyDate" :id-prefix="`uf-key-${k.id}`" :disabled="extendingKey" />
                  <Button type="button" size="sm" :disabled="!extendKeyBody || extendingKey" @click="extendAgentKey(k)">{{ t('Продлить') }}</Button>
                  <Button type="button" variant="ghost" size="sm" :disabled="extendingKey" @click="extendingKeyId = null">{{ t('Отмена') }}</Button>
                </div>
              </li>
            </ul>
          </div>
        </div>

        </fieldset>
      </div>

      <DialogFooter class="static mx-0 shrink-0 border-t px-6 py-4">
        <p v-if="avatarPending" class="mr-auto max-w-xs self-center text-xs text-muted-foreground" role="status">{{ t('Сначала сохраните фото или отмените его выбор.') }}</p>
        <Button variant="outline" :disabled="busy || avatarBusy" @click="emit('close')">{{ t('Отмена') }}</Button>
        <Button :disabled="!canSubmit" @click="submit">
          <Loader2 v-if="busy" class="size-4 animate-spin" />
          <Pencil v-else-if="isEdit" class="size-4" />
          <UserPlus v-else class="size-4" />
          {{ isEdit ? t('Сохранить') : t('Создать пользователя') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Безопасность аккаунта: журнал входов (auth_audit) и доступ по IP
// (ip_allowlist). Бэк давно готов (/api/security/*, только owner/admin) —
// здесь появился его первый интерфейс, по образцу «Управления аккаунтом»
// Планфикса.
import { onMounted, ref } from 'vue';
import { req } from '../../http';
import { deviceLabel, ipLabel } from '@/lib/device-label';
import { mailboxAuditDetails,MAILBOX_AUDIT_LABELS } from '@/lib/mailbox-audit-labels';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import { Loader2, Plus, Trash2, ShieldCheck, ScrollText } from '@/components/icons';
import { t, intlLocale } from '@/i18n';

interface AuditRow {
  id: number;
  login: string;
  ip: string;
  event: string;
  userAgent: string | null;
  /** Подробности события: у смены роли — кто изменил и с какой на какую. */
  details?: Record<string, unknown> | null;
  createdAt: string;
}

interface AllowlistRow {
  id: number;
  cidr: string;
  label: string | null;
  isActive: boolean;
  createdAt: string;
}

const audit = ref<AuditRow[]>([]);
const allowlist = ref<AllowlistRow[]>([]);
const loading = ref(false);
const newCidr = ref('');
const newLabel = ref('');
const busy = ref(false);

const EVENT_LABEL: Record<string, string> = {
  ...MAILBOX_AUDIT_LABELS,
  two_factor_enabled: t('Двухфакторный вход включён'),
  two_factor_disabled: t('Двухфакторный вход выключен'),
  login_success: t('Вход'),
  login_failed: t('Неверный пароль'),
  locked: t('Блокировка (перебор)'),
  ip_blocked: t('IP не разрешён'),
  logout: t('Выход'),
  // Эти три писались в журнал, но подписи не имели и показывались ключом.
  password_changed: t('Пароль изменён'),
  password_change_failed: t('Смена пароля не прошла'),
  email_changed: t('E-mail изменён'),
  email_change_failed: t('Смена e-mail не прошла'),
  call_recording_played: t('Прослушана запись разговора'),
  role_changed: t('Изменена роль'),
  // «Активные сессии» (жучок №233).
  session_revoked: t('Сессия завершена'),
  sessions_revoked_others: t('Выход на других устройствах'),
  sessions_revoked_by_admin: t('Сессии завершены администратором'),
};

const ROLE_LABEL: Record<string, string> = {
  owner: t('владелец'),
  admin: t('администратор'),
  manager: t('руководитель'),
  member: t('сотрудник'),
};

/** Что именно произошло: «сотрудник → администратор, изменил admin». */
function detailsLabel(row: AuditRow): string {
  const d = row.details;
  if (!d || typeof d !== 'object') return '';
  if (row.event.startsWith('mailbox_mirror_')) return mailboxAuditDetails(d);
  const from = typeof d.from === 'string' ? (ROLE_LABEL[d.from] ?? d.from) : '';
  const to = typeof d.to === 'string' ? (ROLE_LABEL[d.to] ?? d.to) : '';
  const by = typeof d.by === 'string' ? (d.by === 'система' ? t('система') : d.by) : '';
  if (!from && !to) return '';
  return `${from} → ${to}${by ? t(', изменил {v0}', { v0: by }) : ''}`;
}

const EVENT_CLASS: Record<string, string> = {
  role_changed: 'bg-status-warning-bg text-status-warning-fg',
  password_changed: 'bg-status-info-bg text-status-info-fg',
  password_change_failed: 'bg-status-danger-bg text-status-danger-fg',
  email_changed: 'bg-status-info-bg text-status-info-fg',
  email_change_failed: 'bg-status-danger-bg text-status-danger-fg',
  call_recording_played: 'bg-muted text-muted-foreground',
  login_success: 'bg-status-success-bg text-status-success-fg',
  login_failed: 'bg-status-danger-bg text-status-danger-fg',
  locked: 'bg-status-warning-bg text-status-warning-fg',
  ip_blocked: 'bg-status-warning-bg text-status-warning-fg',
  logout: 'bg-muted text-muted-foreground',
  session_revoked: 'bg-status-info-bg text-status-info-fg',
  sessions_revoked_others: 'bg-status-info-bg text-status-info-fg',
  sessions_revoked_by_admin: 'bg-status-warning-bg text-status-warning-fg',
};

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    [audit.value, allowlist.value] = await Promise.all([
      req<AuditRow[]>('/api/security/audit?limit=50'),
      req<AllowlistRow[]>('/api/security/ip-allowlist'),
    ]);
  } catch (e) {
    toast.error(message(e));
  } finally {
    loading.value = false;
  }
}

async function addCidr(): Promise<void> {
  const cidr = newCidr.value.trim();
  if (!cidr) {
    toast.error(t('Укажите IP или подсеть (например 203.0.113.5 или 10.0.0.0/24)'));
    return;
  }
  busy.value = true;
  try {
    await req<AllowlistRow>('/api/security/ip-allowlist', {
      method: 'POST',
      body: JSON.stringify({ cidr, label: newLabel.value.trim() || undefined }),
    });
    newCidr.value = '';
    newLabel.value = '';
    toast.success(t('Запись добавлена. Проверьте, что ваш IP в списке, прежде чем выходить!'));
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    busy.value = false;
  }
}

async function removeCidr(row: AllowlistRow): Promise<void> {
  if (!(await confirmAction(t('Удалить «{v0}» из списка разрешённых?', { v0: row.cidr }), {'effect': t('Адрес больше не будет в списке разрешённых.'), 'scope': t('Доступ с этого адреса по действующим правилам ограничения входа.'), 'undo': t('Добавьте адрес обратно из доступной сессии администратора.')}))) return;
  busy.value = true;
  try {
    await req<{ ok: boolean }>(`/api/security/ip-allowlist/${row.id}`, { method: 'DELETE' });
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    busy.value = false;
  }
}

function fmt(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
  const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
  if (sameDay(d, new Date())) return t('сегодня {v0}', { v0: time });
  if (sameDay(d, new Date(Date.now() - 86_400_000))) return t('вчера {v0}', { v0: time });
  return `${d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' })}, ${time}`;
}

onMounted(load);
</script>

<template>
  <div class="flex flex-col gap-6">
    <div v-if="loading" class="flex items-center gap-2 py-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка…') }} </div>

    <template v-else>
      <!-- Доступ по IP -->
      <section>
        <h3 class="mb-1 flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck class="size-4 text-primary" /> {{ t('Доступ по IP') }} </h3>
        <p class="mb-3 text-xs text-muted-foreground"> {{ t('Пустой список — вход с любого адреса. Как только добавлена первая активная запись, вход разрешён только с перечисленных IP/подсетей.') }} </p>

        <div class="mb-3 flex flex-wrap items-center gap-2">
          <Input v-model="newCidr" :aria-label="t('IP-адрес или подсеть CIDR')" :placeholder="t('203.0.113.5 или 10.0.0.0/24')" class="w-52" />
          <Input v-model="newLabel" :aria-label="t('Метка адреса')" :placeholder="t('Метка (офис, VPN…)')" class="w-44" />
          <Button size="default" :disabled="busy" @click="addCidr"><Plus class="size-4" /> {{ t('Добавить') }}</Button>
        </div>

        <p v-if="allowlist.length === 0" class="text-sm text-muted-foreground"> {{ t('Записей нет — ограничение по IP выключено.') }} </p>
        <ul v-else class="divide-y divide-border rounded-lg border border-border">
          <li v-for="row in allowlist" :key="row.id" class="flex items-center gap-3 px-3 py-2 text-sm">
            <code class="font-medium">{{ row.cidr }}</code>
            <span class="min-w-0 flex-1 truncate text-muted-foreground">{{ row.label || '' }}</span>
            <span v-if="!row.isActive" class="text-xs text-muted-foreground">{{ t('выключена') }}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="shrink-0 text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
              :title="t('Удалить')"
              :aria-label="t('Удалить')"
              @click="removeCidr(row)"
            >
              <Trash2 class="size-4" />
            </Button>
          </li>
        </ul>
      </section>

      <!-- Журнал входов -->
      <section>
        <h3 class="mb-1 flex items-center gap-2 text-sm font-semibold">
          <ScrollText class="size-4 text-primary" /> {{ t('Журнал безопасности') }} </h3>
        <p class="mb-3 text-xs text-muted-foreground"> {{ t('Последние 50 событий: входы, изменения прав и доступ администратора к чужой почте.') }} </p>
        <p v-if="audit.length === 0" class="text-sm text-muted-foreground">{{ t('Событий пока нет.') }}</p>
        <div v-else class="overflow-x-auto rounded-lg border border-border">
          <!-- Сетка с фиксированными колонками: время · событие · логин · IP · устройство.
               Flex-раскладка «плыла» — колонки не совпадали от строки к строке. -->
          <div
            class="grid grid-cols-[7.5rem_10rem_minmax(7rem,1fr)_8.5rem_minmax(9rem,13rem)]
                   items-center gap-x-3 border-b border-border bg-muted/50 px-3 py-1.5
                   text-xs font-medium uppercase tracking-wide text-muted-foreground"
          >
            <span>{{ t('Когда') }}</span><span>{{ t('Событие') }}</span><span>{{ t('Пользователь') }}</span><span>IP</span><span>{{ t('Устройство') }}</span>
          </div>
          <div class="divide-y divide-border">
            <div
              v-for="row in audit"
              :key="row.id"
              class="grid grid-cols-[7.5rem_10rem_minmax(7rem,1fr)_8.5rem_minmax(9rem,13rem)]
                     items-center gap-x-3 px-3 py-1.5 text-sm"
            >
              <span class="tabular-nums text-xs text-muted-foreground">{{ fmt(row.createdAt) }}</span>
              <span>
                <span
                  class="inline-block rounded-full px-2 py-0.5 text-xs font-medium"
                  :class="EVENT_CLASS[row.event] ?? 'bg-muted text-muted-foreground'"
                >{{ EVENT_LABEL[row.event] ? t(EVENT_LABEL[row.event]!) : row.event }}</span>
              </span>
              <span class="min-w-0 break-words font-medium">
                {{ row.login || '—' }}
                <span
                  v-if="detailsLabel(row)"
                  class="ml-1 text-xs font-normal text-muted-foreground"
                >({{ detailsLabel(row) }})</span>
              </span>
              <code class="text-xs text-muted-foreground">{{ ipLabel(row.ip) }}</code>
              <span class="truncate text-xs text-muted-foreground" :title="row.userAgent ?? ''">
                {{ deviceLabel(row.userAgent) }}
              </span>
            </div>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

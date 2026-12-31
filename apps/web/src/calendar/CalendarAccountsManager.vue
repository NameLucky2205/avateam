<script setup lang="ts">
// Управление подключёнными календарями (список + форма подключения).
// Один и тот же блок показывается и в диалоге «Подключить календарь» (виджет
// календаря), и в разделе Настройки → Календари — чтобы не расходились.
// Диалог «Подключить календарь».
// Сверху — список уже подключённых внешних календарей (иконка провайдера, имя,
// цвет-точка, переключатель active, удаление). Ниже — форма подключения нового:
// провайдер (Google/Yandex/CalDAV/ICS), имя, цвет, поле URL (caldav/ics) или
// Email (google/yandex). В демо без реального OAuth — события показываются как
// демонстрация. Иммутабельные обновления, чистый TS без any, тосты.
import { computed, onMounted, reactive, ref, type Component } from 'vue';
import { api, type CalendarAccount, type CalendarAccountInput, type CalendarProvider } from '../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import {
  Link2, Loader2, Trash2, Power, AlertTriangle, Mail, Globe, Server, FileDown, Building2,
  type LucideIcon,
} from '@/components/icons';
import { PROVIDER_META, providerMeta } from './calendar-utils';
import { t, intlLocale } from '@/i18n';

const emit = defineEmits<{ (e: 'changed'): void }>();

// Резолвер имени иконки провайдера (из PROVIDER_META) в компонент значка ДС.
const PROVIDER_ICONS: Readonly<Record<string, LucideIcon>> = {
  Mail, Globe, Server, FileDown, Building2,
};
function providerIcon(provider: CalendarProvider): Component {
  const name = providerMeta(provider).icon;
  return PROVIDER_ICONS[name] ?? Link2;
}

// Палитра цветов для нового календаря.
const COLOR_OPTIONS: readonly string[] = [
  '#4285f4', '#ff0000', '#10b981', '#f59e0b', '#6366f1', '#ec4899', '#0ea5e9', '#64748b',
] as const;

const PROVIDER_ORDER: readonly CalendarProvider[] = ['google', 'outlook', 'yandex', 'caldav', 'ics'] as const;

// ── список подключённых ──
const accounts = ref<CalendarAccount[]>([]);
const loading = ref(false);
const loadError = ref<string | null>(null);
const togglingId = ref<number | null>(null);
const deletingId = ref<number | null>(null);

/** Отметка последней успешной синхронизации в местном формате. */
function formatSyncedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(intlLocale(), {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

async function loadAccounts(): Promise<void> {
  loading.value = true;
  loadError.value = null;
  try {
    accounts.value = await api.calendar.accounts();
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : t('Не удалось загрузить календари');
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadAccounts();
  void loadGoogleStatus();
  void loadOutlookStatus();
  resetForm();
});

// ── форма подключения ──
interface ConnectForm {
  provider: CalendarProvider;
  name: string;
  color: string;
  url: string;
  username: string;
  password: string;
}

const form = reactive<ConnectForm>({
  provider: 'google',
  name: '',
  color: PROVIDER_META.google.defaultColor,
  url: '',
  username: '',
  password: '',
});

const connecting = ref(false);

// Google подключается через OAuth (редирект), а не форму. Статус — настроена ли
// интеграция на сервере (заданы env-креды OAuth-приложения).
const isGoogle = computed<boolean>(() => form.provider === 'google');
const googleConfigured = ref(false);
const googleStarting = ref(false);

async function loadGoogleStatus(): Promise<void> {
  try {
    googleConfigured.value = (await api.calendar.googleStatus()).configured;
  } catch {
    googleConfigured.value = false;
  }
}

async function connectGoogle(): Promise<void> {
  if (googleStarting.value) return;
  googleStarting.value = true;
  try {
    const { url } = await api.calendar.googleAuthUrl();
    window.location.href = url; // редирект на страницу согласия Google
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось начать подключение Google'));
    googleStarting.value = false;
  }
}

// Outlook / Microsoft 365 — то же окно входа Microsoft, что и для почты
// (приложение Azure одно, адрес возврата тот же). Открываем popup, по закрытию
// перечитываем список подключений.
const isOutlook = computed<boolean>(() => form.provider === 'outlook');
const outlookConfigured = ref(false);
const outlookStarting = ref(false);

async function loadOutlookStatus(): Promise<void> {
  try {
    outlookConfigured.value = (await api.calendar.outlookStatus()).configured;
  } catch {
    outlookConfigured.value = false;
  }
}

async function connectOutlook(): Promise<void> {
  if (outlookStarting.value) return;
  outlookStarting.value = true;
  try {
    const { url } = await api.calendar.outlookAuthUrl();
    const popup = window.open(url, 'calendar-oauth', 'width=540,height=700');
    if (!popup) { toast.error(t('Браузер заблокировал всплывающее окно — разрешите popup')); return; }
    const before = accounts.value.length;
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => { if (popup.closed) { clearInterval(timer); resolve(); } }, 700);
      setTimeout(() => { clearInterval(timer); resolve(); }, 3 * 60_000);
    });
    await loadAccounts();
    if (accounts.value.length > before) {
      toast.success(t('Календарь Outlook подключён'));
      emit('changed');
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось подключить Outlook'));
  } finally {
    outlookStarting.value = false;
  }
}

function resetForm(): void {
  form.provider = 'google';
  form.name = '';
  form.color = PROVIDER_META.google.defaultColor;
  form.url = '';
  form.username = '';
  form.password = '';
}

// При смене провайдера подставляем дефолтный цвет (если пользователь не менял вручную).
function onProviderChange(value: string): void {
  if (!(PROVIDER_ORDER as readonly string[]).includes(value)) return;
  const next = value as CalendarProvider;
  const prevDefault = providerMeta(form.provider).defaultColor;
  form.provider = next;
  if (form.color === prevDefault) form.color = providerMeta(next).defaultColor;
}

// Плейсхолдер URL по провайдеру (CalDAV/Yandex/ICS).
const urlPlaceholder = computed<string>(() => {
  if (form.provider === 'yandex') return t('https://caldav.yandex.ru/calendars/<логин>/events-default/');
  if (form.provider === 'ics') return 'https://example.com/calendar.ics';
  return 'https://host/remote.php/dav/calendars/<user>/<calendar>/';
});

const nameValid = computed<boolean>(() => form.name.trim().length > 0);
// Для не-Google провайдеров (CalDAV/Yandex/ICS) обязателен корректный http(s) URL.
const credentialValid = computed<boolean>(() => /^https?:\/\//i.test(form.url.trim()));
const canConnect = computed<boolean>(() => nameValid.value && credentialValid.value && !connecting.value);

async function connect(): Promise<void> {
  if (!canConnect.value) return;
  const input: CalendarAccountInput = {
    provider: form.provider,
    name: form.name.trim(),
    color: form.color,
    url: form.url.trim(),
    ...(form.username.trim() ? { username: form.username.trim() } : {}),
    ...(form.password ? { password: form.password } : {}),
  };
  connecting.value = true;
  try {
    await api.calendar.connectAccount(input);
    toast.success(t('Календарь «{v0}» подключён', { v0: input.name }));
    resetForm();
    await loadAccounts();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось подключить календарь'));
  } finally {
    connecting.value = false;
  }
}

async function toggleActive(account: CalendarAccount): Promise<void> {
  if (togglingId.value !== null) return;
  togglingId.value = account.id;
  try {
    await api.calendar.updateAccount(account.id, { active: !account.active });
    await loadAccounts();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить календарь'));
  } finally {
    togglingId.value = null;
  }
}

async function removeAccount(account: CalendarAccount): Promise<void> {
  if (deletingId.value !== null) return;
  const confirmed = await confirmAction(
    t('Удалить календарь «{v0}»?', { v0: account.name }),
    {
      effect: t('Подключение календаря и его синхронизированные события исчезнут из Team ERP.'),
      scope: t('Только подключение в Team ERP; события во внешнем календаре не затрагиваются.'),
      undo: t('Чтобы вернуть календарь, его придётся подключить и авторизовать заново.'),
    },
    { confirmLabel: t('Удалить'), destructive: true },
  );
  if (!confirmed) return;
  deletingId.value = account.id;
  try {
    await api.calendar.deleteAccount(account.id);
    toast.success(t('Календарь «{v0}» удалён', { v0: account.name }));
    await loadAccounts();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить календарь'));
  } finally {
    deletingId.value = null;
  }
}
</script>

<template>
      <div class="grid gap-4 py-1">
        <!-- ── подключённые ── -->
        <section class="space-y-2">
          <div class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Подключённые') }} </div>

          <div v-if="loading" class="grid place-items-center py-6 text-muted-foreground">
            <Loader2 class="size-5 animate-spin" />
          </div>

          <Banner v-else-if="loadError" tone="danger">
            <p class="font-medium">{{ loadError }}</p>
            <template #actions>
              <Button
                type="button"
                variant="outline"
                size="xs"
                class="h-6 border-current/30 bg-transparent px-2 text-current hover:border-current/50 hover:bg-current/10"
                @click="loadAccounts"
              >{{ t('Повторить') }}</Button>
            </template>
          </Banner>

          <ul v-else-if="accounts.length" class="space-y-1.5">
            <li
              v-for="acc in accounts"
              :key="acc.id"
              class="flex items-center gap-2.5 rounded-lg border border-border px-3 py-2"
              :class="acc.active ? '' : 'opacity-60'"
            >
              <span class="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                <component :is="providerIcon(acc.provider)" class="size-4" />
              </span>
              <span class="size-2.5 shrink-0 rounded-full" :style="{ background: acc.color }"></span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-medium text-foreground">{{ acc.name }}</span>
                <!-- Отказ синхронизации виден здесь, а не на самом календаре:
                     сломано подключение, а не показанный месяц. -->
                <span
                  v-if="acc.lastError"
                  class="mt-0.5 flex items-start gap-1 text-xs text-destructive"
                  :title="acc.lastError"
                >
                  <AlertTriangle class="mt-px size-3 shrink-0" />
                  <span class="min-w-0 truncate">{{ t('Не синхронизируется:') }} {{ acc.lastError }}</span>
                </span>
                <!-- Подключение без кред событий не принесёт: так и пишем,
                     вместо «Синхронизирован» с датой последнего опроса. -->
                <span
                  v-else-if="acc.configured === false"
                  class="mt-0.5 flex items-start gap-1 text-xs text-status-warning-fg"
                >
                  <AlertTriangle class="mt-px size-3 shrink-0" />
                  <span class="min-w-0">{{ t('Подключение не завершено — событий не будет, пока не пройдёт вход') }}</span>
                </span>
                <span v-else-if="acc.lastSyncAt" class="mt-0.5 block text-xs text-muted-foreground">
                  {{ t('Синхронизирован') }} {{ formatSyncedAt(acc.lastSyncAt) }}
                </span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="shrink-0"
                :class="acc.active ? '' : 'text-muted-foreground hover:text-foreground'"
                :selected="acc.active"
                :aria-pressed="acc.active"
                :aria-label="acc.active ? t('Отключить {v0}', { v0: acc.name }) : t('Включить {v0}', { v0: acc.name })"
                :disabled="togglingId === acc.id"
                :title="acc.active ? t('Отключить') : t('Включить')"
                @click="toggleActive(acc)"
              >
                <Loader2 v-if="togglingId === acc.id" class="size-4 animate-spin" />
                <Power v-else class="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="shrink-0 text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
                :aria-label="t('Удалить {v0}', { v0: acc.name })"
                :disabled="deletingId === acc.id"
                :title="t('Удалить')"
                @click="removeAccount(acc)"
              >
                <Loader2 v-if="deletingId === acc.id" class="size-4 animate-spin" />
                <Trash2 v-else class="size-4" />
              </Button>
            </li>
          </ul>

          <p v-else class="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground"> {{ t('Пока нет подключённых календарей.') }} </p>
        </section>

        <!-- ── форма подключения ── -->
        <section class="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
          <div class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Новый календарь') }} </div>

          <!-- Провайдер -->
          <div class="space-y-1.5">
            <Label class="text-xs text-muted-foreground">{{ t('Провайдер') }}</Label>
            <Select :model-value="form.provider" @update:model-value="onProviderChange(String($event))">
              <SelectTrigger>
                <SelectValue>{{ providerMeta(form.provider).label }}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="p in PROVIDER_ORDER" :key="p" :value="p">
                  {{ providerMeta(p).label }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <!-- Google: подключение через OAuth (редирект на согласие Google) -->
          <template v-if="isGoogle">
            <Banner v-if="!googleConfigured" tone="warning" class="px-2.5 py-2 text-xs">
              {{ t('Google-интеграция не настроена на сервере. Админу нужно задать env') }} <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>, <code>GOOGLE_REDIRECT_URI</code>.
            </Banner>
            <Banner v-else tone="info" class="px-2.5 py-2 text-xs">
              {{ t('Вы будете перенаправлены в Google для входа и согласия (доступ только на чтение календаря).') }}
            </Banner>
            <Button type="button" variant="default" size="default" class="w-full" :disabled="!googleConfigured || googleStarting" @click="connectGoogle">
              <Loader2 v-if="googleStarting" class="size-4 animate-spin" />
              <Mail v-else class="size-4" /> {{ t('Подключить Google') }} </Button>
          </template>

          <!-- Outlook / Microsoft 365: окно входа Microsoft (то же приложение, что и почта) -->
          <template v-else-if="isOutlook">
            <Banner v-if="!outlookConfigured" tone="warning" class="px-2.5 py-2 text-xs">
              {{ t('Microsoft-интеграция не настроена на сервере (env') }} <code>MS_MAIL_CLIENT_ID</code>).
            </Banner>
            <Banner v-else tone="info" class="px-2.5 py-2 text-xs">
              {{ t('Откроется окно входа Microsoft — подтвердите доступ к календарю (только чтение). Отдельная регистрация не нужна: используется то же приложение, что и для почты.') }}
            </Banner>
            <Button type="button" variant="default" size="default" class="w-full" :disabled="!outlookConfigured || outlookStarting" @click="connectOutlook">
              <Loader2 v-if="outlookStarting" class="size-4 animate-spin" />
              <Building2 v-else class="size-4" /> {{ t('Войти через Microsoft') }} </Button>
          </template>

          <!-- CalDAV / Yandex / ICS: URL + логин/пароль -->
          <template v-else>
            <div class="space-y-1.5">
              <Label for="ca-name" class="text-xs text-muted-foreground">{{ t('Название') }}</Label>
              <Input id="ca-name" v-model="form.name" :placeholder="t('Например: Рабочий')" />
            </div>

            <div class="space-y-1.5">
              <Label for="ca-url" class="text-xs text-muted-foreground">{{ t('URL календаря') }}</Label>
              <Input id="ca-url" v-model="form.url" type="url" :placeholder="urlPlaceholder" />
              <p v-if="form.url.trim() && !credentialValid" class="text-xs text-destructive">
                {{ t('Укажите корректный URL (http/https).') }}
              </p>
            </div>

            <div class="grid grid-cols-2 gap-2">
              <div class="space-y-1.5">
                <Label for="ca-user" class="text-xs text-muted-foreground">{{ t('Логин') }}</Label>
                <Input id="ca-user" v-model="form.username" autocomplete="off" :placeholder="t('логин')" />
              </div>
              <div class="space-y-1.5">
                <Label for="ca-pass" class="text-xs text-muted-foreground">{{ t('Пароль') }}</Label>
                <Input id="ca-pass" v-model="form.password" type="password" autocomplete="new-password" :placeholder="t('пароль / app-password')" />
              </div>
            </div>

            <div class="space-y-1.5">
              <Label class="text-xs text-muted-foreground">{{ t('Цвет') }}</Label>
              <div class="flex flex-wrap gap-1.5">
                <Button
                  v-for="c in COLOR_OPTIONS"
                  :key="c"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="size-6 rounded-full border-0 p-0 ring-offset-2 ring-offset-background transition-transform hover:scale-110"
                  :class="form.color === c ? 'ring-2 ring-foreground' : ''"
                  :aria-pressed="form.color === c"
                  :style="{ background: c }"
                  :title="c"
                  :aria-label="t('Цвет {v0}', { v0: c })"
                  @click="form.color = c"
                />
              </div>
            </div>

            <Banner tone="info" class="px-2.5 py-2 text-xs">
              {{ t('Только чтение событий. Для Яндекс/iCloud используйте пароль приложения (app-password).') }}
            </Banner>

            <Button type="button" variant="default" size="default" class="w-full" :disabled="!canConnect" @click="connect">
              <Loader2 v-if="connecting" class="size-4 animate-spin" />
              <Link2 v-else class="size-4" /> {{ t('Подключить') }} </Button>
          </template>
        </section>
      </div>
    
</template>

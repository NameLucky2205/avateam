<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { applyOwnProfileChange, currentUser, token } from '../auth';
import { resetToDefaultLocale, setLocale, t, type Locale } from '../i18n';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ChevronRight, Loader2 } from '@/components/icons';
import HolidayEditor from '../holidays/HolidayEditor.vue';
import { activeHoliday, holidayState } from '../holidays/state';
import AvatarEditor from './AvatarEditor.vue';
import type { AvatarProfile } from './user-avatar-state';
import { userProfileApi, type OwnProfile, type OwnProfilePatch } from './user-profile-api';

const props = defineProps<{ initialHoliday?: boolean }>();
const emit = defineEmits<{ close: []; profile: [] }>();
// Из уведомления открываем только оформление. При переходе из профиля
// сохраняем его черновик и возвращаемся к нему после редактирования.
const section = ref<'profile' | 'holiday' | 'direct'>(props.initialHoliday && activeHoliday.value ? 'direct' : 'profile');
const profile = ref<OwnProfile | null>(null);
const form = reactive({ name: '', surname: '', email: '', description: '', phone: '', jobTitle: '', department: '', locale: 'default' as 'default' | Locale });
const currentPassword = ref('');
const loading = ref(false);
const saving = ref(false);
const loadError = ref('');
const saveError = ref('');
const notice = ref('');
const avatarBusy = ref(false);
const avatarPending = ref(false);
let generation = 0;
let loadController: AbortController | undefined;
let saveController: AbortController | undefined;

const busy = computed(() => saving.value || avatarBusy.value);
const displayName = computed(() => [form.name, form.surname].map((part) => part.trim()).filter(Boolean).join(' ') || profile.value?.login || t('Пользователь'));
const emailValid = computed(() => !form.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(form.email.trim()));
const normalizedProfileEmail = computed(() => (profile.value?.email ?? '').trim().toLowerCase() || null);
const normalizedFormEmail = computed(() => form.email.trim().toLowerCase() || null);
const emailChanged = computed(() => !!profile.value && normalizedFormEmail.value !== normalizedProfileEmail.value);
const normalizedProfileLocale = computed<Locale | null>(() => (profile.value?.locale === 'ru' || profile.value?.locale === 'en' ? profile.value.locale : null));
const normalizedFormLocale = computed<Locale | null>(() => (form.locale === 'ru' || form.locale === 'en' ? form.locale : null));
const localeChanged = computed(() => !!profile.value && normalizedFormLocale.value !== normalizedProfileLocale.value);
const valid = computed(() => form.name.trim().length > 0 && form.name.trim().length <= 100 && form.surname.trim().length <= 100
  && form.email.trim().length <= 254 && emailValid.value && form.description.trim().length <= 2000
  && form.phone.trim().length <= 50 && form.jobTitle.trim().length <= 200 && form.department.trim().length <= 200
  && (!emailChanged.value || currentPassword.value.length > 0));
function payload(): OwnProfilePatch {
  const cur = profile.value;
  const next: OwnProfilePatch = {};
  if (!cur) return next;
  const name = form.name.trim();
  const surname = form.surname.trim();
  const description = form.description.trim();
  const phone = form.phone.trim();
  const jobTitle = form.jobTitle.trim();
  const department = form.department.trim();
  if (name !== (cur.name ?? '')) next.name = name;
  if (surname !== (cur.surname ?? '')) next.surname = surname;
  if (emailChanged.value) {
    next.email = form.email.trim() || null;
    if (currentPassword.value) next.currentPassword = currentPassword.value;
  }
  if (description !== (cur.description ?? '')) next.description = description;
  if (phone !== (cur.phone ?? '')) next.phone = phone;
  if (jobTitle !== (cur.jobTitle ?? '')) next.jobTitle = jobTitle;
  if (department !== (cur.department ?? '')) next.department = department;
  if (localeChanged.value) next.locale = normalizedFormLocale.value;
  return next;
}
const dirty = computed(() => {
  if (!profile.value) return false;
  return Object.keys(payload()).some((key) => key !== 'currentPassword');
});
const canSave = computed(() => !!profile.value && valid.value && dirty.value && !loading.value && !loadError.value && !busy.value && !avatarPending.value);
watch(form, () => { if (dirty.value) { notice.value = ''; saveError.value = ''; } });
watch(emailChanged, (changed) => { if (!changed) currentPassword.value = ''; });
watch(currentPassword, () => { if (saveError.value) saveError.value = ''; });
function message(error: unknown): string { return error instanceof Error ? error.message : t('Не удалось сохранить профиль. Повторите попытку.'); }
function matches(ticket: number, userId: number, sessionToken: string): boolean {
  return ticket === generation && currentUser.value?.id === userId && token.value === sessionToken;
}
function newestPhoto(next: OwnProfile): OwnProfile {
  const candidates = [profile.value, currentUser.value?.id === next.id ? currentUser.value : null];
  for (const candidate of candidates) {
    if (candidate && (candidate.avatarVersion ?? 0) > next.avatarVersion) {
      next = { ...next, avatarUrl: candidate.avatarUrl ?? null, avatarVersion: candidate.avatarVersion ?? 0 };
    }
  }
  return next;
}
function fill(next: OwnProfile): void {
  profile.value = newestPhoto(next);
  currentPassword.value = '';
  Object.assign(form, {
    name: next.name, surname: next.surname, email: next.email ?? '', description: next.description,
    phone: next.phone, jobTitle: next.jobTitle, department: next.department,
    locale: next.locale === 'ru' || next.locale === 'en' ? next.locale : 'default',
  });
}
async function load(): Promise<void> {
  const userId = currentUser.value?.id;
  const sessionToken = token.value;
  if (!userId || !sessionToken) return;
  const ticket = ++generation;
  loadController?.abort();
  loadController = new AbortController();
  loading.value = true; loadError.value = ''; saveError.value = ''; notice.value = '';
  try {
    const next = await userProfileApi.get(loadController.signal);
    if (!matches(ticket, userId, sessionToken)) return;
    if (next.id !== userId) throw new Error(t('Не удалось загрузить ваш профиль. Обновите страницу и повторите попытку.'));
    fill(next);
  } catch (error) {
    if (matches(ticket, userId, sessionToken)) loadError.value = message(error);
  } finally {
    if (matches(ticket, userId, sessionToken)) loading.value = false;
  }
}
async function save(): Promise<void> {
  const userId = currentUser.value?.id;
  const sessionToken = token.value;
  if (!canSave.value || !userId || !sessionToken) return;
  const ticket = generation;
  const didChangeLocale = localeChanged.value;
  const requestedLocale = normalizedFormLocale.value;
  saveController = new AbortController();
  saving.value = true; saveError.value = ''; notice.value = '';
  try {
    const next = await userProfileApi.update(payload(), saveController.signal);
    if (!matches(ticket, userId, sessionToken)) return;
    if (next.id !== userId) throw new Error(t('Не удалось подтвердить сохранение вашего профиля. Обновите страницу.'));
    fill(next);
    applyOwnProfileChange(profile.value!, sessionToken);
    if (didChangeLocale) {
      const effectiveLocale = next.locale !== undefined ? next.locale : requestedLocale;
      if (effectiveLocale === 'ru' || effectiveLocale === 'en') {
        await setLocale(effectiveLocale, { persistRemote: false });
      } else {
        await resetToDefaultLocale();
      }
      if (!matches(ticket, userId, sessionToken)) return;
    }
    notice.value = t('Данные профиля сохранены');
  } catch (error) {
    if (matches(ticket, userId, sessionToken)) saveError.value = message(error);
  } finally {
    if (matches(ticket, userId, sessionToken)) saving.value = false;
  }
}
function avatarChanged(photo: AvatarProfile): void {
  if (profile.value?.id === photo.userId && photo.avatarVersion >= profile.value.avatarVersion) {
    profile.value = { ...profile.value, avatarUrl: photo.avatarUrl, avatarVersion: photo.avatarVersion };
  }
}
function close() { if (!busy.value) emit('close'); }
function showProfile() {
  if (section.value === 'direct') {
    emit('profile');
    void load();
  }
  section.value = 'profile';
}
function closeHoliday() {
  if (section.value === 'direct') close();
  else showProfile();
}
watch(() => activeHoliday.value?.id, () => {
  if (section.value !== 'profile') closeHoliday();
});
function onOpenChange(open: boolean) { if (!open) close(); }
function preventWhileBusy(event: Event) { if (busy.value) event.preventDefault(); }
watch([() => currentUser.value?.id, () => token.value], () => {
  generation++; loadController?.abort(); saveController?.abort();
  profile.value = null; loading.value = false; saving.value = false; loadError.value = ''; saveError.value = ''; notice.value = '';
  avatarBusy.value = false; avatarPending.value = false;
  currentPassword.value = '';
  Object.assign(form, { name: '', surname: '', email: '', description: '', phone: '', jobTitle: '', department: '', locale: 'default' as 'default' | Locale });
  if (section.value !== 'direct') void load();
}, { immediate: true });
onBeforeUnmount(() => { generation++; loadController?.abort(); saveController?.abort(); });
</script>

<template>
  <HolidayEditor
    v-if="section !== 'profile' && activeHoliday && holidayState"
    :key="activeHoliday.id" :theme="activeHoliday" :state="holidayState" personal
    @profile="showProfile" @close="closeHoliday"
  />
  <Dialog v-else :open="true" @update:open="onOpenChange">
    <DialogContent class="flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl" @escape-key-down="preventWhileBusy" @interact-outside="preventWhileBusy">
      <DialogHeader class="shrink-0 border-b px-6 py-5 pr-12">
        <DialogTitle>{{ t('Мой профиль') }}</DialogTitle>
        <DialogDescription>{{ t('Ваше фото, личные данные и адрес для входа и уведомлений.') }}</DialogDescription>
      </DialogHeader>
      <div v-if="loading" class="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground" role="status"><Loader2 class="size-4 animate-spin" /> {{ t('Загружаем профиль…') }}</div>
      <div v-else-if="loadError" class="p-6">
        <Banner tone="danger">
          {{ loadError }}
          <template #actions>
            <Button type="button" variant="outline" size="sm" @click="load">{{ t('Повторить загрузку') }}</Button>
          </template>
        </Banner>
      </div>
      <div v-else-if="profile && currentUser" class="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
        <Button
          v-if="activeHoliday"
          type="button"
          variant="outline"
          size="default"
          :disabled="busy || avatarPending"
          class="h-auto w-full justify-start gap-3 whitespace-normal p-3 text-left font-normal shadow-none motion-safe:active:translate-y-0"
          @click="section = 'holiday'"
        >
          <span class="grid size-10 shrink-0 place-items-center rounded-lg text-xl" :style="{ backgroundColor: activeHoliday.color + '20' }" aria-hidden="true">{{ activeHoliday.icon }}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-semibold">{{ t('Праздничное оформление') }}</span>
            <span class="block truncate text-xs text-muted-foreground">{{ activeHoliday.title }}</span>
          </span>
          <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
        <section class="space-y-3 rounded-lg border p-4" :aria-label="t('Фотография профиля')">
          <h3 class="text-sm font-semibold">{{ t('Фотография') }}</h3>
          <AvatarEditor :key="profile.id" :user-id="profile.id" :name="displayName" :avatar-url="profile.avatarUrl" :avatar-version="profile.avatarVersion" :disabled="saving" @busy="avatarBusy = $event" @pending="avatarPending = $event" @changed="avatarChanged" />
        </section>
        <form id="my-profile-form" class="space-y-4 rounded-lg border p-4" @submit.prevent="save">
          <h3 class="text-sm font-semibold">{{ t('Личные данные') }}</h3>
          <fieldset class="min-w-0 space-y-4 border-0 p-0" :disabled="busy">
            <div class="grid gap-3 sm:grid-cols-2">
              <div class="space-y-1.5"><Label for="mp-name">{{ t('Имя') }}</Label><Input id="mp-name" v-model="form.name" autocomplete="given-name" maxlength="100" required /><p v-if="!form.name.trim()" class="text-xs text-destructive">{{ t('Укажите имя.') }}</p></div>
              <div class="space-y-1.5"><Label for="mp-surname">{{ t('Фамилия') }}</Label><Input id="mp-surname" v-model="form.surname" autocomplete="family-name" maxlength="100" /></div>
            </div>
            <div class="space-y-1.5"><Label for="mp-login">{{ t('Логин') }}</Label><Input id="mp-login" :model-value="profile.login" readonly /><p class="text-xs text-muted-foreground">{{ t('Логин задаётся при создании учётной записи и не меняется.') }}</p></div>
            <div class="grid gap-3 sm:grid-cols-2">
              <div class="space-y-1.5"><Label for="mp-job-title">{{ t('Должность') }}</Label><Input id="mp-job-title" v-model="form.jobTitle" autocomplete="organization-title" maxlength="200" :placeholder="t('Например, руководитель поддержки')" /></div>
              <div class="space-y-1.5"><Label for="mp-department">{{ t('Отдел') }}</Label><Input id="mp-department" v-model="form.department" maxlength="200" :placeholder="t('Например, поддержка клиентов')" /></div>
            </div>
            <h4 class="border-t pt-4 text-sm font-semibold">{{ t('Контакты') }}</h4>
            <div class="space-y-1.5"><Label for="mp-email">E-mail</Label><Input id="mp-email" v-model="form.email" type="email" autocomplete="email" maxlength="254" placeholder="name@example.com" /><p class="text-xs text-muted-foreground">{{ t('Адрес для входа и уведомлений. Внутренний почтовый ящик настраивается отдельно администратором.') }}</p><p v-if="!emailValid" class="text-xs text-destructive">{{ t('Проверьте адрес электронной почты.') }}</p></div>
            <div v-if="emailChanged" class="space-y-1.5"><Label for="mp-current-password">{{ t('Текущий пароль') }}</Label><Input id="mp-current-password" v-model="currentPassword" type="password" autocomplete="current-password" maxlength="256" required /><p class="text-xs text-muted-foreground">{{ t('Для смены e-mail подтвердите текущий пароль. Остальные активные сессии будут завершены.') }}</p></div>
            <div class="space-y-1.5"><Label for="mp-phone">{{ t('Рабочий телефон') }}</Label><Input id="mp-phone" v-model="form.phone" type="tel" autocomplete="tel" maxlength="50" placeholder="+7 …" /></div>
            <h4 class="border-t pt-4 text-sm font-semibold">{{ t('О себе') }}</h4>
            <div class="space-y-1.5"><Label for="mp-description">{{ t('Описание') }}</Label><textarea id="mp-description" v-model="form.description" rows="3" maxlength="2000" class="w-full rounded-md border border-control bg-transparent px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" :placeholder="t('Чем занимаетесь и за что отвечаете')" /></div>
            <h4 class="border-t pt-4 text-sm font-semibold">{{ t('Язык интерфейса') }}</h4>
            <div class="space-y-1.5">
              <Label for="mp-locale">{{ t('Язык') }}</Label>
              <Select
                :model-value="form.locale"
                :disabled="busy"
                @update:model-value="(v) => { form.locale = v === 'ru' || v === 'en' ? v : 'default'; }"
              >
                <SelectTrigger id="mp-locale" class="w-full sm:w-64" data-test="profile-locale-select">
                  <SelectValue :placeholder="t('По умолчанию (система)')" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">{{ t('По умолчанию (система)') }}</SelectItem>
                  <SelectItem value="en">{{ t('Английский') }}</SelectItem>
                  <SelectItem value="ru">{{ t('Русский') }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </fieldset>
          <p class="text-xs text-muted-foreground">{{ t('Личные данные и контакты применятся кнопкой «Сохранить данные». Роль и права доступа настраивает администратор.') }}</p>
          <Banner v-if="saveError" tone="danger">{{ saveError }}</Banner>
          <p v-if="notice" class="text-sm text-muted-foreground" role="status">{{ notice }}</p>
          <p v-if="dirty" class="text-xs text-muted-foreground">{{ t('Есть несохранённые изменения.') }}</p>
        </form>
      </div>
      <p v-else class="p-6 text-sm text-muted-foreground">{{ t('Для изменения профиля войдите в TeamERP.') }}</p>
      <DialogFooter class="static mx-0 shrink-0 px-6 py-4">
        <p v-if="avatarPending" class="mr-auto self-center text-xs text-muted-foreground">{{ t('Сначала сохраните фото или отмените его выбор.') }}</p>
        <Button type="button" variant="outline" size="default" :disabled="busy" @click="close">{{ dirty || avatarPending ? t('Отмена') : t('Закрыть') }}</Button>
        <Button type="submit" form="my-profile-form" variant="default" size="default" :disabled="!canSave"><Loader2 v-if="saving" class="size-4 animate-spin" /> {{ t('Сохранить данные') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

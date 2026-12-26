<script setup lang="ts">
// Подраздел «Параметры почты»: чтение/вид, создание/отправка, подпись, автоответ,
// уведомления. Переиспользует существующие компоненты настроек почты и стор
// useMailSettings (тот же источник правды, что и шестерёнка внутри модуля «Почта»).
import { onMounted, reactive, ref } from 'vue';
import { useMailSettings, DEFAULT_MAIL_SETTINGS } from '../../mail/use-mail-settings';
import { toDraft, toInput, type MailSettingsDraft } from '../../mail/settings/mail-settings-draft';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { toast } from '@/components/ui/sonner';
import { Loader2, Save } from '@/components/icons';
import MailSettingsGeneral from '../../mail/settings/MailSettingsGeneral.vue';
import MailSettingsView from '../../mail/settings/MailSettingsView.vue';
import MailSettingsSending from '../../mail/settings/MailSettingsSending.vue';
import MailSettingsAutoReply from '../../mail/settings/MailSettingsAutoReply.vue';
import MailSettingsNotifications from '../../mail/settings/MailSettingsNotifications.vue';
import { t } from '@/i18n';

const store = useMailSettings();
const { loading, saving, loadError } = store;

const draft = reactive<MailSettingsDraft>(toDraft(DEFAULT_MAIL_SETTINGS));
const email = ref('');
type MailTab = 'view' | 'sending' | 'signature' | 'autoreply' | 'notifications';

const MAIL_TABS: ReadonlyArray<SegmentedOption<MailTab>> = [
  { value: 'view', label: t('Чтение') },
  { value: 'sending', label: t('Отправка') },
  { value: 'signature', label: t('Подпись') },
  { value: 'autoreply', label: t('Автоответ') },
  { value: 'notifications', label: t('Уведомления') },
];

const activeTab = ref<MailTab>('view');

function resetFromStore(): void {
  const s = store.settings.value;
  email.value = s.email;
  Object.assign(draft, toDraft(s));
}

async function reload(): Promise<void> {
  await store.loadSettings();
  resetFromStore();
}

onMounted(() => { void reload(); });

async function save(): Promise<void> {
  if (saving.value || loading.value) return;
  try {
    await store.save(toInput(draft));
    toast.success(t('Параметры почты сохранены'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить параметры'));
  }
}
</script>

<template>
  <div class="grid gap-4">
    <div v-if="loading" class="grid place-items-center py-10 text-muted-foreground">
      <Loader2 class="size-6 animate-spin" />
    </div>

    <Banner v-else-if="loadError" tone="danger" :title="t('Не удалось загрузить параметры')">
      {{ loadError }}
      <template #actions>
        <Button type="button" variant="destructive-soft" size="xs" @click="reload">{{ t('Повторить') }}</Button>
      </template>
    </Banner>

    <template v-else>
      <!--
        Вкладки сделаны через SegmentedControl (mode="tab"), а не через Tabs:
        переключение зависит только от реактивного activeTab и даёт полную
        клавиатурную навигацию по ролям tablist/tab.
      -->
      <SegmentedControl
        v-model="activeTab"
        :options="MAIL_TABS"
        mode="tab"
        size="default"
        full-width
        :aria-label="t('Разделы параметров почты')"
      />

      <div class="mt-4 min-h-[260px]">
        <MailSettingsView v-if="activeTab === 'view'" :draft="draft" />
        <MailSettingsSending v-else-if="activeTab === 'sending'" :draft="draft" />
        <MailSettingsGeneral v-else-if="activeTab === 'signature'" :draft="draft" :email="email" />
        <MailSettingsAutoReply v-else-if="activeTab === 'autoreply'" :draft="draft" />
        <MailSettingsNotifications v-else :draft="draft" />
      </div>

      <div class="flex justify-end border-t pt-3">
        <Button type="button" variant="default" size="sm" :disabled="saving" @click="save">
          <Loader2 v-if="saving" class="size-4 animate-spin" />
          <Save v-else class="size-4" /> {{ t('Сохранить') }} </Button>
      </div>
    </template>
  </div>
</template>

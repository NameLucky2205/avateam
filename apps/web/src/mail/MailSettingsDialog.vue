<script setup lang="ts">
// Многотабовый диалог настроек почты уровня Gmail/Outlook. Вкладки: Общие, Вид,
// Отправка, Автоответ, Уведомления. Источник применяемых настроек — singleton-стор
// useMailSettings(); диалог редактирует ЛОКАЛЬНЫЙ reactive-черновик (toDraft) и
// сохраняет через store.save (toInput) → toast → закрытие. Иммутабельность: общий
// стор меняется только в save(); черновик — локальная UI-копия. Строгий TS, без any.
import { reactive, ref, watch } from 'vue';
import { useMailSettings, DEFAULT_MAIL_SETTINGS } from './use-mail-settings';
import {
  toDraft, toInput, type MailSettingsDraft,
} from './settings/mail-settings-draft';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import {
  Tabs, TabsList, TabsTrigger, TabsContent,
} from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import {
  Settings, Loader2, Save, AlertCircle,
} from '@/components/icons';
import MailSettingsGeneral from './settings/MailSettingsGeneral.vue';
import MailSettingsView from './settings/MailSettingsView.vue';
import MailSettingsSending from './settings/MailSettingsSending.vue';
import MailSettingsAutoReply from './settings/MailSettingsAutoReply.vue';
import MailSettingsNotifications from './settings/MailSettingsNotifications.vue';
import MailSettingsRules from './settings/MailSettingsRules.vue';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean }>();

const emit = defineEmits<{ (e: 'update:open', v: boolean): void }>();

const settingsStore = useMailSettings();
const { loading, saving, loadError } = settingsStore;

// Локальный редактируемый черновик (reactive); инициализируется снимком настроек.
const draft = reactive<MailSettingsDraft>(toDraft(DEFAULT_MAIL_SETTINGS));
const email = ref('');
const activeTab = ref<'general' | 'view' | 'sending' | 'autoreply' | 'notifications' | 'rules'>('general');

function resetDraftFromStore(): void {
  const s = settingsStore.settings.value;
  email.value = s.email;
  Object.assign(draft, toDraft(s));
}

// При открытии: грузим настройки (один раз), затем заполняем черновик из стора.
async function openAndLoad(): Promise<void> {
  activeTab.value = 'general';
  await settingsStore.loadSettings();
  resetDraftFromStore();
}

watch(
  () => props.open,
  (open) => {
    if (open) void openAndLoad();
  },
  { immediate: true },
);

function close(): void {
  emit('update:open', false);
}

function onOpenChange(v: boolean): void {
  if (saving.value) return; // не закрываем во время сохранения
  emit('update:open', v);
}

async function save(): Promise<void> {
  if (saving.value || loading.value) return;
  try {
    await settingsStore.save(toInput(draft));
    toast.success(t('Настройки сохранены'));
    close();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить настройки'));
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <DialogContent class="flex max-h-[88vh] w-[min(48rem,calc(100vw-2rem))] max-w-none flex-col gap-0 overflow-hidden p-0" :description="t('Настройки почтового ящика')">
      <DialogHeader class="shrink-0 px-6 pb-3 pt-6">
        <DialogTitle class="flex items-center gap-2">
          <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Settings class="size-4" />
          </span> {{ t('Настройки почты') }} </DialogTitle>
        <DialogDescription> {{ t('Имя, подпись, вид списка, правила отправки, автоответ и уведомления.') }} </DialogDescription>
      </DialogHeader>

      <!-- загрузка -->
      <div v-if="loading" class="grid min-h-0 flex-1 place-items-center py-12 text-muted-foreground">
        <Loader2 class="size-6 animate-spin" />
      </div>

      <!-- ошибка загрузки -->
      <div
        v-else-if="loadError"
        class="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive"
      >
        <AlertCircle class="mt-0.5 size-4 shrink-0" />
        <div class="min-w-0 flex-1">
          <p class="font-medium">{{ t('Не удалось загрузить настройки') }}</p>
          <p class="mt-0.5 text-xs text-destructive/80">{{ loadError }}</p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="mt-2 border-destructive/40 bg-transparent text-[var(--tone-danger-fg)] hover:bg-destructive/10"
            @click="openAndLoad"
          > {{ t('Повторить') }} </Button>
        </div>
      </div>

      <!-- вкладки -->
      <Tabs v-else v-model="activeTab" class="flex min-h-0 w-full flex-1 flex-col px-6">
        <TabsList class="flex w-full shrink-0 justify-start gap-1 overflow-x-auto">
          <TabsTrigger value="general">{{ t('Общие') }}</TabsTrigger>
          <TabsTrigger value="view">{{ t('Вид') }}</TabsTrigger>
          <TabsTrigger value="sending">{{ t('Отправка') }}</TabsTrigger>
          <TabsTrigger value="autoreply">{{ t('Автоответ') }}</TabsTrigger>
          <TabsTrigger value="notifications">{{ t('Уведомления') }}</TabsTrigger>
          <TabsTrigger value="rules">{{ t('Правила') }}</TabsTrigger>
        </TabsList>

        <div class="-mx-1 mt-4 min-h-0 flex-1 overflow-y-auto px-1 pt-1 pb-4">
          <TabsContent value="general"><MailSettingsGeneral :draft="draft" :email="email" /></TabsContent>
          <TabsContent value="view"><MailSettingsView :draft="draft" /></TabsContent>
          <TabsContent value="sending"><MailSettingsSending :draft="draft" /></TabsContent>
          <TabsContent value="autoreply"><MailSettingsAutoReply :draft="draft" /></TabsContent>
          <TabsContent value="notifications"><MailSettingsNotifications :draft="draft" /></TabsContent>
          <TabsContent value="rules"><MailSettingsRules /></TabsContent>
        </div>
      </Tabs>

      <div class="flex shrink-0 flex-wrap justify-end gap-2 border-t bg-background px-6 py-4">
        <Button variant="outline" :disabled="saving" @click="close">{{ t('Отмена') }}</Button>
        <Button :disabled="saving || loading || loadError != null" @click="save">
          <Loader2 v-if="saving" class="size-4 animate-spin" />
          <Save v-else class="size-4" /> {{ t('Сохранить') }} </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>

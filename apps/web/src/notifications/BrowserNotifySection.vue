<script setup lang="ts">
// Тумблер «Уведомления в браузере» (жучок №77). Живёт в настройках
// уведомлений — и в разделе «Настройки», и во вкладке колокольчика.
// Разрешение браузера запрашивается только здесь, по нажатию.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Loader2, MonitorSmartphone } from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Switch } from '@/components/ui/switch';
import {
  browserNotifyEnabled, browserNotifyPermission, disableBrowserNotify, enableBrowserNotify,
  refreshBrowserPermission,
} from './browser-notify-runtime';
import { t } from '@/i18n';

const busy = ref(false);

/** Включено по-настоящему: и тумблер, и разрешение браузера. */
const isOn = computed(() => browserNotifyEnabled.value && browserNotifyPermission.value === 'granted');
const isUnsupported = computed(() => browserNotifyPermission.value === 'unsupported');
const isDenied = computed(() => browserNotifyPermission.value === 'denied');
/** Тумблер включали, а разрешение потом отозвали в настройках сайта. */
const isRevoked = computed(() => browserNotifyEnabled.value && browserNotifyPermission.value !== 'granted');

async function toggle(): Promise<void> {
  if (busy.value) return;
  if (isOn.value) {
    disableBrowserNotify();
    return;
  }
  busy.value = true;
  try {
    await enableBrowserNotify();
  } finally {
    busy.value = false;
  }
}

// Разрешение меняют в настройках сайта, не трогая страницу: перечитываем,
// когда человек возвращается в окно, — подсказка про запрет исчезнет сама.
function onFocus(): void {
  refreshBrowserPermission();
}
onMounted(() => {
  refreshBrowserPermission();
  window.addEventListener('focus', onFocus);
});
onBeforeUnmount(() => window.removeEventListener('focus', onFocus));
</script>

<template>
  <section class="border-t px-3 py-2.5">
    <div class="flex items-start justify-between gap-3">
      <span class="flex min-w-0 items-start gap-2">
        <MonitorSmartphone class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span class="min-w-0">
          <span class="block text-sm font-medium text-foreground">{{ t('Уведомления в браузере') }}</span>
          <span class="mt-0.5 block text-xs leading-snug text-muted-foreground"> {{ t('Разрешите показ выбранных выше событий на этом устройстве. Вкладка Team ERP должна оставаться открытой, в том числе в фоне.') }} </span>
        </span>
      </span>
      <Switch
        :model-value="isOn"
        :aria-label="t('Уведомления в браузере')"
        :disabled="busy || isUnsupported"
        class="mt-0.5"
        @update:model-value="toggle"
      />
    </div>

    <p v-if="busy" class="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 class="size-3.5 animate-spin" /> {{ t('Ответьте на запрос браузера вверху окна') }} </p>
    <p v-else-if="isUnsupported" class="mt-2 text-xs text-muted-foreground"> {{ t('Этот браузер не умеет показывать уведомления для сайта. Откройте Team ERP в Chrome, Яндекс Браузере, Edge, Firefox или Safari по адресу с https.') }} </p>
    <Banner v-else-if="isDenied" tone="danger" class="mt-2 px-2.5 py-2">
      <template v-if="isRevoked">{{ t('Уведомления включены, но браузер их сейчас запрещает.') }}</template>
      <template v-else>{{ t('Браузер запретил уведомления для этого сайта.') }}</template> {{ t('Чтобы разрешить: щёлкните значок слева от адреса сайта (замок или ползунки) → «Уведомления» → «Разрешить», затем вернитесь сюда и включите тумблер.') }} </Banner>
  </section>
</template>

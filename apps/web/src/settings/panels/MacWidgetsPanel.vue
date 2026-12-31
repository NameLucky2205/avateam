<script setup lang="ts">
// Виджеты AVATEAM для рабочего стола Mac: страница установки в личных
// настройках. Само приложение раздаётся статикой (/widgets/AvateamWidgets.zip,
// universal x86_64+arm64), исходники — apps/mac-widgets. Приложение подписано
// ad-hoc (без сертификата Apple), поэтому основной путь установки — команда
// терминала: она снимает карантин Gatekeeper, кладёт в /Applications и запускает.
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { Check, Copy, Download, Monitor } from '@/components/icons';
import { t } from '@/i18n';

const installCommand = computed<string>(
  () => `curl -fsSL ${window.location.origin}/widgets/install.sh | bash`
);
const zipUrl = computed<string>(() => `${window.location.origin}/widgets/AvateamWidgets.zip`);
const copied = ref(false);
const bundleState = ref<'checking' | 'available' | 'unavailable'>('checking');
let probeController: AbortController | null = null;

onMounted(async () => {
  probeController = new AbortController();
  const { signal } = probeController;
  try {
    const res = await fetch(zipUrl.value, {
      method: 'HEAD',
      cache: 'no-cache',
      credentials: 'omit',
      signal,
    });
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const isHtmlFallback = contentType.includes('text/html');
    if (!signal.aborted) {
      bundleState.value = res.ok && !isHtmlFallback ? 'available' : 'unavailable';
    }
  } catch {
    if (!signal.aborted) {
      bundleState.value = 'unavailable';
    }
  }
});

onUnmounted(() => {
  probeController?.abort();
  probeController = null;
});

async function copyCommand(): Promise<void> {
  try {
    await navigator.clipboard.writeText(installCommand.value);
    copied.value = true;
    toast.success(t('Команда скопирована — вставьте её в Терминал'));
    setTimeout(() => { copied.value = false; }, 2000);
  } catch {
    toast.error(t('Не удалось скопировать — выделите команду вручную'));
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex items-start gap-3">
      <Monitor class="mt-0.5 size-8 shrink-0 text-muted-foreground" />
      <p class="text-xs leading-relaxed text-muted-foreground"> {{ t('Две карточки на рабочем столе Mac — «Мои задачи» и «Почта»: данные из Team ERP, обновление раз в минуту, уведомления о новых задачах. Клик по задаче или письму открывает их здесь, в веб-версии. Вход — вашим обычным логином и паролем Team ERP.') }} </p>
    </div>

    <p v-if="bundleState === 'checking'" class="text-xs text-muted-foreground">
      {{ t('Проверяем доступность дистрибутива…') }}
    </p>

    <Banner
      v-else-if="bundleState === 'unavailable'"
      tone="info"
      :title="t('Дистрибутив виджетов не опубликован на этом сервере')"
    >
      {{ t('Приложение виджетов для macOS собирается отдельно. Чтобы включить скачивание здесь, соберите и разместите файл AvateamWidgets.zip в каталоге статики /widgets/ этого сервера.') }}
    </Banner>

    <template v-else>
      <div class="flex flex-col gap-2 rounded-lg border border-border p-3">
        <div class="text-sm font-medium">{{ t('Установка (Терминал)') }}</div>
        <p class="text-xs text-muted-foreground"> {{ t('Откройте Терминал (⌘+пробел → «Терминал»), вставьте команду и нажмите Enter. Команда скачает приложение, установит его в «Программы» и запустит. Обновление — та же команда.') }} </p>
        <div class="flex items-center gap-2">
          <code class="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1.5 text-xs">{{ installCommand }}</code>
          <Button size="sm" variant="outline" class="shrink-0 gap-1.5" @click="copyCommand">
            <Check v-if="copied" class="size-4 text-status-success-fg" />
            <Copy v-else class="size-4" /> {{ t('Скопировать') }} </Button>
        </div>
      </div>

      <div class="flex flex-col gap-2 rounded-lg border border-border p-3">
        <div class="text-sm font-medium">{{ t('Скачать вручную') }}</div>
        <p class="text-xs text-muted-foreground"> {{ t('Архив приложения (Intel и Apple Silicon). macOS пометит скачанное карантином: после распаковки перенесите приложение в «Программы» и откройте через правый клик → «Открыть». Если система всё равно не даёт открыть — используйте команду выше, это надёжнее.') }} </p>
        <div>
          <Button size="sm" variant="outline" class="gap-1.5" as="a" :href="zipUrl" download>
            <Download class="size-4" /> AvateamWidgets.zip
          </Button>
        </div>
      </div>

      <p class="text-xs text-muted-foreground"> {{ t('После первого запуска появится окно входа, а в строке меню — значок ⊞: обновить, показать/скрыть виджеты, автозапуск при входе в macOS. Разрешите уведомления при первом запросе — так вы узнаете о новых задачах сразу.') }} </p>
    </template>
  </div>
</template>

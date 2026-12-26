<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { req } from '@/http';
import { currentUser } from '@/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import PasswordInput from '@/components/PasswordInput.vue';

const loading = ref(true), busy = ref(false), enabled = ref(false);
const password = ref(''), code = ref(''), secret = ref(''), error = ref('');
const recovery = ref<string[]>([]), remaining = ref(0);
async function load(): Promise<void> {
  error.value = '';
  loading.value = true;
  try {
    const status = await req<{ enabled: boolean; recoveryCodesLeft: number }>('/api/auth/two-factor');
    enabled.value = status.enabled;
    remaining.value = status.recoveryCodesLeft;
  } catch (e) { error.value = (e as Error).message; }
  finally { loading.value = false; }
}
async function act(action: 'setup' | 'confirm' | 'disable'): Promise<void> {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try {
    const result = await req<{ secret?: string; recoveryCodes?: string[] }>(`/api/auth/two-factor/${action}`, {
      method: 'POST', body: JSON.stringify({ password: password.value, code: code.value.trim() }),
    });
    if (action === 'setup') { secret.value = result.secret!; code.value = ''; }
    else {
      recovery.value = result.recoveryCodes ?? [];
      secret.value = ''; password.value = ''; code.value = '';
      await load();
    }
  } catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
function downloadCodes(): void {
  const url = URL.createObjectURL(new Blob([`AVATEAM — ${currentUser.value?.login ?? ''}\nРезервные коды входа. Каждый используется один раз. Храните отдельно от пароля.\n\n${recovery.value.join('\n')}\n`], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = 'avateam-recovery-codes.txt'; link.click();
  URL.revokeObjectURL(url);
}
onMounted(load);
</script>

<template>
  <section class="flex max-w-xl flex-col gap-4">
    <p>При входе после пароля потребуется код из приложения аутентификации. Настройка действует только для вашей учётной записи.</p>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-if="loading" role="status">Загрузка…</p>
    <template v-else>
      <p class="font-medium">Двухфакторный вход {{ enabled ? 'включён' : 'выключен' }}</p>
      <p v-if="enabled" class="text-sm text-muted-foreground">Осталось резервных кодов: {{ remaining }}. Для нового набора отключите и заново подключите приложение. После изменения другие ваши сессии завершаются.</p>
      <div v-if="recovery.length" class="flex flex-col gap-3 rounded-lg border p-4">
        <p class="font-medium">Сохраните резервные коды</p>
        <p class="text-sm">Они показываются один раз. Каждый заменяет код приложения при потере телефона. Сохраните их отдельно от пароля до выхода.</p>
        <pre class="select-all overflow-x-auto text-sm">{{ recovery.join('\n') }}</pre>
        <div class="flex gap-2">
          <Button variant="outline" @click="downloadCodes">Скачать коды</Button>
          <Button @click="recovery = []">Коды сохранены</Button>
        </div>
      </div>
      <form v-else class="flex flex-col gap-4" @submit.prevent="act(enabled ? 'disable' : secret ? 'confirm' : 'setup')">
        <div class="flex flex-col gap-1.5">
          <Label for="mfa-password">Текущий пароль</Label>
          <PasswordInput id="mfa-password" v-model="password" autocomplete="current-password" required :disabled="busy" />
        </div>
        <div v-if="secret" class="flex flex-col gap-2 rounded-lg border p-4">
          <p>В приложении аутентификации добавьте учётную запись вручную:</p>
          <p>Название: AVATEAM · {{ currentUser?.login }}</p>
          <Label for="mfa-secret">Ключ настройки</Label>
          <Input id="mfa-secret" :model-value="secret" readonly class="font-mono" />
          <p class="text-xs text-muted-foreground">Тип: по времени (TOTP), 6 цифр, 30 секунд. Введите код приложения ниже в течение 10 минут.</p>
        </div>
        <div v-if="secret || enabled" class="flex flex-col gap-1.5">
          <Label for="mfa-code">{{ enabled ? 'Код приложения или резервный код' : 'Код из приложения' }}</Label>
          <Input id="mfa-code" v-model="code" autocomplete="one-time-code" maxlength="64" required :disabled="busy" />
        </div>
        <Button type="submit" :disabled="busy || !password">{{ busy ? 'Проверка…' : enabled ? 'Отключить двухфакторный вход' : secret ? 'Подтвердить и получить резервные коды' : 'Подключить приложение' }}</Button>
      </form>
    </template>
  </section>
</template>

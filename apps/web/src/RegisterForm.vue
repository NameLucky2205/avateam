<script setup lang="ts">
import { ref } from 'vue';
import { submitSignupRequest } from './auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { MailCheck } from '@/components/icons';
import PasswordInput from './components/PasswordInput.vue';

// Форма ЗАЯВКИ на регистрацию. Самостоятельной регистрации нет: заявку
// рассматривает администратор — одобряет с назначением роли или отклоняет.
// После отправки формы показываем подтверждение, сессия не создаётся.
const PASSWORD_MIN = 10;

const name = ref('');
const surname = ref('');
const email = ref('');
const loginName = ref('');
const password = ref('');
const comment = ref('');
const error = ref('');
const busy = ref(false);
const sent = ref(false);

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  if (!name.value.trim()) {
    error.value = 'Введите имя';
    return;
  }
  if (loginName.value.trim().length < 2) {
    error.value = 'Введите логин (минимум 2 символа)';
    return;
  }
  if (password.value.length < PASSWORD_MIN) {
    error.value = `Пароль должен быть не короче ${PASSWORD_MIN} символов`;
    return;
  }
  busy.value = true;
  try {
    await submitSignupRequest({
      login: loginName.value.trim(),
      password: password.value,
      name: name.value.trim(),
      surname: surname.value.trim() || undefined,
      email: email.value.trim() || undefined,
      comment: comment.value.trim() || undefined,
    });
    sent.value = true;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <!-- Подтверждение: заявка ушла, доступа пока нет — так и говорим. -->
  <div v-if="sent" class="flex flex-col items-center gap-3 py-6 text-center">
    <span class="grid size-12 place-items-center rounded-full bg-primary/10 text-primary">
      <MailCheck class="size-6" />
    </span>
    <p class="font-medium text-foreground">Заявка отправлена</p>
    <p class="text-sm text-muted-foreground">
      Администратор рассмотрит её и выдаст доступ с нужной ролью.
      После одобрения входите со своим логином и паролем.
    </p>
  </div>

  <form v-else class="flex flex-col gap-4" @submit.prevent="submit">
    <div class="grid grid-cols-2 gap-3">
      <div class="flex flex-col gap-1.5">
        <Label for="reg-name">Имя</Label>
        <Input id="reg-name" v-model="name" autocomplete="given-name" placeholder="Иван" autofocus />
      </div>
      <div class="flex flex-col gap-1.5">
        <Label for="reg-surname">Фамилия</Label>
        <Input id="reg-surname" v-model="surname" autocomplete="family-name" placeholder="Петров" />
      </div>
    </div>
    <div class="flex flex-col gap-1.5">
      <Label for="reg-email">E-mail <span class="text-muted-foreground">(для связи, необязательно)</span></Label>
      <Input id="reg-email" v-model="email" type="email" autocomplete="email" placeholder="ivan@example.ru" />
    </div>
    <div class="flex flex-col gap-1.5">
      <Label for="reg-login">Логин</Label>
      <Input id="reg-login" v-model="loginName" autocomplete="username" placeholder="ivan" />
    </div>
    <div class="flex flex-col gap-1.5">
      <Label for="reg-password">Пароль</Label>
      <PasswordInput id="reg-password" v-model="password" autocomplete="new-password" placeholder="••••••••" />
    </div>
    <div class="flex flex-col gap-1.5">
      <Label for="reg-comment">Зачем нужен доступ <span class="text-muted-foreground">(необязательно)</span></Label>
      <Textarea id="reg-comment" v-model="comment" :rows="2" placeholder="Отдел, должность или задача" />
    </div>

    <p v-if="error" class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {{ error }}
    </p>

    <Button type="submit" class="w-full" :disabled="busy">
      {{ busy ? 'Отправляем…' : 'Отправить заявку' }}
    </Button>
  </form>
</template>

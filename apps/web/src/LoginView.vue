<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { login } from './auth';
import { isDark, setThemeMode } from './theme';
import { fetchPublicLocaleConfig } from './i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Moon, Sun } from '@/components/icons';
import AppLogo from '@/components/brand/AppLogo.vue';
import LanguageSwitcher from './components/LanguageSwitcher.vue';
import RegisterForm from './RegisterForm.vue';
import PasswordInput from './components/PasswordInput.vue';
import { t } from '@/i18n';

// Активная вкладка: вход или заявка на регистрацию (одобряет администратор).
const mode = ref<'login' | 'register'>('login');

const loginName = ref('');
const password = ref('');
const requiresTwoFactor = ref(false);
const code = ref('');
const error = ref('');
const busy = ref(false);
watch([loginName, password], () => { requiresTwoFactor.value = false; code.value = ''; });
onMounted(() => { void fetchPublicLocaleConfig(); });

/** Переключаем тему локально без отправки на сервер: пользователь ещё не авторизован. */
function toggleLoginTheme(): void {
  setThemeMode(isDark.value ? 'light' : 'dark', false);
}

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  if (!loginName.value.trim() || !password.value) {
    error.value = t('Введите логин и пароль');
    return;
  }
  busy.value = true;
  try {
    if (requiresTwoFactor.value && !code.value.trim()) {
      error.value = t('Введите код приложения или резервный код');
      return;
    }
    const signedIn = await login(loginName.value.trim(), password.value, code.value.trim());
    if (!signedIn) requiresTwoFactor.value = true;
    else { password.value = ''; code.value = ''; }
    // currentUser выставляется в login(); App.vue реагирует через watch и грузит данные
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="login-stage relative flex min-h-dvh flex-col overflow-x-clip bg-background text-foreground">
    <!--
      Фоновая геометрия повторяет разрезной пик и восходящую орбиту знака V5-B.
      В светлой, тёмной и контрастной (.hc) темах оптика подстраивается автоматически.
    -->
    <div class="pointer-events-none absolute inset-0 overflow-hidden select-none" aria-hidden="true">
      <div class="login-atmosphere absolute inset-x-0 top-0 h-[580px]" />
      <svg
        class="login-orbit-art absolute left-1/2 top-0 h-[640px] w-[1440px] -translate-x-1/2"
        viewBox="0 0 1440 640"
        fill="none"
        preserveAspectRatio="xMidYMin slice"
      >
        <defs>
          <radialGradient id="login-art-fade" cx="50%" cy="22%" r="60%">
            <stop offset="0%" stop-color="white" stop-opacity="1" />
            <stop offset="66%" stop-color="white" stop-opacity="0.42" />
            <stop offset="100%" stop-color="white" stop-opacity="0" />
          </radialGradient>
          <linearGradient id="login-orbit-grad" x1="220" y1="120" x2="1220" y2="420" gradientUnits="userSpaceOnUse">
            <stop offset="0%" class="login-grad-0" />
            <stop offset="50%" class="login-grad-1" />
            <stop offset="100%" class="login-grad-2" />
          </linearGradient>
          <mask id="login-art-mask">
            <rect width="1440" height="640" fill="url(#login-art-fade)" />
          </mask>
        </defs>
        <g mask="url(#login-art-mask)">
          <!-- Архитектурная координатная сетка -->
          <path
            d="M240 0V640M480 0V640M720 0V640M960 0V640M1200 0V640M0 140H1440M0 280H1440M0 420H1440"
            stroke="var(--border)"
            stroke-opacity="0.65"
            stroke-width="1"
          />
          <!-- Силуэт разрезного пика V5-B (две расходящиеся грани + центральный канал) -->
          <path
            d="M424 580L694 56H710V264M1016 580L746 56H730V264"
            stroke="url(#login-orbit-grad)"
            stroke-opacity="0.22"
            stroke-width="1.25"
          />
          <!-- Восходящая орбита (~18°) в единой оптике логотипа -->
          <ellipse
            cx="720"
            cy="275"
            rx="610"
            ry="152"
            transform="rotate(-15 720 275)"
            stroke="url(#login-orbit-grad)"
            stroke-opacity="0.26"
            stroke-width="1.5"
          />
          <ellipse
            cx="720"
            cy="285"
            rx="460"
            ry="108"
            transform="rotate(-15 720 285)"
            stroke="url(#login-orbit-grad)"
            stroke-opacity="0.14"
            stroke-width="1"
            stroke-dasharray="5 7"
          />
        </g>
      </svg>
    </div>

    <!-- Верхняя шапка от y = 0 без рамки: фирменный знак крупнее остального текста -->
    <header class="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between px-6 pt-6 sm:px-10 sm:pt-8">
      <div class="text-xl font-bold tracking-tight text-foreground">
        <AppLogo :size="36" wordmark />
      </div>

      <div class="flex items-center gap-2">
        <LanguageSwitcher size="sm" :persist-remote="false" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-9 border-border/70 bg-card/70 px-3 text-[13px] text-muted-foreground backdrop-blur-sm hover:border-border hover:bg-card hover:text-foreground"
          :aria-label="isDark ? t('Включить светлую тему') : t('Включить тёмную тему')"
          @click="toggleLoginTheme"
        >
          <Sun v-if="isDark" class="size-4" />
          <Moon v-else class="size-4" />
          <span class="hidden sm:inline">{{ isDark ? t('Светлая') : t('Тёмная') }}</span>
        </Button>
      </div>
    </header>

    <!-- Центральная композиция: прямой заголовок H1 + лаконичная рабочая форма -->
    <main class="relative z-10 mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-5 py-6 sm:px-6 sm:py-8">
      <div class="mb-6 w-full text-center sm:mb-7">
        <h1 class="login-display mx-auto max-w-[20ch] text-balance font-semibold tracking-[-0.03em] text-foreground">
          {{ mode === 'register' ? t('Заявка на доступ') : t('Рабочее пространство команды') }}
        </h1>
        <p class="mx-auto mt-2.5 max-w-[44ch] text-balance text-[14px] leading-relaxed text-muted-foreground">
          {{
            mode === 'register'
              ? t('Заполните форму — администратор проверит заявку и назначит роль.')
              : t('Задачи, сделки, почта, календарь и документы в одном окне.')
          }}
        </p>
      </div>

      <section
        :aria-label="t('Авторизация')"
        class="login-panel relative w-full max-w-[416px] overflow-hidden rounded-2xl border border-border bg-card/95 p-6 backdrop-blur-md sm:p-7"
      >
        <!-- Тонкая оптическая линия V5-B по верхнему краю карточки -->
        <div class="login-panel-edge pointer-events-none absolute inset-x-0 top-0 h-[2px]" aria-hidden="true" />

        <Tabs v-model="mode">
          <TabsList class="grid h-10 w-full grid-cols-2 rounded-lg border border-border/50 bg-background/70 p-1 dark:bg-background/80">
            <TabsTrigger value="login" class="h-8 text-[13px]">{{ t('Вход') }}</TabsTrigger>
            <TabsTrigger value="register" class="h-8 text-[13px]">{{ t('Регистрация') }}</TabsTrigger>
          </TabsList>

          <TabsContent value="login" class="mt-5">
            <!-- Корпоративное расширение SecurityAgent перехватывает нативный submit
                 и переотправляет форму через form.submit(), перезагружая /? мимо @submit.prevent.
                 Поэтому кнопка type="button" и Enter на полях зовут submit() напрямую без нативного submit. -->
            <form class="flex flex-col gap-4" action="javascript:void(0)" novalidate @submit.prevent="submit">
              <div class="flex flex-col gap-1.5">
                <Label for="login" class="text-[13px] font-medium">{{ t('Логин или e-mail') }}</Label>
                <Input
                  id="login"
                  v-model="loginName"
                  class="h-10 text-[14px]"
                  autocomplete="username"
                  placeholder="admin"
                  autofocus
                  :disabled="busy"
                  @keydown.enter.prevent="submit"
                />
              </div>

              <div class="flex flex-col gap-1.5">
                <Label for="password" class="text-[13px] font-medium">{{ t('Пароль') }}</Label>
                <PasswordInput
                  id="password"
                  v-model="password"
                  class="h-10 text-[14px]"
                  autocomplete="current-password"
                  placeholder="••••••••"
                  :disabled="busy"
                  @keydown.enter.prevent="submit"
                />
              </div>

              <div v-if="requiresTwoFactor" class="flex flex-col gap-1.5">
                <Label for="two-factor-code" class="text-[13px] font-medium">{{ t('Код приложения или резервный код') }}</Label>
                <Input
                  id="two-factor-code"
                  v-model="code"
                  class="h-10 text-[14px] tabular-nums"
                  autocomplete="one-time-code"
                  maxlength="64"
                  :placeholder="t('Код из приложения')"
                  :disabled="busy"
                  @keydown.enter.prevent="submit"
                />
                <p class="text-[13px] leading-snug text-muted-foreground"> {{ t('Если телефон недоступен, используйте один из сохранённых резервных кодов.') }} </p>
              </div>

              <p
                v-if="error"
                role="alert"
                class="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-[13px] leading-snug text-destructive"
              >
                {{ error }}
              </p>

              <Button
                type="button"
                class="mt-1 h-10 w-full text-[14px] font-medium transition-[background-color,opacity,transform] duration-150"
                :disabled="busy"
                @click="submit"
              >
                {{ busy ? t('Вход…') : t('Войти') }}
              </Button>
            </form>
          </TabsContent>

          <TabsContent value="register" class="mt-5">
            <RegisterForm />
          </TabsContent>
        </Tabs>
      </section>
    </main>

    <!-- Спокойная нижняя строка статуса доступа (не мельче 13px) -->
    <footer class="relative z-10 px-6 pb-6 pt-2 text-center text-[13px] text-muted-foreground">
      {{ mode === 'register' ? t('Заявку рассматривает администратор') : t('Доступ только для сотрудников аккаунта') }}
    </footer>
  </div>
</template>

<style>
.login-stage {
  --login-g0: #5865f2;
  --login-g1: #0095c7;
  --login-g2: #0ea366;
}
html.dark .login-stage {
  --login-g0: #8f98ff;
  --login-g1: #6be4ff;
  --login-g2: #6dffb0;
}

.login-grad-0 { stop-color: var(--login-g0); }
.login-grad-1 { stop-color: var(--login-g1); }
.login-grad-2 { stop-color: var(--login-g2); }

.login-display {
  font-size: clamp(1.75rem, 3.2vw, 2.35rem);
  line-height: 1.08;
}

.login-atmosphere {
  background:
    radial-gradient(620px 340px at 32% -4%, color-mix(in oklab, var(--login-g0) 11%, transparent), transparent 68%),
    radial-gradient(760px 380px at 54% -6%, color-mix(in oklab, var(--login-g1) 10%, transparent), transparent 66%),
    radial-gradient(520px 300px at 76% 4%, color-mix(in oklab, var(--login-g2) 8%, transparent), transparent 70%);
}

.login-panel {
  box-shadow:
    0 1px 2px color-mix(in oklab, var(--foreground) 5%, transparent),
    0 18px 44px -22px color-mix(in oklab, var(--foreground) 16%, transparent);
}

.login-panel-edge {
  background: linear-gradient(90deg, var(--login-g0), var(--login-g1) 50%, var(--login-g2));
  opacity: 0.72;
}

/* В контрастной теме (.hc) убираем декоративную графику, оставляя чистую форму. */
html.hc .login-atmosphere,
html.hc .login-orbit-art,
html.hc .login-panel-edge {
  display: none;
}
</style>

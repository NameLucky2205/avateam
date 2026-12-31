<script setup lang="ts">
import { computed } from 'vue';
import { Sparkles, Moon, EyeOff } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import type { HolidayPreferences, HolidayTheme } from '@avateam/shared';
import { t } from '@/i18n';
import { useReducedMotion } from '../composables/useReducedMotion';
import { modes } from './calendar';
import HolidayLoader from './HolidayLoader.vue';
import HolidayProgress from './HolidayProgress.vue';

const props = defineProps<{ theme: HolidayTheme; personal: boolean }>();
const options = defineModel<HolidayPreferences>({ required: true });
const reduced = useReducedMotion();
const modeIcons = { festive: Sparkles, quiet: Moon, off: EyeOff };
const modeSegmentBtnClass =
  'mode-choice h-auto min-h-9 w-full gap-1.5 whitespace-normal rounded-lg px-0.5 py-2 text-sm enabled:data-[selected=true]:bg-[var(--v5b-segment-active-bg)] enabled:data-[selected=true]:shadow-[var(--v5b-segment-active-shadow)] enabled:aria-[pressed=true]:bg-[var(--v5b-segment-active-bg)] enabled:aria-[pressed=true]:shadow-[var(--v5b-segment-active-shadow)]';
const wind = computed(() => [t('Сильно влево'), t('Влево'), t('Штиль'), t('Вправо'), t('Сильно вправо')]);
const density = computed(() => [t('Едва заметно'), t('Умеренно'), t('Густо'), t('Вихрь')]);
const badges = computed(() => [...new Set([props.theme.icon, '🎅', '❄️', '🎀', '👑', '🎩', '🧢', '🐰', '🦌', '🌸', '⭐', '🎉', options.value.badge].filter(Boolean))]);
const loaders = computed<{ key: HolidayPreferences['loader']; label: string }[]>(() => [
  { key: 'plain', label: t('Обычная') }, { key: 'symbol', label: t('Символ') }, { key: 'orange', label: t('Мандарин') },
  { key: 'snowflake', label: t('Снежинка') }, { key: 'bauble', label: t('Шар') },
]);
const bars = computed<{ key: HolidayPreferences['progress']; label: string }[]>(() => [
  { key: 'plain', label: t('Обычная') }, { key: 'accent', label: t('В цвет темы') },
  { key: 'candy', label: t('Леденец') }, { key: 'snow', label: t('Снег') },
]);
</script>

<template>
  <fieldset class="grid min-w-0 gap-5 text-sm" :style="{ '--holiday-accent': theme.color }">
    <div>
      <p class="mb-1.5 font-medium">{{ personal ? t('Мой режим') : t('Режим по умолчанию для сотрудников') }}</p>
      <ButtonGroup
        :attached="false"
        :aria-label="personal ? t('Мой режим') : t('Режим по умолчанию для сотрудников')"
        class="grid w-full grid-cols-3 gap-1 rounded-xl border border-[var(--v5b-segment-track-border)] bg-[var(--v5b-segment-track-bg)] p-1"
      >
        <Button
          v-for="mode in modes"
          :key="mode.key"
          type="button"
          variant="ghost"
          size="sm"
          :selected="options.mode === mode.key"
          :aria-pressed="options.mode === mode.key"
          :class="[
            modeSegmentBtnClass,
            options.mode === mode.key ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground',
          ]"
          @click="options.mode = mode.key"
        >
          <component :is="modeIcons[mode.key]" class="size-4 shrink-0" aria-hidden="true" />{{ t(mode.label) }}
        </Button>
      </ButtonGroup>
      <p v-if="options.mode === 'quiet'" class="mt-1.5 text-xs text-muted-foreground">{{ t('Только статичные украшения, без падающих частиц.') }}</p>
      <p v-else-if="options.mode === 'off'" class="mt-1.5 text-xs text-muted-foreground">{{ personal ? t('Вернуть украшения можно в разделе «Мой профиль».') : t('Сотрудники смогут включить украшения в профиле.') }}</p>
      <p v-else-if="reduced" class="mt-1.5 text-xs text-muted-foreground">{{ t('На этом устройстве включено уменьшение движения. Анимация приостановлена.') }}</p>
    </div>

    <template v-if="options.mode !== 'off'">
      <div v-if="options.mode === 'festive' && theme.effect !== 'none'" class="grid gap-x-6 gap-y-3 rounded-xl border bg-muted/25 p-3 sm:grid-cols-2 sm:px-4">
        <label class="grid min-w-0 gap-1">
          <span class="flex justify-between gap-2">{{ t('Густота') }} <span class="text-muted-foreground">{{ density[options.density - 1] }}</span></span>
          <input v-model.number="options.density" type="range" min="1" max="4" step="1" :aria-label="t('Густота')" :aria-valuetext="density[options.density - 1]" class="w-full accent-primary" />
        </label>
        <label class="grid min-w-0 gap-1">
          <span class="flex justify-between gap-2">{{ t('Ветер') }} <span class="text-muted-foreground">{{ wind[options.wind + 2] }}</span></span>
          <input v-model.number="options.wind" type="range" min="-2" max="2" step="1" :aria-label="t('Ветер')" :aria-valuetext="wind[options.wind + 2]" class="w-full accent-primary" />
        </label>
        <template v-if="theme.effect === 'snow'">
          <label class="flex items-center gap-2"><input v-model="options.drifts" type="checkbox" class="size-4 accent-primary" />{{ t('Сугробы на окнах') }}</label>
          <label class="flex items-center gap-2" :class="{ 'text-muted-foreground': !options.drifts }">
            <input v-model="options.shake" type="checkbox" :disabled="!options.drifts" class="size-4 accent-primary" />{{ t('Стряхивать при перетаскивании') }}
          </label>
        </template>
      </div>

      <div>
        <p class="mb-1.5 font-medium">{{ t('Значок на аватаре') }}</p>
        <ButtonGroup :attached="false" :aria-label="t('Значок на аватаре')" class="flex flex-wrap gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="icon"
            :selected="!options.badge"
            :aria-pressed="!options.badge"
            class="size-10 rounded-full p-0 text-xs font-normal motion-safe:active:translate-y-0"
            @click="options.badge = ''"
          >{{ t('Нет') }}</Button>
          <Button
            v-for="badge in badges"
            :key="badge"
            type="button"
            variant="outline"
            size="icon"
            :selected="options.badge === badge"
            :aria-pressed="options.badge === badge"
            :aria-label="t('Значок {v0}', { v0: badge })"
            class="size-10 rounded-full p-0 text-lg font-normal motion-safe:active:translate-y-0"
            @click="options.badge = badge"
          >{{ badge }}</Button>
        </ButtonGroup>
        <p class="mt-1.5 text-xs text-muted-foreground">{{ t('Коллеги увидят значок в комментариях и на карточках записей.') }}</p>
      </div>

      <div>
        <p class="mb-1.5 font-medium">{{ t('Индикатор загрузки') }}</p>
        <ButtonGroup :attached="false" :aria-label="t('Индикатор загрузки')" class="grid w-full grid-cols-3 gap-1.5 sm:grid-cols-5">
          <Button
            v-for="item in loaders"
            :key="item.key"
            type="button"
            variant="outline"
            size="sm"
            :selected="options.loader === item.key"
            :aria-pressed="options.loader === item.key"
            class="grid h-auto min-h-9 w-full grid-cols-1 justify-items-center gap-1 whitespace-normal rounded-[0.625rem] px-2.5 py-2 text-xs font-normal motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-6"
            @click="options.loader = item.key"
          >
            <HolidayLoader :theme="theme" :preferences="{ ...options, mode: 'quiet', loader: item.key }" class="size-6" />
            {{ item.label }}
          </Button>
        </ButtonGroup>
      </div>

      <div>
        <p class="mb-1.5 font-medium">{{ t('Прогресс чек-листа') }}</p>
        <ButtonGroup :attached="false" :aria-label="t('Прогресс чек-листа')" class="grid w-full grid-cols-2 gap-1.5 sm:grid-cols-4">
          <Button
            v-for="item in bars"
            :key="item.key"
            type="button"
            variant="outline"
            size="sm"
            :selected="options.progress === item.key"
            :aria-pressed="options.progress === item.key"
            class="grid h-auto min-h-9 w-full grid-cols-1 justify-stretch justify-items-stretch gap-2 whitespace-normal rounded-[0.625rem] px-2.5 py-2 text-center text-xs font-normal motion-safe:active:translate-y-0"
            @click="options.progress = item.key"
          >
            <HolidayProgress aria-hidden="true" :theme="theme" :preferences="{ ...options, progress: item.key }" :percent="60" />
            {{ item.label }}
          </Button>
        </ButtonGroup>
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.mode-choice:enabled[aria-pressed="true"] svg { color: color-mix(in srgb, var(--holiday-accent) 65%, var(--foreground)); }
input { accent-color: var(--holiday-accent); }
input[type="range"] { cursor: pointer; }
.dark input { color-scheme: dark; }
@media (max-width: 560px) {
  .mode-choice { flex-direction: column; font-size: clamp(.625rem, 3vw, .75rem); line-height: 1.2; }
}
</style>

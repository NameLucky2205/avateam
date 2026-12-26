<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { UI_KIT_MANIFEST, UI_KIT_VERSION, type UiKitCategory } from '@avateam/design-kit';
import {
  Archive, Check, ChevronDown, Copy, GlassIcon, Layers, Plus, Search, Sparkles, Tag, Trash2,
} from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner, type BannerTone } from '@/components/ui/banner';
import { Button, type ButtonVariants } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Toolbar, ToolbarGroup, ToolbarSeparator } from '@/components/ui/toolbar';
import { toast } from '@/components/ui/sonner';
import { isDark, isHighContrast, previewTheme } from '@/theme';
import { density, previewDensity, type UiDensity } from '@/settings/density';
import UiKitErpDemo from './UiKitErpDemo.vue';
import UiKitIconsSection from './UiKitIconsSection.vue';
import { t } from '@/i18n';

type ShowcaseSection = 'all' | 'buttons' | 'controls' | 'feedback' | 'erp' | 'icons' | 'manifest';
type ThemeChoice = 'light' | 'dark' | 'hc';

const SECTION_NAV: readonly { readonly id: ShowcaseSection; readonly label: string }[] = [
  { id: 'all', label: t('Вся витрина') },
  { id: 'buttons', label: t('Кнопки и группы') },
  { id: 'controls', label: t('Переключатели и тулбары') },
  { id: 'feedback', label: t('Баннеры и бейджи') },
  { id: 'erp', label: t('ERP-экран в сборе') },
  { id: 'icons', label: t('Значки V5-B ({v0})', { v0: UI_KIT_MANIFEST.iconCount }) },
  { id: 'manifest', label: t('Реестр ({v0})', { v0: UI_KIT_MANIFEST.components.length }) },
];

const THEME_OPTIONS: readonly SegmentedOption<ThemeChoice>[] = [
  { value: 'light', label: t('Светлая') },
  { value: 'dark', label: t('Тёмная') },
  { value: 'hc', label: t('Контраст') },
];

const DENSITY_OPTIONS: readonly SegmentedOption<UiDensity>[] = [
  { value: 'comfortable', label: t('Обычная') },
  { value: 'compact', label: t('Компактная') },
];

const BUTTON_VARIANTS: readonly { readonly variant: NonNullable<ButtonVariants['variant']>; readonly label: string }[] = [
  { variant: 'default', label: 'Primary' },
  { variant: 'secondary', label: 'Secondary' },
  { variant: 'outline', label: 'Outline' },
  { variant: 'ghost', label: 'Ghost' },
  { variant: 'destructive-soft', label: 'Destructive Soft' },
  { variant: 'destructive', label: 'Destructive' },
  { variant: 'link', label: 'Link' },
];

const BUTTON_SIZES: readonly { readonly size: NonNullable<ButtonVariants['size']>; readonly label: string }[] = [
  { size: 'lg', label: 'lg' },
  { size: 'default', label: 'default' },
  { size: 'sm', label: 'sm' },
  { size: 'xs', label: 'xs' },
];

const BANNER_TONES: readonly { readonly tone: BannerTone; readonly title: string; readonly text: string }[] = [
  { tone: 'neutral', title: t('Нейтральное сообщение'), text: t('Используется для справочного контекста и пояснений внутри раздела.') },
  { tone: 'info', title: t('Обновление данных'), text: t('Синхронизация с почтовым сервером выполняется в фоновом режиме.') },
  { tone: 'success', title: t('Изменения сохранены'), text: t('Все проверки контрастности WCAG AA/AAA и бюджета сборки пройдены.') },
  { tone: 'warning', title: t('Приближается срок'), text: t('У 3 задач срок выполнения истекает сегодня до конца рабочего дня.') },
  { tone: 'danger', title: t('Не удалось сохранить'), text: t('Нет ответа от сервера. Повторите попытку или проверьте подключение.') },
];

const CATEGORY_LABELS: Readonly<Record<UiKitCategory, string>> = {
  action: t('Действия'),
  navigation: t('Навигация'),
  feedback: t('Обратная связь'),
  form: t('Формы'),
  layout: t('Раскладка'),
  overlay: t('Оверлеи'),
  data: t('Данные'),
  icons: t('Значки'),
};

const activeSection = ref<ShowcaseSection>('all');
const demoStateSelected = ref(true);
const demoStateBusy = ref(false);
const demoStateDisabled = ref(false);
const demoPeriod = ref<'day' | 'week' | 'month'>('week');
const demoViewMode = ref<'cards' | 'chat'>('cards');
const manifestQuery = ref('');

const activeTheme = computed<ThemeChoice>({
  get: () => (isHighContrast.value ? 'hc' : isDark.value ? 'dark' : 'light'),
  set: (next) => previewTheme(next),
});

const activeDensity = computed<UiDensity>({
  get: () => density.value,
  set: (next) => previewDensity(next),
});

onUnmounted(() => {
  previewTheme(null);
  previewDensity(null);
});

const filteredManifest = computed(() => {
  const q = manifestQuery.value.trim().toLowerCase();
  if (!q) return UI_KIT_MANIFEST.components;
  return UI_KIT_MANIFEST.components.filter((c) =>
    `${c.id} ${c.name} ${c.summary} ${c.importPath}`.toLowerCase().includes(q),
  );
});

function showSection(id: Exclude<ShowcaseSection, 'all'>): boolean {
  return activeSection.value === 'all' || activeSection.value === id;
}

async function copyImport(importPath: string, exportsList: readonly string[]): Promise<void> {
  const line = `import { ${exportsList.join(', ')} } from '${importPath}';`;
  try {
    await navigator.clipboard.writeText(line);
    toast.success(t('Скопировано: {v0}', { v0: line }));
  } catch {
    toast.info(line);
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto" data-test="ui-kit-showcase">
    <!-- Липкая шапка витрины: переключение 3 тем и 2 плотностей на лету -->
    <header class="sticky top-0 z-[var(--z-sticky-head)] border-b border-border bg-surface-card/95 px-4 py-3 backdrop-blur-xs">
      <div class="mx-auto flex max-w-7xl flex-wrap items-center gap-3">
        <div class="flex min-w-0 items-center gap-2.5">
          <GlassIcon name="sparkles" :size="24" />
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="text-base font-semibold text-foreground">Team ERP UI-Kit</h1>
              <Badge variant="default">v{{ UI_KIT_VERSION }} · V5-B</Badge>
            </div>
            <p class="text-xs text-muted-foreground"> {{ t('Живая витрина компонентов, 6 состояний, 3 тем и 2 плотностей — единый источник правды для разработки и ИИ-агентов.') }} </p>
          </div>
        </div>

        <div class="ml-auto flex flex-wrap items-center gap-2">
          <SegmentedControl
            v-model="activeTheme"
            :options="THEME_OPTIONS"
            size="xs"
            :aria-label="t('Тема витрины')"
          />
          <SegmentedControl
            v-model="activeDensity"
            :options="DENSITY_OPTIONS"
            size="xs"
            :aria-label="t('Плотность интерфейса')"
          />
        </div>
      </div>
    </header>

    <div class="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-5 lg:flex-row">
      <!-- Боковое оглавление -->
      <aside class="shrink-0 lg:w-56">
        <nav class="flex flex-wrap gap-1 lg:sticky lg:top-20 lg:flex-col" :aria-label="t('Разделы витрины UI-Kit')">
          <Button
            v-for="item in SECTION_NAV"
            :key="item.id"
            type="button"
            variant="ghost"
            size="sm"
            :selected="activeSection === item.id"
            :aria-current="activeSection === item.id ? 'page' : undefined"
            class="justify-start text-left"
            :class="activeSection === item.id ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
            @click="activeSection = item.id"
          >
            {{ item.label }}
          </Button>
        </nav>
      </aside>

      <!-- Основное содержимое витрины -->
      <div class="min-w-0 flex-1 space-y-6">
        <!-- 1. Кнопки и группы -->
        <Card v-if="showSection('buttons')">
          <CardHeader>
            <CardTitle class="flex items-center gap-2 text-base">
              <Layers class="size-4 text-primary" /> {{ t('Кнопки и группы (Button & ButtonGroup)') }} </CardTitle>
            <CardDescription> {{ t('7 вариантов, 7 размеров, 6 состояний (Default / Hover / Pressed / Focus / Selected / Disabled) и split-кнопки без разрыва границ.') }} </CardDescription>
          </CardHeader>
          <CardContent class="space-y-5">
            <Toolbar variant="plain" :aria-label="t('Переключатели состояний кнопок')">
              <Button
                type="button"
                variant="outline"
                size="xs"
                class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
                :selected="demoStateSelected"
                :aria-pressed="demoStateSelected"
                @click="demoStateSelected = !demoStateSelected"
              >
                <Check v-if="demoStateSelected" class="size-3.5" /> Selected
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                :selected="demoStateBusy"
                :aria-pressed="demoStateBusy"
                @click="demoStateBusy = !demoStateBusy"
              >
                aria-busy
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                :selected="demoStateDisabled"
                :aria-pressed="demoStateDisabled"
                @click="demoStateDisabled = !demoStateDisabled"
              >
                Disabled
              </Button>
            </Toolbar>

            <div class="space-y-2">
              <p class="text-xs font-medium text-muted-foreground">{{ t('Варианты') }}</p>
              <div class="flex flex-wrap items-center gap-2">
                <Button
                  v-for="item in BUTTON_VARIANTS"
                  :key="item.variant"
                  type="button"
                  :variant="item.variant"
                  :selected="demoStateSelected && (item.variant === 'outline' || item.variant === 'secondary' || item.variant === 'ghost')"
                  :aria-busy="demoStateBusy || undefined"
                  :disabled="demoStateDisabled"
                >
                  {{ item.label }}
                </Button>
              </div>
            </div>

            <div class="space-y-2">
              <p class="text-xs font-medium text-muted-foreground">{{ t('Размеры и кнопки-иконки') }}</p>
              <div class="flex flex-wrap items-center gap-2">
                <Button v-for="s in BUTTON_SIZES" :key="s.size" type="button" variant="outline" :size="s.size"> {{ t('Размер') }} {{ s.label }}
                </Button>
                <Button type="button" variant="outline" size="icon" :aria-label="t('Поиск')">
                  <Search class="size-4" />
                </Button>
                <Button type="button" variant="outline" size="icon-sm" :aria-label="t('Добавить')">
                  <Plus class="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon-xs" :aria-label="t('Удалить')">
                  <Trash2 class="size-4" />
                </Button>
              </div>
            </div>

            <div class="space-y-2">
              <p class="text-xs font-medium text-muted-foreground">{{ t('ButtonGroup и Split-кнопка') }}</p>
              <div class="flex flex-wrap items-center gap-3">
                <ButtonGroup :aria-label="t('Операции с буфером')">
                  <Button type="button" variant="outline" size="sm">
                    <Copy class="size-4" /> {{ t('Копировать') }} </Button>
                  <Button type="button" variant="outline" size="sm">
                    <Archive class="size-4" /> {{ t('В архив') }} </Button>
                  <Button type="button" variant="outline" size="sm">
                    <Tag class="size-4" /> {{ t('Метка') }} </Button>
                </ButtonGroup>

                <ButtonGroup :aria-label="t('Сохранить с вариантами')">
                  <Button type="button" size="sm" @click="toast.success(t('Сохранено'))">{{ t('Сохранить') }}</Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger as-child>
                      <Button type="button" size="icon-sm" :aria-label="t('Дополнительные действия сохранения')">
                        <ChevronDown class="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem @select="toast.info(t('Сохранить как черновик'))">{{ t('Сохранить как черновик') }}</DropdownMenuItem>
                      <DropdownMenuItem @select="toast.info(t('Сохранить и закрыть'))">{{ t('Сохранить и закрыть') }}</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </ButtonGroup>
              </div>
            </div>
          </CardContent>
        </Card>

        <!-- 2. Сегментированные переключатели и тулбары -->
        <Card v-if="showSection('controls')">
          <CardHeader>
            <CardTitle class="text-base">{{ t('Переключатели и тулбары (SegmentedControl & Toolbar)') }}</CardTitle>
            <CardDescription> {{ t('Единый переключатель для radio / tab / toggle с навигацией стрелками и стандартные панели действий.') }} </CardDescription>
          </CardHeader>
          <CardContent class="space-y-4">
            <div class="flex flex-wrap items-center gap-4">
              <div class="space-y-1">
                <p class="text-xs text-muted-foreground">{{ t('Режим radio (стрелки ← / →)') }}</p>
                <SegmentedControl
                  v-model="demoPeriod"
                  :options="[
                    { value: 'day', label: t('День') },
                    { value: 'week', label: t('Неделя'), badge: 12 },
                    { value: 'month', label: t('Месяц') },
                  ]"
                  mode="radio"
                  :aria-label="t('Выбор периода')"
                />
              </div>
              <div class="space-y-1">
                <p class="text-xs text-muted-foreground">{{ t('Режим toggle (размер xs)') }}</p>
                <SegmentedControl
                  v-model="demoViewMode"
                  :options="[
                    { value: 'cards', label: t('Письма') },
                    { value: 'chat', label: t('Чат') },
                  ]"
                  mode="toggle"
                  size="xs"
                  :aria-label="t('Вид переписки')"
                />
              </div>
            </div>

            <Toolbar :aria-label="t('Пример панели инструментов')">
              <ToolbarGroup>
                <Button type="button" variant="outline" size="xs">{{ t('Фильтры') }}</Button>
                <Button type="button" variant="outline" size="xs" selected>{{ t('Только мои') }}</Button>
              </ToolbarGroup>
              <ToolbarSeparator />
              <ToolbarGroup align="end">
                <Button type="button" variant="ghost" size="xs">{{ t('Экспорт') }}</Button>
                <Button type="button" size="xs" class="[&_svg:not(.v5b-glass-icon)]:size-3.5"><Plus class="size-3.5" /> {{ t('Добавить') }}</Button>
              </ToolbarGroup>
            </Toolbar>
          </CardContent>
        </Card>

        <!-- 3. Баннеры и бейджи -->
        <Card v-if="showSection('feedback')">
          <CardHeader>
            <CardTitle class="text-base">{{ t('Баннеры и бейджи (Banner & Badge)') }}</CardTitle>
            <CardDescription> {{ t('5 семантических тонов на контрастных токенах --tone-* (WCAG AA ≥ 5.5:1 в светлой/тёмной теме и AAA ≥ 9:1 в контрастной).') }} </CardDescription>
          </CardHeader>
          <CardContent class="space-y-4">
            <div class="space-y-2">
              <Banner v-for="b in BANNER_TONES" :key="b.tone" :tone="b.tone" :title="b.title">
                {{ b.text }}
              </Banner>
            </div>
            <div class="space-y-2 pt-2">
              <p class="text-xs font-medium text-muted-foreground">{{ t('Метки статуса (Badge)') }}</p>
              <div class="flex flex-wrap items-center gap-1.5">
                <Badge variant="default">Default</Badge>
                <Badge variant="secondary">Secondary</Badge>
                <Badge variant="outline">Outline</Badge>
                <Badge variant="destructive">Destructive</Badge>
                <Badge variant="soft-info">{{ t('В работе') }}</Badge>
                <Badge variant="soft-success">{{ t('Готово') }}</Badge>
                <Badge variant="soft-warning">{{ t('Риск') }}</Badge>
                <Badge variant="soft-danger">{{ t('Просрочено') }}</Badge>
                <Badge variant="soft-amber">{{ t('Ожидает') }}</Badge>
                <Badge variant="soft-neutral">{{ t('Архив') }}</Badge>
              </div>
            </div>
          </CardContent>
        </Card>

        <!-- 4. ERP-экран в сборе -->
        <Card v-if="showSection('erp')">
          <CardHeader>
            <CardTitle class="flex items-center gap-2 text-base">
              <Sparkles class="size-4 text-primary" /> {{ t('ERP-экран в сборе (проверка тем и плотности)') }} </CardTitle>
            <CardDescription> {{ t('Выберите 1–2 строки чекбоксами, чтобы проверить панель массовых действий (Toolbar variant="selection"), и попереключайте тему/плотность вверху.') }} </CardDescription>
          </CardHeader>
          <CardContent>
            <UiKitErpDemo />
          </CardContent>
        </Card>

        <!-- 5. 257 значков V5-B -->
        <Card v-if="showSection('icons')">
          <CardHeader>
            <CardTitle class="text-base">{{ t('Значки V5-B (') }}{{ UI_KIT_MANIFEST.iconCount }} {{ t('иконок)') }}</CardTitle>
            <CardDescription> {{ t('Клик по любому значку копирует готовый импорт <GlassIcon /> в буфер обмена.') }} </CardDescription>
          </CardHeader>
          <CardContent>
            <UiKitIconsSection />
          </CardContent>
        </Card>

        <!-- 6. Реестр для разработчиков и ИИ-агентов -->
        <Card v-if="showSection('manifest')">
          <CardHeader>
            <CardTitle class="text-base">{{ t('Реестр компонентов UI-Kit v') }}{{ UI_KIT_VERSION }} {{ t('(контракт для ИИ-агентов)') }}</CardTitle>
            <CardDescription> {{ t('Синхронизирован с CLI') }} <code>npx avateam-design-kit components</code> / <code>manifest</code> {{ t('и проверяется в CI (') }}<code>ui-kit-guard.test.ts</code>).
            </CardDescription>
          </CardHeader>
          <CardContent class="space-y-3">
            <div class="relative max-w-sm">
              <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input v-model="manifestQuery" :placeholder="t('Фильтр по компонентам…')" :aria-label="t('Фильтр реестра компонентов')" class="h-8 pl-8 text-xs" />
            </div>
            <div class="divide-y divide-border rounded-lg border border-border">
              <div
                v-for="spec in filteredManifest"
                :key="spec.id"
                class="flex flex-wrap items-start gap-3 px-3 py-2.5 text-sm"
              >
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-semibold text-foreground">{{ spec.name }}</span>
                    <Badge variant="soft-neutral">{{ CATEGORY_LABELS[spec.category] }}</Badge>
                    <Badge v-if="spec.since === '2.3.0'" variant="soft-info">v2.3</Badge>
                  </div>
                  <p class="text-xs text-muted-foreground">{{ spec.summary }}</p>
                  <p class="text-[11px] text-muted-foreground/90">
                    <span class="font-medium text-foreground/80">A11y:</span> {{ spec.a11y }}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  class="shrink-0 font-mono text-[11px] [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  @click="copyImport(spec.importPath, spec.exports)"
                >
                  <Copy class="size-3.5" /> {{ spec.importPath }}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  </div>
</template>

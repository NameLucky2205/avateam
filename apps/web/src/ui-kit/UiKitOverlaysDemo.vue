<script setup lang="ts">
import { ref } from 'vue';
import { HelpCircle, LayoutGrid, MessageSquare, Settings } from '@/components/icons';
import { Avatar, AvatarFallback, AvatarImage, type AvatarTone } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

const activeTab = ref('overview');
const dialogOpen = ref(false);
const sheetOpen = ref(false);
const popoverFilter = ref('');

function initialsOf(name: string): string {
  return name
    .split(/[\s.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

const DEMO_AVATARS: readonly { readonly id: string; readonly name: string; readonly tone?: AvatarTone }[] = [
  { id: 'as', name: t('А. Смирнова') },
  { id: 'dk', name: t('Д. Ковалёв'), tone: 1 },
  { id: 'ev', name: t('Е. Волкова'), tone: 2 },
  { id: 'mp', name: t('М. Петров'), tone: 3 },
  { id: 'on', name: t('О. Новикова'), tone: 5 },
  { id: 'ik', name: t('И. Кузнецов'), tone: 7 },
];
</script>

<template>
  <Card data-test="ui-kit-overlays-demo">
    <CardHeader>
      <CardTitle class="flex items-center gap-2 text-base">
        <LayoutGrid class="size-4 text-primary" />
        {{ t('Навигация, оверлеи и раскладка (Tabs, Dialog, Sheet, Popover, Tooltip, Avatar, Separator)') }}
      </CardTitle>
      <CardDescription>
        {{ t('Интерактивные вкладки, модальные слои по шкале --z-*, аватары с палитрой тонов и разделители.') }}
      </CardDescription>
    </CardHeader>
    <CardContent class="space-y-5">
      <!-- Tabs -->
      <div class="space-y-2">
        <p class="text-xs font-medium text-muted-foreground">{{ t('Вкладки (Tabs)') }}</p>
        <Tabs v-model="activeTab" data-test="uikit-demo-tabs">
          <TabsList>
            <TabsTrigger value="overview">{{ t('Обзор') }}</TabsTrigger>
            <TabsTrigger value="activity">{{ t('История') }}</TabsTrigger>
            <TabsTrigger value="access">{{ t('Доступ') }}</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" class="rounded-lg border border-border bg-surface-card p-3 text-xs text-muted-foreground">
            {{ t('Вкладка «Обзор»: основные показатели и сводка по текущей карточке.') }}
          </TabsContent>
          <TabsContent value="activity" class="rounded-lg border border-border bg-surface-card p-3 text-xs text-muted-foreground">
            {{ t('Вкладка «История»: журнал событий и переходов статусов за последние 7 дней.') }}
          </TabsContent>
          <TabsContent value="access" class="rounded-lg border border-border bg-surface-card p-3 text-xs text-muted-foreground">
            {{ t('Вкладка «Доступ»: роли участников и права на редактирование полей.') }}
          </TabsContent>
        </Tabs>
      </div>

      <Separator />

      <!-- Overlays: Dialog, Sheet, Popover, Tooltip -->
      <div class="space-y-2">
        <p class="text-xs font-medium text-muted-foreground">{{ t('Оверлеи (Dialog, Sheet, Popover, Tooltip)') }}</p>
        <div class="flex flex-wrap items-center gap-2">
          <!-- Dialog -->
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-test="uikit-open-dialog"
            @click="dialogOpen = true"
          >
            <MessageSquare class="size-4" /> {{ t('Открыть Dialog') }}
          </Button>
          <Dialog v-model:open="dialogOpen">
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{{ t('Подтверждение действия') }}</DialogTitle>
                <DialogDescription>
                  {{ t('Модальное окно рендерится на слое --z-modal (60) с оптической кромкой BrandEdge и захватом фокуса.') }}
                </DialogDescription>
              </DialogHeader>
              <div class="rounded-lg border border-border bg-surface-subtle p-3 text-xs text-muted-foreground">
                {{ t('Нажмите Escape или кнопку ниже, чтобы закрыть окно и вернуть фокус на триггер.') }}
              </div>
              <DialogFooter>
                <DialogClose as-child>
                  <Button type="button" variant="outline" size="sm">{{ t('Отмена') }}</Button>
                </DialogClose>
                <Button
                  type="button"
                  size="sm"
                  @click="dialogOpen = false; toast.success(t('Действие подтверждено'))"
                >
                  {{ t('Подтвердить') }}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <!-- Sheet -->
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-test="uikit-open-sheet"
            @click="sheetOpen = true"
          >
            <Settings class="size-4" /> {{ t('Открыть Sheet') }}
          </Button>
          <Sheet v-model:open="sheetOpen">
            <SheetContent :description="t('Демонстрационная боковая панель UI-Kit')">
              <SheetHeader>
                <SheetTitle>{{ t('Боковая панель (Sheet)') }}</SheetTitle>
              </SheetHeader>
              <p class="text-xs leading-relaxed text-muted-foreground">
                {{ t('Выезжающая панель работает на слое --z-drawer (50) и подходит для карточек деталей и быстрых настроек.') }}
              </p>
              <div class="mt-auto flex justify-end gap-2 pt-4">
                <SheetClose as-child>
                  <Button type="button" variant="outline" size="sm">{{ t('Закрыть') }}</Button>
                </SheetClose>
              </div>
            </SheetContent>
          </Sheet>

          <!-- Popover -->
          <Popover>
            <PopoverTrigger as-child>
              <Button type="button" variant="outline" size="sm" data-test="uikit-open-popover">
                {{ t('Открыть Popover') }}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" class="space-y-2.5">
              <div class="space-y-1">
                <p class="text-sm font-semibold text-foreground">{{ t('Быстрый фильтр') }}</p>
                <p class="text-xs text-muted-foreground">{{ t('Всплывающая панель на слое --z-popover (70).') }}</p>
              </div>
              <div class="space-y-1.5">
                <Label for="uikit-popover-input">{{ t('Метка') }}</Label>
                <Input id="uikit-popover-input" v-model="popoverFilter" :placeholder="t('Введите название…')" class="h-8 text-xs" />
              </div>
            </PopoverContent>
          </Popover>

          <!-- Tooltip -->
          <TooltipProvider :delay-duration="150">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button type="button" variant="ghost" size="sm" data-test="uikit-tooltip-trigger">
                  <HelpCircle class="size-4" /> {{ t('Подсказка (Tooltip)') }}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {{ t('Всплывающая подсказка на слое --z-tooltip (90)') }}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </div>

      <Separator />

      <!-- Avatar & Vertical Separator -->
      <div class="grid gap-4 md:grid-cols-2">
        <div class="space-y-2">
          <p class="text-xs font-medium text-muted-foreground">{{ t('Аватары (Avatar)') }}</p>
          <div class="flex flex-wrap items-center gap-2" data-test="uikit-demo-avatars">
            <Avatar v-for="person in DEMO_AVATARS" :key="person.id" :title="person.name">
              <AvatarImage src="" :alt="person.name" />
              <AvatarFallback :tone="person.tone">{{ initialsOf(person.name) }}</AvatarFallback>
            </Avatar>
          </div>
        </div>

        <div class="space-y-2">
          <p class="text-xs font-medium text-muted-foreground">{{ t('Разделитель (Separator)') }}</p>
          <div class="flex h-9 items-center gap-3 rounded-lg border border-border bg-surface-card px-3 text-xs" data-test="uikit-demo-separator">
            <span class="font-medium text-foreground">{{ t('Спринт 14') }}</span>
            <Separator orientation="vertical" class="h-4" />
            <span class="text-muted-foreground">{{ t('12 задач') }}</span>
            <Separator orientation="vertical" class="h-4" />
            <Badge variant="soft-success">{{ t('В графике') }}</Badge>
          </div>
        </div>
      </div>
    </CardContent>
  </Card>
</template>

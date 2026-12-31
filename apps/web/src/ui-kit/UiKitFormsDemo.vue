<script setup lang="ts">
import { ref } from 'vue';
import { SlidersHorizontal } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n';

const demoNotifications = ref(true);
const demoCompactSwitch = ref(false);
const demoCheckbox = ref(true);
const demoRole = ref('lead');
const demoProjectName = ref('');
const demoComment = ref('');
</script>

<template>
  <Card data-test="ui-kit-forms-demo">
    <CardHeader>
      <CardTitle class="flex items-center gap-2 text-base">
        <SlidersHorizontal class="size-4 text-primary" />
        {{ t('Формы и переключатели (Switch, Select, Input, Textarea, Label, Checkbox)') }}
      </CardTitle>
      <CardDescription>
        {{ t('Контролы форм с видимой рамкой --control-border (WCAG 1.4.11 ≥ 3:1), единым focus-ring и целью нажатия ≥ 24×24px.') }}
      </CardDescription>
    </CardHeader>
    <CardContent class="grid gap-5 md:grid-cols-2">
      <!-- Переключатели Switch и Checkbox -->
      <div class="space-y-4">
        <p class="text-xs font-medium text-muted-foreground">{{ t('Тумблер Switch (v2.4) и флажок Checkbox') }}</p>

        <div class="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-card p-3">
          <div class="min-w-0 space-y-0.5">
            <Label for="uikit-switch-default">{{ t('Уведомления о задачах') }}</Label>
            <p class="text-xs text-muted-foreground">{{ t('Размер default (44×24px)') }}</p>
          </div>
          <div class="flex items-center gap-2">
            <Badge :variant="demoNotifications ? 'soft-success' : 'soft-neutral'" data-test="uikit-switch-status">
              {{ demoNotifications ? t('Вкл') : t('Выкл') }}
            </Badge>
            <Switch
              id="uikit-switch-default"
              v-model="demoNotifications"
              data-test="uikit-switch-default"
            />
          </div>
        </div>

        <div class="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-card p-3">
          <div class="min-w-0 space-y-0.5">
            <Label for="uikit-switch-sm">{{ t('Компактный режим списков') }}</Label>
            <p class="text-xs text-muted-foreground">{{ t('Размер sm (40×24px)') }}</p>
          </div>
          <Switch
            id="uikit-switch-sm"
            v-model="demoCompactSwitch"
            size="sm"
            data-test="uikit-switch-sm"
          />
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-subtle/50 p-3">
          <Label for="uikit-switch-disabled" class="text-muted-foreground">{{ t('Отключённый переключатель') }}</Label>
          <Switch
            id="uikit-switch-disabled"
            :model-value="true"
            disabled
            data-test="uikit-switch-disabled"
          />
        </div>

        <div class="flex items-center gap-2.5 pt-1">
          <Checkbox
            id="uikit-demo-checkbox"
            :model-value="demoCheckbox"
            @update:model-value="demoCheckbox = $event === true"
          />
          <Label for="uikit-demo-checkbox" class="cursor-pointer">{{ t('Отправлять еженедельную сводку на почту') }}</Label>
        </div>
      </div>

      <!-- Поля Select, Input, Textarea и Label -->
      <div class="space-y-3.5">
        <p class="text-xs font-medium text-muted-foreground">{{ t('Поля ввода (Label, Input, Select, Textarea)') }}</p>

        <div class="space-y-1.5">
          <Label for="uikit-demo-input">{{ t('Название проекта') }}</Label>
          <Input
            id="uikit-demo-input"
            v-model="demoProjectName"
            :placeholder="t('Например, Внедрение Team ERP 2.4')"
          />
        </div>

        <div class="space-y-1.5">
          <Label for="uikit-demo-select">{{ t('Роль участника') }}</Label>
          <Select v-model="demoRole">
            <SelectTrigger id="uikit-demo-select" :aria-label="t('Роль участника')" data-test="uikit-demo-select">
              <SelectValue :placeholder="t('Выберите роль')" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectLabel>{{ t('Команда проекта') }}</SelectLabel>
                <SelectItem value="lead">{{ t('Руководитель проекта') }}</SelectItem>
                <SelectItem value="engineer">{{ t('Разработчик') }}</SelectItem>
                <SelectItem value="analyst">{{ t('Аналитик') }}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <Label for="uikit-demo-textarea">{{ t('Комментарий к релизу') }}</Label>
            <span class="text-xs text-muted-foreground tabular-nums">{{ demoComment.length }}/200</span>
          </div>
          <Textarea
            id="uikit-demo-textarea"
            v-model="demoComment"
            maxlength="200"
            rows="3"
            :placeholder="t('Опишите ключевые изменения для команды…')"
            data-test="uikit-demo-textarea"
          />
        </div>
      </div>
    </CardContent>
  </Card>
</template>

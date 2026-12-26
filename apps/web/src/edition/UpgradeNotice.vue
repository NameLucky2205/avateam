<script setup lang="ts">
import { computed } from 'vue';
import { PRO_CAPABILITIES, type CapabilityKey } from '@avateam/shared';
import { Badge } from '@/components/ui/badge';
import { ShieldCheck, Sparkles } from '@/components/icons';
import { isCapabilityReadOnly } from './index';
import { t } from '@/i18n';

const PRO_SET: ReadonlySet<string> = new Set(PRO_CAPABILITIES);

const CAPABILITY_LABELS: Readonly<Partial<Record<CapabilityKey, { title: string; description: string }>>> = {
  'finance.onec': {
    title: t('Финансы и синхронизация с 1С'),
    description: t('БДР, платёжный календарь, остатки по счетам и автоматическая сверка с 1С.'),
  },
  'crm.data_quality': {
    title: t('Центр качества данных'),
    description: t('Массовый аудит дублей, проверка счётчиков и безопасное объединение записей с предпросмотром.'),
  },
  'crm.dadata': {
    title: t('Обогащение контрагентов (DaData)'),
    description: t('Автозаполнение реквизитов по ИНН/БИК и проверка контрагентов по реестрам ФНС.'),
  },
  'contracts.docx_templates': {
    title: t('Реестр договоров и шаблоны Word'),
    description: t('Генерация DOCX-договоров с автоматической нумерацией, редакциями и сверкой экземпляра.'),
  },
  'security.ip_allowlist': {
    title: t('Ограничение доступа по IP'),
    description: t('Корпоративный список доверенных подсетей и расширенный аудит безопасности входа.'),
  },
  'security.app_logs_ui': {
    title: t('Журнал сервера в интерфейсе'),
    description: t('Просмотр ошибок, предупреждений и трассировки запросов сервера из веб-интерфейса.'),
  },
  'mcp.org_governance': {
    title: t('Корпоративная политика MCP'),
    description: t('Централизованное управление доступом отделов и ролей к инструментам AI-агентов.'),
  },
  'mcp.action_audit': {
    title: t('Журнал действий AI-агентов (MCP)'),
    description: t('Полный аудит вызовов инструментов MCP с фильтрацией по сотрудникам, ключам и прогонам.'),
  },
  'workflows.unlimited': {
    title: t('Безлимитные сценарии автоматизации'),
    description: t('В Community Edition доступно до 5 базовых сценариев. Снимите ограничение в редакции Pro.'),
  },
  'ai.unlimited_agents': {
    title: t('Безлимитные ИИ-агенты'),
    description: t('В Community Edition доступно до 3 RAG-агентов. Расширьте лимит в редакции Pro.'),
  },
  'channels.multibot': {
    title: t('Мультиканальные боты (Telegram / MAX / WhatsApp)'),
    description: t('В Community Edition доступен 1 бот Telegram. Подключайте несколько ботов и каналов в Pro.'),
  },
};

const props = withDefaults(
  defineProps<{
    capability: CapabilityKey;
    title?: string;
    description?: string;
    upgradeUrl?: string;
  }>(),
  {
    title: undefined,
    description: undefined,
    upgradeUrl: 'https://avateam.ru/pricing',
  },
);

const tierLabel = computed(() => (PRO_SET.has(props.capability) ? 'Pro' : 'Enterprise'));
const readOnly = computed(() => isCapabilityReadOnly(props.capability));
const meta = computed(() => CAPABILITY_LABELS[props.capability]);
const resolvedTitle = computed(() => props.title ?? meta.value?.title ?? t('Функция коммерческой редакции'));
const resolvedDescription = computed(() => {
  if (readOnly.value) {
    return t('Срок действия лицензии истёк: данные модуля доступны для чтения и экспорта. Обновите лицензию для внесения изменений.');
  }
  return props.description
    ?? meta.value?.description
    ?? t('Этот модуль входит в редакцию AVATEAM {v0} и не включён в бесплатную Community Edition.', { v0: tierLabel.value });
});
</script>

<template>
  <div
    class="rounded-card border border-border bg-card p-5 shadow-card"
    data-testid="edition-upgrade-notice"
    :data-capability="capability"
  >
    <div class="flex flex-wrap items-start gap-3">
      <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
        <Sparkles v-if="tierLabel === 'Pro'" class="size-4" aria-hidden="true" />
        <ShieldCheck v-else class="size-4" aria-hidden="true" />
      </span>
      <div class="min-w-0 flex-1 space-y-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-sm font-semibold text-foreground">{{ resolvedTitle }}</h3>
          <Badge variant="secondary">{{ readOnly ? t('Только чтение') : `AVATEAM ${tierLabel}` }}</Badge>
        </div>
        <p class="text-sm text-muted-foreground">{{ resolvedDescription }}</p>
        <div class="pt-1">
          <a
            :href="upgradeUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            {{ readOnly ? t('Продлить лицензию') : t('Сравнить редакции и подключить {v0}', { v0: tierLabel }) }} →
          </a>
        </div>
      </div>
    </div>
  </div>
</template>

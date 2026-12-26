<script setup lang="ts">
// Маршрутизатор интерактивных мини-экранов справки Team ERP по demoId.

import { computed } from 'vue';
import type { HelpDemoId } from '../help-parser';
import HelpDemoCommsSales from './HelpDemoCommsSales.vue';
import HelpDemoCoreWork from './HelpDemoCoreWork.vue';
import HelpDemoDevOps from './HelpDemoDevOps.vue';

type CoreDemoId = Extract<HelpDemoId, 'getting-started' | 'shortcuts' | 'tasks' | 'calendar'>;
type CommsDemoId = Extract<HelpDemoId, 'mail' | 'tickets' | 'crm' | 'documents' | 'finance'>;
type DevOpsDemoId = Extract<HelpDemoId, 'dev' | 'knowledge' | 'reports' | 'assistant' | 'settings'>;

const props = defineProps<{ demoId: HelpDemoId }>();

const CORE_IDS = new Set<string>(['getting-started', 'shortcuts', 'tasks', 'calendar']);
const COMMS_IDS = new Set<string>(['mail', 'tickets', 'crm', 'documents', 'finance']);

const coreId = computed<CoreDemoId | null>(() => (CORE_IDS.has(props.demoId) ? (props.demoId as CoreDemoId) : null));
const commsId = computed<CommsDemoId | null>(() => (COMMS_IDS.has(props.demoId) ? (props.demoId as CommsDemoId) : null));
const devOpsId = computed<DevOpsDemoId>(() => props.demoId as DevOpsDemoId);
</script>

<template>
  <HelpDemoCoreWork
    v-if="coreId"
    :key="coreId"
    :demo-id="coreId"
  />
  <HelpDemoCommsSales
    v-else-if="commsId"
    :key="commsId"
    :demo-id="commsId"
  />
  <HelpDemoDevOps
    v-else
    :key="devOpsId"
    :demo-id="devOpsId"
  />
</template>

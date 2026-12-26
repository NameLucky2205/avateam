<script setup lang="ts">
import {ref,watch,onBeforeUnmount} from 'vue';
import {api} from '../api';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import { t } from '@/i18n';
const props=defineProps<{modelValue:number|null; title?:string|null}>();
const emit=defineEmits<{ 'update:modelValue':[value:number|null]; 'update:title':[value:string|null] }>();
const query=ref('');
const selectedTitle=ref('');
const hits=ref<Array<{id:number;title:string}>>([]);
const error=ref('');
let timer:ReturnType<typeof setTimeout>|undefined;
let sequence=0;
watch(()=>props.modelValue, value=>{if(value==null)selectedTitle.value='';});
watch(query,q=>{
  if(timer)clearTimeout(timer);
  const mine=++sequence;
  hits.value=[];error.value='';
  if(q.trim().length<2)return;
  timer=setTimeout(async()=>{
    try{
      const result=await api.searchRecords({objectTypeKey:'counterparty',limit:8,filter:{logic:'OR',items:['title','data.legal_name','data.inn'].map(field=>({field,op:'contains',value:q.trim()}))}});
      if(mine===sequence)hits.value=result.data;
    }catch(e){if(mine===sequence)error.value=(e as Error).message;}
  },250);
});
function select(hit:{id:number;title:string}){selectedTitle.value=hit.title;query.value='';emit('update:modelValue',hit.id);emit('update:title',hit.title);}
function clear(){selectedTitle.value='';emit('update:modelValue',null);emit('update:title',null);}
onBeforeUnmount(()=>{if(timer)clearTimeout(timer);sequence++;});
</script>
<template>
  <div class="flex flex-col gap-1.5">
    <div v-if="modelValue" class="flex items-center gap-2 text-sm">
      <span class="min-w-0 flex-1 truncate">{{ selectedTitle || title || `#${modelValue}` }}</span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto px-1.5 py-0.5 text-xs font-normal text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
        @click="clear"
      >{{ t('Убрать') }}</Button>
    </div>
    <Input v-model="query" :placeholder="t('Организация или ИП: название, ИНН')" />
    <Button
      v-for="hit in hits"
      :key="hit.id"
      type="button"
      variant="ghost"
      size="sm"
      class="h-auto w-full justify-start whitespace-normal rounded px-2 py-1 text-left text-sm font-normal"
      @click="select(hit)"
    >{{ hit.title }}</Button>
    <p v-if="error" class="text-xs text-destructive">{{ error }}</p>
  </div>
</template>

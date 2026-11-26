<!-- modified by jinlong.feng at 2026-11-25 方案说明与任务进度分离 -->
<script setup>
import { ref, watch, onBeforeUnmount } from 'vue';
import { assistantJson } from './api.js';

const props=defineProps({
  plan:String, chat:String, context:Object, token:Function, revision:String,
  description:Object, editable:Boolean, showTask:Boolean,
});
const emit=defineEmits(['saved']);
const task=ref(null);
const editing=ref(false);
const draft=ref('');
const editVersion=ref(0);
const saving=ref(false);
const error=ref('');
let request;

async function refresh() {
  request?.abort();
  task.value=null;
  error.value='';
  if (!props.showTask) return;
  const current=new AbortController();
  request=current;
  try {
    const {kind,projectId,object,group,calcMenu}=props.context;
    const result=await assistantJson(props.token(),'plans/'+props.plan+'/goal',
      {chat:props.chat,context:{kind,projectId,object,group,calcMenu}},current.signal);
    if (!current.signal.aborted && result.active) task.value=result;
  } catch (e) {
    if (!current.signal.aborted) error.value=e.message;
  }
}
function edit() {
  draft.value=props.description?.text || '';
  editVersion.value=props.description?.version || 0;
  error.value='';
  editing.value=true;
}
async function save() {
  saving.value=true;
  try {
    await assistantJson(props.token(),'plans/'+props.plan+'/description',{text:draft.value,version:editVersion.value});
    editing.value=false;
    emit('saved');
  } catch (e) {error.value=e.message;emit('saved');}
  finally {saving.value=false;}
}
watch(()=>[props.plan,props.chat,props.context.kind,props.context.projectId,props.context.object,props.showTask,props.revision],
  refresh,{immediate:true});
onBeforeUnmount(()=>request?.abort());
</script>
<template>
  <section v-if="editable || description?.text || task || error" class="plan-goal" aria-label="方案说明和当前任务">
    <form v-if="editing && editable" @submit.prevent="save">
      <label>方案说明 <textarea v-model="draft" rows="2" maxlength="700" placeholder="这套方案的整体用途" /></label>
      <button type="submit" :disabled="saving">保存</button>
      <button type="button" :disabled="saving" @click="editing=false">取消</button>
    </form>
    <div v-else>
      <strong v-if="description?.text">方案说明</strong>{{ description?.text }}
      <button v-if="editable" type="button" class="text-button" @click="edit">{{ description?.text ? '编辑说明' : '添加方案说明' }}</button>
    </div>
    <template v-if="task">
      <div><strong>当前任务</strong>{{ task.title }}</div>
      <div v-if="task.point"><strong>核对点</strong>{{ task.point }}</div>
      <div><strong>下一步</strong>{{ task.next }}</div>
    </template>
    <p v-if="error" role="status">{{ error }}</p>
  </section>
</template>
<style scoped>
.plan-goal { margin:0 0 14px; padding:12px 16px; background:#f2f6ff; border-left:3px solid #4967ae; color:#233555; line-height:1.6; }
.plan-goal strong {margin-right:6px;}
.plan-goal textarea {display:block;width:100%;box-sizing:border-box;font:inherit;}
.plan-goal form button {margin:6px 8px 0 0;}
.plan-goal p {margin:0;}
</style>
<!-- end -->

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script=readFileSync(new URL('../Selectable/SuperMemory/console/panel.js', import.meta.url),'utf8');
const key='group:91001', otherKey='group:91002';
const row=(key,initialization,reason=null)=>({key,initialization,reason,status:'未接管',queued:0,
  replacement:{version:'test-version'}});
const ready=()=>row(key,'已就绪');
const paused=(reason='HISTORY_UNAVAILABLE')=>row(key,'已暂停',reason);
class Element {
  constructor(tag='div'){
    this.tag=tag;this.children=[];this.dataset={};this.handlers={};this.value='';
    this.textContent='';this.className='';
  }
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(name,value){this[name]=value;}
  addEventListener(name,fn){this.handlers[name]=fn;}
  click(){return this.handlers.click?.();}
  get text(){return this.textContent+this.children.map(x=>x.text).join('');}
  find(predicate){
    if(predicate(this))return this;
    for(const child of this.children){const match=child.find(predicate);if(match)return match;}
  }
}
async function fixture() {
  const nodes=new Map(),section={hidden:false},calls=[];
  const node=selector=>{
    if(!nodes.has(selector))nodes.set(selector,new Element());
    return nodes.get(selector);
  };
  const root={querySelector:node,querySelectorAll:()=>[],closest:()=>section};
  const document={hidden:false,getElementById:()=>root,createElement:tag=>new Element(tag),
    createDocumentFragment:()=>new Element()};
  let sessions=[ready(),row(otherKey,'已就绪')], afterReplace=[paused(),row(otherKey,'已就绪')];
  let ticking, enter, pendingStatus;
  const oldLog={type:'session',result:'paused',mode:'REPLACE',reason:'HISTORY_UNAVAILABLE',
    rounds:0,session:key};
  const api=async(url,method)=>{
    const path=url.slice('/api/console/supermemory'.length);
    calls.push([path,method]);
    switch(path) {
      case '/status': {
        if(pendingStatus){const response=pendingStatus;pendingStatus=null;return response.promise;}
        return {ok:true,sessions};
      }
      case '/replace-session':
        sessions=afterReplace;
        return {ok:false,error:'replacement-paused',reason:'HISTORY_UNAVAILABLE'};
      case '/config': return {ok:true,config:{replacementTail:4}};
      case '/logs': return {ok:true,entries:[oldLog]};
      case '/deprecated': return {ok:true,directories:[]};
      default: assert.fail(path);
    }
  };
  runInNewContext(script,{
    document,Node:Element,window:{qqbConsoleShell:{api,registerPage(_id,page){enter=page.enter;}},
      confirm:()=>true},
    setInterval(fn,ms){assert.equal(ms,3000);ticking=fn;}
  });
  await new Promise(resolve=>setImmediate(resolve));
  return {document,section,calls,node,tick:()=>ticking(),refresh:()=>enter(),
    setStatus:value=>{sessions=value;},setAfterReplace:value=>{afterReplace=value;},
    replace:()=>node('#smSessions').find(x=>x.tag==='button'&&x.textContent==='新建会话').click(),
    failStatus:()=>{pendingStatus=Promise.withResolvers();const resolve=pendingStatus.resolve;return ()=>resolve({ok:false});},
    holdStatus:()=>{pendingStatus=Promise.withResolvers();const r=pendingStatus.resolve;return sessions=>r({ok:true,sessions});}};
}

test('a paused action banner is removed immediately when the returned status is already ready',async()=>{
  const f=await fixture();
  f.setAfterReplace([ready()]);
  await f.replace();
  assert.equal(f.node('#smReplaceResult').textContent,'');
  assert.equal(f.node('#smRecoverPaused').disabled,true);
  assert.match(f.node('#smLogs').text,/无法读取历史/);
});

test('only the affected session controls the warning, including delayed recovery and a separate paused session',async()=>{
  const f=await fixture();
  await f.replace();
  assert.equal(f.node('#smReplaceResult').className,'sm-err');
  assert.match(f.node('#smReplaceResult').textContent,/无法读取历史/);
  await f.refresh();
  assert.equal(f.node('#smReplaceResult').className,'sm-err');
  f.setStatus([paused('MODEL_FAILED'),row(otherKey,'已暂停','NOT_IDLE')]);
  await f.tick();
  assert.match(f.node('#smReplaceResult').textContent,/模型处理失败/);
  f.setStatus([row(key,'初始化中'),row(otherKey,'已暂停','NOT_IDLE')]);
  await f.tick();
  assert.equal(f.node('#smReplaceResult').className,'sm-wait');
  f.setStatus([ready(),row(otherKey,'已暂停','NOT_IDLE')]);
  await f.tick();
  assert.equal(f.node('#smReplaceResult').textContent,'');
  assert.equal(f.node('#smRecoverPaused').disabled,false);
  assert.match(f.node('#smSummary').textContent,/1 个已就绪 · 1 个已暂停/);
  assert.match(f.node('#smLogs').text,/无法读取历史/);
  assert.equal(f.calls.filter(([path])=>path==='/replace-session').length,1);
  const before=f.calls.length;
  await f.tick();
  assert.equal(f.calls.length,before);
});

test('a hidden page does not poll and a failed read retains the last confirmed warning',async()=>{
  const f=await fixture();
  await f.replace();
  f.section.hidden=true;
  const before=f.calls.length;
  await f.tick();
  assert.equal(f.calls.length,before);
  f.section.hidden=false;
  const fail=f.failStatus();
  const doing=f.tick();
  fail();await doing;
  assert.equal(f.node('#smReplaceResult').className,'sm-err');
});

test('a late poll response cannot overwrite a more recent refresh',async()=>{
  const f=await fixture();
  await f.replace();
  const finish=f.holdStatus();
  const doing=f.tick();
  f.setStatus([paused('MODEL_FAILED')]);
  await f.refresh();
  finish([ready()]);await doing;
  assert.equal(f.node('#smReplaceResult').className,'sm-err');
  assert.match(f.node('#smReplaceResult').textContent,/模型处理失败/);
});

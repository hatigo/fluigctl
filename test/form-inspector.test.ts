import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { frameInspectorScript } from '../src/form/inspector.js';

function element(tagName='INPUT') {
  const attrs = new Map<string,string>([['name','campo'],['id','campo1'],['class','form-control']]);
  return { nodeType:1, tagName, style:{ outline:'0' }, id:'campo1', className:'form-control', hasAttribute:(n:string)=>attrs.has(n), getAttribute:(n:string)=>attrs.get(n)||'', closest:()=>null } as any;
}

test('generated frame inspector sends unique selection ids and stops when disabled', () => {
  const el=element(); el.closest=()=>el;
  let click:Function|undefined, command:Function|undefined; const sent:any[]=[];
  const document:any={readyState:'complete',addEventListener:(n:string,f:Function)=>{if(n==='click')click=f},removeEventListener:()=>{},};
  const win:any={__fluigPreview:{enviar:(m:any)=>{sent.push(m);return true},onMessage:(f:Function)=>{command=f},onConnected:(f:Function)=>f()}};
  vm.runInNewContext(frameInspectorScript('nonce','a'.repeat(64),'g'),{window:win,document,WeakMap,Set,JSON,console});
  command!({v:1,type:'inspect:mode',id:'cmd1',nonce:'nonce',generation:'g',session:'s1',enabled:true});
  const event={target:el,preventDefault(){},stopPropagation(){}}; click!(event); click!(event);
  assert.equal(sent.length,3); assert.notEqual(sent[1].id,sent[2].id); assert.equal(sent[1].elementId,sent[2].elementId);
  command!({v:1,type:'inspect:mode',id:'cmd2',nonce:'nonce',generation:'g',session:'s1',enabled:false}); click!(event); assert.equal(sent.length,3); assert.equal(el.style.outline,'0');
});

test('frame inspector rejects wrong nonce and unsupported provenance is never emitted',()=>{
  let command:Function|undefined; const sent:any[]=[]; const document:any={readyState:'complete',addEventListener:()=>{},removeEventListener:()=>{}}; const win:any={__fluigPreview:{enviar:(m:any)=>sent.push(m),onMessage:(f:Function)=>{command=f},onConnected:(f:Function)=>f()}}; vm.runInNewContext(frameInspectorScript('n','b'.repeat(64),'g'),{window:win,document,WeakMap,Set,JSON,console}); command!({v:1,type:'inspect:mode',id:'x',nonce:'wrong',generation:'g',session:'s',enabled:true}); assert.equal(sent.length,1); assert.equal(sent[0].type,'inspect:ready');
});

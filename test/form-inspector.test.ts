import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { controlEditorScript, frameInspectorScript } from '../src/form/inspector.js';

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

test('frame reports the source marker only when it is unique and not a generated row',()=>{
  const mk=(attrs:Record<string,string>)=>{const m=new Map(Object.entries(attrs));return {nodeType:1,tagName:'INPUT',style:{outline:''},id:m.get('id')||'',className:'',hasAttribute:(n:string)=>m.has(n),getAttribute:(n:string)=>m.has(n)?m.get(n)!:null,closest(){return this}} as any};
  const counts:Record<string,number>={'[data-fluigctl-src="10"]':1,'[data-fluigctl-src="20"]':2};
  let click:Function|undefined,command:Function|undefined;const sent:any[]=[];
  const document:any={readyState:'complete',addEventListener:(n:string,f:Function)=>{if(n==='click')click=f},removeEventListener:()=>{},querySelectorAll:(q:string)=>({length:counts[q]??0})};
  const win:any={__fluigPreview:{enviar:(m:any)=>{sent.push(m)},onMessage:(f:Function)=>{command=f},onConnected:(f:Function)=>f()}};
  vm.runInNewContext(frameInspectorScript('n','a'.repeat(64),'g'),{window:win,document,WeakMap,Set,JSON,console});
  command!({v:1,type:'inspect:mode',id:'c1',nonce:'n',generation:'g',session:'s',enabled:true});
  for(const el of [mk({name:'a','data-fluigctl-src':'10'}),mk({name:'b','data-fluigctl-src':'20'}),mk({name:'c___1','data-fluigctl-src':'10'}),mk({name:'d'}),mk({name:'e','data-fluigctl-src':'1x'})])click!({target:el,preventDefault(){},stopPropagation(){}});
  assert.deepEqual(sent.slice(1).map((m)=>m.sourceRef),['10','','','','']);
  assert.ok(sent.slice(1).every((m)=>Object.keys(m).length===16));
});

class Node0 { nodeType=1; childNodes:any[]=[]; style:any={}; textContent=''; listeners:Record<string,Function>={}; attrs:Record<string,string>={}; value=''; checked=false; disabled=false; type=''; id=''; maxLength=0; selected=false;
  constructor(public tagName:string){}
  appendChild(c:any){this.childNodes.push(c);return c} get lastChild(){return this.childNodes[this.childNodes.length-1]} removeChild(c:any){this.childNodes.splice(this.childNodes.indexOf(c),1)}
  setAttribute(k:string,v:string){this.attrs[k]=v} addEventListener(n:string,f:Function){this.listeners[n]=f}
  all():Node0[]{return [this,...this.childNodes.flatMap((c:any)=>c instanceof Node0?c.all():[])]}
  get text():string{return this.textContent+this.childNodes.map((c:any)=>c.text??'').join('')}
}

test('control editor shows source values from the catalog and posts only changed properties',async()=>{
  const rev='c'.repeat(64),identity=rev.slice(0,16)+':42';
  const catalog={revision:rev,canUndo:false,canRedo:false,elements:[{identity,tag:'input',name:'nome',classes:[],range:{start:42,end:60},properties:[{name:'placeholder',value:'da fonte',editable:true},{name:'required',value:false,editable:true},{name:'hidden',value:false,editable:false,reason:'script-related'}]}]};
  const calls:any[]=[];let reloaded=0;
  const fetch=async(url:string,init?:any)=>{calls.push({url,init});const body=url.includes('/catalog/')?catalog:{revision:'d'.repeat(64),canUndo:true,canRedo:false};return {ok:true,status:200,json:async()=>body}};
  const document={createElement:(t:string)=>new Node0(t.toUpperCase())};
  const ctx:any={document,fetch,JSON,location:{reload:()=>{reloaded++}},console};ctx.globalThis=ctx;
  vm.runInNewContext(controlEditorScript('tok'),ctx);
  const panel=new Node0('ASIDE');
  ctx.__fluigEditorShow({sourceRef:'42',revision:rev,name:'forjado-pelo-frame'},panel);
  await new Promise((r)=>setTimeout(r,0));
  assert.equal(calls[0].url,'/edit/catalog/tok');
  const nodes=panel.all();assert.match(panel.text,/name="nome"/);assert.doesNotMatch(panel.text,/forjado/);assert.match(panel.text,/somente leitura: evento inline/);
  const inputs=nodes.filter((n)=>n.tagName==='INPUT');assert.equal(inputs[0]!.value,'da fonte');
  inputs[0]!.value='novo';
  const save=nodes.find((n)=>n.tagName==='BUTTON'&&n.textContent==='Salvar')!;save.listeners['click']!();
  await new Promise((r)=>setTimeout(r,0));
  assert.equal(calls[1].url,'/edit/apply/tok');assert.equal(calls[1].init.method,'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body),{revision:rev,changes:[{identity,property:'placeholder',value:'novo'}]});
  assert.equal(reloaded,1);
});

test('control editor refuses to edit when the frame revision differs from the catalog or the node is unmapped',async()=>{
  const fetch=async()=>({ok:true,status:200,json:async()=>({revision:'e'.repeat(64),canUndo:false,canRedo:false,elements:[]})});
  const ctx:any={document:{createElement:(t:string)=>new Node0(t.toUpperCase())},fetch,JSON,console};ctx.globalThis=ctx;
  vm.runInNewContext(controlEditorScript('tok'),ctx);
  const p1=new Node0('ASIDE');ctx.__fluigEditorShow({sourceRef:'1',revision:'f'.repeat(64)},p1);await new Promise((r)=>setTimeout(r,0));assert.match(p1.text,/A fonte mudou/);
  const p2=new Node0('ASIDE');ctx.__fluigEditorShow({sourceRef:'',revision:'e'.repeat(64)},p2);assert.match(p2.text,/não tem correspondência única/);
  assert.equal(p2.all().some((n)=>n.tagName==='BUTTON'),false);
});

'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {parse,createRouter}=require('../src/lib/cli-router');
const {schema}=require('../src/lib/cli-schema');
const {JobStore,AssetStore}=require('../src/lib/media');
const cwd=process.cwd();
test('history file migration, entire-group move, save rollback, sequence and restart',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muse-history-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const db=new JobStore({dataDir:dir});
  db.init();
  const input={params:{duration:4,ratio:'16:9'}};
  const rows=db.createBatch(input,[{marker:'m-1',promptFinal:'a'},{marker:'m-2',promptFinal:'b'}]);
  const raw=JSON.parse(fs.readFileSync(db.file));delete raw.history;
  for(const j of raw.jobs) delete j.historyId;
  fs.writeFileSync(db.file,JSON.stringify(raw));
  db.init();
  assert.deepEqual(db.list().map(j=>j.historyId),['default','default']);
  const id=db.changeHistory({action:'create',name:'春'}).history.activeId;
  const other=db.create(input);
  assert.equal(other.historyId,id);
  assert.throws(()=>db.changeHistory({action:'remove',collection:id}));
  assert.throws(()=>db.changeHistory({action:'rename',collection:id,name:'未命名文件'}));
  const move={action:'move',collection:id,ids:[rows[1].id]};
  const save=db.save;
  db.save=()=>{throw Error('write failed');};
  assert.throws(()=>db.changeHistory(move)); db.save=save;
  assert.equal(db.get(rows[1].id).historyId,'default');
  assert.equal(db.changeHistory(move).moved.length,2);
  db.init();
  assert.equal(db.data.history.activeId,id);
  assert.ok(db.list().every(j=>j.historyId===id));
  assert.deepEqual(db.list().map(j=>j.groupSeq),[1,1,2]);
  db.changeHistory({action:'remove',collection:'default'});
  assert.throws(()=>db.changeHistory({action:'remove',collection:id}));
});
test('local video streams implement bounded ranges, suffix, HEAD and EOF',async t=>{
  const {mediaResponse}=require('../src/lib/local-media');
  const file=path.join(__dirname,'fixture.mp4'), data=fs.readFileSync(file);
  const get=(range,method='GET')=>mediaResponse(file,{method,headers:new Headers(range?{range}:{})},'video/mp4');
  for(const [r,a,b] of [['bytes=0-3',0,4],['bytes=-9',data.length-9,data.length],['bytes=10-',10,data.length],['bytes=5-999999999',5,data.length],[null,0,data.length]]){
    const res=await get(r);
    assert.equal(res.status,r?206:200);
    assert.equal(+res.headers.get('content-length'),b-a);
    assert.equal(res.headers.get('accept-ranges'),'bytes');
    if(r)assert.equal(res.headers.get('content-range'),'bytes '+a+'-'+(b-1)+'/'+data.length);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(data.subarray(a,b)));
  }
  for(const bad of ['bytes=10-2','bytes=-0','bytes=-','bytes='+data.length+'-'])assert.equal((await get(bad)).status,416);
  const head=await get(null,'HEAD');assert.equal(head.body,null);
  assert.equal(+head.headers.get('content-length'),data.length);
  const part=await get('bytes=1-');await part.body.cancel();
});

test('asset files: migration, upload routing, shared links and persistent filtered order',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muse-lib-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {createLibrary}=require('../src/lib/asset-library');
  const store=new AssetStore({dataDir:dir});
  store.init();
  const paths=['景10.png','短.wav','景2.png','长.mp4'].map((name,i)=>{
    const file=path.join(dir,name);fs.writeFileSync(file,Buffer.alloc([4,24,8,36][i],i));return file;
  });
  const ids=(await store.addFiles(paths)).accepted.map(a=>a.id);
  assert.equal(ids.length,4);
  const f=path.join(dir,'assets.json');
  const old=JSON.parse(fs.readFileSync(f));delete old.library;
  fs.writeFileSync(f,JSON.stringify(old));
  store.init();
  const api=createLibrary({assets:store});
  const list=async opts=>(await api('list',opts)).items.map(a=>a.id);
  assert.equal((await api('files')).files[0].count,4);
  assert.deepEqual(await list({type:'image',sort:'name'}),[ids[2],ids[0]]);
  assert.deepEqual(await list({sort:'size',order:'desc'}),[ids[3],ids[1],ids[2],ids[0]]);
  await api('metadata',{items:[{id:ids[1],duration:2},{id:ids[3],duration:9}]});
  assert.deepEqual((await list({sort:'duration',order:'desc'})).slice(0,2),[ids[3],ids[1]]);
  assert.deepEqual((await list({sort:'duration'})).slice(0,2),[ids[1],ids[3]]);
  const prior=await list({});
  const imgs=await list({type:'image'});
  await api('order',{'asset-id':imgs.slice().reverse()});
  const expected=prior.map(k=>imgs.includes(k)?imgs[1-imgs.indexOf(k)]:k);
  assert.deepEqual(await list({}),expected);
  const other=await api('create');
  assert.equal(other.name,'未命名文件 2');
  await api('rename',{collection:other.id,name:'测试 A / 镜头'});
  assert.equal(fs.existsSync(path.join(dir,'测试 A')),false);
  await api('select',{collection:other.id});
  await api('link',{'asset-id':[ids[0],ids[0]]});
  assert.equal((await api('link',{'asset-id':[ids[0]]})).count,0);
  assert.equal((await api('files')).files[1].count,1);
  assert.equal(fs.readdirSync(path.join(dir,'assets')).length,4);
  const fresh=(await store.addFiles([paths[2]])).accepted[0];
  assert.deepEqual(await list({}),[fresh.id,ids[0]]);
  await api('unlink',{'asset-id':[ids[0]]});
  assert.deepEqual(await list({}),[fresh.id]);
  assert.ok(fs.existsSync(store.pathFor(ids[0])));
  store.init();
  assert.equal((await api('files')).activeId,other.id);
  assert.deepEqual(await list({collection:'default'}),expected);
  await assert.rejects(api('use',{'asset-id':['missing']}));
  await assert.rejects(api('order',{'asset-id':[ids[1]]}));
  await assert.rejects(api('create',{name:'未命名文件'}));
  const before=store.save;
  store.save=()=>{throw Error('disk write failed');};
  await assert.rejects(api('create',{name:'no write'}));
  store.save=before;
  assert.equal((await api('files')).files.length,2);
});
test('saving a generated video creates one independent asset only on request',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muse-keep-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {createLibrary}=require('../src/lib/asset-library');
  const assets=new AssetStore({dataDir:dir});assets.init();
  const pathOut=path.join(dir,'video-1.mp4');fs.writeFileSync(pathOut,'original video');
  const out={index:1,file:'video-1.mp4',duration:4,sha256:'bad'};
  const api=createLibrary({assets,jobs:{get:id=>({id,outputs:[out]})},resolveGenerationFile:()=>pathOut});
  assert.equal((await api('list')).items.length,0);
  await assert.rejects(api('save',{id:'j0001'}),/不一致/);
  out.sha256=require('node:crypto').createHash('sha256').update('original video').digest('hex');
  const first=await api('save',{id:'j0001'});
  assert.equal(first.asset.duration,4);
  assert.equal((await api('save',{id:'j0001'})).reused,true);
  assert.equal((await api('list')).items.length,1);
  fs.unlinkSync(pathOut);
  assert.equal(fs.readFileSync(assets.pathFor(first.asset.id),'utf8'),'original video');
});

test('CLI prompt exports UTF-8, quotes paths and only accepts selected file types',async t=>{
  const {createPrompt,formats,serialize,savePrompt}=require('../src/lib/cli-prompt');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'muse-board-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const data=createPrompt("C:\\示例\\Lo's & Muse\\muse.exe");
  assert.match(data.prompt,/Lo''s & Muse/);
  assert.match(data.prompt,/& \$m status/);
  assert.match(data.prompt,/DURATION_MISMATCH/);
  for(const f of formats) {
    const dest=path.join(tmp,'激活.'+f);
    await savePrompt(dest,data,f);
    const text=fs.readFileSync(dest,'utf8');
    assert.equal(text,serialize(data,f));
    assert.match(text,/muse\.exe/);
    if(f==='json') assert.equal(JSON.parse(text).prompt,data.prompt);
    if(f==='yaml') assert.ok(text.includes('prompt: |-\n  '));
    if(f==='html'||f==='xml') assert.ok(text.includes(' &amp; Muse'));
    if(f==='txt') assert.equal(text,data.prompt);
  }
  await assert.rejects(savePrompt(path.join(tmp,'x.exe'),data,'txt'));
  await assert.rejects(savePrompt(path.join(tmp,'x.cmd'),data,'cmd'));
  assert.equal(fs.readdirSync(tmp).length,6);
});
const packet=(args,obj)=>({cwd,args,input:JSON.stringify(obj)});
const valid=(args,obj)=>parse(packet(args,obj));
test('agent concurrency is read-only for flags, JSON and aliases',()=>{
  assert.deepEqual(schema.commands['settings set'].options,['auto-login']);
  assert.equal(schema.concurrencyPolicy.readOnly,true);
  for(const args of [['settings','set','--concurrency','1'],['settings','set','--concurrency=4'],['generate','--concurrency','3']])
    assert.throws(()=>valid(args),{code:'READ_ONLY_SETTING',exit:2});
  assert.throws(()=>valid(['run'],{command:'settings set','auto-login':true,concurrency:2}),{code:'READ_ONLY_SETTING'});
  assert.equal(valid(['settings','set','--auto-login','off']).o['auto-login'],false);
});

test('agent registry counts active sessions, removes a dropped connection and expires short calls',()=>{
  const {AgentRegistry,identify}=require('../src/lib/agent-registry');
  let now=500;
  const registry=new AgentRegistry(()=>{},()=>now);
  const a=identify(null,'绘图助手','agent-secret-a'), b=identify(null,'绘图助手','agent-secret-b');
  assert.notEqual(a.tag,b.tag);
  assert.equal(a.tag,identify(null,'绘图助手','agent-secret-a').tag);
  const first=registry.open(a,'jobs wait','j0021');
  const second=registry.open(a,'status');
  const other=registry.open(b,'agents connect');
  let snap=registry.snapshot();
  assert.equal(snap.connections,3);
  assert.equal(snap.active.length,2);
  assert.equal(snap.active[0].requests.length,2);
  assert.doesNotMatch(JSON.stringify(snap),/secret/);
  second();second();
  assert.equal(registry.snapshot().recent.length,0);
  first();other();
  assert.equal(registry.snapshot().recent.length,2);
  assert.equal(registry.snapshot().active.length,0);
  now+=900000;
  assert.deepEqual(registry.snapshot().recent,[]);
  for(let i=0;i<16;i++) registry.open(identify(null,'Cli',String(i)),'status')();
  assert.equal(registry.snapshot().recent.length,12);
  assert.throws(()=>valid(['agents','connect','--agent','<html>']));
  assert.throws(()=>valid(['agents','connect','--agent-id','x y']));
  assert.throws(()=>valid(['agents','connect','--timeout','0']));
});
test('agent metadata is not a submission key or part of the prompt',async t=>{
  const {router,requests}=sandbox(t);
  const req={prompt:'镜头',count:1,'request-id':'stable-1'};
  const one=await router(packet(['submit'],{...req,agent:'甲','agent-id':'test-A'}));
  const two=await router(packet(['submit'],{...req,agent:'乙'}));
  assert.equal(requests(),1);
  assert.equal(two.reused,true);
  assert.equal(one.jobs[0].agent.name,'甲');
  assert.equal(one.jobs[0].groupSize,1);
  assert.ok(one.jobs[0].groupSeq>0);
  assert.equal(one.jobs[0].groupIndex,1);
  assert.equal(one.jobs[0].groupId,one.id);
  assert.deepEqual(one.jobs[0].agent,two.jobs[0].agent);
});
test('all supported commands and aliases are discoverable',()=>{
  for(const alias of Object.values(schema.aliases)) assert.ok(Object.hasOwn(schema.commands,alias));
  for(const [name,spec] of Object.entries(schema.commands)){
    const args=name.split(' ');
    if(spec.positional==='id')args.push('28');
    if(spec.positional==='account')args.push('example');
    if(spec.options.includes('yes'))args.push('--yes');
    assert.equal(valid(args).cmd,name);
  }
  for(const example of schema.examples)assert.equal(valid(['run'],example).cmd,example.command);
});
test('accept JSON, aliases, repeated paths, explicit off and Chinese prompts',()=>{
  const data=valid(['submit','--asset','file 1.png','--asset=file2.png','--duration','4','--language','off','--subtitles','on','--bgm','off','--dry-run'],
    {prompt:'\n雪国  午后'});
  assert.deepEqual(data.o.asset,['file 1.png','file2.png'].map(s=>path.resolve(s)));
  assert.equal(data.o.prompt,'\n雪国  午后');
  assert.equal(data.o.language,'');assert.equal(data.o.subtitles,true);assert.equal(data.o.bgm,false);
  assert.equal(data.o.duration,4);assert.ok(data.o['dry-run']);
  assert.equal(valid(['wait','#28']).o.id,'j0028');
  assert.equal(valid(['run'],{command:'jobs show',id:28}).o.id,'j0028');
});
test('invalid inputs and unsupported operations fail closed',()=>{
  for(const args of [['jobs','delete','28'],['accounts','delete','example'],['jobs','retry','28','--yes=false'],
    ['jobs','result','1','--preview'],['jobs','result','1','--yes'],['jobs','result','1','--timeout','0'],
    ['accounts','credentials'],['submit','--duration','3'],['submit','--count','5'],['submit','--ratio','auto'],
    ['status','--session'],['submit','--duration','4','--duration','5'],['wait','..'],['submit','--language','invalid'],
    ['jobs','wait','j0010','--timeout','0'],['submit','--timeout','3'],['__proto__'],['toString']]){
    assert.throws(()=>valid(args),e=>e.exit===2,args.join(' '));
  }
  for (const obj of [{command:'submit',prompt:{}},{command:'submit',count:3.9},{command:'status',typo:true},
    {command:'accounts delete',account:'example',yes:'maybe'},['submit'],null]) {
    assert.throws(()=>valid(['run'],obj),e=>e.exit===2);
  }
});
function sandbox(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muse-router-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const jobs=new JobStore({dataDir:dir}), assets=new AssetStore({dataDir:dir});
  jobs.init();assets.init();
  let sends=0;
  const call=async(cmd,p)=>{
    if(cmd==='submit'){
      sends++;
      const all=jobs.createBatch({...p,promptOriginal:p.prompt},Array.from({length:p.count},(_,i)=>({marker:'m-'+i,promptFinal:'fixture'})));
      return {ids:all.map(j=>j.id)};
    }
    if(cmd==='preview')return {canQueue:true};
    throw Error('unexpected '+cmd);
  };
  const router=createRouter({dir,jobs,assets,call,resolveGenerationFile:()=>null});
  return {dir,jobs,router,requests:()=>sends};
}
test('submission is serialized, survives restarts and rejects conflicting request identifiers',async t=>{
  const {jobs,router,requests}=sandbox(t);
  const req={prompt:'一个镜头',count:2,'request-id':'agent.42'};
  const q=()=>router(packet(['submit'],req));
  const all=await Promise.all([q(),q(),q()]);
  assert.equal(requests(),1);
  assert.deepEqual(all[0].ids,['j0001','j0002']);
  assert.equal(all.filter(r=>r.reused).length,2);
  jobs.init();
  assert.equal((await q()).reused,true);
  assert.equal(requests(),1);
  await assert.rejects(router(packet(['submit'],{...req,prompt:'different'})),e=>e.code==='REQUEST_CONFLICT');
  assert.equal((await router(packet(['list','--request-id','agent.42']))).total,2);
  assert.equal((await router(packet(['show','2','--group']))).jobs.length,2);
});
test('invalid references, dry-run and disconnected clients never queue',async t=>{
  const {router,requests,jobs}=sandbox(t);
  await assert.rejects(router(packet(['submit'],{prompt:'@图片1'})),e=>e.code==='MISSING_REFERENCE');
  await assert.rejects(router(packet(['submit'],{prompt:'test'}),()=>true),e=>e.exit===3);
  const dry=await router(packet(['submit','--dry-run'],{prompt:'A'}));
  assert.equal(dry.dryRun,true);assert.equal(requests(),0);assert.equal(jobs.list().length,0);
});
test('wait never claims success for absent or failed output; queries remain available',async t=>{
  const {jobs,router}=sandbox(t);
  const {id}=await router(packet(['submit'],{prompt:'test'}));
  jobs.update(id,{status:'failed',error:'失败'});
  await assert.rejects(router(packet(['wait',id])),e=>e.exit===6&&e.data.jobs[0].error==='失败');
  jobs.update(id,{status:'succeeded',outputs:[{index:1,file:'video-1.mp4'}]});
  await assert.rejects(router(packet(['wait',id])),e=>e.exit===6);
  assert.equal((await router(packet(['show',id]))).outputs[0].path,null);
});

test('duration warning survives restart, tolerates measured frame drift and covers legacy limits',async t=>{
  const {jobs}=sandbox(t);
  for(const [seconds,actual,shouldWarn] of [[4,10,true],[4,3.5,false],[4,4.5,false],[4,4.51,true],
    [30,10,true],[30,28.95,false],[30,31.1,true],[10,4,true]]){
    const {id}=jobs.create({params:{duration:seconds,count:1}});
    const saved=jobs.update(id,{status:'succeeded',stage:'done',modelLimited:seconds===30,
      outputs:[{index:1,file:'video-1.mp4',duration:actual}],traceText:'已保存'});
    assert.equal(saved.warnings.length,shouldWarn?1:0);
    if(shouldWarn){
      assert.equal(saved.trace.at(-1).stage,'duration_mismatch');
      assert.equal(saved.warnings[0].expectedDuration,seconds);
      assert.equal(saved.warnings[0].actualDuration,actual);
      assert.match(saved.message,/时长异常/);
    }
    jobs.init();
    assert.deepEqual(jobs.get(id).warnings,saved.warnings);
    assert.equal(jobs.get(id).status,'succeeded');
  }
  const j=jobs.create({params:{duration:4,count:1}});
  jobs.update(j.id,{status:'running',outputs:[{index:1,file:'video-1.mp4',duration:10}]});
  jobs.init();
  assert.equal(jobs.get(j.id).stage,'duration_mismatch');
});
test('jobs result coalesces concurrent original-only retrieval; verified export, no overwrites or resubmits',async t=>{
  const {jobs,dir}=sandbox(t);
  const output=fs.mkdtempSync(path.join(os.tmpdir(),'muse-output-'));
  t.after(()=>fs.rmSync(output,{recursive:true,force:true}));
  const file=path.join(dir,'video-1.mp4'), bytes=Buffer.from('clip');
  const sha256=require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const {id}=jobs.create({params:{duration:4,count:1}});
  jobs.update(id,{status:'pending_download'});
  const calls=[];
  const router=createRouter({jobs,dir,accounts:{getSettings:()=>({autoMode:true})},resolveGenerationFile:()=>file,call:async(cmd,p)=>{
    calls.push(cmd);
    assert.equal(p.id,id);
    assert.equal(cmd,'jobs retrieve');
    jobs.update(id,{status:'running',retrieving:true});
    setTimeout(()=>{
      fs.writeFileSync(file,bytes);
      jobs.update(id,{status:'succeeded',retrieving:false,stage:'done',
        outputs:[{file:'video-1.mp4',index:1,duration:10,sha256,size:bytes.length}]});
    },40);
  }});
  const result=()=>router(packet(['result',id,'--directory',output,'--timeout','5']));
  const both=await Promise.all([result(),result()]);
  for(const data of both) {
    const j=data.jobs[0];
    assert.equal(j.status,'succeeded');
    assert.equal(j.qualityStatus,'warning');
    assert.equal(j.attempts,1);
    assert.equal(j.stage,'duration_mismatch');
    assert.equal(data.warnings[0].code,'DURATION_MISMATCH');
    assert.equal(j.outputs[0].verified,true);
    assert.deepEqual(fs.readFileSync(j.outputs[0].resultPath),bytes);
  }
  assert.deepEqual(calls,['jobs retrieve']);
  assert.equal((await router(packet(['list','--status','warning']))).total,1);
  assert.equal((await router(packet(['wait',id]))).warnings[0].actualDuration,10);
  const exported=both[0].jobs[0].outputs[0].resultPath;
  fs.writeFileSync(exported,'keep');
  await assert.rejects(result(),e=>e.code==='ALREADY_EXISTS');
  assert.equal(fs.readFileSync(exported,'utf8'),'keep');
  fs.writeFileSync(file,'xxxx');
  await assert.rejects(result(),e=>e.code==='INTEGRITY_ERROR'&&!e.data.jobs[0].outputs[0].verified);
  assert.equal(calls.length,1);
});
test('jobs result never loops, retries or controls the desktop on missing media or failure',async t=>{
  const {jobs,dir}=sandbox(t);
  const {id}=jobs.create({});
  let n=0;
  let autoMode=false;
  const router=createRouter({dir,jobs,accounts:{getSettings:()=>({autoMode})},
    call:async (cmd,o)=>{assert.equal(cmd,'jobs retrieve');assert.equal(o.automatic,true);n++;}});
  jobs.update(id,{status:'pending_download'});
  await assert.rejects(router(packet(['jobs','result',id])),e=>e.code==='TASK_INCOMPLETE' && /自动模式已关闭/.test(e.message));
  assert.equal(n,0);
  autoMode=true;
  jobs.update(id,{autoRetrieveUsed:true});
  await assert.rejects(router(packet(['jobs','result',id])),e=>e.code==='TASK_INCOMPLETE');
  assert.equal(n,0);
  jobs.update(id,{autoRetrieveUsed:false});
  for(const status of ['pending_download','failed','canceled']){
    jobs.update(id,{status});
    await assert.rejects(router(packet(['jobs','result',id])),e=>e.code==='TASK_INCOMPLETE'&&e.data.jobs[0].status===status);
    assert.equal(n,1);
  }
});

test('image jobs persist isolated history, grouping and original video defaults',async t=>{
  const {jobs,router}=sandbox(t);
  const ask=(args,o)=>router(packet(args,o));
  const imageFile=jobs.changeHistory({kind:'image',action:'create',name:'插画'}).history.activeId;
  const i=await ask(['submit'],{prompt:'花',kind:'image',count:2});
  const v=await ask(['submit'],{prompt:'河流'});
  assert.notEqual(i.id,v.id);
  assert.throws(()=>jobs.changeHistory({action:'move',ids:[i.id],collection:'default'}));
  assert.throws(()=>jobs.createBatch({params:{kind:'image'},assets:Array(11).fill({type:'image'})},[{marker:'m-c'}]));
  assert.throws(()=>jobs.createBatch({params:{kind:'image'},assets:[{type:'audio'}]},[{marker:'m-c'}]));
  jobs.init();
  assert.equal(jobs.data.history.activeId,'default');
  assert.equal(jobs.data.imageHistory.activeId,imageFile);
  assert.equal(jobs.get(i.id).historyId,imageFile);
  assert.equal(jobs.get(i.id).params.duration,undefined);
  assert.equal(jobs.get(v.id).params.duration,30);
  assert.equal(jobs.get(i.id).groupSeq,1);
  assert.equal(jobs.get(v.id).groupSeq,1);
  assert.equal(jobs.data.nextImageGroupSeq,2);
  assert.equal(jobs.data.nextGroupSeq,2);
  assert.equal((await ask(['jobs','list','--kind','image'])).total,2);
  assert.equal((await ask(['jobs','list'])).total,1);
});

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {schema} = require('./cli-schema');
const {ASSET_LIMITS, MAX_ASSET_SIZE, classifyAsset, imageHeader, sanitizeOriginalName, RATIOS} = require('./media');
const videoSave = require('./video-save');
const {identify,label} = require('./agent-registry');
const {verifyOutputs} = require('./cli-result');

function fault(code,message,exit=2,data) {return Object.assign(new Error(message),{code,exit,data});}
function check(ok,message,code='INVALID_ARGUMENT',exit=2) {if(!ok) throw fault(code,message,exit);}
const own=(obj,k)=>Object.prototype.hasOwnProperty.call(obj,k);
const integer=(value,min,max,name)=>{
  check(/^\d+$/.test(String(value)) && +value>=min && +value<=max,name+' 应为 '+min+'–'+max+' 的整数');
  return Number(value);
};
function boolean(value,name){
  if([true,'true','on',1,'1'].includes(value)) return true;
  if([false,'false','off',0,'0'].includes(value)) return false;
  throw fault('INVALID_ARGUMENT',name+' 只能为 on / off 或布尔值');
}
function parse({args,input,cwd}) {
  check(Array.isArray(args) && args.every(v=>typeof v==='string') && typeof cwd==='string' && path.isAbsolute(cwd),'命令格式无效');
  let obj={};
  if(input!=null) {
    try { obj=JSON.parse(input.replace(/^\uFEFF/,'')); } catch { throw fault('INVALID_JSON','请输入 UTF-8 JSON 对象。'); }
    check(obj && typeof obj==='object' && !Array.isArray(obj),'JSON 须为单个对象');
  }
  const argv=args.slice();
  let cmd=argv.shift();
  if(cmd==='run'||!cmd){cmd=obj.command;delete obj.command;}
  else if(argv[0] && own(schema.commands,cmd+' '+argv[0])) cmd+=' '+argv.shift();
  check(typeof cmd==='string','缺少 command；请运行 muse schema');
  if(own(schema.aliases,cmd)) cmd=schema.aliases[cmd];
  check(own(schema.commands,cmd),'命令不存在，请运行 muse help','UNKNOWN_COMMAND');
  const def=schema.commands[cmd], o=Object.create(null);
  const pos=def.positional.replace('?','');
  function set(key,v) {
    if (['concurrency','image-concurrency','imageConcurrency'].includes(key)) throw fault('READ_ONLY_SETTING','并发上限只读。请在客户端右上角「更多设置」中选择对应工坊调整。');
    check((pos && key===pos)||def.options.includes(key)||schema.globalOptions.includes(key),'不支持此参数：'+key);
    if(schema.repeatable.includes(key)) {
      const values=Array.isArray(v)?v:[v];
      check(values.every(x=>typeof x==='string' && x.length>0),'无效的素材路径或 ID');
      o[key]=(o[key]||[]).concat(values);
      return;
    }
    check(!own(o,key),'请勿重复传入 '+key);
    check(['string','boolean','number'].includes(typeof v),'错误的参数类型：'+key);
    if(schema.flags.includes(key)) v=boolean(v,key);
    else if(!['count','limit','offset','timeout','duration','index','bgm','subtitles','auto-login','id'].includes(key)) check(typeof v==='string',key+' 须为字符串');
    o[key]=v;
  }
  for(const [k,v] of Object.entries(obj)) set(k,v);
  while(argv.length) {
    const arg=argv.shift();
    if(!arg.startsWith('--')){check(pos,'不支持的位置参数');set(pos,arg);continue;}
    const eq=arg.indexOf('=');
    const key=arg.slice(2,eq<0?undefined:eq);
    if(eq>=0) set(key,arg.slice(eq+1));
    else if(schema.flags.includes(key)) set(key,true);
    else {
      check(argv.length && !argv[0].startsWith('--'),'缺少 --'+key+' 的值');
      set(key,argv.shift());
    }
  }
  if(pos && !def.positional.endsWith('?')) check(o[pos]!=null && String(o[pos]).trim(),'缺少 '+pos);
  if(def.options.includes('yes')) check(o.yes===true,'该操作要求显式确认 --yes','CONFIRM_REQUIRED');
  for(const [key,min,max] of [['timeout',1,86400],['limit',1,500],['offset',0,1000000],['duration',4,30],['count',1,4],['index',1,99]]) {
    if(own(o,key)) o[key]=integer(o[key],min,max,key);
  }
  if(own(o,'agent')) check(label(o.agent),'Agent 名称应为 1–36 个字母、中文、数字、空格或 . _ - ( )');
  if(own(o,'agent-id')) check(/^[\w.:-]{1,96}$/.test(o['agent-id']),'Agent ID 仅支持 1–96 位字母、数字及 . _ : -');
  if(own(o,'timeout')) check(cmd==='agents connect'||cmd==='jobs wait'||cmd==='jobs result'||o.wait,'--timeout 需要 --wait');
  if(o.preview) check(o.directory,'--preview 需要 --directory 指定输出目录');
  if(own(o,'request-id')) check(/^[a-zA-Z0-9._:-]{1,96}$/.test(o['request-id']),'request-id 仅支持 1–96 位字母、数字及 . _ : -');
  if(own(o,'id')) {
    check(/^(?:j|#)?\d{1,12}$/i.test(String(o.id)),'无效的任务编号');
    o.id='j'+String(Number(String(o.id).replace(/^[j#]/i,''))).padStart(4,'0');
  }
  if(own(o,'kind'))check(['video','image'].includes(o.kind),'--kind 仅支持 image 或 video');
  if(o.kind==='image')check(!['duration','bgm','language','subtitles'].some(k=>own(o,k)),'图片任务不能设置时长、音乐、语言或字幕');
  if(own(o,'ratio')) check(o.ratio==='smart'||RATIOS.has(o.ratio),'不支持的比例：'+[...RATIOS].join('、'));
  for(const key of ['bgm','subtitles','auto-login']) if(own(o,key)) o[key]=boolean(o[key],key);
  if(own(o,'language')) {
    check(schema.constraints.language.includes(o.language),'不支持的语言，请查看 muse schema');
    o.language=o.language==='auto'?'自动':o.language==='off'?'':o.language;
  }
  function local(p) {
    check(typeof p==='string' && p.trim() && !p.includes('\0'),'请指定有效的本地路径');
    const f=path.resolve(cwd,p);
    check(!/^[/\\]{2}/.test(f) && !f.slice(2).includes(':'),'请使用本地磁盘文件');
    return f;
  }
  for(const k of ['prompt-file','file','directory']) if(own(o,k)) o[k]=local(o[k]);
  if(o.asset) o.asset=o.asset.map(local);
  return {cmd,o,mutation:def.mutation};
}

const keys=['image','video','audio'];
const labels={image:'图片',video:'视频',audio:'音频'};
function labeled(assets) {
  const counts={image:0,video:0,audio:0};
  return assets.map(({id,type,name,size,sha256})=>({id,type,name,size,sha256,ref:'@'+labels[type]+(++counts[type])}));
}
async function prepareAssets(store,o) {
  const assets=[],counts={image:0,video:0,audio:0};
  const ids=o['asset-id']||[],files=o.asset||[];
  if(o.kind==='image')check(ids.length+files.length<=10,'图片工坊最多支持 10 张参考图');
  check(new Set(ids).size===ids.length && files.length+ids.length<=30,'素材 ID 重复或数量超过限制');
  const add=a=>{
    if(o.kind==='image')check(a.type==='image','图片工坊只支持图片参考');
    check(++counts[a.type]<=ASSET_LIMITS[a.type],labels[a.type]+' 超过上限 '+ASSET_LIMITS[a.type]);
    assets.push(a);
  };
  for(const id of ids) {
    const a=/^[a-f0-9-]{36}$/i.test(id) && store.publicAssetById(id);
    check(a && fs.existsSync(store.pathFor(id)),'素材不存在：'+id,'ASSET_NOT_FOUND');
    if(o.kind==='image')check(imageHeader(store.pathFor(id)),'仅支持有效图片参考');
    add(a);
  }
  for(const f of files) {
    const kind=classifyAsset(f);
    const stat=kind && await fs.promises.stat(f).catch(()=>null);
    check(kind && stat?.isFile() && stat.size>0 && stat.size<=MAX_ASSET_SIZE[kind.type],
      '素材不存在、类型不支持、为空或过大：'+path.basename(f),'INVALID_ASSET');
    if(o.kind==='image')check(imageHeader(f),'仅支持有效图片参考');
    add({id:'preview-'+assets.length,...kind,name:sanitizeOriginalName(path.basename(f)),size:stat.size});
  }
  return assets.sort((a,b)=>keys.indexOf(a.type)-keys.indexOf(b.type));
}
async function materialize(store,o,preview) {
  if(!o.asset?.length) return preview;
  const counts={image:0,video:0,audio:0};
  const existing=preview.filter(a=>!a.id.startsWith('preview-'));
  for(const a of existing) counts[a.type]++;
  const {accepted,rejected}=await store.addFiles(o.asset,counts);
  check(!rejected.length && accepted.length===o.asset.length,'无法导入全部素材，未提交任务。','IMPORT_FAILED',4);
  return existing.concat(accepted).sort((a,b)=>keys.indexOf(a.type)-keys.indexOf(b.type));
}
function textFile(file,reader,max=512*1024){
  check(file,'缺少 --file');
  const st=fs.statSync(file,{throwIfNoEntry:false});
  check(st?.isFile() && st.size<=max,'输入文件不存在或超过大小限制','INVALID_FILE');
  return reader(file);
}
function createRouter(ctx) {
  const {jobs,assets,accounts,dir,call:desktop,window:win,resolveGenerationFile,readTextFileAuto,importAccounts}=ctx;
  async function call(command,params) {
    const result=await desktop(command,params);
    const denied=result?.concurrencyError;
    if(denied) throw fault('CONCURRENCY_LIMIT',denied.reason,4,denied);
    return result;
  }
  const get=id=>{
    const job=jobs.get(id);
    check(job,'找不到任务 '+id,'NOT_FOUND',4);
    return job;
  };
  const outputs=j=>(j.outputs||[]).map(out=>{
    const file=resolveGenerationFile(j.id,out.file);
    const {index,width,height,duration,size,sha256,exportPath,exportError,sourceName}=out;
    return {index,width,height,duration,size,sha256,exportPath,exportError,sourceName,
      path:file && fs.existsSync(file)?file:null};
  });
  function publicJob(j,detail=false) {
    const {id,groupId,groupSeq,groupIndex,groupSize,status,stage,params,accountId,attempts,createdAt,startedAt,finishedAt,message,error,quotaError,requestId}=j;
    return {id,kind:params?.kind||'video',historyId:j.historyId,groupSeq,groupId:groupId||id,groupIndex:groupIndex||1,groupSize:groupSize||1,agent:j.agent,status,stage,params,accountId,attempts,createdAt,startedAt,finishedAt,
      message,error,quotaError,requestId,warnings:j.warnings||[],
      qualityStatus:j.warnings?.length?'warning':status==='succeeded'?'ok':'pending',outputs:outputs(j),...(detail?{prompt:j.promptOriginal,assets:labeled(j.assets||[])}:{})};
  }
  function group(id,whole) {
    const j=get(id);
    if(!whole || !j.groupId) return [j];
    return jobs.data.jobs.filter(a=>a.groupId===j.groupId && a.createdAt===j.createdAt).sort((a,b)=>a.seq-b.seq);
  }
  const batch=(ids,extra={})=>{
    const records=ids.map(id=>publicJob(get(id)));
    return {id:ids[0],ids,jobs:records,warnings:records.flatMap(j=>j.warnings.map(w=>({jobId:j.id,...w}))),...extra};
  };
  // Serialize only short state transitions. Long waits and checksums must
  // never block status, cancellation, or another caller waiting on this job.
  let tail=Promise.resolve();
  function enqueue(work) {
    const task=tail.then(work);
    tail=task.catch(()=>{});
    return task;
  }
  async function wait(ids,timeout,closed,extra,collect=false) {
    const checked=new Set(ids.filter(id=>get(id).retrieving));
    const automatic=j=>accounts?.getSettings()[j.params?.kind==='image'?'imageAutoMode':'autoMode']===true;
    const autoRead = j => collect && automatic(j) &&
      j.status==='pending_download' && !j.autoRetrieveUsed && !j.turnIsolated;
    const deadline=Date.now()+(timeout||1200)*1000;
    while(!closed()){
      const current=ids.map(get);
      for(const j of current) if(j.retrieving) checked.add(j.id);
      if(current.every(j=>!['running','queued'].includes(j.status))) {
        const pending=collect && current.find(j=>!checked.has(j.id) && autoRead(j));
        if(pending && Date.now()<deadline) {
          checked.add(pending.id);
          try {
            await enqueue(async()=>{
              if(!closed() && Date.now()<deadline && autoRead(get(pending.id)))
                await call('jobs retrieve',{id:pending.id,automatic:true});
            });
          } catch(err) {
            err.data={...batch(ids,extra),...err.data};
            throw err;
          }
          continue;
        }
        const data=batch(ids,extra);
        if(data.jobs.every(j=>j.status==='succeeded' && j.outputs.length>=(j.params?.count||1) &&
            j.outputs.every(o=>o.path || (o.exportPath && fs.existsSync(o.exportPath))))) return data;
        const message = collect && current.some(j=>j.status==='pending_download'&&!automatic(j))
          ? '自动模式已关闭。原任务待取回，可手动使用 jobs retrieve，不要重新提交。'
          : '任务已停止等待，请查看各任务状态及错误。';
        throw fault('TASK_INCOMPLETE',message,6,data);
      }
      if(Date.now()>=deadline) throw fault('TIMEOUT','等待超时，任务未取消。可继续使用 jobs wait。',5,batch(ids,extra));
      await delay(Math.min(500,Math.max(1,deadline-Date.now())));
    }
    throw fault('CLIENT_CLOSED','客户端已关闭',3);
  }
  function show(){
    const w=win();
    if(w.isMinimized()) w.restore();
    w.show();w.focus();
  }
  async function create(cmd,o,agent) {
    const draft=cmd==='draft set';
    check(!(o['dry-run'] && o.wait),'预览不能与等待一起使用');
    check(!(o.draft && ['prompt','prompt-file','asset','asset-id'].some(k=>own(o,k))),'--draft 不能同时指定提示词或素材');
    check(!(own(o,'prompt') && own(o,'prompt-file')),'提示词与提示词文件不能重复');
    const requestId=o['request-id'];
    const signature=Object.keys(o).sort().filter(k=>!['wait','timeout','dry-run','request-id'].includes(k)).map(k=>[k,o[k]]);
    const requestHash=crypto.createHash('sha256').update(JSON.stringify(signature)).digest('hex');
    if(requestId && !o['dry-run']) {
      const previous=jobs.data.jobs.filter(j=>j.requestId===requestId).sort((a,b)=>a.seq-b.seq);
      if(previous.length){
        check(previous.every(j=>j.requestHash===requestHash),'request-id 已用于另一组参数。','REQUEST_CONFLICT',4);
        return batch(previous.map(j=>j.id),{requestId,reused:true});
      }
    }
    const base=o.draft ? await call('draft get',{kind:o.kind||'video'}) : null;
    const prompt=base?.prompt ?? (o['prompt-file']?textFile(o['prompt-file'],readTextFileAuto):o.prompt||'');
    check((draft || prompt.trim()) && prompt.length<=16000,'请提供非空提示词，最多 16000 字');
    const params=o.kind==='image'?{kind:'image',ratio:o.ratio??base?.params.ratio??'1:1',count:1}:{ratio:o.ratio??base?.params.ratio??'16:9',duration:o.duration??base?.params.duration??30,count:1,
      more:{subtitles:o.subtitles??base?.params.more?.subtitles??false,bgm:o.bgm??base?.params.more?.bgm??false,
        language:o.language??base?.params.more?.language??'自动'}};
    const count=o.count||1;
    const input=base?{kind:o.kind,'asset-id':base.assets.map(a=>a.id)}:o;
    const preview=await prepareAssets(assets,input);
    if(base){
      for(const a of preview){
        const ref=base.assets.find(item=>item.id===a.id);
        if(ref?.cut)a.cut=ref.cut;
      }
      if(o.ratio==null && base.params.ratioChoice==='reference'){
        check(params.ratio!=='reference'&&preview.some(a=>a.id===base.params.ratioAssetId),'草稿画幅参考不可用，请先在工坊重新指定');
        Object.assign(params,{ratioChoice:'reference',ratioAssetId:base.params.ratioAssetId});
      }
    }
    const valid=new Set(labeled(preview).map(a=>a.ref));
    for(const match of prompt.matchAll(/@(?:图片|视频|音频)\d+/g)) check(valid.has(match[0]),'没有对应素材：'+match[0],'MISSING_REFERENCE');
    if(o['dry-run']) return {dryRun:true,prompt,params,count,assets:labeled(preview),...(await call('preview',{prompt,params,assets:preview,count}))};
    if(!draft && input.asset?.length) await call('preflight',{params,count});
    const items=await materialize(assets,input,preview);
    if(draft) return call('draft set',{prompt,params,assets:items});
    const result=await call('submit',{prompt,params,assets:items,count,requestId,requestHash,agent});
    return batch(result.ids,{requestId,reused:false});
  }
  function page(rows,o,convert) {
    const start=o.offset||0,end=start+(o.limit||50);
    return {total:rows.length,offset:start,next:end<rows.length?end:null,items:rows.slice(start,end).map(convert)};
  }
  async function execute(cmd,o,agent) {
    const kind=o.kind||'video';
    const sameKind=j=>(j.params?.kind||'video')===kind;
    const history=kind==='image'?jobs.data.imageHistory:jobs.data.history;
    if(cmd==='status'){
      const counts={};
      for(const j of jobs.data.jobs.filter(sameKind)) counts[j.status]=(counts[j.status]||0)+1;
      return {version:schema.version,protocol:1,pid:process.pid,queue:counts,
        warningCount:jobs.data.jobs.filter(j=>sameKind(j)&&j.warnings?.length).length,...await call('status',{kind})};
    }
    if(cmd==='open'){
      const view=o.view||'studio';
      check(['studio','images','accounts','library','monitor','guide'].includes(view),'页面名称无效');
      show();return call(cmd,{view});
    }
    if(cmd==='accounts import') {
      check(o.file && /\.(txt|csv)$/i.test(o.file),'请指定本地 .txt 或 .csv 文件');
      const r=await importAccounts(textFile(o.file,readTextFileAuto,2*1024*1024));
      if(!r.ok) throw fault('IMPORT_FAILED','导入失败，请检查账号文件格式。',4,{lines:(r.errors||[]).map(e=>e.line)});
      await call('refresh');
      return {added:r.added,updated:r.updated,ids:r.addedIds.concat(r.updatedIds)};
    }
    if(cmd==='accounts list') return call(cmd);
    if(cmd.startsWith('accounts ')) {
      const a=accounts.list().accounts.find(a=>a.id===o.account || a.email.toLowerCase()===o.account.toLowerCase());
      check(a,'未找到账号','NOT_FOUND',4);
      if(['accounts switch','accounts login','accounts relogin'].includes(cmd)) show();
      return call(cmd,{id:a.id});
    }
    if(cmd.startsWith('library ')){
      const op=cmd.slice(8);
      if(['select','rename','link','unlink','order'].includes(op))check(o.collection,'请指定 --collection 文件 ID');
      if(op==='rename')check(o.name,'请指定 --name');
      if(o.order)check(['asc','desc'].includes(o.order),'--order 应为 asc 或 desc');
      try {
        let result=await ctx.library(op,o);
        if(op==='list') {
          if((o.sort||result.file.sort)==='duration'){
            const unknown=result.items.filter(a=>a.type!=='image'&&!a.duration);
            // Keep each local probe batch under the desktop call timeout.
            for(let i=0;i<unknown.length;i+=12) {
              await call('library measure',{items:unknown.slice(i,i+12).map(({id,type,url})=>({id,type,url}))});
            }
            if(unknown.length)result=await ctx.library(op,{...o,collection:result.file.id});
          }
          return {file:result.file,...page(result.items,o,a=>a)};
        }
        return result;
      } catch(e) {throw fault('LIBRARY',e.message,4);}
    }
    if(cmd==='assets list'){
      check(!o.type||keys.includes(o.type),'素材类型须为 image/video/audio');
      return page(Object.values(assets.data.assets).filter(a=>!o.type||a.type===o.type).sort((a,b)=>b.createdAt-a.createdAt),o,a=>assets.publicAsset(a));
    }
    if(cmd==='assets add'){
      check(o.asset?.length,'需要至少一个 --asset 文件');
      return {assets:labeled(await materialize(assets,o,await prepareAssets(assets,o)))};
    }
    if(cmd==='settings get'){
      const {concurrency,configuredConcurrency}=await call('queue limit',{kind});
      const settings=accounts.getSettings();
      return {...settings,concurrency,configuredConcurrency,autoMode:kind==='image'?settings.imageAutoMode:settings.autoMode};
    }
    if(cmd==='settings set'){
      check(own(o,'auto-login'),'请指定 --auto-login on 或 off');
      const next=accounts.updateSettings({autoLogin:o['auto-login']});
      const {concurrency,configuredConcurrency}=await call('refresh');
      return {...next,concurrency,configuredConcurrency};
    }
    if(cmd.startsWith('save ')){
      const config=videoSave.load(dir,kind), defaults=videoSave.defaultsFor(kind);
      if(cmd==='save get') return {config,tags:videoSave.tags.filter(t=>kind!=='image'||t!=='时长'),defaults};
      check(!o.reset || Object.keys(o).filter(k=>k!=='kind').length===1,'--reset 不可和其他参数混用');
      let next;
      try {
        const patch=Object.fromEntries(['directory','mode','name','folder'].filter(k=>own(o,k)).map(k=>[k,o[k]]));
        next=videoSave.settings(o.reset?defaults:{...config,...patch});
        if(next.directory) next.directory=await videoSave.checkRoot(dir,next.directory);
      } catch {throw fault('INVALID_SAVE_OPTIONS','请检查目录、分文件模式和命名模板。');}
      const seq=jobs.data.nextSeq;
      const preview=videoSave.names(next,{id:'j'+seq,seq,groupSeq:kind==='image'?jobs.data.nextImageGroupSeq:jobs.data.nextGroupSeq,createdAt:Date.now(),params:{kind,duration:o.duration||30,ratio:o.ratio||(kind==='image'?'1:1':'16:9')}}).relative;
      if(cmd==='save set') videoSave.save(dir,next,kind);
      return {config:next,preview};
    }
    if(cmd==='submit'||cmd==='draft set') return create(cmd,o,agent);
    if(cmd==='draft get'||cmd==='draft clear') return call(cmd,{kind});
    if(cmd.startsWith('history ')) {
      const action=cmd.slice(8);
      if(action==='files') {
        const {activeId,files}=history;
        return {activeId,files:files.map(f=>({...f,groups:new Set(jobs.data.jobs.filter(j=>sameKind(j)&&j.historyId===f.id).map(j=>j.groupId||j.id)).size}))};
      }
      if(action!=='create')check(o.collection,'请指定 --collection 记录文件 ID');
      if(action==='remove')check(o.yes,'删除空文件需要 --yes');
      if(action==='rename')check(o.name,'请指定 --name');
      return call('history action',{kind,action,collection:o.collection,name:o.name,ids:o.id?[o.id]:[]});
    }
    if(cmd==='jobs list') {
      if(o.collection)check(history.files.some(f=>f.id===o.collection),'找不到记录文件');
      if(o.status) check(['queued','running','succeeded','canceled','failed','pending_download','warning'].includes(o.status),'未知任务状态');
      return page(jobs.data.jobs.filter(j=>sameKind(j)&&(!o.collection||o.collection===j.historyId)&&(!o.status||(o.status==='warning'?j.warnings?.length:o.status===j.status))&&(!o['request-id']||o['request-id']===j.requestId))
        .sort((a,b)=>b.seq-a.seq),o,j=>publicJob(j));
    }
    const job=get(o.id);
    if(cmd==='jobs show') return o.group?{jobs:group(o.id,true).map(j=>publicJob(j,true))}:publicJob(job,true);
    if(cmd==='jobs trace') return {id:o.id,events:(job.trace||[]).slice(-(o.limit||240))};
    if(cmd==='jobs export'||cmd==='jobs play') {
      const out=outputs(job).find(item=>item.index===(o.index||1));
      check(out?.path,'该成品尚未保存或文件已丢失','NO_OUTPUT',4);
      if(cmd==='jobs play'){show();return call(cmd,{id:o.id,index:out.index});}
      check(o.directory,'请指定 --directory');
      const root=await videoSave.checkRoot(dir,o.directory).catch(()=>null);
      check(root,'目标须为工作台数据目录之外的现有可写文件夹');
      const target=path.join(root,job.id+'-'+path.basename(out.path));
      try{await fs.promises.copyFile(out.path,target,fs.constants.COPYFILE_EXCL);}
      catch(err){throw fault(err.code==='EEXIST'?'ALREADY_EXISTS':'COPY_FAILED','复制失败，未覆盖已有文件。',4);}
      return {id:o.id,path:target,warnings:job.warnings||[]};
    }
    if(['jobs locate','jobs monitor','jobs recall'].includes(cmd)) show();
    const result=await call(cmd,{id:o.id});
    if(['jobs retry','jobs retrieve','jobs cancel'].includes(cmd)) return batch([o.id]);
    return result;
  }
  return async (packet,closed=()=>false,track=()=>{})=>{
    const {cmd,o,mutation}=parse(packet);
    if(cmd==='agents list') return ctx.agents.snapshot();
    const agent=identify(packet.caller,o.agent,o['agent-id']);
    delete o.agent;
    delete o['agent-id']; // Caller identity must not affect request-id deduplication.
    track(agent,cmd,o.id);
    if(cmd==='agents connect') {
      const end=Date.now()+(o.timeout||3600)*1000;
      while(!closed() && Date.now()<end) await delay(Math.min(500,Math.max(1,end-Date.now())));
      return {agent,disconnected:true};
    }
    if(cmd==='jobs wait') return wait(group(o.id,o.group).map(j=>j.id),o.timeout,closed);
    if(cmd==='jobs result') {
      const ids=group(o.id,o.group).map(j=>j.id);
      const directory=o.directory && await videoSave.checkRoot(dir,o.directory).catch(()=>null);
      if(o.directory) check(directory,'目标须为工作台数据目录之外的现有可写文件夹');
      const data=await wait(ids,o.timeout,closed,{},true);
      return verifyOutputs(data,{directory,preview:o.preview,call,closed,fault});
    }
    const work=()=>{
      check(!closed(),'连接已关闭','CLIENT_CLOSED',3);
      return execute(cmd,o,agent);
    };
    const result=await (mutation?enqueue(work):work());
    if(o.wait) return wait(result.ids,o.timeout,closed,{requestId:result.requestId,reused:result.reused});
    return result;
  };
}
module.exports={createRouter,parse,fault};

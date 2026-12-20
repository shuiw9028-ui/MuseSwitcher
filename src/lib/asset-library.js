'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const byName = new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
const types = ['image','audio','video'];
const sorts = ['custom','name','duration','size'];

function ensureLibrary(data) {
  if (!data.library?.files?.length) {
    data.library = {activeId:'default',files:[{id:'default',name:'未命名文件',
      ids:Object.values(data.assets).sort((a,b)=>b.createdAt-a.createdAt).map(a=>a.id),sort:'custom',desc:false}]};
  }
  return data.library;
}

function collection(data,id) {
  const lib=ensureLibrary(data);
  const file=lib.files.find(f=>f.id===(id||lib.activeId));
  if(!file) throw Error('资产文件不存在，请重新选择');
  return file;
}

function fileInfo({id,name,ids,sort,desc}) {
  return {id,name,count:ids.length,sort,desc};
}

// Commit index mutations synchronously with the asset records. File labels
// never form part of a filesystem path.
function mutate(store, fn) {
  const old=ensureLibrary(store.data);
  const next=structuredClone(old);
  const value=fn(next);
  store.data.library=next;
  try { store.save(); }
  catch(err){ store.data.library=old; throw err; }
  return value;
}

function title(files,input,except) {
  let value=String(input||'').trim();
  if(value.length>48 || /[\x00-\x1f]/.test(value)) throw Error('名称最多 48 个字符，不能包含换行');
  const exists=s=>files.some(f=>f.id!==except && f.name.toLowerCase()===s.toLowerCase());
  if(!value) {
    value='未命名文件';
    for(let i=2;exists(value);i++)value='未命名文件 '+i;
  }
  if(exists(value)) throw Error('已有同名文件，请换一个名称');
  return value;
}

function sorted(items,sort,desc) {
  if(!sorts.includes(sort)) throw Error('不支持的排序方式');
  if(sort==='custom') return items;
  const dir=desc?-1:1;
  return items.sort((a,b)=>{
    if(sort==='name') return dir*byName.compare(a.name,b.name);
    if(sort==='duration' && (!a.duration||!b.duration)) return Number(!!b.duration)-Number(!!a.duration);
    return dir*((a[sort]||0)-(b[sort]||0));
  });
}

function createLibrary({assets,jobs,resolveGenerationFile,cliPath}) {
  function record(id) {
    if(typeof id!=='string'||!Object.hasOwn(assets.data.assets,id)) throw Error('素材不存在');
    return assets.data.assets[id];
  }
  function libraryAsset(a) {
    const result=assets.publicAsset(a);
    if(a.libraryCut)result.cut=structuredClone(a.libraryCut);
    return result;
  }
  function local(id) {
    const a=record(id);
    const p=assets.pathFor(id);
    if(!types.includes(a.type)||!/^source\.[a-z0-9]{2,5}$/i.test(a.file) || !fs.existsSync(p))
      throw Error('原素材已移除，无法使用');
    return p;
  }
  function link(folder,ids) {
    const add=ids.filter(id=>!folder.ids.includes(id));
    folder.ids.unshift(...add);
    return {count:add.length,file:fileInfo(folder)};
  }
  return async function library(op,o={}) {
    const data=assets.data, lib=ensureLibrary(data);
    if(op==='files') return {activeId:lib.activeId,files:lib.files.map(fileInfo)};
    if(op==='create') return mutate(assets,next=>{
      const f={id:crypto.randomUUID(),name:title(next.files,o.name),ids:[],sort:'custom',desc:false};
      next.files.push(f);
      return fileInfo(f);
    });
    const file=collection(data,o.collection);
    if(op==='setCut'){
      const a=record(o.id);
      if(!file.ids.includes(a.id))throw Error('素材已移出当前文件');
      local(a.id);
      const previous=a.libraryCut;
      if(o.cut===null)delete a.libraryCut;
      else a.libraryCut=require('./edit-media').cleanCut(a.type,o.cut);
      try{assets.save();}
      catch(e){if(previous)a.libraryCut=previous;else delete a.libraryCut;throw e;}
      return libraryAsset(a);
    }
    if(op==='edit') {
      const source=local(o.id);
      return require('./edit-media').edit(assets,record(o.id),source,o,file.id);
    }
    if(op==='import') {
      if(!Array.isArray(o.paths) || !o.paths.length || o.paths.length>120) throw Error('一次请选择 1 至 120 个素材');
      return assets.addFiles(o.paths,{}, {collection:file.id,libraryOnly:true});
    }
    if(op==='list') {
      if(o.type && !types.includes(o.type)) throw Error('未知素材类型');
      const items=file.ids.map(id=>data.assets[id]).filter(a=>a&&(!o.type||o.type===a.type))
        .map(libraryAsset);
      return {file:fileInfo(file),items:sorted(items,o.sort||file.sort,o.order?o.order==='desc':file.desc)};
    }
    if(op==='metadata') {
      const changed=[];
      for(const {id,duration} of o.items||[]) {
        const a=record(id);
        if(a.type!=='image'&&!a.duration&&Number.isFinite(duration)&&duration>0&&duration<1e8)
          changed.push([a,duration]);
      }
      if(changed.length) {
        for(const [a,v] of changed)a.duration=v;
        try { assets.save(); } catch(e) { for(const [a] of changed)delete a.duration; throw e; }
      }
      return {count:changed.length};
    }
    if(op==='save') {
      const job=jobs.get(o.id);
      const out=job?.outputs?.find(a=>Number(a.index)===Number(o.index||1));
      if(!out) throw Error('未找到这条任务的成片');
      const p=resolveGenerationFile(job.id,out.file);
      if(!p || !fs.existsSync(p)) throw Error('成品文件不存在');
      const result=await assets.addFiles([p],{},{
        collection:file.id,outputKey:[job.id,out.index,out.sha256||out.file].join(':'),
        expected:out.sha256, duration:out.duration, name:job.id+(job.params?.kind==='image'?'-图片':'-视频')+out.index+path.extname(p)
      });
      if(!result.accepted.length) throw Error(result.rejected[0]?.reason||'成品加入失败');
      return {file:fileInfo(collection(data,file.id)),asset:result.accepted[0],reused:!!result.reused};
    }
    const ids=[...new Set(o['asset-id']||[])];
    if(['copy','link','order','use','unlink'].includes(op)) {
      if(!ids.length) throw Error('请选择素材');
      ids.forEach(record);
    }
    if(op==='copy') {
      if(ids.length!==1) throw Error('每次只能复制一个素材');
      const p=local(ids[0]);
      try {
        await promisify(execFile)(cliPath(),['--internal-copy-asset',p],{windowsHide:true,timeout:15000});
      } catch { throw Error('复制失败，请检查原文件或稍后重试'); }
      return {copied:true};
    }
    if(op==='use') {
      for(const id of ids) local(id);
      return {items:ids.map(id=>libraryAsset(record(id)))};
    }
    return mutate(assets,next=>{
      const f=next.files.find(a=>a.id===file.id);
      if(op==='select') next.activeId=f.id;
      else if(op==='rename') f.name=title(next.files,o.name,f.id);
      else if(op==='link') return link(f,ids);
      else if(op==='unlink') f.ids=f.ids.filter(id=>!ids.includes(id));
      else if(op==='sort') {
        if(!sorts.includes(o.sort)) throw Error('未知排序');
        f.sort=o.sort;f.desc=f.sort!=='custom'&&o.order==='desc';
      } else if(op==='order') {
        // A filtered drag permutes only matching slots. Other types stay put.
        const visible=new Set(ids);
        if(!ids.every(id=>f.ids.includes(id)))throw Error('素材列表已变化，请重新打开');
        let i=0;
        f.ids=f.ids.map(id=>visible.has(id)?ids[i++]:id);
        f.sort='custom';f.desc=false;
      } else throw Error('不支持的资产库操作');
      return fileInfo(f);
    });
  };
}
module.exports={ensureLibrary,collection,createLibrary,sorted};

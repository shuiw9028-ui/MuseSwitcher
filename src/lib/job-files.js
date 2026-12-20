'use strict';
const {randomUUID} = require('node:crypto');
const fallback = () => ({activeId:'default',files:[{id:'default',name:'未命名文件'}]});
const groupKey = j => j.groupId || j.id;
const clean = v => typeof v === 'string' ? v.trim().replace(/[\u0000-\u001f\u007f]/g,' ') : '';

function restoreHistory(data) {
  const files = [];
  const ids = new Set();
  for (const file of Array.isArray(data.history?.files) ? data.history.files : []) {
    if (!file || !/^(default|h-[a-f0-9-]{36})$/.test(file.id) || !clean(file.name) || ids.has(file.id)) continue;
    ids.add(file.id);
    files.push({id:file.id,name:clean(file.name)});
  }
  data.history = files.length ? {files,activeId:ids.has(data.history.activeId)?data.history.activeId:files[0].id} : fallback();
  const byGroup = new Map();
  for (const j of data.jobs) {
    const key = groupKey(j);
    if (!byGroup.has(key)) byGroup.set(key,ids.has(j.historyId)?j.historyId:data.history.files[0].id);
    j.historyId = byGroup.get(key);
  }
}

// Logical file membership only: no paths, output moves, retries or queue changes.
function changeHistory(store, {action,collection,name,ids} = {}) {
  const data = store.data;
  const previous = data.history;
  const history = {activeId:previous.activeId,files:previous.files.map(f=>({...f}))};
  const file = history.files.find(f=>f.id===collection);
  const moved = new Map();
  let destination=file?.id;
  if (action !== 'create' && !file) throw new Error('找不到记录文件');
  if (action === 'create' || action === 'rename') {
    let label = clean(name);
    if (!label && action === 'create') {
      label = '未命名文件';
      let n = 2;
      while (history.files.some(f=>f.name===label)) label = '未命名文件 '+n++;
    }
    if (!label || label.length>36) throw new Error('文件名须为 1 至 36 个字符');
    if (history.files.some(f=>f.name===label && (action==='create'||f!==file))) throw new Error('已有同名记录文件');
    if (action==='create') {
      history.activeId = 'h-'+randomUUID();
      history.files.push({id:history.activeId,name:label});
    } else file.name = label;
  } else if (action === 'select') {
    history.activeId = file.id;
  } else if (action === 'order') {
    const from=history.files.indexOf(file);
    const anchor=history.files.find(f=>f.id===ids?.[0]);
    if(!anchor||anchor===file||!['before','after'].includes(ids?.[1]))throw Error('文件顺序已变化，请重试');
    history.files.splice(from,1);
    history.files.splice(history.files.indexOf(anchor)+Number(ids[1]==='after'),0,file);
  } else if(action==='dissolve'){
    const remaining=history.files.filter(f=>f!==file);
    if(!remaining.length){
      if(ids?.[0])throw Error('目标文件已变化');
      remaining.push({id:'h-'+randomUUID(),name:'未命名文件'});
    }else if(!remaining.some(f=>f.id===ids?.[0]))throw Error('目标文件已变化');
    destination=ids?.[0]||remaining[0].id;
    for(const j of data.jobs)if(j.historyId===file.id){
      moved.set(j,j.historyId);j.historyId=destination;
    }
    history.files=remaining;
    if(history.activeId===file.id)history.activeId=destination;
  } else if (action === 'remove') {
    if (history.files.length===1 || data.jobs.some(j=>j.historyId===file.id)) throw new Error('仅可删除空文件，且至少保留一个文件');
    history.files = history.files.filter(f=>f!==file);
    if (history.activeId===file.id) history.activeId = history.files[0].id;
  } else if (action === 'move') {
    const requested = new Set(Array.isArray(ids)?ids:[]);
    const selected = data.jobs.filter(j=>requested.has(j.id));
    if (!requested.size || selected.length!==requested.size) throw new Error('请选择有效任务');
    const groups = new Set(selected.map(groupKey));
    for (const j of data.jobs) if (groups.has(groupKey(j))) {
      moved.set(j,j.historyId);
      j.historyId = file.id;
    }
  } else throw new Error('无效的记录文件操作');
  data.history = history;
  try { store.save(); }
  catch (e) {
    data.history = previous;
    for (const [j,old] of moved) j.historyId = old;
    throw e;
  }
  return {history,moved:Array.from(moved.keys(),j=>j.id),destination};
}
module.exports = {fallback,restoreHistory,changeHistory};

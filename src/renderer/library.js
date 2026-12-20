'use strict';

// The shared picker and management page own only view state. The main process owns all references,
// collection membership and order. Reusing a reference never imports a copy.
window.createAssetLibrary = function({makeEl,formatBytes,toast,assetThumbSvg,useDragGrip,draft,preview,startEdit,attach,toStudio,imageOnly}) {
  const $=id=>document.getElementById(id);
  const picker=$('libraryDialog'), manager=$('libraryView'), grid=$('libGrid'), scroll=$('libScroll');
  const search=$('libSearch'), upload=$('libUploadInput'), unlink=$('unlinkDialog');
  let dialog=picker, idle=Promise.resolve();
  const managing=()=>dialog===manager;
  const tools=$('libTools'), form=$('libForm'), message=$('libMessage');
  const tabs=tools.querySelector('.lib-tabs'), order=tools.querySelector('.lib-order');
  const use=$('libUse'), back=$('libBack');
  const selected=new Set();
  const kinds=[['all','全部'],['image','图片'],['audio','音频'],['video','视频']];
  const sorts=[['custom','自定义'],['name','名称'],['duration','时长'],['size','大小']];
  let files, file, active, items=[], filter='all', target='', source=null;
  let mode, busy=false, edit='', epoch=0, mediaStop=null;
  const durationText=n=>n>0?Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0'):'';
  const button=(name,label,handler)=>{
    const el=makeEl('button',name,label);
    el.type='button';el.onclick=handler;
    return el;
  };
  async function api(action,payload) {
    const response=await window.museApp.library(action,payload);
    if(!response?.ok)throw Error(response?.error||'无法读取资产库');
    return response.data;
  }
  function note(text,error=false) {
    message.textContent=text;
    message.title=text;
    message.classList.toggle('error',error);
  }
  async function run(fn) {
    if(busy)return;
    busy=true;
    let finish;
    idle=new Promise(resolve=>{finish=resolve;});
    dialog.setAttribute('aria-busy','true');
    try {await fn();}
    catch(e){note(e.message||'操作失败',true);}
    finally {busy=false;dialog.removeAttribute('aria-busy');finish();}
  }
  function footer() {
    const pick=mode==='browse';
    $('libUnlink').hidden=!managing() || !pick || !file || !selected.size;
    use.hidden=managing() && pick && !file;
    $('libLink').hidden=!pick || !file || !selected.size;
    $('libClear').hidden=!pick || !selected.size;
    use.disabled=pick?!selected.size:!target;
    use.textContent=pick?'添加到工坊'+(selected.size?' ('+selected.size+')':''):mode==='link'?'确认链接':'加入此文件';
    note(pick?(selected.size?'已选 '+selected.size+' 项':file?'可多选 · 双击预览':files.length+' 个文件'):
      target?'目标：'+files.find(f=>f.id===target)?.name:'请选择目标文件');
  }
  function stopMedia(){
    epoch++;
    if(mediaStop)mediaStop();
    mediaStop=null;
  }
  function hideEdit(){
    edit='';form.hidden=true;$('libName').value='';
  }
  function editName(what){
    edit=what;form.hidden=false;
    $('libName').value=what==='rename'?file.name:'';
    $('libName').focus();$('libName').select();
  }
  function drawFiles(){
    $('libraryTitle').title='';
    const choosing=mode!=='browse';
    dialog.classList.add('files-view');
    $('libraryTitle').textContent=mode==='save'?'加入资产库':mode==='link'?'链接到文件':'资产库';
    back.hidden=mode!=='link';back.textContent='‹ 返回素材';
    $('libRename').hidden=true;$('libNew').hidden=false;
    $('libHint').textContent=choosing?(mode==='save'?'选择保存成片的文件，入库后不受任务清理影响。':'同一素材可链接到多个文件，不重复占用空间。'):
      '请选择文件。新上传的素材会自动存入最近打开的文件。';
    tools.hidden=true;
    search.hidden=$('libUpload').hidden=true;
    grid.replaceChildren();
    for(const f of files){
      const btn=button('lib-file','',()=>{
        if(choosing){
          target=f.id;
          for(const b of grid.children)b.setAttribute('aria-pressed',String(b===btn));
          footer();
        }else run(()=>enter(f.id));
      });
      btn.dataset.fileId=f.id;
      btn.title=f.name;
      btn.setAttribute('aria-pressed',String(f.id===target));
      const icon=makeEl('span','lib-folder');
      icon.innerHTML='<svg viewBox="0 0 48 40" aria-hidden="true"><path fill="#c5bcff" stroke="none" d="M3 9a5 5 0 015-5h12l6 6h14a5 5 0 015 5v17a4 4 0 01-4 4H7a4 4 0 01-4-4z"/><rect x="7" y="13" width="34" height="17" rx="3" fill="white" stroke="none"/><path fill="currentColor" stroke="none" d="M3 20a4 4 0 014-4h34a4 4 0 014 4v12a5 5 0 01-5 5H8a5 5 0 01-5-5z"/></svg>';
      btn.append(icon,makeEl('strong','',f.name),makeEl('small','',f.count+' 个素材'));
      if(f.id===active)btn.append(makeEl('span','lib-current','当前上传'));
      grid.append(btn);
    }
    footer();
  }
  async function folders(){
    stopMedia();hideEdit();
    const data=await api('files');
    files=data.files;active=data.activeId;target='';
    if(mode==='browse')file=null;
    scroll.scrollTop=0;drawFiles();
  }
  function visible(){
    const q=search.value.trim().toLowerCase();
    return items.filter(a=>(managing()||!imageOnly()||a.type==='image') && (filter==='all'||a.type===filter) && (!q || a.name.toLowerCase().includes(q)));
  }
  search.oninput=()=>{scroll.scrollTop=0;drawItems();};
  function drawTools(){
    tabs.replaceChildren();
    for(const [key,label] of kinds){
      const images=!managing()&&imageOnly();
      if(images && key!=='all' && key!=='image')continue;
      const n=key==='all'&&!images?items.length:items.filter(a=>a.type===(images?'image':key)).length;
      const b=button('',label,()=>{
        filter=key;scroll.scrollTop=0;drawTools();drawItems();
      });
      b.append(makeEl('small','',String(n)));
      b.dataset.kind=key;
      b.setAttribute('aria-pressed',String(filter===key));tabs.append(b);
    }
    order.replaceChildren();
    for(const [key,label] of sorts){
      const chosen=file.sort===key;
      const b=button('',label+(chosen&&key!=='custom'?(file.desc?' ↓':' ↑'):''),()=>run(async()=>{
        if(chosen&&key==='custom')return;
        await api('sort',{collection:file.id,sort:key,order:chosen&&!file.desc?'desc':'asc'});
        await loadItems();
      }));
      b.title=key==='custom'?'拖动素材改变位置':'按'+label+'排序，再次点击切换升降序';
      b.dataset.sort=key;
      b.setAttribute('aria-pressed',String(chosen));order.append(b);
    }
    $('libHint').textContent=file.sort==='custom'?'拖动方块调整顺序，或按 Alt + 左右键。上传素材自动存入此文件。':
      '再次点击同一排序项切换升降序。上传素材自动存入此文件。';
  }
  function markSelections(){
    const inDraft=new Set(draft().map(a=>a.id));
    for(const el of grid.querySelectorAll('.lib-tile')){
      const id=el.dataset.id, picked=selected.has(id);
      el.classList.toggle('chosen',picked);
      el.querySelector('.lib-pick').setAttribute('aria-pressed',String(picked));
      el.querySelector('.lib-mark').textContent=picked?'✓':inDraft.has(id)?'已添加':'';
    }
    footer();
  }
  async function move(id,to,after){
    const ids=visible().map(a=>a.id), from=ids.indexOf(id), end=ids.indexOf(to);
    if(file.sort!=='custom'||from<0||end<0||from===end)return;
    ids.splice(from,1);
    ids.splice(ids.indexOf(to)+(after?1:0),0,id);
    await api('order',{collection:file.id,'asset-id':ids});
    await loadItems(true);
    const moved=Array.from(grid.children).find(el=>el.dataset.id===id);
    moved?.querySelector('.lib-pick')?.focus({preventScroll:true});
  }
  function bindOrder(tile,pick){
    const id=tile.dataset.id;
    pick.draggable=true;
    pick.onkeydown=e=>{
      if(e.altKey && ['ArrowLeft','ArrowRight'].includes(e.key)){
        e.preventDefault();
        const peer=e.key==='ArrowLeft'?tile.previousElementSibling:tile.nextElementSibling;
        if(peer)run(()=>move(id,peer.dataset.id,e.key==='ArrowRight'));
      }
    };
  }
  window.bindLiveOrder(grid,'.lib-tile','id',{
    start(e,tile){
      if(file?.sort!=='custom'||!tile.querySelector('.lib-pick')?.draggable)return false;
      e.dataTransfer.effectAllowed='move';
      e.dataTransfer.setData('application/x-muse-library-id',tile.dataset.id);
      useDragGrip(e);
    },
    commit:(from,to,after)=>run(()=>move(from,to,after))
  });
  function drawItems(){
    const shown=visible();
    grid.replaceChildren();
    if(!shown.length)grid.append(makeEl('p','lib-empty',search.value.trim()?'没有匹配的素材':items.length?'此类型暂无素材':managing()?'还没有素材。点击右上角「上传素材」添加。':'还没有素材。点击工坊的「＋」上传后会自动存到这里。'));
    shown.forEach((a,index)=>{
      const tile=makeEl('div','lib-tile');tile.dataset.id=a.id;
      const pick=button('lib-pick','',e=>{
        if(e.detail>1)return;
        if(selected.has(a.id))selected.delete(a.id);else selected.add(a.id);
        markSelections();
      });
      pick.title=a.name+' · '+formatBytes(a.size);
      pick.setAttribute('aria-label','选择 '+a.name);
      const art=makeEl('span','lib-art '+a.type);
      art.innerHTML=assetThumbSvg(a);
      if(a.type==='image') {
        const img=makeEl('img');img.alt='';img.loading='lazy';img.decoding='async';img.draggable=false;
        img.onerror=()=>{img.remove();tile.classList.add('missing');};
        img.src=a.url;art.append(img);
      } else if(a.type==='video') window.videoCovers.bind(art,a);
      if(a.type!=='image')art.append(makeEl('span','lib-duration',durationText(a.duration)||(a.type==='audio'?'音频':'视频')));
      art.append(makeEl('span','lib-mark'));
      if(a.cut){
        art.append(makeEl('span','wm-cut-tag','裁剪草稿'));
        pick.title+=' · 已设置裁剪，提交时生效';
      }
      pick.append(art,makeEl('span','lib-name',a.name),makeEl('small','',formatBytes(a.size)));
      const editor={collection:file.id,apply:async(original,copy)=>{
        if(file?.id!==editor.collection)return;
        selected.delete(original.id);selected.add(copy.id);search.value='';
        await loadItems(true);note(copy.cut?'已保存裁剪设置，原件不变':'已恢复原素材');
        Array.from(grid.children).find(t=>t.dataset.id===copy.id)?.scrollIntoView({block:'nearest'});
      }};
      const see=()=>preview(shown,index,editor);
      const selectOnly=()=>{selected.clear();selected.add(a.id);markSelections();};
      tile.oncontextmenu=e=>window.workshopMedia.menu(e,[
        ['view','预览素材',see],
        ['cut','裁剪素材',()=>startEdit(a,editor)],
        ['copy',a.cut?'复制原件':'复制素材',()=>run(async()=>{await api('copy',{'asset-id':[a.id]});note('已复制素材');})],
        ['paste','粘贴入库',()=>pasteInto(file.id)],
        ['add','添加到工坊',()=>{selectOnly();use.click();}],
        ['link','链接到其他文件',()=>{selectOnly();$('libLink').click();}],
        ...(managing()?[['remove','从此文件移出',()=>{selectOnly();$('libUnlink').click();}]]:[])
      ]);
      const zoom=button('lib-zoom','',see);
      zoom.title='预览 '+a.name;zoom.setAttribute('aria-label',zoom.title);
      zoom.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></svg>';
      pick.ondblclick=()=>{if(selected.has(a.id))selected.delete(a.id);else selected.add(a.id);markSelections();see();};
      if(file.sort==='custom'&&(managing()||!imageOnly()))bindOrder(tile,pick);
      tile.append(pick,zoom);grid.append(tile);
    });
    markSelections();
  }
  // Probe only local assets, at most three decoders at a time. Nothing plays.
  async function metadata(epochAtStart,rows){
    const headless=epochAtStart===null;
    const valid=()=>headless || epochAtStart===epoch;
    const pending=rows.filter(a=>['audio','video'].includes(a.type) && !a.duration);
    const changed=[], running=new Set();
    if(!headless)mediaStop=()=>{for(const cancel of [...running])cancel();};
    async function worker(){
      while(valid()&&pending.length){
        const a=pending.shift();
        await new Promise(resolve=>{
          const media=document.createElement(a.type);
          let done=false;
          function finish(){
            if(done)return;
            done=true;clearTimeout(timer);running.delete(finish);
            if(valid()){
              const el=headless ? null : Array.from(grid.children).find(t=>t.dataset.id===a.id);
              if(!a.duration&&Number.isFinite(media.duration)&&media.duration>0){
                a.duration=media.duration;changed.push({id:a.id,duration:a.duration});
                if(el)el.querySelector('.lib-duration').textContent=durationText(a.duration);
              }
            }
            media.onloadedmetadata=media.onloadeddata=media.onerror=null;
            media.removeAttribute('src');media.load();resolve();
          }
          const timer=setTimeout(finish,4500);
          running.add(finish);
          media.muted=true;media.preload='metadata';
          media.onloadedmetadata=finish;
          media.onerror=finish;media.src=a.url;
        });
      }
    }
    await Promise.all([worker(),worker(),worker()]);
    if(changed.length){
      await api('metadata',{items:changed});
      if(!headless&&epoch===epochAtStart&&file.sort==='duration'){
        const result=await api('list',{collection:file.id});
        if(epoch!==epochAtStart)return;
        const refs=new Map(rows.map(a=>[a.id,a]));
        items=result.items.map(a=>refs.get(a.id)||a);drawItems();
      }
    }
  }
  async function loadItems(keep=false){
    stopMedia();hideEdit();
    const snapshot=await api('list',{collection:file.id});
    file=snapshot.file;items=snapshot.items;
    if(!keep)scroll.scrollTop=0;
    dialog.classList.remove('files-view');
    back.hidden=false;back.textContent='‹ 全部文件';
    $('libNew').hidden=true;$('libRename').hidden=false;
    $('libraryTitle').textContent=file.name;
    $('libraryTitle').title=file.name;
    tools.hidden=false;
    search.hidden=$('libUpload').hidden=!managing();
    drawTools();drawItems();
    metadata(epoch,items).catch(()=>note('部分素材时长暂时无法读取',true));
  }
  async function enter(id){
    file=await api('select',{collection:id});
    filter='all';search.value='';await loadItems();
  }
  form.onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const f=await api(edit,{name:$('libName').value,collection:file?.id});
      if(edit==='rename')return loadItems(true);
      if(mode==='browse')return enter(f.id);
      await folders();target=f.id;drawFiles();
    });
  };
  $('libNew').onclick=()=>editName('create');
  $('libDiscard').onclick=hideEdit;
  $('libRename').onclick=()=>editName('rename');
  $('libClear').onclick=()=>{selected.clear();if(file)markSelections();else footer();};
  $('libLink').onclick=()=>run(async()=>{mode='link';await folders();});
  back.onclick=()=>run(async()=>{
    if(mode==='link'){mode='browse';await loadItems();}
    else {
      if(managing())selected.clear();
      await folders();
    }
  });
  use.onclick=()=>run(async()=>{
    if(mode==='save'){
      const r=await api('save',{...source,collection:target});
      dialog.close();
      toast((r.asset?.type==='image'?'图片':'视频')+'已加入「'+r.file.name+'」','success');
    }else if(mode==='link'){
      const r=await api('link',{collection:target,'asset-id':[...selected]});
      mode='browse';selected.clear();await loadItems(true);
      note('已链接 '+r.count+' 项到「'+r.file.name+'」');
    }else{
      const data=await api('use',{'asset-id':[...selected]});
      const n=await attach(data.items);
      if(managing())toStudio();else picker.close();
      toast('已添加 '+n+' 个素材','success');
    }
  });
  $('libUpload').onclick=()=>upload.click();
  // The management page and picker share these controls. Capture the
  // destination at the time of the gesture, never at the end of the read.
  const visibleLibrary=()=>managing()?!manager.classList.contains('hidden'):picker.open;
  const editable=t=>t?.closest?.('textarea,input,[contenteditable]:not([contenteditable=false])');
  const canImport=()=>visibleLibrary()&&mode==='browse'&&form.hidden&&
    !document.querySelector('dialog[open]:not(#libraryDialog),.modal-backdrop:not(.hidden)');
  const destination=t=>t?.closest?.('.lib-file')?.dataset.fileId||file?.id||active;
  function ingest(list,collection,fromClipboard=false){
    if(!collection||!canImport())return;
    if(busy)return note('请等当前操作完成后再导入',true);
    const paths=[],bitmaps=[],rejected=[];
    if(list.length>120)return note('一次最多导入 120 项',true);
    for(const f of list){
      const path=window.museApp.pathForFile(f);
      if(!managing()&&imageOnly()&&!/^image\//.test(f.type)&&!/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name)){
        rejected.push({reason:'图像模式仅支持图片'});
      }else if(path)paths.push(path);
      else if(f.type==='image/png'&&f.size<=96*1024*1024)bitmaps.push(f);
      else rejected.push({reason:'无法读取文件，请从本地拖入'});
    }
    run(async()=>{
      note('正在导入…');
      let count=0;
      const collect=data=>{count+=data.accepted.length;rejected.push(...data.rejected);};
      if(paths.length)collect(await api('import',{collection,paths}));
      for(const f of bitmaps){
        try{collect(await api('bitmap',{collection,bytes:new Uint8Array(await f.arrayBuffer())}));}
        catch(e){rejected.push({reason:e.message});}
      }
      if(!list.length&&fromClipboard)collect(await api('paste-image',{collection}));
      if(count){
        filter='all';search.value='';
        if(file?.id===collection)await loadItems();else await enter(collection);
      }
      note('已添加 '+count+' 项'+(rejected.length?' · '+rejected.length+' 项未添加：'+rejected[0].reason:''),!!rejected.length);
    });
  }
  upload.onchange=()=>{
    const list=Array.from(upload.files);upload.value='';
    if(list.length&&managing()&&file)ingest(list,file.id);
  };
  let pendingPaste;
  function releasePaste(){
    if(!pendingPaste)return;
    clearTimeout(pendingPaste.timer);pendingPaste.el.remove();pendingPaste=null;
  }
  function pasteInto(collection){
    if(!canImport()||pendingPaste||busy)return;
    // Native paste needs an editable focus target. Never insert its text
    // into a prompt or infer any file paths from arbitrary clipboard text.
    const el=makeEl('div','lib-paste-target');
    el.contentEditable='true';el.tabIndex=-1;
    dialog.append(el);el.focus({preventScroll:true});
    const fallback=()=>{
      if(pendingPaste?.el!==el)return;
      releasePaste();ingest([],collection,true);
    };
    pendingPaste={el,collection,timer:setTimeout(fallback,650)};
    api('paste').catch(fallback);
  }
  document.addEventListener('paste',e=>{
    if(!canImport()||(!pendingPaste&&editable(e.target)))return;
    const collection=pendingPaste?.collection||destination(e.target);
    const list=Array.from(e.clipboardData?.files||[]);
    e.preventDefault();e.stopPropagation();releasePaste();
    ingest(list,collection,true);
  },true);
  document.addEventListener('keydown',e=>{
    if(!(e.ctrlKey||e.metaKey)||e.altKey||e.shiftKey||e.key.toLowerCase()!=='v'||editable(e.target)||!canImport())return;
    e.preventDefault();e.stopPropagation();
    if(!e.repeat)pasteInto(destination(e.target));
  },true);
  let hovered;
  function clearDrop(){
    hovered?.classList.remove('drop-here');hovered=null;scroll.classList.remove('lib-dropping');
  }
  for(const host of [manager,picker]){
    host.addEventListener('contextmenu',e=>{
      if(!canImport()||editable(e.target))return;
      const collection=destination(e.target);
      window.workshopMedia.menu(e,[['paste','粘贴入库',()=>pasteInto(collection)]]);
    });
    host.addEventListener('dragover',e=>{
      if(!e.dataTransfer?.types.includes('Files')||!canImport())return;
      e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect=busy?'none':'copy';
      if(busy)return;
      const folder=e.target.closest('.lib-file');
      if(hovered!==folder){clearDrop();hovered=folder;folder?.classList.add('drop-here');}
      scroll.classList.add('lib-dropping');
    });
    host.addEventListener('dragleave',e=>{if(!host.contains(e.relatedTarget))clearDrop();});
    host.addEventListener('drop',e=>{
      clearDrop();
      if(!e.dataTransfer?.types.includes('Files')||!canImport())return;
      e.preventDefault();e.stopPropagation();
      ingest(Array.from(e.dataTransfer.files),destination(e.target));
    });
  }
  window.addEventListener('library-added',e=>{
    if(!visibleLibrary()||mode!=='browse'||!form.hidden)return;
    if(!file)run(folders);else if(e.detail===file.id)run(()=>loadItems(true));
  });
  $('libUnlink').onclick=()=>{
    if(!managing()||!file||!selected.size)return;
    const collection=file.id, ids=[...selected];
    $('unlinkText').textContent='将从「'+file.name+'」移出 '+ids.length+' 个素材。不会删除原文件，也不影响其他文件和历史任务。';
    unlink.returnValue='no';
    unlink.onclose=()=>{
      if(unlink.returnValue!=='yes'||!managing()||file?.id!==collection)return;
      run(async()=>{
        await api('unlink',{collection,'asset-id':ids});
        selected.clear();await loadItems(true);
        note('已移出 '+ids.length+' 个素材');
      });
    };
    unlink.showModal();
  };
  picker.querySelector('.agent-close').onclick=()=>{if(!busy)picker.close();};
  picker.oncancel=e=>{
    if(busy||!form.hidden)e.preventDefault();
    if(!form.hidden)hideEdit();
  };
  function reset(){
    releasePaste();clearDrop();
    stopMedia();hideEdit();grid.replaceChildren();selected.clear();items=[];source=file=null;
    filter='all';search.value='';search.hidden=$('libUpload').hidden=tools.hidden=true;
    $('libUnlink').hidden=$('libLink').hidden=$('libClear').hidden=true;
    use.disabled=true;use.hidden=false;
  }
  picker.onclose=()=>{if(!managing()&&!picker.open)reset();};
  function start(output=null){
    reset();
    mode=output?'save':'browse';source=output;
    note('正在读取…');run(folders);
  }
  return {
    measure:rows=>metadata(null,rows.map(a=>({...a}))),
    idle:()=>idle,
    escape(){
      if(busy)return;
      if(!form.hidden)hideEdit();
      else if(search.value){search.value='';drawItems();}
      else if(!back.hidden)back.click();
    },
    setManaged(value){
      if(managing()===value)return;
      if(picker.open)picker.close();
      if(unlink.open)unlink.close('no');
      const host=value?manager:picker;
      // Move one set of controls; no duplicate IDs, copies of selections,
      // or modal backdrop when navigating from the sidebar.
      host.append(...dialog.childNodes);
      dialog.classList.remove('files-view');
      dialog=host;
      if(value)start();else reset();
    },
    open(output=null){
      if(managing()||picker.open||busy)return;
      picker.showModal();start(output);
    }
  };
};

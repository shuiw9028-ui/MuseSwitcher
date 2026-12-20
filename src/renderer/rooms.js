'use strict';

// One durable local lease per open group. No page transcript or browser state
// is persisted here: only the user's input and explicitly paired replies.
window.createMuseRooms=async function({info,free,refresh,options,toast,go,inView,native,nav,hasAccount}){
  const $=id=>document.getElementById(id);
  const dialog=$('roomDialog'), confirm=$('roomConfirm'), list=$('roomList');
  const messages=$('roomMessages'), prompt=$('roomPrompt'), follow=$('roomFollowup');
  const links=new Map(), notes=new Map(), drafts=new Map(), closing=new Set(), savingEnd=new Set();
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('muse-creation-rooms',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('rooms',{keyPath:'id'});
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
  const groups=await new Promise((resolve,reject)=>{
    const req=db.transaction('rooms').objectStore('rooms').getAll();
    req.onsuccess=()=>resolve(req.result.sort((a,b)=>b.seq-a.seq));
    req.onerror=()=>reject(req.error);
  });
  // Count only committed replies. The local status API must not expose message
  // contents, attachments, page URLs, account partitions or receipt nonces.
  const savedCounts=new WeakMap(groups.flatMap(g=>g.turns.map(t=>[t,t.answers.length])));
  function syncFor(id){
    const g=activeFor(id);
    if(!g)return null;
    const t=latest(g);
    return {group:g.seq,replies:savedCounts.get(t)||0,
      phase:g.closeRequest?.phase||(endPending(g)?'locating':t.unsent?'unsent':t.done?'answered':'waiting')};
  }
  function store(room){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('rooms','readwrite',{durability:'strict'});
      const t=room.turns.at(-1),count=t.answers.length;
      tx.oncomplete=()=>{savedCounts.set(t,count);resolve();};
      tx.onabort=()=>reject(tx.error);
      tx.objectStore('rooms').put(room);
    });
  }
  const activeFor=id=>groups.find(g=>g.accountId===id&&!g.endedAt);
  const candidates=()=>free().filter(a=>!activeFor(a.id));
  const title=g=>'任务组 '+String(g.seq).padStart(4,'0');
  const latest=g=>g.turns.at(-1);
  // A control message has its own nonce. Keep it out of normal turns, and
  // keep the group leased until an exact, durable acknowledgement arrives.
  const exchange=g=>g.closeRequest||latest(g);
  const endPending=g=>!!g.closeRequest&&!g.endedAt;
  const absent=g=>endPending(g)&&g.closeRequest.phase==='missing';
  const pageButton=$('roomEndHere');
  function syncPageButton(){
    const g=visible&&groups.find(g=>links.get(g.id)?.wv===visible);
    pageButton.hidden=!g||!absent(g)||!links.get(g.id).ready||closing.has(g)||savingEnd.has(g);
  }
  function endButton(btn,g){
    const pending=endPending(g);
    btn.hidden=!!g.endedAt;
    btn.disabled=closing.has(g)||(pending&&!g.closeRequest.retry);
    btn.textContent=absent(g)?'核对原界面':pending?(btn.disabled?'等待确认':'重新请求结束'):'结束对话';
  }
  const el=(tag,cls,text='')=>{
    const node=document.createElement(tag);node.className=cls;node.textContent=text;return node;
  };
  let current, target, optionKey, locating=0, starting=false;
  // Keep the old object store readable. Folder membership is independent
  // of message writes so a streaming reply cannot undo a move or rename.
  const layoutKey='room:folders:v1', tabs=$('roomFolders');
  let layout;
  try{layout=JSON.parse(localStorage.getItem(layoutKey));}catch{}
  if(!layout?.folders?.length)layout={folders:[{id:'default',name:'默认文件夹'}],selected:'default',byId:{},seq:0};
  layout.seq=Math.max(layout.seq||0,groups[0]?.seq||0);
  const folder=id=>layout.folders.find(f=>f.id===id);
  if(!folder(layout.selected))layout.selected=layout.folders[0].id;
  const home=g=>folder(layout.byId[g.id])?.id||layout.folders[0].id;
  for(const g of groups)layout.byId[g.id]=home(g);
  const here=()=>groups.filter(g=>home(g)===layout.selected);
  function writeLayout(change){
    const next=structuredClone(layout);change(next);
    try{localStorage.setItem(layoutKey,JSON.stringify(next));layout=next;return true;}
    catch{toast('未能保存对话文件夹','error');return false;}
  }
  let folderKey='',listKey='';
  function selectFolder(id){
    if(!folder(id)||id===layout.selected)return;
    if(writeLayout(v=>{v.selected=id;}))refreshList();
  }
  const editor=$('roomEdit'), nameField=$('roomFolderName');
  $('roomEditCancel').onclick=()=>editor.close();
  function editFolder(action,id=layout.selected){
    const f=folder(id);if(!f)return;
    const renaming=action==='rename'||action==='create';
    const clear=action==='clear';
    const other=layout.folders.find(x=>x.id!==id);
    if(action==='remove'&&!other)return toast('至少保留一个文件夹','info');
    const ended=clear?here().filter(g=>g.endedAt&&!reading.has(g)):[];
    if(clear&&!ended.length)return;
    $('roomEditTitle').textContent={clear:'清空已结束对话？',create:'新建文件夹',rename:'重命名文件夹',remove:'删除文件夹？'}[action];
    nameField.hidden=!renaming;nameField.value=action==='rename'?f.name:'';
    const message=$('roomEditNote');
    message.textContent=renaming?'':clear?'仅删除「'+f.name+'」中 '+ended.length+' 组已结束的本地记录。进行中的对话和 Muse 原记录不变。':
      '本文件夹内的对话将移至「'+other.name+'」，不会删除对话。';
    const ok=$('roomEditOK');
    ok.disabled=false;ok.textContent=clear?'清空已结束':action==='remove'?'删除文件夹':'保存';
    ok.classList.toggle('danger',!renaming);
    $('roomEditForm').onsubmit=async e=>{
      e.preventDefault();if(ok.disabled)return;
      const name=nameField.value.trim();
      if(renaming&&(!name||layout.folders.some(x=>x.name===name&&(action==='create'||x.id!==id)))){
        message.textContent=name?'已有同名文件夹':'请填写文件夹名称';return nameField.focus();
      }
      if(clear){
        ok.disabled=true;
        if(!writeLayout(()=>{})){ok.disabled=false;return;}
        try{
          await new Promise((resolve,reject)=>{
            const tx=db.transaction('rooms','readwrite',{durability:'strict'});
            tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
            for(const g of ended)tx.objectStore('rooms').delete(g.id);
          });
        }catch{ok.disabled=false;message.textContent='本地清理失败，记录未删除';return;}
        for(const g of ended){groups.splice(groups.indexOf(g),1);notes.delete(g.id);}
        writeLayout(v=>{for(const g of ended)delete v.byId[g.id];});
      }else if(!writeLayout(v=>{
        if(action==='create'){
          const key=crypto.randomUUID();v.folders.push({id:key,name});v.selected=key;
        }else if(action==='rename')v.folders.find(x=>x.id===id).name=name;
        else {
          for(const g of groups)if(home(g)===id)v.byId[g.id]=other.id;
          v.folders=v.folders.filter(x=>x.id!==id);
          if(v.selected===id)v.selected=other.id;
        }
      }))return;
      editor.close();refreshList();
    };
    editor.showModal();if(renaming){nameField.focus();nameField.select();}else $('roomEditCancel').focus();
  }
  $('roomClear').onclick=()=>editFolder('clear');
  function folderBar(){
    const key=JSON.stringify(layout.folders);
    if(key!==folderKey){
      folderKey=key;tabs.replaceChildren();
      for(const f of layout.folders){
        const b=el('button','room-folder');b.type='button';b.draggable=true;b.dataset.file=f.id;
        b.append(el('span','history-label',f.name),el('span','history-count'));
        b.title=f.name+' · 右键管理，拖动排序';
        b.onclick=()=>selectFolder(f.id);
        b.ondblclick=()=>editFolder('rename',f.id);
        b.onkeydown=e=>{if(e.key==='F2')editFolder('rename',f.id);};
        b.oncontextmenu=e=>window.workshopMedia.menu(e,[
          ['rename','重命名',()=>editFolder('rename',f.id)],
          ['remove','删除文件夹',()=>editFolder('remove',f.id)]
        ]);
        tabs.append(b);
      }
      const plus=el('button','room-new','＋');plus.id='roomNew';plus.title='新建对话文件夹';plus.setAttribute('aria-label',plus.title);
      plus.onclick=()=>editFolder('create');tabs.append(plus);
    }
    const counts=new Map();
    for(const g of groups)counts.set(home(g),(counts.get(home(g))||0)+1);
    for(const b of tabs.querySelectorAll('.room-folder')){
      const on=b.dataset.file===layout.selected,changed=on&&b.getAttribute('aria-pressed')!=='true';
      b.setAttribute('aria-pressed',String(on));
      const c=b.lastElementChild,n=String(counts.get(b.dataset.file)||0);
      if(c.textContent!==n)c.textContent=n;
      if(changed&&inView())b.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  }
  window.bindLiveOrder(tabs,'.room-folder','file',{
    start(e,b){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-muse-rooms',b.dataset.file);},
    commit(id,to,after){
      if(id===to||!folder(id)||!folder(to))return;
      if(writeLayout(v=>{
        const a=v.folders;const [f]=a.splice(a.findIndex(f=>f.id===id),1);
        a.splice(a.findIndex(f=>f.id===to)+Number(after),0,f);
      }))refreshList();
    }
  });
  const pendingFiles=new Map(), filesByDraft=new Map();
  const bytesLimit=256*1024*1024;
  const draftFiles=key=>filesByDraft.get(key)||[];
  const fileLabel=f=>f.name+' · '+(f.size>=1048576?(f.size/1048576).toFixed(1)+' MB':Math.ceil(f.size/1024)+' KB');
  function showFiles(key){
    if(!key||key!=='new'&&key!==current?.id)return;
    const root=$(key==='new'?'roomStartFiles':'roomMoreFiles');
    root.replaceChildren();
    draftFiles(key).forEach(f=>{
      const chip=el('button','room-file');chip.type='button';chip.title='移除 '+f.name;
      const mark=el('span','room-file-icon');
      const type=f.type.split('/')[0];
      mark.dataset.kind=type;
      const ext=f.name.includes('.')?f.name.split('.').pop():'FILE';
      mark.textContent=ext.slice(0,5).toUpperCase();
      if(type==='image'&&/^image\/(jpeg|png|gif|webp|avif|bmp)$/i.test(f.type)){
        const pic=el('img','');pic.alt='';pic.src=URL.createObjectURL(f);
        pic.onload=pic.onerror=()=>URL.revokeObjectURL(pic.src);
        mark.replaceChildren(pic);
      }
      chip.append(mark,el('span','room-filename',f.name),el('b','','×'));
      chip.setAttribute('aria-label','移除 '+fileLabel(f));
      chip.onclick=()=>{filesByDraft.set(key,draftFiles(key).filter(x=>x!==f));showFiles(key);};
      root.append(chip);
    });
  }
  function chooseFiles(key,files){
    if(!key||!files?.length)return;
    const next=[...draftFiles(key),...files];
    if(next.reduce((n,f)=>n+f.size,0)>bytesLimit){
      const msg='文件总量超过 256 MB，请在原界面上传。';
      if(key==='new')toast(msg,'info');else note(current,msg);
      return;
    }
    filesByDraft.set(key,next);showFiles(key);
  }
  function fileControls(button,input,area,field,getKey){
    let owner;
    button.onclick=()=>{owner=getKey();if(owner)input.click();};
    input.onchange=()=>{if(owner===getKey())chooseFiles(owner,[...input.files]);input.value='';};
    field.addEventListener('paste',e=>{
      if(getKey()&&e.clipboardData.files.length){e.preventDefault();chooseFiles(getKey(),[...e.clipboardData.files]);}
    });
    for(const name of ['dragover','drop'])area.addEventListener(name,e=>{
      const key=getKey();
      if(!key||!e.dataTransfer.types.includes('Files'))return;
      e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='copy';
      if(name==='drop')chooseFiles(key,[...e.dataTransfer.files]);
    },true);
  }
  fileControls($('roomAdd'),$('roomFileInput'),$('composerPanel'),prompt,()=>inView()?'new':null);
  fileControls($('roomMoreAdd'),$('roomMoreInput'),dialog,follow,()=>current&&!current.endedAt&&!endPending(current)?current.id:null);
  for(const id of ['roomAdd','roomMoreAdd']){
    const b=$(id);b.setAttribute('aria-label','添加文件');
    b.innerHTML='<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m20.5 11.5-8.8 8.8a6 6 0 0 1-8.5-8.5l9.3-9.3a4 4 0 0 1 5.7 5.7l-9.4 9.4a2 2 0 0 1-2.8-2.8l8.4-8.4"/></svg>';
  }
  let visible;
  function align(){
    if(!visible)return;
    const r=$('webHost').getBoundingClientRect();
    if(!r.width||!r.height)return;
    Object.assign(visible.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});
  }
  new ResizeObserver(align).observe($('webHost'));
  window.addEventListener('resize',align);
  function conceal(){
    if(!visible)return;
    if(document.activeElement===visible)visible.blur();
    try{visible.send('host:room-visible',false).catch(()=>{});}catch{}
    visible.classList.remove('room-native');visible.setAttribute('aria-hidden','true');
    visible.setAttribute('tabindex','-1');
    for(const k of ['left','top','width','height'])visible.style.removeProperty(k);
    visible=null;syncPageButton();
  }
  function reveal(id){
    const g=activeFor(id);
    if(!g)return null;
    conceal();
    if(!links.has(g.id))connect(g,false);
    if(!links.has(g.id))return null;
    visible=links.get(g.id).wv;
    if(links.get(g.id).ready)visible.send('host:room-visible',true).catch(()=>{});
    visible.classList.add('room-native');visible.removeAttribute('aria-hidden');
    visible.setAttribute('tabindex','0');align();syncPageButton();
    return visible;
  }
  $('roomNative').onclick=()=>{
    if(!current||current.endedAt)return;
    const id=current.accountId;dialog.close();native(id);
  };
  $('roomRestore').onclick=()=>{
    if(!current||current.endedAt)return;
    const t=latest(current);
    if(!t.unsent||endPending(current))return;
    if(follow.value||draftFiles(current.id).length)return note(current,'输入框已有内容，未覆盖。');
    follow.value=t.text;
    const files=pendingFiles.get(t.id)||[];
    if(files.length)filesByDraft.set(current.id,files);
    showFiles(current.id);follow.focus();
    note(current,files.length!==t.files?.length&&t.files?.length?'已恢复文字，请重新选择附件。':'已恢复到输入框，请检查后发送。');
  };
  function summary(node){
    const n=candidates().length;
    node.textContent='空闲 '+n+' · 对话中 '+groups.filter(g=>!g.endedAt).length;
    node.dataset.state=n?'ready':'busy';
    node.title='仅使用已登录的空闲账号';
  }
  function updateOptions(){
    const available=candidates(), key=JSON.stringify(available.map(a=>[a.id,a.email]));
    if(key!==optionKey){options(available);optionKey=key;}
    const send=$('submitVideoBtn');
    send.disabled=starting||!available.length;
    send.title=available.length?'发起对话':'没有已登录的空闲账号，请先登录或结束其他对话';
  }
  function row(g){
    if(home(g)!==layout.selected)return null;
    const id='group-'+g.id;
    let card=$(id);
    if(!card){
      card=el('article','room-group');card.id=id;
      const body=el('button','room-open');
      const detail=el('span','room-detail');
      detail.append(el('strong','',title(g)),el('span','room-badge'),el('span','room-email',g.email),el('time','',new Date(g.createdAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})));
      body.append(detail,el('span','room-snippet'),el('span','room-last'));
      body.onclick=()=>open(g);
      const end=el('button','room-end','结束对话');
      end.onclick=()=>ask(g);
      card.oncontextmenu=e=>{
        const choices=layout.folders.filter(f=>f.id!==home(g));
        if(!choices.length)return;
        window.workshopMedia.menu(e,choices.map(f=>['link','移至「'+f.name+'」',()=>{
          if(writeLayout(v=>{v.byId[g.id]=f.id;}))refreshList();
        }]));
      };
      const trace=el('button','room-trace','溯源');trace.type='button';
      trace.title='定位本组在 Muse 的原对话';trace.onclick=()=>showOrigin(g);
      card.append(body,end,trace);list.append(card);
    }
    card.classList.toggle('room-live',!g.endedAt);
    card.classList.toggle('awaiting-end',endPending(g));
    card.querySelector('.room-badge').textContent=g.endedAt?'已结束':absent(g)?'未定位原消息':endPending(g)?(g.closeRequest.phase==='no-request'?'未见结束请求':'待结束确认'):'对话中';
    card.querySelector('.room-snippet').textContent=g.turns[0].text||g.turns[0].files?.map(f=>f.name).join('、')||'文件';
    const t=latest(g), status=notes.get(g.id)||(t.unsent?'未发送 · '+(t.reason||'可恢复到输入框'):null);
    card.querySelector('.room-last').textContent=g.turns.length+' 轮 · '+(status||t.answers.at(-1)||(t.parts?.length?'收到附件':g.endedAt?'未收到回复':'等待回复'));
    if(endPending(g))card.querySelector('.room-last').textContent=notes.get(g.id)||'正在核对结束回执，账号仍由本组占用';
    card.querySelector('.room-trace').hidden=!g.endedAt;
    endButton(card.querySelector('.room-end'),g);
    return card;
  }
  function refreshList(){
    updateOptions();
    folderBar();
    const visibleGroups=here(),key=layout.selected+':'+visibleGroups.map(g=>g.id).join(',');
    if(listKey!==key){
      listKey=key;list.replaceChildren();
      if(!visibleGroups.length)list.append(el('div','room-empty','暂无对话'));
      else visibleGroups.forEach(row);
    }
    $('roomClear').disabled=!visibleGroups.some(g=>g.endedAt&&!reading.has(g));
    $('roomTotals').textContent=visibleGroups.filter(g=>!g.endedAt).length+' 进行中  /  '+visibleGroups.length+' 组';
  }
  const urls=new Set();
  function clearMessages(){
    messages.replaceChildren();
    for(const url of urls)URL.revokeObjectURL(url);
    urls.clear();
  }
  const cleanReply=value=>String(value??'').replace(/\r\n?/g,'\n').replace(/[\u200b\ufeff]/g,'')
    .replace(/\n(?:[ \t\u00a0]*\n){2,}/g,'\n\n').trimEnd();
  const existing=t=>(t.parts||[]).filter(p=>p.ref&&p.file).map(({ref,index,kind,size,file})=>({ref,index,kind,size,file}));
  function attach(b,item){
    const embedded=item.bytes?.byteLength&&item.mime;
    if(!item.file&&!embedded){
      b.append(el('small','room-media-error','附件暂未取到'));return;
    }
    const wrapper=el('div','room-received');
    if(['img','video','audio'].includes(item.kind)){
      const part=document.createElement(item.kind);
      if(item.file)part.src='muse-media://room/'+encodeURIComponent(item.file);
      else{
        part.src=URL.createObjectURL(new Blob([item.bytes],{type:item.mime}));urls.add(part.src);
      }
      if(item.kind!=='img'){part.controls=true;part.preload='metadata';}
      part.addEventListener('error',()=>{part.hidden=true;wrapper.prepend(el('small','room-media-error','无法预览此附件'));},{once:true});
      wrapper.append(part);
    }
    if(item.file){
      const btn=el('button','room-file-save');
      btn.type='button';
      btn.dataset.label=item.file.split('.').pop().toUpperCase()+' · '+(item.size>=1048576?(item.size/1048576).toFixed(1)+' MB':Math.ceil(item.size/1024)+' KB')+'  ↓ 另存';
      btn.setAttribute('aria-label',btn.dataset.label);
      btn.onclick=async()=>{
        btn.disabled=true;
        try{
          const saved=await window.museApp.saveRoomFile(item.file);
          if(!saved.canceled)toast(saved.ok?'附件已保存':'附件保存失败',saved.ok?'success':'error');
        }catch{toast('附件保存失败','error');}
        finally{btn.disabled=false;}
      };
      wrapper.append(btn);
    }
    b.append(wrapper);
  }
  // A delayed or partially virtualized view must never erase a fuller snapshot.
  function snapshot(t,data){
    const before=t.answers.map(cleanReply),answers=data.answers.map(cleanReply);
    if(t.done&&before.some((v,i)=>i>=answers.length||v&&!answers[i].startsWith(v)))return null;
    const parts=(data.parts||[]).slice(),prior=t.parts||[];
    for(const [i,p] of prior.entries()){
      if(!p.file&&!p.bytes?.byteLength)continue;
      if(!parts[i]||parts[i].pending&&parts[i].index===p.index)parts[i]=p;
    }
    return {...t,answers,emphasis:data.emphasis||[],parts,done:!!(t.done||data.done)};
  }
  function paint(g,initial=false){
    syncPageButton();row(g);
    if(g!==current||!dialog.open)return;
    const near=initial||messages.scrollHeight-messages.clientHeight-messages.scrollTop<70;
    let index=0;
    function bubble(cls,text,parts=[],bold=[],files=[]){
      let b=messages.children[index++];
      if(!b){b=el('div','room-bubble '+cls);messages.append(b);}
      const key=JSON.stringify([cls,bold,files.map(f=>[f.name,f.size]),parts.map(p=>[p.index,p.file,p.pending,p.bytes?.byteLength])]);
      if(b._text!==text||b._parts!==parts.length||b._key!==key){
        b._key=key;b.className='room-bubble '+cls;
        for(const media of b.querySelectorAll('img,video,audio'))if(urls.delete(media.src))URL.revokeObjectURL(media.src);
        b.replaceChildren();b._text=text;b._parts=parts.length;
        if(files.length){
          const strip=el('div','room-sent-files');
          for(const f of files){
            const card=el('span','room-sent-file');
            card.title=fileLabel(f);
            const label=f.name.includes('.')?f.name.split('.').pop().slice(0,5).toUpperCase():'FILE';
            card.append(el('b','',label),el('span','',f.name));
            strip.append(card);
          }
          b.append(strip);
        }
        let start=0;
        for(const v of bold){
          if(typeof v!=='string'||!v)continue;
          const i=text.indexOf(v,start);
          if(i<0)continue;
          b.append(text.slice(start,i),el('strong','',v));start=i+v.length;
        }
        b.append(text.slice(start));
        parts.forEach(item=>attach(b,item));
      }
    }
    for(const t of g.turns){
      bubble('room-mine',t.text,[],[],t.files||[]);
      t.answers.forEach((raw,i)=>{
        const text=cleanReply(raw),parts=t.parts?.filter(m=>m.index===i)||[];
        if(text.trim()||parts.length)bubble('room-theirs',text,parts,t.emphasis?.[i]);
      });
      if(t.unsent)bubble('room-unsent','未发送');
    }
    if(g.endReceipt)bubble('room-ack','Muse 已确认结束本组对话');
    else if(endPending(g))bubble('room-ack',absent(g)?'未定位原消息 · 账号未释放':
      g.closeRequest.phase==='receipt'?'已找到结束请求 · 等待确认':'结束尚未确认 · 账号未释放');
    while(messages.childElementCount>index)messages.lastChild.remove();
    const t=latest(g), pending=!t.done, ended=!!g.endedAt;
    const awaiting=endPending(g);
    endButton($('roomEnd'),g);
    $('roomForm').hidden=$('roomMoreFiles').hidden=ended||awaiting;
    $('roomNative').hidden=ended||absent(g);
    $('roomHistoryTrace').hidden=!ended;
    $('roomRecover').hidden=!ended||!!t.unsent||reading.has(g);
    $('roomRecover').textContent=t.done?'同步回复':'查找原回复';
    $('roomRestore').hidden=ended||awaiting||!t.unsent;
    const checking=!!links.get(g.id)?.probe;
    $('roomReconnect').disabled=checking;
    $('roomReconnect').textContent=checking?'核对中…':awaiting||!t.done?'重新核对':'同步回复';
    $('roomReconnect').hidden=ended||closing.has(g)||savingEnd.has(g)||(!awaiting&&!!t.unsent)||
      ((!t.done||awaiting)&&!links.get(g.id)?.canReconnect)||!!links.get(g.id)?.receiving;
    $('roomSend').disabled=pending||ended||closing.has(g)||!!links.get(g.id)?.receiving;
    $('roomStatus').textContent=ended?(reading.has(g)?'正在核对原回复…':'对话已结束 · 账号已释放'):notes.get(g.id)||(t.unsent?'未发送 · '+(t.reason||'可恢复到输入框'):pending?'等待 Muse 回复…':'收起后仍保留本对话，结束时释放账号。');
    if(awaiting)$('roomStatus').textContent=notes.get(g.id)||'正在核对结束回执，账号仍由本组占用';
    if(near)messages.scrollTo({top:messages.scrollHeight,behavior:initial?'instant':'smooth'});
  }
  function note(g,text){
    if(g.endedAt||closing.has(g))return;
    notes.set(g.id,text);paint(g);
  }
  function open(g){
    if(current&&!current.endedAt)drafts.set(current.id,follow.value);
    current=g;clearMessages();
    $('roomTitle').textContent='Muse · '+title(g);
    $('roomOwner').textContent=g.email;
    follow.value=drafts.get(g.id)||'';showFiles(g.id);
    if(!dialog.open)dialog.showModal();
    paint(g,true);
    if(!g.endedAt&&!starting&&!links.has(g.id)&&!latest(g).unsent)connect(g,false);
    if(!g.endedAt&&!endPending(g))follow.focus({preventScroll:true});
  }
  async function locate(id){
    const g=activeFor(id), ticket=++locating;
    if(!g)return;
    await go();
    if(!inView()||ticket!==locating)return;
    selectFolder(home(g));if(layout.selected!==home(g))return;
    const card=row(g), smooth=!matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({behavior:smooth?'smooth':'instant',block:'center'});
    card.focus({preventScroll:true});
    if(smooth){
      card.animate([{boxShadow:'0 0 0 0 #8272ff00'},{boxShadow:'0 0 0 5px #8272ff55'},{boxShadow:'0 0 0 0 #8272ff00'}],{duration:700});
      await new Promise(resolve=>setTimeout(resolve,410));
    }
    if(ticket===locating&&inView()&&!g.endedAt&&!document.querySelector('dialog[open]'))open(g);
  }
  function detach(g){
    const link=links.get(g.id);
    links.delete(g.id);
    if(link){clearTimeout(link.timer);link.stopCheck();if(visible===link.wv)conceal();link.wv.remove();}
  }
  function roomView(g){
    const wv=document.createElement('webview');
    wv.className='room-host';
    wv.setAttribute('tabindex','-1');
    wv.setAttribute('aria-hidden','true');
    wv.setAttribute('partition','persist:acct-'+g.accountId);
    wv.setAttribute('preload',info.guestPreloadUrl);
    if(info.userAgent)wv.setAttribute('useragent',info.userAgent);
    wv.setAttribute('webpreferences','contextIsolation=yes,nodeIntegration=no,sandbox=yes,backgroundThrottling=no');
    return wv;
  }
  function connect(g,submit){
    if(g.endedAt||closing.has(g))return;
    // The account tab may have opened while a send was being persisted.
    const replacingVisible=visible&&visible===links.get(g.id)?.wv;
    detach(g);
    const wv=roomView(g);
    const link={wv,sendOnce:submit,canReconnect:!submit,epoch:0};
    if(endPending(g))g.closeRequest.phase='locating';
    links.set(g.id,link);
    const live=()=>links.get(g.id)===link&&!closing.has(g)&&!g.endedAt;
    const approved=()=>/^https:\/\/(?:www\.)?muse\.ai\//i.test(wv.getURL());
    link.stopCheck=()=>{
      clearTimeout(link.checkTimer);clearTimeout(link.deadline);
      const other=link.probe;link.probe=null;
      other?.remove();
    };
    function scheduleCheck(t){
      if(link.checkTurn===t||t.unsent||t.done)return;
      link.checkTurn=t;
      // One bounded read per exchange, never a retry of the submit action.
      link.checkTimer=setTimeout(()=>{
        if(live()&&t===exchange(g)&&!t.done&&!link.receiving&&link.canReconnect)link.check(false);
      },14500);
    }
    link.check=manual=>{
      const t=exchange(g);
      if(!live()||link.probe||savingEnd.has(g)||link.receiving||t.unsent||link.sendOnce||!link.canReconnect)return;
      clearTimeout(link.checkTimer);
      const other=link.probe=roomView(g);
      other.classList.add('room-review');
      const active=()=>live()&&link.probe===other&&t===exchange(g)&&!savingEnd.has(g);
      const expire=()=>{
        if(link.probe!==other)return;
        const show=active();
        link.stopCheck();
        if(show){
          if(manual)note(g,endPending(g)?'暂未查到对应的结束回执，账号仍保留':t.done?'已保留本地回复':'尚未查到本轮回复，仍在监听');
          else paint(g);
        }
      };
      const limit=ms=>{clearTimeout(link.deadline);link.deadline=setTimeout(expire,ms);};
      limit(35000);
      other.addEventListener('render-process-gone',expire);
      other.addEventListener('did-fail-load',e=>{if(e.isMainFrame&&e.errorCode!==-3)expire();});
      other.addEventListener('dom-ready',()=>{
        if(!active()||!/^https:\/\/(?:www\.)?muse\.ai\//i.test(other.getURL()))return expire();
        const ending=g.closeRequest===t;
        other.send('host:room',{id:g.id,turn:t.id,text:null,files:[],probe:true,
          ...(ending?{ending:true,parent:t.parent}:{existing:existing(t),prefix:cleanReply(t.answers[0]).slice(0,180)})
        }).catch(expire);
      });
      other.addEventListener('ipc-message',e=>{
        const d=e.args?.[0];
        if(!active()||e.target!==other||e.channel!=='guest:room'||d?.id!==g.id||d.turn!==t.id)return;
        if(t===g.closeRequest){
          if(d.endAck==='【对话结束确认·'+t.id+'】'){
            link.stopCheck();void finishEnd(g,t);
          }
          return;
        }
        if(d.receiving){limit(180000);return;}
        if(!d.done||link.receiving||!d.answers?.length||!Array.isArray(d.answers)||!d.answers.every(x=>typeof x==='string'))return;
        const found=snapshot(t,d);
        if(!found)return;
        link.stopCheck();
        link.recovered=t;
        // The temporary reader will be removed, so it cannot promise future retries.
        accept({...d,retrying:false},t,found);
      });
      if(manual)note(g,'正在重新读取原会话，不会重发…');
      else paint(g);
      other.src=link.source||'https://muse.ai/';document.body.append(other);
    };
    const unsent=(t,reason)=>{
      link.stopCheck();
      if(g.closeRequest===t){
        link.canReconnect=true;t.retry=true;
        return note(g,'结束消息未发送，账号仍保留 · '+reason);
      }
      t.done=t.unsent=true;t.reason=reason;
      note(g,'未发送 · '+reason);
      store(g).catch(()=>note(g,'本地记录未写入，请检查磁盘空间'));
    };
    link.dispatch=async(pageKey)=>{
      if(!live()||!link.ready||savingEnd.has(g))return;
      const t=exchange(g),epoch=link.epoch;
      if(t.unsent){notes.delete(g.id);paint(g);return;}
      if(link.sendOnce){link.stopCheck();link.checkTurn=null;link.recovered=null;}
      const send=link.sendOnce&&!t.done;
      link.sendOnce=false;link.canReconnect=!send;
      const ending=t===g.closeRequest;
      const base={id:g.id,turn:t.id,...(ending?{ending:true,parent:t.parent,...(send&&pageKey?{pageKey}:{})}:{})};
      const valid=()=>live()&&link.ready&&epoch===link.epoch&&t===exchange(g)&&approved();
      try{
        if(!valid())return;
        if(send){
          const files=pendingFiles.get(t.id)||[];
          if(files.length!==(t.files?.length||0))return unsent(t,'请重新选择附件');
          for(const [index,f] of files.entries()){
            note(g,'正在准备附件 '+(index+1)+' / '+files.length);
            // Transfer user-picked bytes in bounded chunks; never expose disk paths.
            for(let offset=0;offset<f.size;offset+=1024*1024){
              const chunk=await f.slice(offset,offset+1024*1024).arrayBuffer();
              if(!valid())return;
              await wv.send('host:room-file',{...base,index,offset,chunk});
            }
          }
          if(!valid())return;
        }
        note(g,ending?(send?'正在发送结束消息…':'正在核对结束回执，不会重复发送'):send?'正在查找 Muse 输入框…':'正在核对本轮回复，不会重复发送');
        if(send||!link.source){
          const u=new URL(wv.getURL());
          if(/^\/(?:chat|thread|conversation|c|t)\/[\w-]+\/?$/.test(u.pathname))link.source=u.origin+u.pathname;
        }
        if(!send)scheduleCheck(t);
        await wv.send('host:room',{...base,text:send?t.text:null,files:send?t.files:[],existing:send||ending?[]:existing(t),prefix:send||ending?'':cleanReply(t.answers[0]).slice(0,180)});
      }catch{
        if(live()&&exchange(g)===t&&!t.done){
          if(ending){link.canReconnect=true;t.retry=true;note(g,'尚未确认发送，账号仍保留，请核对原界面');}
          else if(send)unsent(t,'未能把消息或文件交给 Muse 页面，请检查后重试');
        }
      }
    };
    wv.addEventListener('dom-ready',()=>{
      if(!live())return;
      clearTimeout(link.timer);
      link.ready=false;
      if(!approved()){
        if(link.sendOnce){link.sendOnce=false;unsent(exchange(g),'请在原界面完成登录');}
        else {
          if(endPending(g)){g.closeRequest.retry=true;link.canReconnect=true;}
          note(g,'请在原界面确认登录状态');
        }
        return;
      }
      link.ready=true;
      if(visible===wv){wv.send('host:room-visible',true).catch(()=>{});nav();}
      if(link.sendOnce&&!link.prepared&&wv!==visible){
        const t=exchange(g),epoch=link.epoch;
        link.preparing=t;
        note(g,'正在加载 Muse 工作台…');
        wv.send('host:room-prepare',{id:g.id,turn:t.id,epoch}).catch(()=>{
          if(live()&&epoch===link.epoch&&link.sendOnce)offline();
        });
        link.timer=setTimeout(offline,22000);
      }else link.dispatch();
    });
    for(const name of ['did-stop-loading','did-navigate','did-navigate-in-page']){
      wv.addEventListener(name,()=>{if(visible===wv&&live())nav();});
    }
    wv.addEventListener('did-start-navigation',e=>{if(e.isMainFrame&&!e.isInPlace){link.ready=false;link.epoch++;}});
    const offline=()=>{
      if(!live())return;
      link.ready=false;link.receiving=false;
      if(link.sendOnce){link.sendOnce=false;unsent(exchange(g),'Muse 页面未加载，请打开原界面检查');}
      else{
        link.canReconnect=true;
        if(endPending(g))g.closeRequest.retry=true;
        note(g,endPending(g)?'连接中断，账号仍保留。请先重新核对结束回执。':'连接中断，可重新连接检查回复，不会重复发送');
      }
    };
    wv.addEventListener('render-process-gone',offline);
    wv.addEventListener('did-fail-load',e=>{if(e.isMainFrame&&e.errorCode!==-3)offline();});
    wv.addEventListener('ipc-message',e=>{
      if(!live()||savingEnd.has(g)||e.target!==wv||e.channel!=='guest:room')return;
      const data=e.args[0],t=exchange(g);
      if(!data||data.id!==g.id||data.turn!==t.id)return;
      if(t.unsent)return;
      if(data.prepared){
        if(link.preparing!==t||data.epoch!==link.epoch||!link.ready||!link.sendOnce)return;
        clearTimeout(link.timer);link.preparing=null;
        if(data.stalled&&!link.reloaded&&visible!==wv&&approved()){
          link.reloaded=true;link.ready=false;
          note(g,'工作台空白，正在重新加载，尚未发送…');
          link.timer=setTimeout(offline,30000);
          try{wv.reload();}catch{offline();}
          return;
        }
        link.prepared=true;
        link.dispatch();return;
      }
      if(data.pageChecked){
        if(link.checkKey!==data.pageChecked||visible!==wv||!absent(g))return;
        link.checkKey=null;
        if(!data.ok)return toast('页面尚未就绪或已找到结束消息，请重新核对','info');
        ask(g,{link,epoch:link.epoch,key:data.pageChecked,request:t});return;
      }
      if(data.interrupted){link.receiving=false;return note(g,'附件发生变化，正在重新核对…');}
      if(data.checked){
        link.canReconnect=true;
        if(!data.unsent)scheduleCheck(t);
      }
      if(g.closeRequest===t){
        if(data.endAck==='【对话结束确认·'+t.id+'】')return void finishEnd(g,t);
        if(data.unsent)return unsent(t,data.unsent);
        if(data.phase){
          t.phase=data.phase;t.retry=!!data.delayed;
          if(boundPage?.request===t&&!absent(g)){boundPage=target=null;confirm.close();}
        }else if(data.delayed)t.retry=true;
        if(data.notice)note(g,data.notice);
        return;
      }
      if(data.notice){
        // Recovered content must not be demoted by an older, stale document.
        if(link.recovered===t&&t.done)return;
        if(t.done&&data.notice.includes('未找到本轮消息'))return note(g,'未定位到原消息，已保留本地记录');
        return note(g,t.done?'正在同步原回复，不会重发':data.notice);
      }
      if(data.unsent)return t.done?undefined:unsent(t,data.unsent);
      if(!Array.isArray(data.answers)||!data.answers.length||!data.answers.every(x=>typeof x==='string'))return;
      accept(data,t);
    });
    function accept(data,t,newer=snapshot(t,data)){
      if(!newer){link.receiving=false;return note(g,'原回复不完整，已保留本地记录');}
      Object.assign(t,newer);
      link.receiving=!!data.receiving;
      if(data.done){
        link.stopCheck();link.canReconnect=true;notes.delete(g.id);pendingFiles.delete(t.id);
        if(data.missing&&t.parts.some(p=>p.pending))notes.set(g.id,data.retrying?'附件加载中…':'部分附件未取到，可同步回复');
        store(g).catch(()=>note(g,'本地保存失败，请检查磁盘空间'));
      }else if(data.receiving){
        notes.set(g.id,'正在接收附件…');
      }else notes.set(g.id,'Muse 正在回复…');
      paint(g);
    }
    link.timer=setTimeout(offline,35000);
    if(!exchange(g).done)note(g,submit?'正在连接 Muse，可随时打开原界面…':'正在恢复对话…');
    wv.src='https://muse.ai/';document.body.append(wv);
    if(replacingVisible)refresh();
  }
  function turn(text,key){
    const id=crypto.randomUUID(),files=draftFiles(key);
    if(files.length)pendingFiles.set(id,files);
    return {id,text,answers:[],done:false,files:files.map(({name,size,type,lastModified})=>({name,size,type,lastModified}))};
  }
  async function start(){
    if(starting||!inView()||dialog.open)return;
    const text=prompt.value, id=$('roomAccountSelect').value;
    if(!text.trim()&&!draftFiles('new').length){prompt.focus();return toast('请输入内容或添加文件','info');}
    const a=candidates().find(a=>!id||a.id===id);
    if(!a){updateOptions();return toast('此账号不再空闲，请重新选择','info');}
    const g={id:crypto.randomUUID(),seq:layout.seq+1,accountId:a.id,email:a.email,createdAt:Date.now(),turns:[turn(text,'new')]};
    if(!writeLayout(v=>{v.seq=g.seq;v.byId[g.id]=v.selected;}))return;
    starting=true;groups.unshift(g); // reserve synchronously before any await
    refreshList();
    notes.set(g.id,'正在保存对话…');open(g);refresh();
    try{await store(g);}
    catch{
      groups.splice(groups.indexOf(g),1);$('group-'+g.id)?.remove();
      if(current===g)dialog.close();
      return toast('无法保存对话，未发送','error');
    }finally{starting=false;refresh();}
    if(prompt.value===text){prompt.value='';localStorage.removeItem('room:prompt');}
    filesByDraft.delete('new');showFiles('new');
    connect(g,true);
  }
  $('roomForm').onsubmit=e=>e.preventDefault();
  $('roomSend').onclick=async ()=>{
    const g=current, text=follow.value;
    if(!g||g.endedAt||endPending(g)||closing.has(g)||links.get(g.id)?.receiving||!latest(g).done||(!text.trim()&&!draftFiles(g.id).length))return;
    const previous=latest(g);
    const t=turn(text,g.id);g.turns.push(t);follow.value='';drafts.delete(g.id);
    filesByDraft.delete(g.id);showFiles(g.id);
    note(g,'正在保存…');
    try{await store(g);}
    catch{g.turns.pop();filesByDraft.set(g.id,pendingFiles.get(t.id)||[]);showFiles(g.id);
      pendingFiles.delete(t.id);if(current===g)follow.value=text;return note(g,'本地写入失败，消息未发送');}
    pendingFiles.delete(previous.id);
    const link=links.get(g.id);
    if(g.endedAt||closing.has(g)||latest(g)!==t)return;
    if(link?.ready){link.sendOnce=true;link.dispatch();}
    else connect(g,true);
  };
  const reading=new Map();
  // A closed group's recovery only observes the original message. It never
  // acquires an open lease, writes a draft, clicks Send, or reopens the group.
  async function recover(g){
    if(!g?.endedAt||reading.has(g)||latest(g).unsent)return;
    const t=latest(g),available=()=>groups.includes(g)&&candidates().some(a=>a.id===g.accountId);
    if(!available())return toast('请等原账号空闲并确认已登录','info');
    const wv=roomView(g);
    const finish=message=>{
      if(!reading.has(g))return;
      clearInterval(timer);reading.delete(g);wv.remove();
      if(groups.includes(g)){paint(g);refreshList();}
      if(message)toast(message,'info');
    };
    let deadline=Date.now()+45000;
    const timer=setInterval(()=>{if(!available()||Date.now()>deadline)finish('尚未定位到本轮回复，未重发');},500);
    reading.set(g,finish);paint(g);refreshList();
    wv.addEventListener('dom-ready',()=>{
      if(!/^https:\/\/(?:www\.)?muse\.ai\//i.test(wv.getURL()))return finish('请确认原账号登录状态');
      wv.send('host:room',{id:g.id,turn:t.id,text:null,files:[],existing:existing(t),prefix:cleanReply(t.answers[0]).slice(0,180)}).catch(()=>finish('原页面不可用'));
    });
    wv.addEventListener('ipc-message',async e=>{
      const a=e.args?.[0];
      if(e.channel!=='guest:room'||e.target!==wv||!reading.has(g)||a?.id!==g.id||a.turn!==t.id||!available())return;
      if(a.receiving)deadline=Date.now()+300000;
      if(!a.done||a.retrying||!a.answers?.length||!a.answers.every(x=>typeof x==='string'))return;
      const restored=snapshot(t,a);
      if(!restored)return finish('原回复不完整，已保留本地记录');
      clearInterval(timer);
      try{
        await store({...g,turns:[...g.turns.slice(0,-1),restored]});
        Object.assign(t,restored);finish(a.missing?'已同步文字，部分附件未取到':'已同步原回复');
      }catch{finish('回复保存失败');}
    });
    wv.src='https://muse.ai/';document.body.append(wv);
  }
  $('roomRecover').onclick=()=>recover(current);

  // This separate view never joins the room lease map, and is never given
  // a send command. Its only IPC request locates the original user turn.
  const origin=$('roomOrigin'),page=$('roomOriginalPage'),status=$('roomOriginState'),again=$('roomOriginAgain');
  $('roomOriginClose').onclick=()=>origin.close();
  $('roomHistoryTrace').onclick=()=>showOrigin(current);
  let originTimer;
  origin.onclose=()=>{
    if(origin.open)return;
    clearTimeout(originTimer);page.replaceChildren();again.onclick=null;
  };
  function showOrigin(g){
    if(!g?.endedAt||origin.open)return;
    const first=g.turns.find(t=>!t.unsent);
    if(!first)return toast('本组消息均未发送，没有可定位的原对话','info');
    if(!hasAccount(g.accountId))return toast('原账号已移除，仍可查看本地对话','info');
    $('roomOriginTitle').textContent=title(g)+' · '+g.email;
    status.textContent='正在打开 Muse 原对话…';again.disabled=true;
    const wv=el('webview','room-source-view');
    wv.setAttribute('partition','persist:acct-'+g.accountId);
    wv.setAttribute('preload',info.guestPreloadUrl);
    if(info.userAgent)wv.setAttribute('useragent',info.userAgent);
    wv.setAttribute('webpreferences','contextIsolation=yes,nodeIntegration=no,sandbox=yes,backgroundThrottling=no');
    const live=()=>origin.open&&wv.parentNode===page;
    let ticket;
    function finish(message){
      if(!live())return;
      clearTimeout(originTimer);status.textContent=message;again.disabled=false;
    }
    async function seek(){
      if(!live())return;
      clearTimeout(originTimer);
      try{
        if(!/^https:\/\/(?:www\.)?muse\.ai\//i.test(wv.getURL()))return finish('请在原账号登录 Muse 后重新定位');
        const id=ticket=crypto.randomUUID();
        again.disabled=true;status.textContent='正在定位本组首条消息…';
        originTimer=setTimeout(()=>finish('定位超时，请切换至原会话后重试'),18000);
        await wv.send('host:locate-marker',{jobId:id,room:g.id,turn:first.id,marker:'【对话正文结束·'+first.id+'】'});
      }catch{finish('页面暂未就绪，请稍后重新定位');}
    }
    again.onclick=seek;
    wv.addEventListener('dom-ready',seek);
    wv.addEventListener('did-fail-load',e=>{if(e.isMainFrame&&e.errorCode!==-3)finish('原页面加载失败，请重新打开');});
    wv.addEventListener('ipc-message',e=>{
      if(!live()||e.target!==wv||e.channel!=='guest:locate-result'||!ticket||e.args[0]?.jobId!==ticket)return;
      finish(e.args[0].ok?'已定位本组首条消息':'未找到本组消息，请切换至原会话后重新定位');
    });
    origin.showModal();
    originTimer=setTimeout(()=>finish('原页面加载超时，请重新定位'),30000);
    wv.src='https://muse.ai/';page.replaceChildren(wv);
  }
  let boundPage=null;
  pageButton.onclick=()=>{
    const g=groups.find(v=>absent(v)&&links.get(v.id)?.wv===visible);
    const link=g&&links.get(g.id);
    if(!link?.ready||confirm.open)return;
    link.checkKey=crypto.randomUUID();
    visible.send('host:room-check-page',{id:g.id,turn:g.closeRequest.id,key:link.checkKey})
      .catch(()=>toast('原页面不可用，请返回对话重新核对','info'));
  };
  function ask(g,here=null){
    if(!g||g.endedAt||closing.has(g)||savingEnd.has(g)||confirm.open)return;
    if(absent(g)&&!here){
      if(dialog.open)dialog.close();
      native(g.accountId);return;
    }
    if(endPending(g)&&!g.closeRequest.retry)return;
    const link=links.get(g.id);
    if(!endPending(g)&&!latest(g).done&&link&&!link.canReconnect)
      return toast('本轮消息正在发送，请稍后结束对话','info');
    boundPage=here;target=g;
    $('roomConfirmTitle').textContent=endPending(g)?'重新请求结束？':'结束这次对话？';
    $('roomRelease').textContent=endPending(g)?'重新发送结束消息':'发送结束消息';
    $('roomConfirmText').textContent=title(g)+' · '+g.email+'。将在 Muse 原对话中发送结束消息，收到本组结束确认后才释放账号。'+
      (endPending(g)?'本次将发送新的结束请求，旧回执不再有效。':!latest(g).done?'尚未收到完整回复，结束不会撤销生成。':'');
    $('roomKeep').textContent=here?'取消':'继续对话';
    if(here){
      $('roomConfirmTitle').textContent='确认这是原会话？';
      $('roomConfirmText').textContent=title(g)+' · '+g.email+'。这里没有找到本组原消息。仅在你确认这是原会话时，向当前页面发送本组编号的结束请求。不会重新发送原任务，收到对应回执后才释放账号。';
      $('roomRelease').textContent='仅发送结束请求';
    }
    confirm.showModal();$('roomKeep').focus();
  }
  $('roomKeep').onclick=()=>{boundPage=target=null;confirm.close();};
  $('roomRelease').onclick=async()=>{
    const g=target;
    if(!confirm.open||!g||closing.has(g)||g.endedAt||g.closeRequest&&!g.closeRequest.retry)return;
    const here=boundPage;
    boundPage=target=null;confirm.close();
    const former=g.closeRequest;
    const verified=()=>here&&links.get(g.id)===here.link&&here.link.ready&&
      here.link.epoch===here.epoch&&visible===here.link.wv&&here.request===former;
    if((here&&!verified())||(!here&&absent(g)))return toast('页面已更新，请重新确认原会话','info');
    const request={id:crypto.randomUUID(),createdAt:Date.now(),text:'结束本组创作对话',
      parent:g.turns.findLast(t=>!t.unsent)?.id||null};
    savingEnd.add(g);g.closeRequest=request;
    note(g,'正在保存结束请求…');refresh();
    // Write before dispatch. Recovery only observes this nonce; an uncertain
    // network outcome must never cause an automatic second close message.
    try{await store(g);}
    catch{
      g.closeRequest=former;refresh();return note(g,'未能保存结束请求，消息未发送，账号仍保留');
    }
    finally{savingEnd.delete(g);}
    if(g.endedAt||g.closeRequest!==request)return;
    const link=links.get(g.id);
    if(here&&!verified()){
      request.retry=true;
      return note(g,'原界面已切换，未发送。请返回本组重新核对。');
    }
    if(link?.ready){link.receiving=false;link.sendOnce=true;link.dispatch(here?.key);}else connect(g,true);
  };
  async function finishEnd(g,t){
    if(closing.has(g)||g.closeRequest!==t||g.endedAt)return;
    closing.add(g);
    const endedAt=Date.now(),endReceipt={id:t.id,requestedAt:t.createdAt,confirmedAt:endedAt};
    try{await store({...g,endedAt,endReceipt,closeRequest:null});}
    catch{
      closing.delete(g);t.retry=true;
      return note(g,'收到结束确认，但本地保存失败，账号仍保留，请重新核对');
    }
    g.endedAt=endedAt;g.endReceipt=endReceipt;g.closeRequest=null;closing.delete(g);detach(g);
    notes.delete(g.id);drafts.delete(g.id);filesByDraft.delete(g.id);
    for(const turn of g.turns)pendingFiles.delete(turn.id);
    if(target===g&&confirm.open){target=null;confirm.close();}
    if(g===current)dialog.close();
    row(g);refresh();toast(title(g)+' · Muse 已确认结束，账号已释放','success');
  }
  $('roomEnd').onclick=()=>ask(current);
  $('roomReconnect').onclick=()=>{
    if(!current||current.endedAt||closing.has(current)||savingEnd.has(current))return;
    const link=links.get(current.id);
    if(link&&(link.probe||link.receiving||link.sendOnce))return;
    if(link?.ready){
      // Never detach a live native tab or turn an outstanding send into a resend.
      link.check(true);return;
    }
    connect(current,false);
  };
  $('roomClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    if(dialog.open)return; // close events are queued; a different group may already be open.
    if(current&&!current.endedAt)drafts.set(current.id,follow.value);
    current=null;clearMessages();
  };
  prompt.value=localStorage.getItem('room:prompt')||'';
  prompt.oninput=()=>localStorage.setItem('room:prompt',prompt.value);
  // Both textareas use native multiline/IME handling. No submit shortcuts.
  return {activeFor,syncFor,locate,start,summary,reveal,align,conceal,refresh:refreshList,resume(){
    for(const g of groups)if(!g.endedAt&&!exchange(g).unsent)connect(g,false);
  }};
};

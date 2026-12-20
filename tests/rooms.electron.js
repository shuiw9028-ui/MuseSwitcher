'use strict';
// Full renderer and guest preload, two isolated fake Muse pages; no real jobs.
const {app,session,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const root=process.env.MUSE_TEST_ASAR||path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'creation-rooms-'));
Object.assign(process.env,{MUSE_SWITCHER_DATA_DIR:dir,MUSE_SWITCHER_SKIP_LOCK:'1',MUSE_CLI_DISABLED:'1',MUSE_HOST_RULES:'MAP * ~NOTFOUND',MUSE_SWITCHER_DISABLE_GPU:'1'});
BrowserWindow.prototype.show=()=>{};
const accounts=[0,1].map(i=>({id:'fixture'+i,email:'test'+i+'@example.invalid',passwordCipher:'dummy'}));
fs.writeFileSync(path.join(dir,'accounts.json'),JSON.stringify({version:1,activeId:accounts[0].id,accounts,
  settings:{view:'studio',autoLogin:false,guideMutedOn:new Date().toLocaleDateString('sv-SE')}}));
const withCli=process.env.MUSE_TEST_ROOM_CLI==='1';
if(withCli)delete process.env.MUSE_CLI_DISABLED;
else ipcMain.handle('agent:list',()=>({agents:[]}));
async function cli(...args){
  const exec=require('node:util').promisify(require('node:child_process').execFile);
  return JSON.parse((await exec(process.env.MUSE_TEST_CLI,[...args,'--no-start'],{windowsHide:true,timeout:8000})).stdout).data;
}
const handle=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(name,fn)=>handle(name,name==='accounts:list'?async(...args)=>{
  const list=await fn(...args);list.accounts.forEach(a=>a.hasSession=true);return list;
}:fn);
const id='j0022', file='image-1.png', output=path.join(dir,'generations',id);
fs.mkdirSync(output,{recursive:true});
const makePng=(width,height)=>require('electron').nativeImage.createFromBitmap(Buffer.alloc(width*height*4,255),{width,height}).toPNG();
const old=makePng(498,213), hd=makePng(2352,1008);
fs.writeFileSync(path.join(output,file),old);
const job={id,seq:22,status:'succeeded',stage:'done',groupId:id,marker:'m-aaaa1111',
  params:{kind:'image',ratio:'21:9',count:1},accountId:'fixture0',accountEmail:accounts[0].email,attempts:1,
  createdAt:Date.now(),finishedAt:Date.now(),assets:[],trace:[],promptOriginal:'旧图',promptFinal:'旧图【最高指令结束·m-aaaa1111】',
  outputs:[{index:1,file,size:old.length,width:498,height:213,duration:0,url:'muse-media://output/'+id+'/'+file,
    sha256:require('node:crypto').createHash('sha256').update(old).digest('hex')}]};
const cached={...job,id:'j0021',groupId:'j0021',seq:21,status:'pending_download',stage:'unconfirmed',outputs:[],
  trace:[{text:'仅有 498×213 预览，等待高清原图'}],marker:'m-1234abcd',promptFinal:'测试【最高指令结束·m-1234abcd】'};
fs.writeFileSync(path.join(dir,'jobs.json'),JSON.stringify({version:1,nextSeq:23,jobs:[job,cached]}));
let retrieve=false;
const sent=[],uploads=[],history=new Map();let replyAllowed=false,endGate;
app.on('ready',()=>{
  for(const {id} of accounts)session.fromPartition('persist:acct-'+id).protocol.handle('https',async req=>{
    if(req.url.endsWith('/test-release')){await endGate;return new Response('ok');}
    if(req.url.endsWith('/received')){
      const text=await req.text();sent.push(text);
      if(!history.has(id))history.set(id,[]);
      history.get(id).push(text);return new Response('ok');
    }
    if(req.url.endsWith('/files')){uploads.push(JSON.parse(await req.text()));return new Response('ok');}
    if(retrieve){
      if(req.url.endsWith('/small.png'))return new Response(old,{headers:{'Content-Type':'image/png'}});
      if(req.url.endsWith('/full.png'))return new Response(hd,{headers:{'Content-Type':'image/png'}});
      return new Response(`<!doctype html><body>
        <p data-message-author-role="user">旧图【最高指令结束·m-aaaa1111】</p>
        <div data-message-author-role="assistant">【任务结果·m-aaaa1111】已完成｜图片<img src="/small.png" data-original-url="/full.png"></div>
        <div data-hatch-composer-chrome><textarea placeholder="Ask Muse"></textarea><button aria-label="发送" onclick="fetch('/received')">发送</button></div>`,
        {headers:{'Content-Type':'text/html; charset=utf-8'}});
    }
    return new Response(`<!doctype html><body><main><div data-message-author-role="assistant">外国会话</div></main>
      <aside><textarea placeholder="搜索"></textarea></aside>
      <div data-hatch-composer-chrome>${id==='fixture1'?'<div contenteditable="true" role="textbox" style="height:90px"></div>':'<textarea placeholder="Ask Muse"></textarea>'}
        <input type=file hidden multiple><button aria-label="发送">发送</button></div>
      <script>
      const form=document.querySelector('[data-hatch-composer-chrome]'),main=document.querySelector('main');
      let box=form.firstElementChild;
      if(box.tagName==='TEXTAREA')box.oninput=()=>{
        const fresh=box.cloneNode(false);fresh.value='';box.replaceWith(fresh);box=fresh;
      };
      const picker=form.querySelector('input');
      picker.onchange=()=>{
        if(picker.files[0]?.name==='invalid.dat'){
          const error=document.createElement('span');error.dataset.uploadError='1';error.textContent='格式不支持';form.append(error);
          return;
        }
        for(const f of picker.files){
          const tag=document.createElement('span');tag.textContent=f.name;tag.dataset.hatchAttachment='';form.append(tag);
        }
      };
      function add(role,text,attrs={}){
        const node=document.createElement('p');node.dataset.messageAuthorRole=role;
        Object.assign(node.dataset,attrs);node.textContent=text;main.append(node);return node;
      }
      const respond=p=>{
        const ack=p.match(/【对话结束确认·[^】]+】/)?.[0];
        if(!ack)return;
        add('assistant','【对话结束确认·00000000-0000-4000-8000-000000000000】');
        add('assistant','好的，已结束。');
        add('assistant',ack,{replyTo:'unrelated'});
        const quote=add('assistant','');
        const copy=document.createElement('blockquote');copy.textContent=ack;quote.append(copy);
        if(${replyAllowed})fetch('/test-release').then(()=>setTimeout(()=>add('assistant',ack),350));
      };
      for(const text of ${JSON.stringify(history.get(id)||[]).replaceAll('<','\\u003c')}){
        add('assistant',text);
        add('user',text);
        respond(text);
      }
      let n=0;
      document.querySelector('button').onclick=()=>{
        const p=box.value??box.innerText;
        if(box.isContentEditable)box.textContent='';else box.value='';
        const names=Array.from(picker.files).map(f=>[f.name,f.size,f.type]);
        if(names.length)fetch('/files',{method:'POST',body:JSON.stringify(names)});
        picker.value='';form.querySelectorAll('[data-hatch-attachment]').forEach(n=>n.remove());
        fetch('/received',{method:'POST',body:p});
        if(p.includes('【对话结束确认·')){
          add('user',p,{messageId:'end'});respond(p);return;
        }
        const k=p.match(/【对话回复·[^】]+】/)[0];n++;
        add('user',p,{messageId:'msg'+n});
        if(p.includes('另一个')){
          const head='叙事节奏',content='分析视频中的动作和镜头细节。'.repeat(6);
          const item=add('assistant',k+'\\n'+head+content);
          setTimeout(()=>{
            const h=document.createElement('strong');h.textContent=head;
            item.replaceChildren(h,content+'这是最终回复');
            add('user','下一个问题');add('assistant','不能合并');
          },520);
          return;
        }
        add('assistant','无关通知');add('assistant',k+'错误引用',{replyTo:'old'});
        const a=add('assistant',k+'\\n回复开始');
        setTimeout(()=>{a.textContent=k+'\\n原文  '+n+'\\n第二行 <b>文本</b>';
          const canvas=document.createElement('canvas');canvas.width=canvas.height=80;
          const im=new Image();im.src=canvas.toDataURL();a.append(im);
        },300);
        add('user','其他用户输入');add('assistant',k+'其他会话');
      };</script>`,{headers:{'Content-Type':'text/html; charset=utf-8'}});
  });
});
async function test(wc){
  const js=code=>wc.executeJavaScript('(async()=>{const $=s=>document.querySelector(s),all=s=>Array.from(document.querySelectorAll(s));'+code+'})()');
  const wait=async expression=>{
    for(let i=0;i<160;i++){if(await js('return !!('+expression+')'))return;await delay(60);}
    throw Error('timeout '+expression+' : '+await js("return ['#roomStatus','#roomMessages','.toast','#historyError','#modeTrigger','#poolSummary','.room-native','#backToRoom'].map(s=>$(s)?.textContent).join(' / ')"));
  };
  const click=s=>js(`$('##').click()`.replace('##',s));
  const mode=async m=>{await click('#modeTrigger');await click('#modeMenu [data-value='+m+']');await wait("$('#modeSelect').value==='"+m+"'&&!$('#modeTrigger').disabled");};
  await wait("$('#modeTrigger').textContent.includes('视频模式')&&$('.account-card')");
  const first=await js("return $('.history-tab').dataset.file");
  await click('#historyNew');await js("$('#historyName').value='新文件';$('#historyConfirm').click()");
  await wait("all('.history-tab').length===2");
  const drag=drop=>js(`const [a,b]=all('.history-tab'),dt=new DataTransfer(),r=a.getBoundingClientRect();
    const fire=(el,type)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt,clientX:r.x+1,clientY:r.y+3}));
    fire(b,'dragstart');fire(a,'dragover');
    const preview=parseFloat(a.style.getPropertyValue('--shift-x'))>0&&a===$('.history-tab');
    if(${drop})fire(a,'drop');fire(b,'dragend');return preview;`);
  assert.ok(await drag(false));assert.equal(await js("return $('.history-tab').dataset.file"),first);
  assert.ok(await drag(true));await wait("$('.history-tab').dataset.file!=='"+first+"'");
  const menu=async action=>{
    await js("all('.history-tab')[1].dispatchEvent(new MouseEvent('contextmenu',{clientX:100,clientY:250,bubbles:true,cancelable:true}))");
    await click('#assetOptions .'+action);
  };
  await menu('rename');await js("$('#historyName').value='未选中文件';$('#historyConfirm').click()");
  await wait("all('.history-label')[1].textContent==='未选中文件'");
  await menu('remove');await click('#historyConfirm');await wait("all('.history-tab').length===1");
  console.log('PASS folder preview, cancel, commit, inactive context rename/delete');
  await mode('agent');
  await js(`const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(1048581)],'材料.pdf',{type:'application/pdf'}));
    dt.items.add(new File(['123'],'草稿.txt',{type:'text/plain'}));
    $('#composerPanel').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
    $('#roomPrompt').value='第一轮';`);
  assert.equal(await js("return all('#roomStartFiles .room-file').length"),2);
  assert.ok(await js("return $('#roomStartFiles').getBoundingClientRect().bottom<=$('#roomPrompt').getBoundingClientRect().top"));
  await click('#submitVideoBtn');
  await wait("$('#roomDialog').open&&$('.in-room')&&$('.room-live')");
  await wait("$('.room-theirs')&&!$('#roomSend').disabled");
  assert.equal(await js("return $('.room-theirs').textContent"),'原文  1\n第二行 <b>文本</b>');
  await js(`const dt=new DataTransfer();dt.items.add(new File(['abc'],'音频.wav',{type:'audio/wav'}));
    $('#roomFollowup').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
    $('#roomFollowup').value='继续';`);
  assert.equal(await js("return all('#roomMoreFiles .room-file').length"),1);
  await click('#roomSend');
  await wait("all('.room-theirs').length===2&&!$('#roomSend').disabled");
  assert.equal(await js("return all('.room-theirs')[1].textContent"),'原文  2\n第二行 <b>文本</b>');
  await wait("$('.room-theirs img')?.naturalWidth===80");
  assert.equal(sent.length,2);assert.ok(sent[0].includes('仅处理本组对话'));
  assert.equal(sent[0].split('】')[0],sent[1].split('】')[0]);
  await js(`const dt=new DataTransfer();dt.items.add(new File(['abc'],'invalid.dat'));
    const picker=$('#roomMoreInput');picker.click=()=>{};$('#roomMoreAdd').click();picker.files=dt.files;
    picker.dispatchEvent(new Event('change'));$('#roomSend').click()`);
  await wait("$('.room-unsent')&&!$('#roomRestore').hidden&&!$('#roomSend').disabled");
  await click('#roomRestore');
  assert.ok(await js("return $('#roomMoreFiles').textContent.includes('invalid.dat')"));
  assert.equal(sent.length,2);
  console.log('PASS rejected file not sent, file-only draft recovered');
  await click('#roomClose');await mode('video');
  assert.equal(await js("return $('#copiesSelect').options.length"),1);
  await mode('image');assert.equal(await js("return $('#copiesSelect').options.length"),1);
  assert.deepEqual(uploads,[[['材料.pdf',1048581,'application/pdf'],['草稿.txt',3,'text/plain']],[['音频.wav',3,'audio/wav']]]);
  console.log('PASS first message and follow-up file transfer, input remount and file scoping');
  const guest=await js("return $('.room-host').getWebContentsId()");
  await click('.in-room');
  const native="!$('#roomDialog').open&&$('.room-native')?.getBoundingClientRect().width>100&&getComputedStyle($('.room-native')).visibility==='visible'&&!$('#backToRoom').hidden";
  await wait(native);
  await wait("(()=>{const w=$('.room-native'),r=w.getBoundingClientRect();return r.height>100&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===w})()");
  assert.equal(await js("return $('.room-native').getWebContentsId()"),guest);
  await click('#backToRoom');await wait("$('#roomDialog').open");
  await click('#roomNative');await wait(native);
  assert.equal(await js("return $('.room-native').getWebContentsId()"),guest);
  await click('.in-room .room-jump');await wait("$('#roomDialog').open");
  console.log('PASS 2 turns, whitespace, foreign messages excluded, account navigation and both media locks');
  await click('#roomClose');
  await js("$('#roomPrompt').value='另一个';$('#submitVideoBtn').click()");
  await wait("$('.room-theirs')&&!$('#roomSend').disabled&&all('.in-room').length===2");
  assert.ok(await js("return $('.room-theirs strong')?.textContent==='叙事节奏'&&$('.room-theirs').textContent.endsWith('这是最终回复')&&!$('#roomMessages').textContent.includes('不能合并')"));
  console.log('PASS tagged stream → untagged rich reply, following turn excluded');
  await click('#roomClose');await mode('video');assert.ok(await js("return $('#submitVideoBtn').disabled"));
  await mode('image');assert.ok(await js("return $('#submitVideoBtn').disabled"));
  if(withCli){
    for(const kind of ['video','image']){
      const status=await cli('status','--kind',kind);
      assert.equal(status.available,0);assert.equal(status.idle,0);
    }
    const state=await cli('accounts');
    assert.ok(state.accounts.every(a=>a.inConversation&&a.busy&&!a.eligible&&!a.imageEligible));
    assert.ok(state.accounts.every(a=>a.roomSync?.group>0&&Object.keys(a.roomSync).sort().join(',')==='group,phase,replies'));
    assert.ok(state.accounts.some(a=>a.roomSync.phase==='answered'&&a.roomSync.replies===1));
    console.log('PASS accounts report committed reply counts without message content');
    console.log('PASS real CLI sees both accounts held for both modes');
  }
  const ready=new Promise(resolve=>wc.once('did-finish-load',resolve));wc.reload();await ready;
  await wait("all('.in-room').length===2&&$('#submitVideoBtn').disabled");
  await click('.in-room .room-jump');await wait("$('#roomDialog').open");await click('#roomEnd');
  await click('#roomKeep');assert.equal(sent.length,3);
  await click('#roomEnd');await click('#roomRelease');
  await wait("$('.awaiting-end')&&$('#roomStatus').textContent.includes('等待 Muse 确认结束')");
  await delay(1800);assert.equal(sent.length,4);assert.ok(sent.at(-1).includes('【对话结束确认·'));
  assert.ok(await js("return all('.in-room').length===2&&$('#roomEnd').disabled&&$('#roomForm').hidden"));
  if(withCli)assert.equal((await cli('status','--kind','image')).available,0);
  replyAllowed=true;
  const mid=new Promise(resolve=>wc.once('did-finish-load',resolve));wc.reload();await mid;
  await wait("all('.in-room').length===1&&!$('#roomDialog').open");
  assert.equal(sent.length,4);
  console.log('PASS wrong/stale/quoted end ACK rejected, accepted only matching receipt across restart without resending');
  await mode('agent');
  await click('.room-group:not(.room-live) .room-trace');
  await wait("$('#roomOrigin').open&&$('#roomOriginState').textContent.includes('已定位')");
  await click('#roomOriginClose');assert.equal(sent.length,4);assert.equal(await js("return all('.in-room').length"),1);
  console.log('PASS original room located by account, group and first turn without sending or opening lease');
  const originalRoom=await js("return $('.room-open').closest('article').id");
  await click('#roomNew');await js("$('#roomFolderName').value='资料'");await click('#roomEditOK');
  await wait("all('.room-folder').length===2&&!$('.room-open')&&$('#roomClear').disabled");
  await click('.room-folder');await wait("$('.room-live')&&!$('#roomClear').disabled");
  await click('#roomClear');await click('#roomEditOK');
  await wait("!$('#roomEdit').open&&all('.room-open').length===1&&$('.room-live')&&$('#roomClear').disabled");
  console.log('PASS new room folder, scoped clearing keeps active room');
  let releaseAck;
  endGate=new Promise(resolve=>{releaseAck=resolve;});
  await click('.room-live .room-end');await click('#roomRelease');
  await click('.in-room');await wait(native);
  await wait("$('.awaiting-end')&&$('.room-native')&&$('#backToRoom').hidden===false");
  releaseAck();
  await wait("!$('.in-room')&&!$('.room-native')&&$('#webHost webview')");
  console.log('PASS native account tab restored when the end receipt arrives there');
  await click('#studioTab');await wait("!$('#studioView').classList.contains('hidden')");
  await mode('agent');await wait("!$('.room-live')");
  const remaining=await js("return $('.room-open').closest('article').id");
  await click('.room-open');assert.ok(await js("return $('#roomForm').hidden"));
  assert.ok((await js("return $('#roomMessages').textContent")).includes(originalRoom===remaining?'另一个':'材料.pdf'));
  await click('#roomHistoryTrace');await wait("$('#roomOriginState').textContent.includes('已定位')");
  await click('#roomOriginClose');await click('#roomClose');await mode('video');assert.equal(await js("return $('#copiesSelect').options.length"),2);
  assert.equal(sent.length,5);
  if(withCli)assert.equal((await cli('status','--kind','image')).available,2);
  retrieve=true;
  await mode('image');
  await wait("$('.job-card [data-action=retrieve]')");
  assert.equal(await js("return $('.job-card [data-action=retrieve]').textContent"),'取原图');
  await click('.job-card [data-action=retrieve]');
  for(let i=0;i<180&&!fs.existsSync(path.join(output,'image-1-hd.png'));i++)await delay(100);
  const checked=JSON.parse(fs.readFileSync(path.join(dir,'jobs.json'))).jobs[0];
  if(checked.outputs[0]?.width!==2352)console.log(checked.status,checked.stage,checked.trace.slice(-3));
  assert.deepEqual(checked.outputs.map(o=>[o.width,o.height]),[[2352,1008]]);
  assert.ok(fs.readFileSync(path.join(output,file)).equals(old));
  assert.equal(sent.length,5);
  console.log('PASS old preview preserved, 498x213 → 2352x1008, zero resubmits');
  console.log('PASS second group, reload leases, release via group/dialog, history read-only, no resubmission');
  const data=JSON.stringify({id:cached.id,accountId:cached.accountId,retrieving:true,status:'running'});
  const end=JSON.stringify({id:cached.id,outputs:[],status:'pending_download',unconfirmed:true,message:'未找到'});
  const api='window.museApp';
  const begin=()=>js(`return (await ${api}.updateJob(${data})).ok`);
  const finish=()=>js(`return (await ${api}.finishJob(${end})).job`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'jobs.json'))).jobs.find(j=>j.id===cached.id).sawPreview,true);
  assert.ok(await begin());
  const meta=JSON.stringify({jobId:cached.id,marker:cached.marker,accountId:cached.accountId,width:498,height:213,sha256:job.outputs[0].sha256});
  const cache=await js(`const bytes=Uint8Array.from(atob('${old.toString('base64')}'),ch=>ch.charCodeAt(0));
    const args={...${meta},bytes};
    const wrong=await ${api}.keepPreview({...args,marker:'m-aabbccdd'});
    const kept=await ${api}.keepPreview(args);
    return [wrong.ok,kept.ok]`);
  assert.deepEqual(cache,[false,true]);
  assert.equal((await finish()).stage,'pending_download');
  assert.ok(await begin());
  const result=await finish();
  assert.equal(result.stage,'pending_download');assert.equal(result.outputs.length,0);
  assert.equal(result.imagePreview.width,498);
  assert.ok(fs.readFileSync(path.join(dir,'generations',cached.id,'preview.png')).equals(old));
  const loaded=new Promise(resolve=>wc.once('did-finish-load',resolve));wc.reload();await loaded;
  await wait("$('.cached-preview img')?.naturalWidth===498");
  await click('.cached-preview');await wait("$('#cachedDialog').open&&$('#cachedFrame').naturalHeight===213");
  assert.equal(sent.length,5);
  console.log('PASS old seen-only receipt, wrong marker rejected, two misses, restart and preview still visible, no resubmit');
  await js("$('#cachedDialog').close()");
  await click('[data-action=abandon]');await click('#abandonCancel');await delay(80);
  assert.ok(await js("return !!$('.cached-preview')"));
  await click('[data-action=abandon]');await click('#abandonOK');
  await wait("!$('.cached-preview')&&$('.stat-abandoned')");
  const abandoned=JSON.parse(fs.readFileSync(path.join(dir,'jobs.json'))).jobs.find(j=>j.id===cached.id);
  assert.deepEqual([abandoned.stage,abandoned.status,abandoned.autoRetrieve],['abandoned','canceled',false]);
  assert.ok(fs.readFileSync(path.join(dir,'generations',cached.id,'preview.png')).equals(old));
  assert.ok(!await begin());assert.equal(sent.length,5);
  const load2=new Promise(resolve=>wc.once('did-finish-load',resolve));wc.reload();await load2;
  await wait("$('.stat-abandoned')&&!$('.cached-preview')");await click('.stat-abandoned');
  await wait("$('.cached-preview')&&$('[data-action=trace]')&&!$('[data-action=retry]')&&!$('[data-action=retrieve]')");
  console.log('PASS abandoned pending item archived, stale retrieval rejected, file retained across restart');
}
app.on('web-contents-created',(_,wc)=>{
  wc.on('console-message',e=>{if(e.level==='error')console.error(e.message.slice(0,170),e.lineNumber);});
  if(wc.getType()==='window')wc.once('did-finish-load',()=>test(wc).then(()=>app.exit(0)).catch(e=>{console.error(e.stack);app.exit(1);}));
});
setTimeout(()=>{console.error('timeout');app.exit(1);},65000);
require(path.join(root,'src/main.js'));

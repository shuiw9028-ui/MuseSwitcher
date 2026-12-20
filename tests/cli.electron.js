'use strict';
// Real muse.exe + disposable Electron host, no external requests or real accounts.
const {app,BrowserWindow,session}=require('electron');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const exe=path.resolve(process.env.MUSE_TEST_CLI || 'dist/cli/muse.exe');
const root=process.env.MUSE_TEST_ASAR||path.resolve(__dirname,'..');
const folder=fs.mkdtempSync(path.join(process.env.MUSE_TEST_DIR||os.tmpdir(),'muse-agent-'));
const dir=path.join(folder,'profile');
fs.mkdirSync(dir);
Object.assign(process.env,{MUSE_SWITCHER_DATA_DIR:dir,MUSE_SWITCHER_SKIP_LOCK:'1',MUSE_HOST_RULES:'MAP * ~NOTFOUND',MUSE_SWITCHER_DISABLE_GPU:'1'});
BrowserWindow.prototype.show=()=>{};
const accounts=[0,1].map(i=>({id:'fixture'+i,email:'test'+i+'@example.invalid',passwordCipher:'offline-dummy'}));
fs.writeFileSync(path.join(dir,'accounts.json'),JSON.stringify({version:1,activeId:accounts[0].id,accounts,
  settings:{view:'studio',autoMode:process.env.MUSE_TEST_PENDING==='1',autoLogin:true,concurrency:2,guideMutedOn:new Date().toLocaleDateString('sv-SE')}}));
const sample=fs.readFileSync(path.join(__dirname,'fixture.mp4'));
const localClip=process.env.MUSE_TEST_LOCAL_RESULT;
const localDuration=Number(process.env.MUSE_TEST_DURATION||10);
if(localClip) {
  const id='j0032',file='video-1.mp4',folder=path.join(dir,'generations',id);
  fs.mkdirSync(folder,{recursive:true});
  const video=fs.readFileSync(localClip);
  fs.writeFileSync(path.join(folder,file),video);
  const sha256=require('node:crypto').createHash('sha256').update(video).digest('hex');
  const j={id,seq:32,status:'succeeded',stage:'done',params:{duration:4,count:1,ratio:'16:9'},attempts:1,
    createdAt:Date.now(),finishedAt:Date.now(),assets:[],trace:[],outputs:[{index:1,file,sha256,size:video.length,
      width:1280,height:720,duration:localDuration,url:'muse-media://output/'+id+'/'+file}]};
  fs.writeFileSync(path.join(dir,'jobs.json'),JSON.stringify({version:1,nextSeq:33,jobs:[j]}));
}
const references=process.env.MUSE_TEST_REFERENCES==='1';
const copied=[];
if(references){
  // Verify the exact file passed to the native helper without changing a user's clipboard.
  const child=require('node:child_process'), real=child.execFile;
  child.execFile=function(cmd,args,...rest){
    if(Array.isArray(args)&&args[0]==='--internal-copy-asset'){
      copied.push([cmd,args[1]]);
      rest.at(-1)(null,'');return;
    }
    return real.call(this,cmd,args,...rest);
  };
}
if(references) {
  const assets=[];
  function addAsset(name,type,file,content) {
    const id='asset-'+assets.length, sub=path.join(dir,'assets',id);
    fs.mkdirSync(sub,{recursive:true});
    const record={id,name,type,file,ext:path.extname(file),size:content?.length||1};
    if (content)fs.writeFileSync(path.join(sub,file),content);
    assets.push(record);
  }
  const picture=fs.readFileSync(path.join(__dirname,'../src/assets/icon-256.png'));
  const audio=Buffer.alloc(1644);
  audio.write('RIFF');audio.writeUInt32LE(audio.length-8,4);audio.write('WAVEfmt ',8);
  audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);
  audio.writeUInt32LE(8000,24);audio.writeUInt32LE(16000,28);audio.writeUInt16LE(2,32);
  audio.writeUInt16LE(16,34);audio.write('data',36);audio.writeUInt32LE(audio.length-44,40);
  addAsset('原始图片.png','image','source.png',picture);
  addAsset('镜头.mp4','video','source.mp4',sample);
  addAsset('配音.wav','audio','source.wav',audio);
  addAsset('第2张图片.png','image','source.png',picture);
  addAsset('已移除.png','image','source.png',null);
  fs.writeFileSync(path.join(dir,'assets.json'),JSON.stringify({version:1,assets:Object.fromEntries(assets.map(a=>[a.id,a]))}));
  const saved=assets.map(a=>({...a,url:'muse-media://asset/'+a.id+'/'+a.file}));
  delete saved[3].url;
  const jobs=[1,2,3,4].map(seq=>({id:'j000'+seq,seq,createdAt:Date.now(),status:'canceled',stage:'canceled',
    groupId:seq>2?'j0003':'j000'+seq,groupSize:seq>2?2:1,groupIndex:seq>2?seq-2:1,
    assets:seq===1?[]:seq===2?saved.slice(0,1):saved,promptOriginal:seq===1?'纯文字':seq===2?'短提示词':'@图片1 @视频1 @音频1 @图片2 '+('很长的提示词'.repeat(50)),
    params:{duration:4,count:1,ratio:'16:9'},outputs:[],trace:[]}));
  fs.writeFileSync(path.join(dir,'jobs.json'),JSON.stringify({version:1,nextSeq:5,jobs}));
}
const alternate=fs.readFileSync(path.join(__dirname,'second.mp4'));
const received=[];
const recover=process.env.MUSE_TEST_PENDING==='1';
const pages=[];
if(recover){
  const previous={id:'j0032',seq:32,createdAt:Date.now(),startedAt:Date.now()-60000,finishedAt:Date.now(),
    accountId:'fixture0',accountEmail:accounts[0].email,marker:'m-pending32',status:'pending_download',stage:'pending_download',
    params:{duration:10,count:1,ratio:'16:9'},message:'已跳过时长不符',promptOriginal:'offline',
    assets:[],promptTokens:[],outputs:[],attempts:1,trace:[]};
  fs.writeFileSync(path.join(dir,'jobs.json'),JSON.stringify({version:1,nextSeq:33,jobs:[previous]}));
}
let releaseFixtureMedia = Promise.resolve(), showFixtureCard = Promise.resolve();
const page=`<!doctype html><meta charset="utf-8"><body><p data-message-author-role="user">【最高指令·m-old】earlier【最高指令结束·m-old】</p>
<div data-hatch-video-wrapper data-video-url="/older.mp4">old</div>
${recover?'<p data-message-author-role="user">【最高指令·m-pending32】offline【最高指令结束·m-pending32】</p>'+
'<p>已完成｜视频已原生生成</p><header><div data-hatch-video-wrapper data-video-url="/avatar.mp4"></div></header>'+
(process.env.MUSE_TEST_TILE==='file'?
'<div data-hatch-thread-media aria-label="generated-video.mp4"><div role="button" id="poster"><div><svg><path></path></svg></div><span>generated-video.mp4</span><span>30 MB</span></div></div>':
process.env.MUSE_TEST_TILE==='1'?
'<div data-hatch-thread-media><div data-hatch-video-wrapper><button aria-label="删除" onclick="fetch(\'/unsafe.mp4\')"></button><canvas width="168" height="94" id="poster"></canvas></div></div>':
'<div data-hatch-video-wrapper data-video-url="/good.mp4">current</div>')+
'<p data-message-author-role="user">【最高指令·m-after】next【最高指令结束·m-after】</p>'+
'<div data-hatch-video-wrapper data-video-url="/later.mp4">later</div>':''}
<div data-hatch-composer-chrome><textarea placeholder="Ask Muse"></textarea><button aria-label="Send">Send</button></div>
<script>
if (${process.env.MUSE_TEST_COMPOSER==='1'}) {
  const composer=document.querySelector('[data-hatch-composer-chrome]');
  const files=document.createElement('input');
  files.type='file'; files.multiple=true;
  composer.prepend(files);
  const send=composer.querySelector('button');
  send.disabled=true;
  files.onchange=()=>{
    for(const f of files.files){
      const attachment=document.createElement('button');
      attachment.setAttribute('aria-label','移除附件');
      attachment.textContent=f.name;
      composer.append(attachment);
    }
    const first=composer.querySelector('textarea');
    first.oninput=()=>{
      if(!first.value) return;
      const next=document.createElement('textarea');
      next.oninput=()=>{setTimeout(()=>{send.disabled=false;},550);};
      setTimeout(()=>first.replaceWith(next),80);
    };
  };
}
const poster=document.getElementById('poster');
if (poster) poster.onclick=()=>{
  const root=document.createElement('div');
  root.setAttribute('data-testid','media-lightbox');
  document.body.append(root);
  setTimeout(()=>{root.innerHTML='<a download href="/good.mp4">下载视频</a>';},250);
};
document.querySelector('[data-hatch-composer-chrome] button').onclick=()=>{
 const p=document.createElement('p');p.dataset.messageAuthorRole='user';p.textContent=document.querySelector('textarea').value;document.body.append(p);
 fetch('/sent',{method:'POST',body:p.textContent});
 if (${process.env.MUSE_TEST_IMAGES==='1'} && p.textContent.includes('仅生成一张独立静态图片')){
   const marker=p.textContent.match(/【最高指令·(m-[a-z0-9]+)】/)[1];
   const add=(tag,text,width)=>{
     const row=document.createElement('div');row.dataset.messageAuthorRole=tag;row.textContent=text;
     if(width){
       const c=document.createElement('canvas');c.width=width;c.height=260;
       const g=c.getContext('2d');g.fillStyle='#348088';g.fillRect(0,0,width,260);
       const img=new Image();img.src=c.toDataURL('image/png');row.append(img);
       const variant=${JSON.stringify(process.env.MUSE_TEST_IMAGE_VARIANT||'')};
       if(variant){
         const color=(size,fill)=>{
           const canvas=document.createElement('canvas');canvas.width=canvas.height=size;
           if(variant==='slow'){
             canvas.width=size===498?498:2352;
             canvas.height=size===498?213:1008;
           }
           const ctx=canvas.getContext('2d');ctx.fillStyle=fill;ctx.fillRect(0,0,canvas.width,canvas.height);
           return canvas.toDataURL('image/png');
         };
         const full=width===640?color(1536,'#2647ce'):color(2048,'red');
         img.src=color(498,'#2647ce');img.width=280;
         if(variant==='viewer'||variant==='slow'){
           img.style.cursor='zoom-in';
           img.onclick=()=>{
             const d=document.createElement('div');d.setAttribute('role','dialog');
             d.style.cssText='position:fixed;inset:0;background:white;z-index:10';
             const x=document.createElement('button');x.setAttribute('aria-label','关闭');x.textContent='X';x.onclick=()=>d.remove();
             const big=new Image();big.width=440;big.src=img.src;
             d.append(x,big);document.body.append(d);
             if(variant==='slow'){
               d.removeAttribute('role');
               // A real Muse viewer also has a prompt and a file picker.
               const upload=document.createElement('input');upload.type='file';upload.hidden=true;
               d.append(document.createElement('textarea'),upload);
               big.style.filter='blur(4px)';
               setTimeout(()=>{const actual=new Image();actual.width=660;actual.src=full;d.append(actual);},5400);
             }else setTimeout(()=>{big.src=full;},220);
           };
         }else if(variant==='srcset')img.srcset=img.src+' 1x, '+full+' 3x';
         else img.dataset.originalUrl=full;
       }
     }
     document.body.append(row);
   };
   add('assistant','【任务结果·'+marker+'】生成中｜已受理');
   add('user','另一条手动请求',360);
   add('assistant','【任务结果·m-unrelated】已完成｜其他任务',480);
   setTimeout(()=>add('assistant','【任务结果·'+marker+'】已完成｜本次图片',640),850);
   return;
 }
 const video=()=>document.body.insertAdjacentHTML('beforeend','<div data-hatch-video-wrapper data-video-url="/good.mp4">video</div>');
 if (${process.env.MUSE_TEST_MIXED==='1'}) fetch('/card-ready').then(video); else video();
}</script>`;
app.on('ready',()=>{
  for(const a of accounts){
    const ses=session.fromPartition('persist:acct-'+a.id);
    for(const proto of ['https','http']) ses.protocol.handle(proto,async req=>{
      const pathname=new URL(req.url).pathname;
      if(pathname.endsWith('.mp4')) pages.push(pathname);
      if(pathname==='/sent'){received.push({id:a.id,prompt:await req.text()});return new Response('ok');}
      if(pathname==='/card-ready'){await showFixtureCard;return new Response('ok');}
      if(pathname==='/good.mp4') await releaseFixtureMedia;
      if(pathname==='/good.mp4')return new Response(received.length>2 ? alternate : sample,{headers:{'Content-Type':'video/mp4'}});
      if(pathname==='/')return new Response(page,{headers:{'Content-Type':'text/html; charset=utf-8'}});
      return new Response('',{status:404});
    });
  }
});
app.on('web-contents-created',(_,c)=>c.on('console-message',e=>{
  if(e.level==='error' && /Uncaught|TypeError|ReferenceError|preload|SyntaxError/.test(e.message))console.log(e.message);
}));
let checks=0;
function run(args,input,exit=0) {
  return new Promise((resolve,reject)=>{
    const p=spawn(exe,[...args,'--no-start'],{cwd:folder,windowsHide:true,stdio:'pipe',timeout:42000});
    const out=[],err=[];
    p.stdout.on('data',b=>out.push(b));p.stderr.on('data',b=>err.push(b));p.on('error',reject);
    p.stdin.on('error',()=>{});p.stdin.end(input===undefined?'':typeof input==='string'?input:JSON.stringify(input));
    p.on('close',rc=>{
      const text=Buffer.concat(out).toString('utf8').trim();
      try {
        if(!text)throw Error('No stdout; rc='+rc+' '+Buffer.concat(err).toString().slice(0,300));
        const obj=JSON.parse(text);
        assert.equal(obj.exit,rc);assert.equal(obj.ok,rc===0);
        assert.ok([exit].flat().includes(rc),args[0]+': '+text.slice(0,380));
        assert.doesNotMatch(text,/offline-dummy|passwordCipher|secretCipher|hatch_sess|token=/);
        checks++;resolve(rc===0?obj.data:obj);
      } catch(e){reject(e);}
    });
  });
}
async function test(){
  const meta=path.join(dir,'muse-cli.json');
  for(let i=0;i<150&&!fs.existsSync(meta);i++)await delay(100);
  assert.ok(fs.existsSync(meta),'CLI not ready');
  assert.equal((await run(['status'])).available,2);
  assert.equal((await run(['accounts'])).accounts.length,2);
  // Assertions run only on the disposable offline Electron fixture.
  const view=code=>BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code);
  const byId=id=>view("document.getElementById('"+id+"').textContent");
  if(process.env.MUSE_TEST_IMAGES==='1'){
    const variant=process.env.MUSE_TEST_IMAGE_VARIANT;
    const image=['--kind','image'];
    const limit=n=>view(`(()=>{const f=document.getElementById('concurrencyInput');f.value='${n}';f.dispatchEvent(new Event('change'));})()`);
    const status=()=>run(['status',...image]);
    const viaInput=obj=>run(['run','--stdin'],obj);
    const ref=path.join(folder,'ref.png');
    fs.writeFileSync(ref,require('electron').nativeImage.createFromBitmap(Buffer.alloc(160*160*4,255),{width:160,height:160}).toPNG());
    await run(['draft','set','--prompt','原有视频','--yes']);
    await run(['draft','set',...image,'--prompt','原有图片','--asset',ref,'--yes']);
    const test=await run(['submit',...image,'--draft','--dry-run']);
    assert.match(test.instruction,/原有图片/);
    assert.match(test.instruction,/@图片1/);
    assert.doesNotMatch(test.instruction,/时长：|背景音乐|人物语言|字幕：/);
    assert.equal((await run(['draft','get'])).prompt,'原有视频');
    const pref=selector=>view(`document.querySelector('${selector}').click()`);
    await pref('#openPreferences');
    await limit(1);
    await pref('.pref-scopes [data-kind=image]');
    assert.equal(await view("document.getElementById('concurrencyInput').value"),'2');
    await pref('#closePreferences');
    assert.equal((await status()).configuredConcurrency,2);
    await run(['open','images']);
    assert.equal(await byId('workshopTitle'),'创作工坊');
    assert.equal(await byId('imageLimit'),'参考图 1/10');
    assert.equal(await view("getComputedStyle(document.querySelector('.ui-select-duration')).display"),'none');
    assert.equal(await view("document.querySelector('#promptEditor').textContent"),'原有图片');
    await pref('#openPreferences');
    await limit(1);
    assert.equal((await status()).configuredConcurrency,1);
    assert.equal((await run(['status'])).configuredConcurrency,1);
    await view("document.getElementById('autoModeToggle').click()");
    await delay(180);
    assert.equal((await status()).autoMode,true);
    assert.equal((await run(['status'])).autoMode,false);
    await view("document.getElementById('autoModeToggle').click()");
    await delay(180);
    assert.equal((await status()).autoMode,false);
    await pref('#closePreferences');
    const ten={command:'submit',kind:'image',prompt:'山峰','dry-run':true,asset:Array(10).fill(ref)};
    assert.equal((await viaInput(ten)).assets.length,10);
    await run(['run','--stdin'],{...ten,asset:Array(11).fill(ref)},2);
    await run(['submit',...image,'--prompt','测试','--asset',path.join(__dirname,'fixture.mp4'),'--dry-run'],undefined,2);
    await run(['submit',...image,'--prompt','测试','--duration','4'],undefined,2);
    const fake=path.join(folder,'fake.png');fs.writeFileSync(fake,sample);
    await run(['submit',...image,'--prompt','测试','--asset',fake,'--dry-run'],undefined,2);
    const h=await run(['history','create',...image,'--name','插画']);
    assert.equal((await run(['history','files'])).files.length,1);
    assert.equal((await run(['history','files',...image])).files.length,2);
    console.log('PASS image draft isolation, 10 accepted, 11 and video rejected, separate limits and history');
    const video=await run(['submit','--prompt','河流','--duration','4']);
    const available=await status();
    assert.deepEqual([available.freeSlots,available.workshops.video.freeSlots],[1,0]);
    const img=await run(['submit',...image,'--prompt','静谧森林','--ratio','1:1']);
    const busy=await status();
    assert.deepEqual([busy.freeSlots,busy.workshops.video.freeSlots,busy.activeJobs.length],[0,0,1]);
    const denied=await run(['submit',...image,'--prompt','重复任务'],undefined,4);
    assert.equal(denied.error.code,'CONCURRENCY_LIMIT');
    assert.equal((await run(['jobs','list',...image])).total,1);
    assert.equal((await run(['jobs','list'])).total,1);
    const result=await run(['jobs','result',img.id,'--directory',folder,'--preview','--timeout','32']);
    const j=result.jobs[0],out=j.outputs[0];
    assert.equal(j.kind,'image');
    assert.equal(j.historyId,h.activeId);
    assert.equal(j.groupSeq,1);
    assert.equal(j.params.duration,undefined);
    assert.ok(out.verified);
    assert.equal(out.width,variant==='slow'?2352:variant?1536:640);
    assert.equal(out.height,variant==='slow'?1008:variant?1536:260);
    if(variant==='slow'){
      const saved=JSON.parse(fs.readFileSync(path.join(dir,'jobs.json'))).jobs.find(j=>j.id===img.id);
      const thumb=fs.readFileSync(path.join(dir,'generations',img.id,'preview.png'));
      assert.deepEqual([thumb.readUInt32BE(16),thumb.readUInt32BE(20)],[498,213]);
      assert.equal(saved.imagePreview.sha256,require('node:crypto').createHash('sha256').update(thumb).digest('hex'));
      assert.equal(saved.outputs.length,1);
      console.log('PASS cached preview 498x213 + 5.4s fixed overlay → only 2352x1008 counts as output');
    }
    else if(variant)console.log('PASS image',variant,'498x498 → 1536x1536; unrelated 2048x2048 ignored');
    assert.equal(out.resultPath,out.previewPath);
    assert.ok(fs.existsSync(out.resultPath));
    assert.equal((await run(['library','save',img.id])).asset.type,'image');
    const v=(await run(['jobs','result',video.id,'--timeout','30'])).jobs[0];
    assert.equal(v.groupSeq,1);
    assert.notEqual(v.accountId,j.accountId);
    assert.ok(v.outputs[0].verified);
    assert.equal(received.length,2);
    await run(['jobs','play',img.id]);
    await delay(200);
    assert.equal(await view("document.getElementById('imageResult').naturalWidth"),out.width);
    const sizes=await view(`(()=>{
      const img=document.getElementById('imageResult'),stage=img.parentElement;
      const sample=()=>[stage.clientHeight,img.offsetWidth,img.offsetHeight];
      const rows=[sample()],rect=stage.getBoundingClientRect();
      for(let i=0;i<4;i++){
        stage.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2,bubbles:true,cancelable:true}));
        rows.push(sample());
      }
      const badge=stage.querySelector('.wm-zoom');
      if(badge.textContent!=='223%')throw Error('zoom percent: '+badge.textContent);
      badge.click();
      rows.push(sample());
      return rows;
    })()`);
    assert.deepEqual(sizes[0],sizes.at(-1));
    for(let i=1;i<=4;i++){
      assert.ok(sizes[i][0]===sizes[0][0] && sizes[i][1]>sizes[i-1][1] && sizes[i][2]>sizes[i-1][2],JSON.stringify(sizes));
    }
    console.log('PASS image 100→122→149→182→223→100% [stage height, image width, image height]',JSON.stringify(sizes));
    await view("document.getElementById('videoModalClose').click()");
    await run(['open','studio']);
    assert.equal(await byId('workshopTitle'),'创作工坊');
    assert.equal(await view("document.querySelector('#promptEditor').textContent"),'原有视频');
    assert.equal((await run(['draft','get',...image])).prompt,'原有图片');
    console.log('PASS independent simultaneous workers, matching late image, preview, verified export and library save',checks,'CLI calls');
    return;
  }
  if(process.env.MUSE_TEST_SWITCH==='1') {
    await view(`(()=>{
      const list=document.getElementById('accountList');
      const nodes=Array.from(list.children);
      const normal=()=>Array.from(list.children).every((card,i)=>card===nodes[i]&&card.dataset.priority==='0');
      if (!normal() || nodes.length!==2) throw Error('initial order');
      window.changes=[];
      new MutationObserver(records=>{
        if(!normal() || records.some(r=>r.type==='childList' && r.target===list))
          window.changes.push([...list.children].map(el=>el.dataset.id+':'+el.dataset.priority));
      }).observe(list,{childList:true,subtree:true,attributes:true,attributeFilter:['data-priority']});
    })()`);
    // A signed-out fixture first, then two signed-in renders. No real browser data.
    let signedIn=false;
    const {ipcMain}=require('electron');
    ipcMain.removeHandler('session:has');
    ipcMain.handle('session:has',(_event,id)=>id==='fixture0'&&signedIn);
    for(let i=0;i<3;i++){
      signedIn=i>0;
      const expected=signedIn?'已登录':'待登录';
      const loading=await view(`(()=>{
        document.querySelector('#accountList .account-card[data-id=fixture0]').click();
        return [...document.querySelectorAll('.account-card')].map(c=>[c.dataset.id,c.dataset.priority,c.querySelector('.acc-status').textContent]);
      })()`);
      assert.deepEqual(loading.map(r=>r.slice(0,2)),[['fixture0','0'],['fixture1','0']]);
      assert.equal(loading[0][2],'加载中');
      for(let t=0;t<90;t++){
        if(await view("document.querySelector('.acc-status').textContent")===expected)break;
        await delay(80);
      }
      assert.equal(await view("document.querySelector('.acc-status').textContent"),expected);
      await view("document.querySelector('#viewTabs [data-view=studio]').click()");
      await delay(100);
    }
    assert.deepEqual(await view("window.changes"),[]);
    assert.equal(received.length,0);
    console.log('PASS studio <-> account, 3 complete page loads, no transient reorders and no replaced rows');
    return;
  }
  if(process.env.MUSE_TEST_MIXED==='1') {
    // Simulate long generation, not a stalled download during the CLI probes.
    let release,showCards;
    showFixtureCard=new Promise(r=>{showCards=r;});
    releaseFixtureMedia=new Promise(r=>{release=r;});
    const until=async (f,reason)=>{
      for(let i=0;i<300;i++){if(await f())return;await delay(75);}
      throw Error(reason+' / '+await view('JSON.stringify(window.testStages)'));
    };
    const win=BrowserWindow.getAllWindows()[0];
    const ui=await view(`(()=>{
      const $=id=>document.getElementById(id);
      const input=$('concurrencyInput'), duration=$('durationSelect'), editor=$('promptEditor');
      window.testRows=[...document.querySelectorAll('.account-card')];
      window.testStages=[];
      new MutationObserver(()=>{
        const ranks=[...document.querySelectorAll('.account-card')].map(c=>c.dataset.priority).join(',');
        if (window.testStages.at(-1)!==ranks) window.testStages.push(ranks);
      }).observe($('accountList'),{childList:true,attributes:true,subtree:true,attributeFilter:['data-priority']});
      input.value='1';input.dispatchEvent(new Event('change'));
      duration.value='4';duration.dispatchEvent(new Event('change'));
      editor.focus();editor.textContent='工坊测试文本';
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      const height=editor.clientHeight;
      getSelection().setBaseAndExtent(editor.firstChild,2,editor.firstChild,4);
      $('expandPrompt').click();
      const dlg=$('promptDialog'),r=dlg.getBoundingClientRect();
      return [dlg.open,dlg.contains(editor),editor.clientHeight>height,
        Math.abs(r.x+r.width/2-innerWidth/2)<2,Math.abs(r.y+r.height/2-innerHeight/2)<2,getSelection().toString()];
    })()`);
    assert.deepEqual(ui,[true,true,true,true,true,'测试']);
    if(process.env.MUSE_UI_EVIDENCE){
      await win.webContents.capturePage();
      await delay(450);
      const img=await win.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.MUSE_UI_EVIDENCE,'expanded.jpg'),img.resize({width:1080}).toJPEG(78));
    }
    assert.equal((await run(['settings','get'])).concurrency,1);
    const editor=await view(`(()=>{
      const $=id=>document.getElementById(id),ed=$('promptEditor'),dlg=$('promptDialog');
      document.execCommand('insertText',false,'独立');
      dlg.dispatchEvent(new Event('cancel',{cancelable:true}));
      const closed=!dlg.open && $('promptDock').contains(ed);
      $('expandPrompt').click();$('promptDone').click();
      const value=ed.textContent;
      const longText='长提示词滚动测试。'.repeat(1000);
      ed.textContent=longText;
      ed.dispatchEvent(new Event('input',{bubbles:true}));
      $('expandPrompt').click();
      if(ed.scrollHeight<=ed.clientHeight || $('promptLength').classList.contains('over'))throw Error('long prompt');
      $('promptDone').click();
      if(ed.textContent!==longText)throw Error('truncated after close');
      ed.textContent=value;ed.dispatchEvent(new Event('input',{bubbles:true}));
      $('submitVideoBtn').click();
      return [closed,value,ed===$('promptEditor'),!dlg.open];
    })()`);
    assert.deepEqual(editor,[true,'工坊独立文本',true,true]);
    await until(()=>received.length===1,'UI submission missing');
    const args=['submit','--prompt','CLI 队列测试','--duration','4'];
    const preview=await run([...args,'--dry-run','--count','2']);
    assert.deepEqual([preview.concurrency,preview.durationConcurrency,preview.freeSlots],[1,1,0]);
    assert.deepEqual([preview.canQueue,preview.reasonCode],[false,'CONCURRENCY_LIMIT']);
    const expectLimit=(r,limit,active,requested)=>{
      assert.equal(r.error.code,'CONCURRENCY_LIMIT');
      assert.deepEqual([r.data.concurrency,r.data.activeCount,r.data.requested,r.data.freeSlots],
        [limit,active,requested,Math.max(0,limit-active)]);
      assert.match(r.error.message,/并发上限.*运行中.*剩余.*本次需要.*未排队/);
      console.log('rejected:',r.error.message);
    };
    const setUI=async value=>{
      await view(`(()=>{const f=document.getElementById('concurrencyInput');
        f.value=String(${value});f.dispatchEvent(new Event('change'));})()`);
      assert.equal((await run(['settings','get'])).configuredConcurrency,value);
    };
    const first=[...args,'--request-id','mixed-1'];
    expectLimit(await run(first,undefined,4),1,1,1);
    const denied=await run(['settings','set','--concurrency','2'],undefined,2);
    assert.equal(denied.error.code,'READ_ONLY_SETTING');
    const snapshot=await run(['status']);
    assert.deepEqual([snapshot.concurrency,snapshot.configuredConcurrency,snapshot.freeSlots,snapshot.activeJobs,snapshot.queue.queued||0],[1,1,0,['j0001'],0]);
    assert.equal(received.length,1);
    await setUI(2);
    // An oversized group must not even materialize attachments on a failed preflight.
    const probe=path.join(folder,'blocked.mp4');
    fs.copyFileSync(path.join(__dirname,'second.mp4'),probe);
    const beforeFiles=(await run(['assets','list'])).total;
    expectLimit(await run(['run','--stdin'],{command:'submit',prompt:'两条',asset:[probe],count:2,'request-id':'over-two'},4),2,1,2);
    assert.equal((await run(['assets','list'])).total,beforeFiles);
    assert.equal((await run(['jobs','list'])).total,1);
    // Two agents compete for the sole remaining slot. The loser gets a typed error, not a job.
    const attempts=await Promise.all([first,[...args,'--request-id','mixed-2']].map(a=>run(a,undefined,[0,4])));
    const granted=attempts.findIndex(r=>r.ids);
    assert.ok(granted>=0);
    assert.deepEqual(attempts[granted].ids,['j0002']);
    expectLimit(attempts[1-granted],2,2,1);
    const replay=await run(granted===0?first:[...args,'--request-id','mixed-2']);
    assert.ok(replay.reused);assert.deepEqual(replay.ids,['j0002']);
    assert.equal((await run(['jobs','list'])).total,2);
    await until(()=>received.length===2,'CLI submission missing');
    await setUI(1);
    const current=await run(['status']);
    assert.deepEqual([current.freeSlots,current.activeJobs.length],[0,2]);
    expectLimit(await run([...args,'--request-id','mixed-3'],undefined,4),1,2,1);
    await setUI(2);
    showCards();
    await until(()=>view("window.testStages.includes('2,2')"),'missing retrieval priority');
    release();
    const done=await Promise.all(['j0001','j0002'].map(id=>run(['wait',id,'--timeout','30'])));
    assert.ok(done.every(d=>d.jobs[0].status==='succeeded'));
    assert.equal(new Set(received.map(r=>r.id)).size,2);
    assert.equal(received.length,2);
    assert.ok(received[0].prompt.includes('工坊独立文本')&&received[1].prompt.includes('CLI 队列测试'));
    const before=await view("document.querySelector('.account-card').dataset.id");
    await run(['accounts','mark-quota',before,'--yes']);
    const order=await view(`(()=>{
      const cards=[...document.querySelectorAll('.account-card')];
      return [cards.map(c=>c.dataset.priority),cards.every(c=>window.testRows.includes(c)),window.testStages];
    })()`);
    console.log('priority changes',JSON.stringify(order));
    assert.deepEqual(order[0],['0','8']);assert.equal(order[1],true);assert.ok(order[2].includes('0,1'));
    const limit=await run(['settings','get']);
    assert.deepEqual([limit.configuredConcurrency,limit.concurrency],[2,1]);
    await run(['accounts','clear-quota',before,'--yes']);
    const restored=await run(['status']);
    assert.deepEqual([restored.concurrency,restored.freeSlots,restored.activeJobs],[2,2,[]]);
    console.log('PASS expanded editor, priority transitions, mixed studio+CLI queue, cap 1 -> 2 -> 1, quota and recovery');
    return;
  }
  if(process.env.MUSE_TEST_COMPOSER==='1') {
    const filename='本地参考.mp4';
    fs.writeFileSync(path.join(folder,filename),fs.readFileSync(path.join(__dirname,'second.mp4')));
    const data=await run(['submit','--asset',filename,'--prompt','@视频1 第一行\r\n第二行','--duration','4','--request-id','fixture-remount']);
    assert.equal(data.ids.length,1);
    const finished=await run(['wait',data.id,'--timeout','30']);
    assert.equal(finished.jobs[0].status,'succeeded');
    assert.equal(received.length,1);
    assert.ok(received[0].prompt.includes('@视频1 第一行\n第二行'));
    assert.ok(received[0].prompt.includes('本地参考.mp4'));
    console.log('PASS CLI attachment, CRLF prompt, remounted composer, exactly one send and saved result');
    return;
  }
  if(process.env.MUSE_TEST_QUOTA==='1') {
    const id='fixture1';
    const marked=await run(['accounts','mark-quota',id,'--yes']);
    assert.equal(marked.manualQuotaBlocked,true);
    const q=(await run(['accounts'])).accounts.find(a=>a.id===id);
    assert.equal(q.eligible,false);assert.equal(q.quotaBlocked,true);
    assert.equal((await run(['status'])).available,1);
    const cleared=await run(['accounts','clear-quota',id,'--yes']);
    assert.equal(cleared.manualQuotaBlocked,false);
    assert.equal((await run(['status'])).available,2);
    assert.equal(received.length,0);
    console.log('PASS CLI account manual flag, exclusion and restoration');
    return;
  }
  if(references) {
    const task=await run(['jobs','show','j0003']);
    assert.deepEqual(task.assets.map(a=>a.ref),['@图片1','@视频1','@音频1','@图片2','@图片3']);
    const layout=await view(`(async()=>{
      const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
      const list=$('#jobList');
      const measure=(width)=>{
        list.style.width=width+'px';
        return all('.batch-prompt-row').map(row=>{
          const first=row.firstElementChild.getBoundingClientRect(),last=row.lastElementChild.getBoundingClientRect();
          return first.right<=last.left && Math.min(first.bottom,last.bottom)>Math.max(first.top,last.top)
            && last.right<=row.getBoundingClientRect().right+1 && last.height<=30 && row.scrollWidth<=row.clientWidth+1;
        });
      };
      const results=[all('.job-batch').length,all('.job-card').length,all('.batch-refs').length,
        all('.batch-refs .ref-thumb').length,$('.ref-more').textContent,$('.ref-empty').textContent,
        measure(910),measure(420),getComputedStyle(document.body).fontWeight,getComputedStyle($('.job-prompt')).fontFamily];
      list.style.width='';
      return results;
    })()`);
    assert.deepEqual(layout.slice(0,-1),[3,4,2,4,'+2','纯文本',[true,true,true],[true,true,true],'415']);
    assert.match(layout.at(-1),/Muse Soft Han/);
    const fonts=await view(`Promise.all([400,500].map(async w=>{
      const rows=await document.fonts.load(w+' 14px "Muse Soft Han"','资产库使用素材');
      return rows[0]?.status;
    }))`);
    assert.deepEqual(fonts,['loaded','loaded']);
    console.log('PASS offline Chinese fonts loaded: regular + medium');
    console.log('ok - mixed, single and text groups; 420/910 compact geometry; type weights');
    const gallery=await view(`(async()=>{
      const $=s=>document.querySelector(s);
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      async function ready(fn){for(let i=0;i<50&&!fn();i++)await wait(40);return !!fn();}
      const dialog=$('#referenceDialog');
      $('.ref-more').click();
      const result=[dialog.open,$('#referencePosition').textContent,$('#referenceNumber').textContent,
        $('#referenceName').textContent,await ready(()=>$('#referenceViewer img')?.naturalWidth>0)];
      const cp=$('#copyReference').getBoundingClientRect(), x=dialog.querySelector('.agent-close').getBoundingClientRect();
      if(Math.abs(cp.top-x.top)>1 || x.left-cp.right>10 || x.left-cp.right<4) throw Error('copy button misaligned');
      $('#copyReference').click();
      result.push(await ready(()=>$('#referenceFeedback').textContent==='已复制'));
      $('#referenceNext').click();
      result.push(await ready(()=>$('.ref-unavailable')));
      dialog.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
      result.push($('#referenceNumber').textContent);
      $('#referenceNext').click();
      result.push(await ready(()=>$('#referenceViewer video')?.readyState>=1));
      const video=$('#referenceViewer video');
      $('#referenceNext').click();
      result.push(!video.hasAttribute('src'),await ready(()=>$('#referenceViewer audio')?.readyState>=1));
      dialog.requestClose();
      result.push(await ready(()=>!dialog.open&&!$('#referenceViewer').children.length));
      document.querySelectorAll('.batch-refs')[1].firstElementChild.click();
      result.push($('#referenceNumber').textContent,$('#referenceName').textContent,$('#referenceStrip').hidden);
      dialog.close();
      return result;
    })()`);
    assert.deepEqual(gallery,[true,'4 / 5','@图片2','第2张图片.png',true,true,true,'@图片1',true,true,true,true,'@图片1','原始图片.png',true]);
    assert.deepEqual(copied,[[exe,path.join(dir,'assets','asset-3','source.png')]]);
    const lengths=await run(['library','list','--sort','duration','--order','desc']);
    assert.equal(lengths.items[0].type,'video');
    assert.equal(lengths.items[0].duration,4);
    assert.ok(lengths.items[1].duration>0);
    assert.equal(await view("document.getElementById('libraryDialog').open"),false);
    console.log('PASS CLI-only duration sort with unindexed video/audio');
    const state=await run(['library','files']);
    assert.equal(state.files[0].count,5);
    const created=await run(['library','create','--name','素材专用']);
    assert.equal(created.count,0);
    const libTest=await view(`(async()=>{
      const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
      const dialog=$('#libraryDialog'), sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      async function ready(fn){
        for(let i=0;i<150;i++){if(fn()&&!dialog.hasAttribute('aria-busy'))return;await sleep(25);}
        throw Error('library timeout '+fn+' '+$('#libMessage').textContent);
      }
      const box=el=>el.getBoundingClientRect();
      const add=box($('.asset-add')),browse=box($('.asset-browse'));
      $('.asset-browse').click();await ready(()=>all('.lib-file').length===2);
      const r=box(dialog),results=[[add.y,add.bottom,browse.top,browse.bottom],Math.abs(r.x*2+r.width-innerWidth)<3,
        Math.abs(r.y*2+r.height-innerHeight)<3,getComputedStyle(dialog,'::backdrop').backdropFilter.includes('blur')];
      $('.lib-file').click();await ready(()=>all('.lib-tile').length===5);
      results.push(all('.lib-tabs button').length,all('.lib-order button').length,
        box($('.lib-art')).width>95,box($('.lib-art')).width===box($('.lib-art')).height);
      await ready(()=>$('.lib-art.video img.video-cover')&&$('.lib-art.audio .lib-duration').textContent.includes(':'));
      $('.lib-order [data-sort=duration]').click();
      await ready(()=>$('.lib-order [data-sort=duration]').getAttribute('aria-pressed')==='true');
      results.push($('.lib-tile').dataset.id);
      $('.lib-order [data-sort=custom]').click();
      await ready(()=>$('.lib-order [data-sort=custom]').getAttribute('aria-pressed')==='true');
      $('.lib-tabs [data-kind=image]').click();results.push(all('.lib-tile').length);
      const transfer=new DataTransfer(), first=$('.lib-pick'),second=all('.lib-tile')[1],moved=second.dataset.id;
      let grip;
      transfer.setDragImage=(el,x,y)=>{grip=[el.naturalWidth,el.naturalHeight,x,y].join(',');};
      first.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer}));
      if(grip!=='34,26,17,13')throw Error('library drag image '+grip);
      second.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer,clientX:box(second).right-5}));
      await ready(()=>$('.lib-tile').dataset.id===moved);results.push(moved);
      $('.lib-pick').click();
      $('.lib-tabs [data-kind=audio]').click();$('.lib-pick').click();
      results.push($('#libUse').textContent);
      $('#libLink').click();await ready(()=>all('.lib-file').length===2);
      all('.lib-file')[1].click();$('#libUse').click();await ready(()=>$('#libMessage').textContent.includes('已链接'));
      $('#libBack').click();await ready(()=>all('.lib-file').length===2);
      all('.lib-file')[1].click();await ready(()=>all('.lib-tile').length===2);
      $('#libRename').click();$('#libName').value='场景素材';$('#libForm').requestSubmit();
      await ready(()=>$('#libraryTitle').textContent==='场景素材');
      all('.lib-pick').forEach(x=>x.click());$('#libUse').click();
      await ready(()=>!dialog.open&&all('#assetStrip .asset-card').length===2);
      return results;
    })()`);
    const [addY,addBottom,libTop,libBottom]=libTest.shift();
    console.log('entry bounds',addY,addBottom,libTop,libBottom);
    assert.ok(addY<libTop && addBottom<=libTop+0.5 && libBottom>addBottom);
    assert.deepEqual(libTest,[true,true,true,4,4,true,true,'asset-2',3,'asset-3','添加到工坊 (2)']);
    const index=await run(['library','files']);
    assert.equal(index.activeId,created.id);
    assert.equal(index.files[1].name,'场景素材');
    assert.equal((await run(['library','list','--collection',created.id])).total,2);
    fs.copyFileSync(path.join(__dirname,'../src/assets/icon-256.png'),path.join(folder,'new.png'));
    const upload=await run(['assets','add','--asset','new.png']);
    assert.equal((await run(['library','list'])).items[0].id,upload.assets[0].id);
    assert.equal((await run(['library','list','--collection','default'])).items[0].id,'asset-3');
    console.log('PASS centered picker, backdrop, preview file, duration, drag, link, rename, multiselect and auto-sync');
    // This isolated renderer has only local fixture files. Supply File objects
    // via a test-only input, without opening the system file picker.
    const injectFiles=async(selector,paths)=>{
      const driver=BrowserWindow.getAllWindows()[0].webContents.debugger;
      driver.attach();
      try {
        const {root}=await driver.sendCommand('DOM.getDocument');
        const {nodeId}=await driver.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector});
        assert.ok(nodeId);
        await driver.sendCommand('DOM.setFileInputFiles',{nodeId,files:paths});
      } finally {driver.detach();}
    };
    const ready=async expr=>{
      for(let i=0;i<100;i++){
        if(await view('Boolean('+expr+')'))return;
        await delay(55);
      }
      throw Error('fixture timeout: '+expr+'; '+await byId('libMessage'));
    };
    const choose=selector=>view("document.querySelector("+JSON.stringify(selector)+").click()");
    const samplePath=path.join(folder,'素材池测试.mp4');
    fs.writeFileSync(samplePath,sample);
    await choose('#libraryTab');
    await ready("document.querySelectorAll('#libraryView .lib-file').length===2");
    assert.ok(await view(`(()=>{const m=document.getElementById('libraryView'), t=document.getElementById('libraryTab');
      return !document.querySelector('dialog[open]') && t.getAttribute('aria-pressed')==='true' &&
        m.getBoundingClientRect().left>document.querySelector('.sidebar').getBoundingClientRect().right &&
        m.getBoundingClientRect().height>innerHeight*.7;})()`));
    await choose('#libraryView .lib-file');
    await ready("document.querySelector('#libraryView .lib-art.video .video-cover')?.naturalWidth");
    const original=await view("document.querySelector('.lib-art.video .video-cover').src");
    await view(`(()=>{const q=document.querySelector('#libSearch');q.value='镜头';q.dispatchEvent(new Event('input'));})()`);
    assert.equal(await view("document.querySelectorAll('.lib-tile').length"),1);
    await injectFiles('#libUploadInput',[samplePath]);
    await ready("document.querySelectorAll('.lib-tile').length===6 && document.querySelector('.lib-art.video .video-cover')?.naturalWidth");
    assert.equal(await view("document.querySelectorAll('#assetStrip .asset-card').length"),2);
    const newId=await view("document.querySelector('.lib-tile').dataset.id");
    const poster=await view("document.querySelector('.lib-art.video .video-cover').src");
    assert.ok(original===poster,'legacy hashless record and its identical upload share a poster');
    await choose('.lib-pick');await choose('#libUnlink');await choose('#unlinkDialog [value=no]');
    assert.equal(await view("document.querySelectorAll('.lib-tile').length"),6);
    await choose('#libUse');
    await ready("document.body.classList.contains('view-studio') && document.querySelector('.asset-card .video-cover')?.naturalWidth");
    assert.equal(await view("document.querySelector('.asset-card .video-cover').src=== "+JSON.stringify(poster)),true);
    await choose('.asset-card:has(.video-cover)');
    assert.ok(await view("document.getElementById('referenceDialog').open"));
    await ready("document.querySelector('#referenceViewer video')?.readyState>=1");
    assert.equal(await byId('referenceName'),'素材池测试.mp4');
    await choose('#referenceDialog .agent-close');
    await choose('#expandPrompt');
    const pool=await view(`(()=>{
      const $=id=>document.getElementById(id), dlg=$('promptDialog');
      const strip=$('assetStrip'), editor=$('promptEditor');
      const visible=strip.getBoundingClientRect().bottom<=editor.getBoundingClientRect().top && editor.clientHeight>180;
      $('assetTabs').querySelector('[data-type=video]').click();
      const filtered=strip.querySelectorAll('.asset-card').length;
      $('assetTabs').querySelector('[data-type=all]').click();
      $('clearAssetsBtn').click();
      const nested=$('clearAssetsModal').matches(':modal') && dlg.open;
      $('cancelClearAssetsBtn').click();
      return [visible,filtered,nested,dlg.contains($('assetFileInput')),dlg.contains(strip),strip.querySelectorAll('.asset-card').length];
    })()`);
    assert.deepEqual(pool,[true,1,true,true,true,3]);
    await choose('#promptDialog .asset-browse');
    await ready("document.querySelector('#libraryDialog[open] .lib-file')");
    await choose('#libraryDialog .agent-close');
    await choose('#promptDialog .asset-card');
    await ready("document.querySelector('#referenceDialog[open]')");
    await choose('#referenceDialog .agent-close');
    if (process.env.MUSE_UI_EVIDENCE){
      const wc=BrowserWindow.getAllWindows()[0].webContents;
      for (let pass=0;pass<3;pass++){await wc.capturePage();await delay(350);}
      const img=await wc.capturePage();
      fs.writeFileSync(path.join(process.env.MUSE_UI_EVIDENCE,'pool.jpg'),img.resize({width:1100}).toJPEG(78));
    }
    const sort=await view(`(()=>{
      const cards=()=>[...document.querySelectorAll('.asset-card')];
      const ids=()=>cards().map(c=>c.dataset.assetId);
      const move=(a,b,right)=>{
        const dataTransfer=new DataTransfer(), src=cards()[a], dest=cards()[b];
        const box=dest.getBoundingClientRect(),clientX=right?box.right-4:box.left+4;
        const fire=(el,name)=>el.dispatchEvent(new DragEvent(name,{dataTransfer,clientX,bubbles:true,cancelable:true}));
        let grip;
        dataTransfer.setDragImage=(el,x,y)=>{grip=[el.naturalWidth,el.naturalHeight,x,y].join(',');};
        fire(src,'dragstart');fire(dest,'dragover');
        if(grip!=='34,26,17,13')throw Error('pool drag image '+grip);
        const key=right?'right':'left',gradient=src.classList.contains('reorder-peer')&&
          parseFloat(src.style.getPropertyValue('--shift-x'))!==0&&ids()[a]===src.dataset.assetId;
        fire(dest,'drop');fire(src,'dragend');
        return [key,gradient,ids()];
      };
      return [ids(),move(2,0,false),move(0,2,true)];
    })()`);
    const [a,b,c]=sort[0];assert.equal(c,newId);
    assert.deepEqual(sort.slice(1),[['left',true,[c,a,b]],['right',true,[a,b,c]]]);
    await view(`(()=>{const input=document.createElement('input');input.id='test-local-file';input.type='file';input.hidden=true;
      document.body.append(input);document.querySelector('#promptEditor').focus();})()`);
    await choose('#promptMention');
    await ready("document.querySelector('.mention-item')");
    await choose('.mention-item');
    assert.deepEqual(await view(`(()=>{
      const $=id=>document.getElementById(id);
      const chip=$('promptEditor').querySelector('.ref-chip');
      const inside=$('promptDialog').contains(chip);
      $('promptMention').click();
      const hasRefs=!!$('promptDialog').querySelector('.mention-item');
      $('collapsePrompt').click();
      return [inside,hasRefs,$('promptDock').contains(chip)];
    })()`),[true,true,true]);
    const current=()=>view("document.querySelector('#promptEditor .ref-chip').dataset.assetId");
    assert.equal(await current(),a);
    const dropFile=async filename=>{
      await injectFiles('#test-local-file',[filename]);
      assert.ok(await view(`(()=>{
        const d=new DataTransfer(),card=document.querySelector('.asset-card');
        d.items.add(document.getElementById('test-local-file').files[0]);
        const fire=name=>card.dispatchEvent(new DragEvent(name,{dataTransfer:d,bubbles:true,cancelable:true}));
        fire('dragover');
        const highlighted=card.classList.contains('replace-target');
        fire('drop');return highlighted&&!card.classList.contains('replace-target');
      })()`));
    };
    await choose('#expandPrompt');
    await dropFile(samplePath);
    await ready("document.querySelector('.asset-card .video-cover') && document.querySelector('.asset-card').dataset.assetId!=="+JSON.stringify(a));
    await choose('#promptDone');
    assert.equal(await view("document.querySelectorAll('#composerPanel .asset-card').length"),3);
    console.log('PASS expanded asset pool: tabs, picker, preview, cancel clear, reorder, @ reference and file replacement');
    const replaced=await current();
    assert.notEqual(replaced,a);
    assert.deepEqual(await view("[...document.querySelectorAll('.asset-card')].map(t=>t.dataset.assetId)"),[replaced,b,c]);
    assert.equal(await view("document.querySelector('#promptEditor .ref-label').textContent"),'@视频1');
    assert.equal(await view("document.querySelector('.asset-card .video-cover').src==="+JSON.stringify(poster)),true);
    const bad=path.join(folder,'invalid.txt');fs.writeFileSync(bad,'unsupported');
    await dropFile(bad);
    await ready("document.body.innerText.includes('不支持的文件格式')");
    assert.equal(await current(),replaced);
    assert.equal((await run(['open','library'])).view,'library');
    await ready("document.querySelector('#libraryView .lib-file')");
    await choose('.lib-file');
    await ready("document.querySelectorAll('.lib-tile').length===7");
    await choose('.lib-pick');await choose('#libUnlink');await choose('#unlinkDialog [value=yes]');
    await ready("document.querySelectorAll('.lib-tile').length===6");
    assert.ok(fs.existsSync(samplePath));
    await choose('[data-view=studio]');
    await ready("document.body.classList.contains('view-studio')");
    assert.equal(await current(),replaced);
    await choose('.asset-browse');
    await ready("document.querySelector('#libraryDialog[open] .lib-file')");
    await choose('.lib-file');
    await ready("document.querySelector('.lib-tile[data-id=asset-1] img')?.naturalWidth");
    assert.ok(await view("document.querySelector('.lib-tile[data-id=asset-1] img').src==="+JSON.stringify(original)));
    await choose('#libraryDialog .agent-close');
    assert.ok(await view(`(async()=>{
      const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('muse-video-covers',1);r.onsuccess=()=>resolve(r.result);r.onerror=reject;});
      const rows=await new Promise(resolve=>{const r=db.transaction('frames').objectStore('frames').getAll();r.onsuccess=()=>resolve(r.result);});
      db.close();
      return rows.some(row=>row.src===document.querySelector('.asset-card .video-cover').src&&row.seconds>0&&row.seconds<4);
    })()`));
    console.log('PASS sidebar / open library, search, import, picker reuse, unlink, draft preview, bidirectional insertion, external replacement, failed drop, reference rebinding and durable covers');

    assert.equal(received.length,0);
    console.log('PASS snapshot IDs, +N, gallery, images/video/audio, missing source, close and release');
    return;
  }
  if(process.env.MUSE_TEST_CONNECTIONS==='1'){
    const connect=(name,key)=>run(['agents','connect','--agent',name,'--agent-id',key,'--timeout','6']);
    const holds=Promise.all([connect('测试甲','aa'),connect('测试乙','bb'),connect('测试甲','aa')]);
    let clients;
    for(let i=0;i<15;i++){
      clients=await run(['agents','list']);
      if(clients.connections===3) break;
      await delay(80);
    }
    assert.equal(clients.active.length,2);
    assert.equal(clients.connections,3);
    assert.equal(clients.active.find(a=>a.name==='测试甲').requests.length,2);
    assert.equal(await byId('agentCount'),'2');
    await view("document.getElementById('agentToggle').click()");
    assert.match(await byId('agentActive'),/测试甲/);
    assert.match(await byId('agentActive'),/测试乙/);
    assert.equal(await view("document.querySelectorAll('#agentActive .agent-row').length"),2);
    // Stub clipboard and save dialog, never touch the system clipboard or real files.
    await view(`Object.defineProperty(navigator,'clipboard',{configurable:true,
      value:{writeText:async value=>{window.testCopy=value}}});
      document.getElementById('openCliPrompt').click()`);
    for(let i=0;i<30&&!await view("document.getElementById('cliPromptDialog').open");i++) await delay(60);
    assert.equal(await view("document.getElementById('cliPromptDialog').open"),true,await byId('agentSummary'));
    const text=await view("document.getElementById('cliPromptText').value");
    assert.ok(text.includes(exe));
    await view("document.getElementById('copyCliPrompt').click()");
    assert.equal(await view('window.testCopy'),text);
    const dialog=require('electron').dialog;
    dialog.showSaveDialog=async (_win,options)=>({filePath:path.join(folder,options.defaultPath)});
    const formats=await view("Array.from(document.querySelectorAll('.prompt-formats button'),b=>b.dataset.format)");
    assert.equal(formats.length,6);
    for(const ext of formats) {
      await view(`document.querySelector('[data-format="${ext}"]').click();document.getElementById('exportCliPrompt').click()`);
      for(let i=0;i<60&&await view("document.getElementById('exportCliPrompt').disabled");i++)await delay(20);
      const file=path.join(folder,'Muse-CLI-激活提示词.'+ext);
      assert.ok(fs.existsSync(file),await byId('promptFeedback'));
      const saved=fs.readFileSync(file,'utf8');
      if(ext==='json')assert.equal(JSON.parse(saved).prompt,text);
      if(ext==='txt')assert.equal(saved,text);
      assert.ok(saved.includes('muse.exe'));
    }
    dialog.showSaveDialog=async()=>({canceled:true});
    assert.equal(await view("window.museApp.exportCliPrompt('txt').then(r=>r.canceled)"),true);
    await view("document.querySelector('#cliPromptDialog .agent-close').click()");
    assert.equal(await view("document.getElementById('agentDialog').open"),true);
    console.log('ok - prompt dialog, clipboard stub, six file exports and cancel');
    await holds;
    await delay(150);
    const ended=await run(['agents']);
    assert.equal(ended.connections,0);
    assert.equal(ended.active.length,0);
    assert.equal(ended.recent.filter(a=>a.name.startsWith('测试')).length,2);
    assert.match(await byId('agentRecent'),/测试甲/);
    assert.equal(await byId('agentCount'),'0');
    assert.equal(received.length,0);
    console.log('PASS two agents, three connections, live panel, disconnect and recent records');
    return;
  }
  if(localClip) {
    const observed=await view(`(async()=>{
      const v=document.getElementById('videoPlayer');
      document.querySelector('.job-output-play').click();
      async function ready(test){for(let i=0;i<150;++i){if(test())return;await new Promise(r=>setTimeout(r,40));}throw Error('seek timeout '+v.currentTime+' '+v.error?.message);}
      await ready(()=>v.readyState>=2&&v.seekable.length);
      v.pause();
      const target=v.duration*0.85;
      v.currentTime=target;
      await ready(()=>!v.seeking&&Math.abs(v.currentTime-target)<0.15&&v.readyState>=2);
      const first=v.currentTime;
      v.currentTime=1.5;
      await ready(()=>!v.seeking&&v.readyState>=2);
      const second=v.currentTime;
      let resets=0;v.addEventListener('loadstart',()=>resets++);
      await v.play();
      for(let i=0;i<5;i++) document.getElementById('selectAllJobs').click();
      await new Promise(r=>setTimeout(r,1200));v.pause();
      const result=[v.duration,v.seekable.end(0),first,second,v.currentTime,resets];
      document.getElementById('videoModalClose').click();
      return result;
    })()`);
    console.log('local seek, backward, playing through list updates:',observed);
    assert.ok(Math.abs(observed[0]-localDuration)<0.2 && observed[1]>localDuration-0.2);
    assert.ok(observed[4]>2 && observed[5]===0);
    console.log('protocol read',await view(`(async()=>{
      const info=[];
      let count=0;
      try {
        const r=await fetch('muse-media://output/j0032/video-1.mp4');
        info.push(r.status,r.headers.get('content-length'));
        const reader=r.body.getReader();
        while(true){const {value,done}=await reader.read();if(done)break;count+=value.length;}
      }catch(e){info.push(e.message);}
      return [...info,count];
    })()`));
    const data=await run(['result','32','--directory',folder,'--preview','--timeout','15']);
    const out=data.jobs[0].outputs[0];
    assert.equal(out.verified,true);
    assert.equal(out.previewSeconds,localDuration/2);
    assert.equal(received.length,0);
    assert.equal(data.warnings[0].code,'DURATION_MISMATCH');
    console.log('PASS existing '+localDuration+' s MP4, seek: '+out.previewSeconds+' s, no send; '+out.previewPath);
    return;
  }
  if(recover) {
    const first=await run(['jobs','result','32','--timeout','36','--directory',folder,'--preview']);
    const j=first.jobs[0],file=j.outputs[0];
    assert.equal(j.id,'j0032');
    assert.equal(j.groupSeq,1);
    const cover=await view(`(async()=>{
      for(let i=0;i<100;i++){
        const btn=document.querySelector('.job-output-play');btn?.scrollIntoView();
        const img=btn?.querySelector('img.video-cover');
        if(img?.naturalWidth>0)return [img.naturalWidth,Number(img.dataset.seconds)];
        await new Promise(done=>setTimeout(done,50));
      }
      return [];
    })()`);
    assert.ok(cover[0]>0 && cover[1]>=0.48 && cover[1]<=3.52,'random poster from actual video duration: '+cover);
    console.log('PASS output thumbnail, independent group serial',cover);
    assert.equal(j.stage,'duration_mismatch');
    assert.equal(j.warnings[0].code,'DURATION_MISMATCH');
    assert.equal(file.verified,true);
    assert.ok(fs.readFileSync(file.resultPath).equals(sample));
    assert.ok(fs.statSync(file.previewPath).size>0);
    assert.equal((await run(['result','32'])).jobs[0].attempts,1);
    assert.equal(received.length,0);
    assert.deepEqual(pages,['/good.mp4']);
    assert.equal(await view("document.querySelectorAll('.job-batch .job-card').length"),1);
    assert.equal(await view("document.querySelector('.batch-heading strong').textContent"),'任务组 0001');
    assert.equal(await view("document.querySelector('.job-video-label').textContent"),'视频 1');
    assert.equal(await view("document.querySelectorAll('.job-batch .job-prompt').length"),1);
    const current=(await run(['accounts'])).accounts.find(a=>a.id==='fixture0');
    assert.ok(current.lowPriority);
    assert.equal(current.durationWarning.jobId,'j0032');
    assert.equal(await view("document.querySelectorAll('.account-duration-flag').length"),1);
    assert.equal(await view("document.querySelectorAll('#jobsSummary .job-stat').length"),2);
    assert.equal(await view("document.querySelector('#jobsSummary .stat-warning strong').textContent"),'1');
    console.log('ok - account warning and separate completion/exception chips');
    console.log('PASS pending_download -> duration_mismatch, correct turn, no send, no avatar or adjacent result');
    const play = await view(`(async()=>{
      const $=id=>document.getElementById(id);
      const wait=async f=>{for(let i=0;i<140;i++){if(f())return;await new Promise(r=>setTimeout(r,40));}throw Error('playback wait: '+f+' '+v.readyState+' / '+v.error?.message);};
      const v=$('videoPlayer');
      document.querySelector('.job-output-play').click();
      await wait(()=>v.readyState>=2 && v.seekable.length);
      v.pause();
      let starts=0;
      v.addEventListener('loadstart',()=>starts++);
      const seekable=v.seekable.end(0);
      const partial=await fetch(v.src,{headers:{Range:'bytes=6-21'}});
      const size=(await partial.arrayBuffer()).byteLength;
      const times=[];
      for(const n of [2.9,0.6,3.1]){
        v.currentTime=n;
        await wait(()=>!v.seeking && Math.abs(v.currentTime-n)<0.15 && v.readyState>=2);
        times.push(v.currentTime);
      }
      $('selectAllJobs').click();
      document.querySelector('.job-output-play').click();
      await new Promise(r=>setTimeout(r,650));
      const result=[partial.status,size,seekable,times,starts,v.paused,v.currentTime,
        document.querySelectorAll('.job-card .output-chip').length,
        document.querySelectorAll('.job-card .job-id').length];
      $('videoModalClose').click();
      return result;
    })()`);
    console.log('playback',JSON.stringify(play));
    assert.deepEqual(play.slice(0,2),[206,16]);
    assert.ok(play[2]>3.8);
    assert.deepEqual(play.slice(4),[0,true,3.1,3,0]);
    assert.equal((await run(['history','files'])).files[0].groups,1);
    const next=(await run(['history','create','--name','第二场'])).activeId;
    assert.equal(await view("document.querySelectorAll('.job-card').length"),0);
    assert.equal(await view("document.querySelector('#selectAllJobs').disabled"),true);
    assert.equal((await run(['jobs','list','--collection',next])).total,0);
    await run(['history','move','32','--collection',next]);
    assert.equal((await run(['jobs','show','32'])).historyId,next);
    assert.equal(await view("document.querySelectorAll('.job-card').length"),1);
    await run(['history','rename','--collection',next,'--name','第三场']);
    assert.equal(await view("document.querySelector('.history-tab[aria-pressed=true] .history-label').textContent"),'第三场');
    await run(['history','select','--collection','default']);
    assert.equal((await run(['list','--collection','default'])).total,0);
    assert.equal((await run(['list'])).total,1);
    await run(['history','remove','--collection','default','--yes']);
    assert.equal(await view("document.querySelectorAll('.job-card').length"),1);
    assert.equal(received.length,0);
    console.log('PASS seek both directions, stable redraw, history IPC, rename, selection and scoped cleanup');
    return;
  }
  assert.equal((await run(['jobs'])).total,0);
  assert.equal((await run(['settings','set','--concurrency','1'],undefined,2)).error.code,'READ_ONLY_SETTING');
  assert.equal((await run(['run','--stdin'],{command:'settings set',concurrency:1},2)).error.code,'READ_ONLY_SETTING');
  assert.equal((await run(['settings','get'])).concurrency,2);
  console.log('ok - console, pipe, desktop status and account projections');
  const original=' 雪国清晨，镜头固定。\n他说：“感谢大家光临。”  ';
  const request={agent:'编排助手','agent-id':'story-main',prompt:original,ratio:'16:9',duration:4,count:2,language:'日语','request-id':'test-001'};
  const json=req=>run(['run','--stdin'],req);
  const dry=await json({command:'submit',...request,'dry-run':true});
  assert.ok(dry.instruction.includes(original)); assert.equal(dry.canQueue,true);
  assert.equal((await run(['jobs','list'])).total,0);
  await run(['submit','--duration','31','--prompt','abc'],undefined,2);
  await run(['run','--stdin'],'{',2);
  await run(['submit','--prompt','@图片1 无效','--dry-run'],undefined,2);
  fs.writeFileSync(path.join(folder,'测试 素材.mp4'),sample);
  const ref=await run(['submit','--prompt','以@视频1开始','--asset','测试 素材.mp4','--dry-run']);
  assert.equal(ref.assets[0].ref,'@视频1');
  assert.equal((await run(['assets'])).total,0);
  const upload=await run(['assets','add','--asset','测试 素材.mp4']);
  const asset=upload.assets[0];
  assert.equal((await run(['assets','list','--type','video'])).total,1);
  fs.writeFileSync(path.join(folder,'参数.json'),'\uFEFF'+JSON.stringify({prompt:'海面 @视频1',duration:6,'asset-id':[asset.id],yes:true}));
  await run(['draft','set','--input','参数.json']);
  const draft=await run(['draft','get']);
  assert.equal(draft.prompt,'海面 @视频1');
  assert.equal((await run(['submit','--draft','--dry-run'])).params.duration,6);
  console.log('ok - UTF-8 JSON, multi-line text, assets, draft, validation and no writes on preview');
  await run(['save','set','--directory',folder,'--mode','group','--folder','雪国_{组号}','--name','镜头_{序号}']);
  assert.match((await run(['save','preview'])).preview,/雪国_0001/);
  // Keep both tasks active for the monitor assertions, even on a slow CI runner.
  let finishMonitor;
  releaseFixtureMedia = new Promise(resolve=>{finishMonitor=resolve;});
  const responses=await Promise.all([json({command:'submit',...request}),json({command:'submit',...request})]);
  assert.deepEqual(responses[0].ids,['j0001','j0002']);
  assert.deepEqual(responses[0].ids,responses[1].ids);
  assert.equal(responses.filter(r=>r.reused).length,1);
  const conflict=await run(['submit','--stdin'],{...request,prompt:'different'},4);
  assert.equal(conflict.error.code,'REQUEST_CONFLICT');
  const wait=run(['wait','1','--group','--timeout','28']);
  const timeout=await run(['jobs','wait','j0001','--timeout','1'],undefined,5);
  assert.equal(timeout.data.jobs[0].status,'running');
  // Only the isolated renderer fixture is exercised. The guest is an offline fake.
  await run(['open','monitor']);
  const checkMonitor=await view(`(()=>{
    const $=id=>document.getElementById(id),grid=$('workerGrid');
    const picks=grid.querySelectorAll('.worker-pick');
    const click=(el,type)=>el.dispatchEvent(new MouseEvent(type,{bubbles:true}));
    const top=el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el};
    const result=[picks.length,top(picks[0])];
    picks[0].click();picks[1].click();
    result.push(grid.querySelectorAll('.selected').length,picks[1].getAttribute('aria-pressed'),grid.classList.contains('focus'));
    click(picks[1],'dblclick');
    result.push(grid.classList.contains('focus'),getComputedStyle(picks[1]).display);
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    result.push(!grid.classList.contains('focus'),$('workerStage').classList.contains('open'),picks[1].getAttribute('aria-pressed'));
    click(picks[1],'dblclick');
    const wv=grid.querySelector('.focused webview');
    wv.dispatchEvent(Object.assign(new Event('ipc-message'),{channel:'worker:escape'}));
    result.push(!grid.classList.contains('focus'));
    $('closeMonitorBtn').click();
    return result;
  })()`);
  assert.deepEqual(checkMonitor,[2,true,1,'true',false,true,'none',true,true,'true',true]);
  console.log('ok - overview hit testing, select, double click, host and guest Esc');
  finishMonitor();
  const finished=await wait;
  assert.equal(finished.jobs.length,2);
  assert.equal(await view("document.querySelectorAll('.job-batch').length"),1);
  assert.equal(await view("document.querySelectorAll('.job-batch .job-prompt').length"),1);
  assert.equal(await view("document.querySelectorAll('.job-batch .compact-output').length"),2);
  assert.equal(await view("document.querySelector('.batch-heading .source-chip').textContent"),'编排助手');
  const traceCheck=await view(`(async()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.testCopy=value}}});
    document.querySelector('.job-card [data-action=trace]').click();
    const all=s=>Array.from(document.querySelectorAll(s));
    const copied=[];
    for(const btn of all('#traceContent .trace-copy')) { btn.click();await Promise.resolve();copied.push(window.testCopy); }
    const timeline=all('#traceContent .trace-event').map(row=>row.querySelector('.time').textContent+'  '+row.querySelector('.txt').textContent).join('\\n');
    const final=all('#traceContent .trace-prompt')[1].textContent;
    document.getElementById('traceCloseBtn').click();
    const colors=s=>new Set(all(s).map(e=>getComputedStyle(e).backgroundColor)).size;
    return [copied.length,copied[0],copied[1]===final,!!timeline && copied[2]===timeline,
      colors('.job-card .mini-btn'),colors('.batch-heading .job-chip')];
  })()`);
  assert.deepEqual(traceCheck,[3,original,true,true,4,4]);
  assert.equal(await view("document.querySelectorAll('.job-card [data-action=recall]').length"),0);
  assert.equal(await view("document.querySelectorAll('.batch-heading .batch-recall').length"),1);
  console.log('ok - copy original, final and timeline, four row actions, group recall and four parameter colors');
  assert.equal(new Set(received.map(r=>r.id)).size,2);
  assert.equal(received.length,2);
  for(const r of received) assert.ok(r.prompt.includes(original));
  for(const job of finished.jobs){
    assert.equal(job.status,'succeeded');assert.equal(job.outputs.length,1);
    const item=job.outputs[0];
    assert.ok(fs.readFileSync(item.path).equals(sample));
    assert.ok(fs.readFileSync(item.exportPath).equals(sample));
  }
  assert.equal((await run(['list','--request-id','test-001'])).total,2);
  assert.equal((await run(['jobs','show','#0001'])).prompt,original);
  assert.equal((await run(['draft'])).prompt,draft.prompt);
  assert.ok((await run(['trace','j0002'])).events.length>0);
  console.log('ok - parallel idempotent submit, bounded wait, two isolated workers and saved videos');
  const saved=await run(['export','j0001','--directory',folder]);
  assert.ok(fs.readFileSync(saved.path).equals(sample));
  await run(['export','j0001','--directory',folder],undefined,4);
  await run(['jobs','delete','j0001'],undefined,2);
  await run(['jobs','recall','j0001','--yes']);
  await run(['draft','clear','--yes']);
  assert.equal((await run(['draft'])).prompt,'');
  await run(['jobs','delete','j0001','--yes']);
  assert.equal((await run(['jobs'])).total,1);
  assert.ok(fs.existsSync(saved.path));
  await run(['save','set','--reset']);
  const pending=await json({command:'submit',prompt:'cancel offline',duration:4});
  await run(['cancel',pending.id]);
  assert.equal((await run(['wait',pending.id],undefined,6)).data.jobs[0].status,'canceled');
  await run(['retry',pending.id],undefined,2);
  await run(['retry',pending.id,'--yes']);
  await run(['cancel',pending.id]);
  assert.equal(received.length,2);
  console.log('ok - export without overwrite, cleanup, cancel + retry, no extra submissions');
  const mismatch=await json({command:'submit',prompt:'offline length mismatch',duration:10,ratio:'16:9'});
  const collected=await run(['jobs','result',mismatch.id,'--directory',folder,'--preview','--timeout','30']);
  const j=collected.jobs[0],o=j.outputs[0];
  assert.equal(j.status,'succeeded');
  assert.equal(j.qualityStatus,'warning');
  assert.equal(j.stage,'duration_mismatch');
  assert.equal(j.groupSize,1);
  assert.equal(await view("document.querySelectorAll('.job-batch:first-child .compact-output').length"),1);
  assert.equal(await view("document.querySelector('.job-batch:first-child .job-video-label').textContent"),'视频 1');
  assert.equal(await view("document.querySelector('.job-batch:first-child .job-status').textContent"),'时长异常');
  assert.match(j.message,/要求 10 秒，实际 4 秒/);
  assert.equal(collected.warnings[0].code,'DURATION_MISMATCH');
  assert.equal(o.verified,true);
  assert.ok(fs.readFileSync(o.resultPath).equals(alternate));
  assert.equal(fs.readFileSync(o.previewPath).readUInt16BE(),0xffd8);
  assert.equal(o.previewSeconds,2);
  assert.equal((await run(['show',j.id])).warnings[0].actualDuration,4);
  assert.equal((await run(['jobs','result',j.id])).jobs[0].outputs[0].verified,true);
  assert.equal((await run(['jobs','list','--status','warning'])).total,1);
  assert.equal(received.length,3);
  console.log('ok - duration mismatch delivered, CLI-only export and middle frame; repeated read sent nothing');
  const savedLibrary=await run(['library','list']);
  assert.equal(savedLibrary.total,1,'generated videos are not automatically added');
  const display=await view(`(async()=>{
    const dialog=document.getElementById('libraryDialog');
    const wait=async test=>{for(let i=0;i<100;i++){if(test()&&!dialog.hasAttribute('aria-busy'))return;await new Promise(r=>setTimeout(r,40));}throw Error('save '+document.getElementById('libMessage').textContent)};
    const summary=[...document.querySelectorAll('#jobsSummary .job-stat')].map(a=>a.className);
    document.querySelector('.library-output').click();await wait(()=>dialog.open&&dialog.querySelector('.lib-file'));
    dialog.querySelector('.lib-file').click();document.getElementById('libUse').click();
    await wait(()=>!dialog.open);
    return summary.at(-1);
  })()`);
  assert.equal(display,'job-stat stat-warning');
  assert.equal((await run(['library','list'])).total,2);
  const manual=await run(['library','save',j.id]);
  assert.equal(manual.reused,true);
  console.log('PASS manual video opt-in, duplicate protection and stats order');
  console.log('PASS CLI',checks,'calls',path.basename(root));
}
require(path.join(root,'src/main.js'));
const watchdog=setTimeout(()=>{console.error('watchdog');app.exit(2);},105000);
app.whenReady().then(test).then(()=>{clearTimeout(watchdog);app.exit(0);},e=>{console.error(e.stack);app.exit(1);});

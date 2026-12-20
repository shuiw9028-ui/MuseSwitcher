'use strict';
// Offline Electron regression: real host, sandboxed webview, IPC & output files.
// All web requests are answered by the local fixture. Use a disposable profile.
const { app, BrowserWindow, session, ipcMain } = require('electron');
if(process.env.MUSE_CLI_DISABLED==='1')ipcMain.handle('agent:list',()=>({agents:[]}));
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const root = process.env.MUSE_TEST_ASAR || path.resolve(__dirname, '..');
const old = process.env.MUSE_TEST_OLD === '1';
const quick = process.env.MUSE_TEST_FAST === '1';
const delivery = process.env.MUSE_TEST_DELIVERY || '';
let reads = 0;
const autoCase = delivery.startsWith('auto-');
const withRecovery = (autoCase && !['auto-off','auto-switch','auto-resume-off','auto-file-off','auto-unknown-off'].includes(delivery)) ||
  ['failure-resume','first-use','tip-only','idlecard','retryfast','recheck','missing','avatar','migrate','old-avatar','check-retrieve'].includes(delivery);
const dir = fs.mkdtempSync(path.join(process.env.MUSE_TEST_DIR || os.tmpdir(), 'muse-retrieval-'));
process.env.MUSE_SWITCHER_DATA_DIR = dir;
process.env.MUSE_SWITCHER_SKIP_LOCK = '1';
process.env.MUSE_SWITCHER_DISABLE_GPU = '1';
BrowserWindow.prototype.show = function () {};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const file = (name) => path.join(dir, name);
const sample = fs.readFileSync(path.join(__dirname, 'fixture.mp4'));
const blue = sample;
const qualityCase=delivery==='quality'||delivery==='quality-swap';
const previewVideo=qualityCase?require('node:child_process').execFileSync(
  process.env.MUSE_FFMPEG||require(path.join(root,'src/lib/edit-media')).compiler(),
  ['-loglevel','error','-i',path.join(__dirname,'fixture.mp4'),'-vf','scale=320:180','-an','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
  {windowsHide:true}):null;
const green = fs.readFileSync(path.join(__dirname, 'second.mp4'));
const square = fs.readFileSync(path.join(__dirname, 'square.mp4'));
const loops = process.env.MUSE_TEST_LOOP_DIR
  ? [11,12].map(n=>fs.readFileSync(path.join(process.env.MUSE_TEST_LOOP_DIR,'j00'+n,'video-1.mp4')))
  : [square,square];
const legacy = '视频已生成，但没有找到预览窗口或视频地址';
function job(n, status = 'failed') {
  const marker = 'm-test' + n;
  return {
    id: 'j' + String(n).padStart(4, '0'), seq: n, marker, status, stage: status,
    createdAt: 1000, startedAt: 2000, finishedAt: 34000,
    promptOriginal: 'offline fixture', promptFinal: `【最高指令·${marker}】offline【最高指令结束·${marker}】`,
    message: legacy, error: legacy, accountId: 'fixture', accountEmail: 'fixture@example.invalid',
    attempts: 3, assets: [], outputs: [], trace: [{t: 34000, stage: 'failed', text: legacy}],
    params: {count: 1, ratio: '16:9', duration: 4},
  };
}
const jobs = [
  { ...job(19), attempts: 4, message: '', error: 'Muse 一直没有确认接收消息（消息一直显示“仍在发送中”，智能体空闲）。这通常是 Muse 会话或风控限制，或同一账号同时在别处使用；请稍后重试。' },
  job(10), job(11), job(12), job(13), job(14), job(15), job(16),
  { ...job(17), error: '智能体没有生成视频', message: '智能体没有生成视频' },
  { ...job(18, 'queued'), startedAt: 0, finishedAt: 0, attempts: 1, accountId: null, accountEmail: '', error: '', message: '', trace: [] },
];
const rejected = '生成失败｜无法生成此视频，可改做雪景空镜短片';
const failureCases = ['failure-bubble','failure-plain','failure-busy','failure-resume','failure-foreign','failure-corrected','failure-nested','failure-race'];
const sentPrompts = [];
const testAccess = ['picker','mismatch'].includes(delivery);
let quickCount=0, confirmed=0;
if (delivery==='file-import') {
  fs.writeFileSync(file('fixture.txt'),'fixture0@example.invalid----offline-dummy');
  require('electron').dialog.showOpenDialog=async()=>{
    quickCount++;
    return quickCount===1 ? {canceled:true} : {canceled:false,filePaths:[file('fixture.txt')]};
  };
  require('electron').dialog.showMessageBox=async(_win,opts)=>{
    assert.ok(opts.message.includes('1 条'));
    assert.ok(!opts.detail.includes('offline-dummy'));
    confirmed++;
    return {response:confirmed===1?1:0};
  };
}
function simulatedPage(route) {
  const ready = `<!doctype html><meta charset="utf-8">
    <div data-hatch-composer-chrome><textarea placeholder="消息"></textarea></div>
    <script>document.cookie="hatch_sess=fixture; path=/";</script>`;
  if (route==='/workspace') return ready+`
    <div role="dialog"><button aria-label="关闭" onclick="fetch('/wrong')">×</button>普通通知</div>
    <script>
      setTimeout(()=>{
        const dialog=document.createElement('div');
        dialog.setAttribute('role','dialog');
        dialog.innerHTML='<button aria-label="关闭">×</button><p>连接即可通过 Muse 更智能、更快速地购物</p><p>Walmart / Expedia / Shop Pay / Link by Stripe</p><button>连接</button><button>浏览全部</button>';
        document.body.append(dialog);
        dialog.firstChild.onclick=()=>{dialog.remove();fetch('/guide-closed')};
        dialog.querySelectorAll('button')[1].onclick=()=>fetch('/wrong');
      },850);
    </script>`;
  if (route==='/other') return `<!doctype html><meta charset="utf-8"><form>
    <input type="email" autocomplete="username"><button type="submit">继续</button></form>
    <script>document.querySelector('form').onsubmit=e=>{
      e.preventDefault();
      if(document.querySelector('input').value==='fixture0@example.invalid')location.href='/workspace';
      else fetch('/wrong');
    }</script>`;
  if (++reads===1) return ready;
  return `<!doctype html><meta charset="utf-8">
    <header>Meta<button onclick="fetch('/wrong')">登录</button></header>
    <main><h1>Muse，AI 助你办妥大小事务</h1><p>登录Muse</p>
      <input type="search" placeholder="搜索">
      <div><p>Muse</p><div>notfixture0@example.invalid</div><button onclick="fetch('/wrong')">登录</button></div>
      ${delivery==='picker' ? '<div><p>Muse</p><div>FIXTURE0@example.invalid</div><button id="right">登录</button></div>' : ''}
      <div role="button" onclick="location.href='/other'">使用其他账户</div>
    </main>
    <script>
      const card = document.getElementById('right');
      if(card) card.onclick=()=>{ location.href='/workspace'; };
    </script>`;
}
if (delivery==='save-failure') jobs.find(j=>j.seq===18).exportSettings={directory:dir+'-unavailable'};
if (testAccess || ['studio','independent','prompt','file-import'].includes(delivery)) jobs.splice(jobs.findIndex(j => j.seq === 18),1);
if (['mix-recover','mix-ambiguous','mix-hidden'].includes(delivery)){
  const j=jobs.find(j=>j.seq===18);
  Object.assign(j,{status:'pending_download',stage:'unconfirmed',accountId:'fixture',startedAt:2000,finishedAt:34000});
  if(delivery==='mix-hidden')j.trace.push({stage:'turn_guard',text:'后续对话'});
}
if (['quota-retrieve','check-retrieve'].includes(delivery)) {
  Object.assign(jobs.find(j=>j.seq===18),{status:'pending_download',stage:'unconfirmed',accountId:'fixture',startedAt:2000,finishedAt:34000});
}
if (autoCase) {
  const j = jobs.find(j=>j.seq===18);
  j.promptFinal='【最高指令·m-test18】\n【提交正文开始·m-test18】\nstore m-test18 verbatim\n【提交正文结束·m-test18】\n【最高指令结束·m-test18】';
}
if (delivery==='failure-resume' || delivery.startsWith('auto-resume')) {
  Object.assign(jobs.find(j=>j.seq===18),{status:'running',stage:'generating',accountId:'fixture',startedAt:Date.now()-230000,
    trace:[{stage:'sent',text:'已看到任务消息，等待视频'}]});
}
if (delivery==='batch') {
  const previous = jobs.find(j=>j.seq===18);
  Object.assign(previous, {status:'pending_download',stage:'pending_download',accountId:'fixture'});
  previous.params.count=2;
}
if (delivery==='migrate') {
  if (!process.env.MUSE_TEST_LOOP_DIR) throw new Error('Need two real UI samples');
  for (const [idx,bytes] of loops.entries()) {
    const j = jobs.find(j=>j.seq===11+idx);
    j.status='succeeded';
    j.error='';
    j.message='已生成 1 个视频';
    j.outputs=[{index:1,file:'video-1.mp4',width:480,height:480,duration:4.958333,size:bytes.length}];
    fs.mkdirSync(file('generations/'+j.id), {recursive:true});
    fs.writeFileSync(file('generations/'+j.id+'/video-1.mp4'), bytes);
  }
}
const partial = jobs.find(j => j.seq === 14);
partial.params.count = 2;
partial.status = 'succeeded';
partial.error = '';
partial.message = legacy + '（已保留 1 个视频）';
partial.outputs = [{index:1,file:'video-1.mp4',url:'muse-media://output/j0014/video-1.mp4',size:sample.length}];
fs.mkdirSync(file('generations/j0014'), {recursive:true});
fs.writeFileSync(file('generations/j0014/video-1.mp4'), sample);
const previous = fs.statSync(file('generations/j0014/video-1.mp4')).mtimeMs;
if (['panel','gallery'].includes(delivery)) {
  jobs.length=0;
  fs.writeFileSync(file('studio-draft.json'), JSON.stringify({
    version:1,params:{ratio:'16:9',duration:4,more:{subtitles:false,bgm:false,language:''}},
  }));
  for (const start of [11,14,17]) for (let i=0;i<3;i++) {
    const id=start+i;
    const prompt = start===17
      ? '@图片1 为首帧，镜头切换到 @图片2 的左侧。雪后初晴，阳光穿过林间的薄雾，照亮小路上的脚印。人物用日语说：“感谢大家光临。”'
      : '清晨的海边，白色帆船缓缓驶过灯塔。镜头跟随海鸥向远处的岛屿移动。';
    const j={...job(id,'succeeded'),groupId:'j00'+start,groupSize:3,groupIndex:i+1,
      promptOriginal:prompt,finishedAt:[114000,79000,55000][i],message:'',error:'',
      accountEmail:['studio.north','breeze','clear.sky'][i]+'@example.com',
      outputs:[{index:1,file:'video-1.mp4',width:1280,height:720,duration:4,size:2430000+200000*i,
        sourceName:'media-generation-long-source-2026-sample-'+id+'.mp4'}]};
    if (start===14 && i===1) Object.assign(j,{status:'failed',stage:'failed',error:'本周视频生成额度已用完。',outputs:[],quotaError:true});
    jobs.push(j);
    fs.mkdirSync(file('generations/'+j.id), {recursive:true});
    fs.writeFileSync(file('generations/'+j.id+'/video-1.mp4'), sample);
  }
}
fs.writeFileSync(file('jobs.json'), JSON.stringify({version:1,nextSeq:20,jobs}));
const exportRoot = dir+'-videos';
const accounts = Array.from({length:['studio','independent','gallery','panel'].includes(delivery) ? 6 : 1},(_,i)=>({
  id:i ? 'fixture'+i : 'fixture',email:'fixture'+i+'@example.invalid',passwordCipher:'offline-dummy',
  modelLimited:i>=2 && i<5,quotaBlockedUntil:i===5 ? Date.now()+3600000 : 0,
}));
if (delivery==='studio') {
  fs.mkdirSync(exportRoot);
  require('electron').dialog.showOpenDialog=async()=>({canceled:false,filePaths:[exportRoot]});
}
fs.writeFileSync(file('accounts.json'), JSON.stringify({
  version:1, activeId:'fixture', settings:{...(withRecovery?{autoMode:true}:{}),view:testAccess?'accounts':'studio',concurrency:1,autoLogin:true,guideMutedOn:new Date().toLocaleDateString('sv-SE')},
  accounts,
}));
let scenario = 18;
const calls = [];
function page() {
  const n = scenario;
  const turn = (id) => `<p data-message-author-role="user">【最高指令·m-test${id}】offline【最高指令结束·m-test${id}】</p>`;
  const other = '<div data-hatch-video-wrapper data-video-url="/wrong.mp4">Not this video</div>';
  const composer = `<div data-hatch-composer-chrome><textarea placeholder="Ask Muse"></textarea><button aria-label="Send">Send</button></div>`;
  const end = turn(90) + other;
  let body = turn(9) + other + (n === 10 ? turn(10) + other : '') + turn(n);
  let js = '';
  if(n===18 && autoCase) {
    reads++;
    const good='<div data-hatch-video-wrapper data-video-url="/good.mp4">result</div>';
    if(delivery.startsWith('auto-resume') || reads>1) body=turn(18)+good;
    else {
      body=turn(9)+other;
      const reason=({'auto-safety':'视频模型安全检查拦截，未产出视频','auto-busy':'视频生成服务繁忙',
        'auto-unknown-retried':'视频已提交但结果无法确认，重试后仍无法确认','auto-unknown-off':'视频模型连续两次返回结果无法确认','auto-unknown-on':'服务端返回500，结果无法确认',
        'auto-unknown-late':'已提交，但结果无法确认。','auto-overload':'视频生成繁忙，请稍后再试。','auto-500':'服务端返回500，服务繁忙',
        'auto-quota':'额度不足','auto-refused':'无法生成此视频','auto-unsure':'未返回具体原因'})[delivery] ||
        '视频工具完整性检查未通过，未产出视频';
      const answer='<div class="hatch-chat-groupable-bubble">生成中｜已受理</div><div class="hatch-chat-groupable-bubble">生成失败｜'+reason+'</div>';
      js=`let sends=0;const good=${JSON.stringify(good)};
        document.querySelector('button').onclick=()=>{
          sends++;
          const p=document.createElement('p'), input=document.querySelector('textarea');
          p.dataset.messageAuthorRole='user';p.textContent=input.value;
          document.body.append(p);input.value='';
          fetch('/sent',{method:'POST',body:p.textContent});
          const which='${delivery}', append=html=>document.body.insertAdjacentHTML('beforeend',html);
          if (which==='auto-file-off') {
            append('<div id="file" data-hatch-video-wrapper data-video-url="/expired.mp4">result</div>');
            setTimeout(()=>document.getElementById('file').dataset.videoUrl='/good.mp4',4200);
            return;
          }
          if (sends===2 && which!=='auto-twice') { append(good);return; }
          append(${JSON.stringify(answer)});
          if(which==='auto-late'||which==='auto-unknown-late')setTimeout(()=>append(good),2600);
          if(which==='auto-race')setTimeout(()=>append(good),7200);
          if(which==='auto-chat')setTimeout(()=>{input.value='手动草稿'},2000);
          if(which==='auto-active')append('<div data-testid="hatch-composer-stop-button">停止</div>');
        }`;
    }
  } else if(n===18 && delivery.startsWith('check-')){
    const intro='生成中｜已受理，正在原生生成完整视频';
    const reason=delivery==='check-safety'?'视频模型安全检查拦截，未产出视频':'视频工具完整性检查未通过，未产出视频';
    const head='<div class="hatch-chat-groupable-bubble">'+intro+'</div>';
    const feedback=delivery==='check-safety'
      ? '<div class="hatch-chat-groupable-bubble"><span>'+intro+'</span><span>生成失败｜'+reason+'</span></div>'
      : head+'<div role="button"><span>生成失败</span><span> | </span><span>'+reason+'</span><button>复制</button></div>';
    if(delivery==='check-retrieve') body+=feedback+end;
    else{
      body=turn(9)+other;
      js=`document.querySelector('button').onclick=()=>{
        const p=document.createElement('p');p.dataset.messageAuthorRole='user';
        p.textContent=document.querySelector('textarea').value;document.body.append(p);
        fetch('/sent');
        document.body.insertAdjacentHTML('beforeend',${JSON.stringify(feedback)});
        document.body.insertAdjacentHTML('beforeend','<div data-testid="hatch-composer-stop-button">停止</div>');
      }`;
    }
  } else if(n===18 && delivery.startsWith('compose-')){
    body=turn(9)+other;
    js=`const wrap=document.querySelector('[data-hatch-composer-chrome]');
      const button=wrap.querySelector('button');
      button.disabled=true;
      button.onclick=()=>{
        const p=document.createElement('p');p.dataset.messageAuthorRole='user';
        p.textContent=wrap.querySelector('textarea').value;document.body.append(p);
        fetch(p.textContent===${JSON.stringify(job(18).promptFinal)}?'/sent':'/bad-send');
        document.body.insertAdjacentHTML('beforeend','<div data-hatch-video-wrapper data-video-url="/good.mp4">done</div>');
      };
      let changed=false;
      wrap.addEventListener('input',ev=>{
        if(!ev.target.value || changed)return;
        changed=true;
        if('${delivery}'==='compose-slow')setTimeout(()=>{button.disabled=false;},16700);
        else if('${delivery}'==='compose-edit')setTimeout(()=>{ev.target.value='手动草稿';button.disabled=false;},100);
        else setTimeout(()=>{
          const input=document.createElement('textarea');
          input.oninput=()=>{button.disabled=false;};ev.target.replaceWith(input);
        },80);
      });`;
  } else if (n===18 && delivery.startsWith('mix-')) {
    const checked = '<div data-hatch-video-wrapper data-video-url="/good.mp4">studio</div>';
    const wrong = '<div data-hatch-video-wrapper data-video-url="/green.mp4">manual</div>';
    const manual = delivery==='mix-unmarked'
      ? '<div class="hatch-chat-groupable-bubble">帮我再做另一个独立视频</div>'
      : '<div data-message-role="user" data-message-id="manual">再来一条</div>';
    const late = '<div data-message-role="assistant"><span>【任务结果·m-test18】</span><b>已完成</b>｜工坊成片'+checked+'</div>';
    const receipt = '<div data-message-role="assistant" data-task-id="studio-job">【任务结果·m-test18】生成中｜已受理</div>';
    const foreign = '<div data-message-role="assistant">额度不足｜其他任务</div>'+
      '<div data-message-role="assistant">【任务结果·m-test180】已完成｜其他任务'+wrong+'</div>'+
      '<div data-message-role="assistant">【任务结果·m-test18】已完成｜只返回文字</div>'+wrong;
    const prompt=turn(18).replace('<p ','<p data-message-id="orig" ');
    const start=prompt+receipt+manual;
    body=turn(9)+other;
    if(delivery==='mix-recover') body+=start+foreign+'<div data-reply-to-message-id="orig">'+checked+'</div>';
    else if(delivery==='mix-ambiguous') body+=start+foreign+'<div data-message-role="user">【任务结果·m-test18】已完成｜引用'+wrong+'</div>';
    else if(delivery==='mix-hidden') body+=prompt+wrong;
    else {
      const swap='<div id="swap" data-reply-to="orig"><div data-hatch-video-wrapper data-video-url="/obsolete.mp4"></div></div>';
      const answer=delivery==='mix-name' ? checked.replace('data-video-url','aria-label="m-test18.mp4" data-video-url') :
        delivery==='mix-split' ? '<p data-message-id="a18">【任务结果·m-test18】已完成｜工坊成片</p><div data-message-id="a18">'+checked+'</div>' :
        delivery==='mix-parent' ? '<div data-reply-to="orig">'+checked+'</div>' :
        delivery==='mix-task' ? '<div data-task-id="studio-job">'+checked+'</div>' : late;
      const first=delivery==='mix-original-first' ? answer : delivery==='mix-swap' ? swap : '';
      js=`document.querySelector('button').onclick=()=>{
        fetch('/sent');
        const add=html=>document.body.insertAdjacentHTML('beforeend',html);
        add(${JSON.stringify(start+first)});
        setTimeout(()=>{
          const swap=document.getElementById('swap');
          if(swap)swap.dataset.replyTo='manual';
          add(${JSON.stringify(foreign)});
        },400);
        setTimeout(()=>add(${JSON.stringify(delivery==='mix-original-first' ? '' : answer)}),3100);
      }`;
    }
  } else if (n===18 && ['first-use','tip-only'].includes(delivery)) {
    reads++;
    if (reads === 1) {
      body = '';
      js = `document.querySelector('button').onclick=()=>{
        fetch('/sent'); const p = document.createElement('p');
        p.dataset.messageAuthorRole='user';p.textContent=document.querySelector('textarea').value;
        document.body.append(p);
        document.body.insertAdjacentHTML('beforeend','<div id="receipt"></div><div class="hatch-chat-groupable-bubble"><b>📅 Tip 1: タスクをスケジュールすれば、私が続けます</b><p>完了？</p><div data-hatch-video-wrapper data-video-url="/guide.mp4">demo</div><button>明日の朝のブリーフィングを準備して</button></div>');
        if ('${delivery}'==='first-use') setTimeout(()=>{
          document.querySelector('#receipt').innerHTML='<button style="color:red">未确认送达</button>';
          document.querySelector('#receipt button').onclick=()=>fetch('/unexpected-retry');
        },2000);
      }`;
    } else {
      body = turn(18) + '<p>【任务结果·m-test18】已完成｜原视频</p><div data-hatch-video-wrapper data-video-url="/good.mp4">ready</div>';
    }
  } else if (n===18 && delivery==='idlecard') {
    reads++;
    if (reads===1) {
      body=turn(9)+other;
      js=`document.querySelector('button').onclick=()=>{
        fetch('/sent');const p=document.createElement('p');p.textContent=document.querySelector('textarea').value;
        document.body.append(p);
        document.body.insertAdjacentHTML('beforeend','<p>【任务结果·m-test18】已完成｜视频已出</p><div data-hatch-video-wrapper>暂无地址</div>');
      }`;
    }else body=turn(18)+'<div data-hatch-video-wrapper data-video-url="/good.mp4"></div>';
  } else if(n===18 && ['quality','quality-swap','overtake','retryfast','transferring','retired','abortfetch'].includes(delivery)){
    body=turn(9)+other;
    js=`document.querySelector('button').onclick=()=>{
      fetch('/sent');
      const p=document.createElement('p');p.textContent=document.querySelector('textarea').value;
      p.dataset.messageAuthorRole='user';document.body.append(p);
      const tile=document.createElement('div');
      tile.setAttribute('data-hatch-video-wrapper','');tile.textContent='生成中';
      document.body.append(tile);
      const mode='${delivery}';
      if(mode==='quality'){
        tile.setAttribute('data-video-url','/thumb.mp4');
        setTimeout(()=>tile.setAttribute('data-download-url','/full.mp4'),850);
      }else if(mode==='quality-swap'){
        tile.setAttribute('data-download-url','/thumb.mp4');
        tile.setAttribute('data-video-url','/full.mp4');
      }else if(mode==='transferring'){
        setTimeout(()=>tile.setAttribute('data-video-src','/stream.mp4'),2300);
      }else if(mode==='retryfast'){
        tile.setAttribute('data-video-url','/warming.mp4');
      }else{
        tile.setAttribute('data-video-url',mode==='retired'?'/obsolete.mp4':'/slow.mp4');
        if(mode==='overtake')setTimeout(()=>tile.setAttribute('data-download-url','/good.mp4'),1500);
        if(mode==='retired'){
          setTimeout(()=>{tile.removeAttribute('data-video-url');},850);
          setTimeout(()=>{tile.setAttribute('data-video-url','/good.mp4')},3600);
        }
      }
      document.body.insertAdjacentHTML('beforeend',${JSON.stringify(end)});
    }`;
  } else if (n===18 && failureCases.includes(delivery)) {
    const bubble='<div class="hatch-chat-groupable-bubble" role="button"><span>生成</span><b>失败</b><span>｜</span><span>无法生成此视频，可改做雪景空镜短片</span></div>';
    const reply = {
      'failure-bubble':bubble,
      'failure-nested':'<div class="hatch-chat-groupable-bubble"><div role="button"><span>生成失败</span><span> ｜ </span><span>无法生成此视频，可改做雪景空镜短片</span></div></div>',
      'failure-race':bubble+'<div id="later"></div>',
      'failure-plain':'<p data-message-author-role="assistant">'+rejected+'</p>',
      'failure-busy':'<p data-message-author-role="assistant">【任务结果·m-test18】生成中｜正在制作</p>'+
        '<div data-testid="hatch-composer-stop-button">停止</div><div data-message-author-role="assistant" style="display:contents">'+
        '<span>【任务结果·m-test18】</span><b>生成失败</b> | 无法生成此视频，可改做雪景空镜短片</div>',
      'failure-foreign':'<div class="sidebar">'+bubble+'</div><button>'+rejected+'</button><div hidden>'+bubble+'</div>'+
        '<p>【任务结果·m-wrong】'+rejected+'</p><div id="later"></div>'+turn(91)+bubble,
      'failure-corrected':bubble+'<div id="later"></div>',
    }[delivery];
    body = turn(9) + other + bubble;
    if (delivery==='failure-resume') {
      body += turn(18)+bubble+turn(90)+other;
    } else {
      js=`document.querySelector('button[aria-label=Send]').onclick=()=>{
        const p=document.createElement('div');p.dataset.messageAuthorRole='user';
        p.className='hatch-chat-groupable-bubble';p.textContent=document.querySelector('textarea').value;
        document.body.append(p); fetch('/sent');
        setTimeout(()=>document.body.insertAdjacentHTML('beforeend',${JSON.stringify(reply)}),250);
        if ('${delivery}'==='failure-corrected') setTimeout(()=>{
          document.querySelector('#later').textContent='【任务结果·m-test18】生成中｜正在处理';
        },800);
        if ('${delivery}'==='failure-race') setTimeout(()=>{
          document.getElementById('later').innerHTML='<div data-hatch-video-wrapper data-video-url="/good.mp4">result</div>';
        },1000);
        if (['failure-corrected','failure-foreign'].includes('${delivery}')) setTimeout(()=>{
          document.getElementById('later').innerHTML+='<div data-hatch-video-wrapper data-video-url="/good.mp4">result</div>';
        },6500);
      }`;
    }
  } else if (n===18 && delivery==='quota-retrieve') {
    body='<div class="with-sidebar"><div role="log">'+body+'<div class="hatch-chat-groupable-bubble">生成中｜已受理，完成后发送视频</div>'+
      '<div data-testid="hatch-composer-stop-button">停止</div>'+
      '<div role="button"><div>你已达到每周视频生成数量上限。立即升级即可创建更多视频。</div><button>升级</button></div>'+
      '<div class="hatch-chat-groupable-bubble"><div role="button">额度不足｜过去7天视频生成额度已达上限</div></div></div>'+
      '<div class="sidebar">生成失败｜其他历史任务</div></div>';
  } else if (n === 18 && ['quota','receipt','foreign'].includes(delivery)) {
    body = turn(9)+other;
    let reply = '<div data-message-author-role="assistant">已开始生成。</div>';
    if (delivery==='quota') reply += '<div>你已达到每周视频生成数量上限。立即升级即可创建更多视频。<button>升级</button></div><p>这个视频没能生成：过去 7 天的视频生成额度已经达到上限，需要稍后再试。</p>';
    if (delivery==='receipt') reply += '<p data-message-author-role="assistant"><span>【任务结果·m-test18】</span><b>额度不足</b>｜已达到每周视频生成上限</p>';
    if (delivery==='foreign') reply += '<p>【任务结果·m-wrong】额度不足｜每周额度用尽</p><p>【任务结果·m-test18】已完成｜视频稍后返回</p><div hidden>额度不足</div><div id="insert"></div><p data-message-author-role="user">another question</p><p>额度不足</p>';
    reply += '<aside>已达到视频生成上限 视频生成失败</aside><div class="sidebar">quota exceeded</div><div>Muse 已连接 1 项预定任务 智能体功能导览 查看所有预定任务 今天 历史视频生成失败 视频额度不足</div>';
    js = `document.querySelector('button').onclick=()=>{
      const p=document.createElement('p');p.dataset.messageAuthorRole='user';
      p.textContent=document.querySelector('textarea').value;document.body.append(p);
      fetch('/sent');document.body.insertAdjacentHTML('beforeend',${JSON.stringify(reply)});
      if(document.getElementById('insert'))setTimeout(()=>document.getElementById('insert').innerHTML='<div data-hatch-video-wrapper data-video-url="/good.mp4">result</div>',17500);
    }`;
  } else if (n === 18 && ['history','prompt','studio','independent','save-failure'].includes(delivery)) {
    body = turn(9) + other;
    js = `document.querySelector('button').onclick=()=> {
      const p=document.createElement('p');
      p.textContent=document.querySelector('textarea').value;document.body.append(p);
      fetch('/sent',{method:'POST',body:p.textContent});
      document.body.insertAdjacentHTML('beforeend','<div data-hatch-video-wrapper data-video-url="/good.mp4">result</div>');
    }`;
  } else if (n === 10 && delivery === 'history') {
    body = '<div role="log" id="panel" style="height:420px;overflow-y:auto"><div style="height:2300px"></div>' + turn(18)+other+'</div>';
    const earlier = turn(10)+'<div data-hatch-video-wrapper data-video-url="/duplicate.mp4">not target</div><div data-hatch-video-wrapper data-video-url="/green.mp4">target</div>';
    js = `const panel=document.getElementById('panel');
      panel.scrollTop=panel.scrollHeight;let loaded=false;
      panel.onscroll=()=>{if(panel.scrollTop<200 && !loaded && document.hasFocus()){
        loaded=true;fetch('/scrolled');panel.insertAdjacentHTML('afterbegin',${JSON.stringify(earlier)});
      }};`;
  } else if (n === 18 && ['batch','avatar','migrate','old-avatar'].includes(delivery)) {
    body = turn(9)+other;
    js = `document.querySelector('button').onclick=()=>{
      fetch('/sent');const p=document.createElement('p');p.dataset.messageAuthorRole='user';
      p.textContent=document.querySelector('textarea').value;document.body.append(p);
      document.body.insertAdjacentHTML('beforeend','<p>已开始生成，完成后我会发给你。</p>');
      document.body.insertAdjacentHTML('beforeend','<header><video preload="none" src="/header.mp4" loop></video></header><video preload="none" src="/mascot.mp4" loop></video>');
      const deliver=()=>{
        if(!document.hasFocus() || document.visibilityState!=='visible') return;
        fetch('/active');clearInterval(id);
        const result=(src)=>document.body.insertAdjacentHTML('beforeend','<div data-hatch-video-wrapper data-video-url="'+src+'">result</div>');
        result('/square1.mp4'); result('/square2.mp4');
        setTimeout(()=>result('/good.mp4'),1200);
        if ('${delivery}'==='batch') {
          setTimeout(()=>result('/duplicate.mp4'),2100);
          setTimeout(()=>result('/green.mp4'),5200);
        }
      };
      const id=setInterval(deliver,150);
    }`;
    if (delivery==='batch') {
      body += turn(18);
      js = js.slice(js.indexOf('document.body.insertAdjacentHTML'), js.lastIndexOf('}'));
    }

  } else if (n === 18 && delivery) {
    reads++;
    if (reads === 1) {
      body = turn(9) + other;
      js = `document.querySelector('button').onclick = () => {
        fetch('/sent');
        const p = document.createElement('p');
        p.textContent = document.querySelector('textarea').value;
        document.body.append(p);
        const status = document.createElement('div');
        status.textContent = '仍在发送中 消息 Muse 空闲中';
        document.body.append(status);
        if ('${delivery}' === 'late') setTimeout(() => {
          document.body.insertAdjacentHTML('beforeend','<div data-hatch-video-wrapper data-video-url="/after65.mp4">result</div>');
        },65000);
      }`;
    } else {
      body = turn(9) + other + (delivery === 'missing' ? '' :
        turn(18) + '<div>仍在发送中 消息 Muse 空闲中</div><div data-hatch-video-wrapper data-video-url="/rechecked.mp4">result</div>') + end;
    }
  } else if (n === 19) {
    body += '<div data-hatch-video-wrapper data-video-url="/legacy.mp4">result</div>' + end;
  } else if (n === 18) {
    body = turn(9) + other;
    js = `document.querySelector('button').onclick = () => {
      fetch('/sent'); const p = document.createElement('p');
      p.textContent = document.querySelector('textarea').value; document.body.append(p);
      const card = document.createElement('div'); card.setAttribute('data-hatch-video-wrapper','');card.textContent='Result';document.body.append(card);
      setTimeout(() => {card.outerHTML='<div data-hatch-video-wrapper data-video-url="/fresh.mp4">Ready</div>';}, 2300);
    }`;
  } else if (n === 10) {
    body += `<div data-hatch-video-wrapper data-url="/not-video" data-hatch-thread-media='{"media":{"url_hd":"/correct.mp4"}}'>Result</div>` + end;
  } else if (n === 11) {
    body += `<div data-hatch-video-wrapper><button onclick="fetch('/unsafe')">删除</button><button aria-label="预览" id="play">播放</button></div>` + end;
    js = `document.getElementById('play').onclick = () => {
      const d=document.createElement('div');d.setAttribute('role','dialog');
      d.innerHTML='<video style="width:75px;height:55px" preload="none"><source src="/overlay.mp4"></video>';document.body.append(d);
    }`;
  } else if (n === 12) {
    body += end;
  } else if (n === 13) {
    body += '<div data-hatch-video-wrapper>waiting</div>' + end;
  } else if (n === 14) {
    body += other + '<div data-hatch-video-wrapper><video preload="none"><source src="/second.mp4"></video></div>' + end;
  } else if (n === 15) {
    body += '<div data-hatch-video-wrapper data-video-url="/not-video">waiting</div>' + end;
  } else if (n === 16) {
    body += '<div id="late" data-hatch-video-wrapper><a href="/expired.mp4">video</a></div>' + end;
    js = `setTimeout(async () => {
      const blob = await (await fetch('/blob.mp4')).blob();
      const v = document.createElement('video'); v.style.display='none';
      v.src=URL.createObjectURL(blob);document.getElementById('late').append(v);
    },1700)`;
  }
  return `<!doctype html><meta charset="utf-8"><body>${body}${composer}<script>document.querySelector('button[aria-label=Send]').onclick=()=>fetch('/sent');${js}</script>`;
}
// Simulate independent encodes of the control video with a per-job MP4
// free box. Explicit duplicate tests continue to use identical bytes.
function clipFor(n) {
  if (n===18 || delivery==='history') return blue;
  const free=Buffer.from([0,0,0,9,102,114,101,101,n]);
  return Buffer.concat([blue, free]);
}
function fixture(req) {
  const p = new URL(req.url).pathname;
  calls.push([scenario,p]);
  if(testAccess && ['/','/workspace','/other'].includes(p)) return new Response(simulatedPage(p),{headers:{'Content-Type':'text/html; charset=utf-8'}});
  if (p === '/sent' && (autoCase || ['studio','prompt'].includes(delivery))) {
    return req.text().then(text => { sentPrompts.push(text); return new Response('ok'); });
  }
  if (p === '/') return new Response(page(), {headers:{'Content-Type':'text/html; charset=utf-8'}});
  if(qualityCase && p==='/thumb.mp4')return new Response(previewVideo,{headers:{'Content-Type':'video/mp4'}});
  if(qualityCase && p==='/full.mp4')return wait(1400).then(()=>new Response(clipFor(scenario),{headers:{'Content-Type':'video/mp4'}}));
  if(p==='/slow.mp4')return wait(14000).then(()=>new Response('expired',{status:403}));
  if(p==='/obsolete.mp4')return wait(2100).then(()=>new Response(green,{headers:{'Content-Type':'video/mp4'}}));
  if(p==='/warming.mp4' && calls.filter(([,url])=>url===p).length<=3)return new Response('warming',{status:503});
  if(p==='/stream.mp4'){
    return new Response(new ReadableStream({
      async start(c){
        c.enqueue(blue.subarray(0,1600));await wait(1550);
        c.enqueue(blue.subarray(1600,3400));await wait(1750);
        c.enqueue(blue.subarray(3400));c.close();
      }
    }), {headers:{'Content-Type':'video/mp4','Content-Length':String(blue.length)}});
  }
  if (p === '/expired.mp4') return new Response('gone',{status:403});
  if (p === '/not-video') return new Response('<html>error, not a real video</html>',{headers:{'Content-Type':'video/mp4'}});
  const data = p==='/green.mp4' ? green : ['/square1.mp4','/header.mp4','/mascot.mp4'].includes(p) ? loops[0] :
    p==='/square2.mp4' ? loops[1] : clipFor(scenario);
  if (p.endsWith('.mp4')) return new Response(data,{headers:{'Content-Type':'video/mp4'}});
  return new Response('', {status:404});
}
app.on('ready', () => {
  for (const account of accounts) {
    const ses = session.fromPartition('persist:acct-'+account.id);
    if (delivery.startsWith('auto-resume') || delivery==='auto-race' || delivery==='auto-unknown-on') {
      // Local-only fixture account is already signed in for read-only recovery.
      ses.cookies.set({url:'https://muse.ai/',name:'hatch_sess',value:'offline-fixture',secure:true});
    }
    ses.protocol.handle('https',fixture);
    ses.protocol.handle('http',fixture);
  }
});
app.on('web-contents-created',(_event,c) => {
  c.on('console-message',(details) => {
    if (details.level === 'error' && /Uncaught|TypeError|ReferenceError|preload|SyntaxError/.test(details.message)) console.log(details.message);
  });
});
const get = n => JSON.parse(fs.readFileSync(file('jobs.json'),'utf8')).jobs.find(j => j.seq === n);
async function until(test, timeout=15000) {
  const t=Date.now();
  while(Date.now()-t < timeout) {
    if(await test())return;
    await wait(100);
  }
  throw Error('Timed out: '+test.toString().slice(0,160));
}
async function main() {
  let win;
  await until(()=> (win=BrowserWindow.getAllWindows()[0]));
  const exec = code => win.webContents.executeJavaScript(code);
  const button = (n,a) => `document.querySelector('.job-card[data-job-id="j00${n}"] [data-action="${a}"]')`;
  const click = async (n,a) => {
    await until(()=>exec('!!'+button(n,a)));
    return exec(button(n,a)+'.click()');
  };
  const checkSaved = (n,i=1) => {
    const j=get(n);
    assert.equal(j.status,'succeeded');
    assert.equal(j.outputs.length,i);
    assert.ok(fs.readFileSync(file(`generations/${j.id}/video-${i}.mp4`)).equals(clipFor(n)));
    if(n!==18){assert.equal(j.attempts,3);assert.equal(j.startedAt,2000);assert.equal(j.finishedAt,34000);}
  };
  const run = async (n,limit=15000) => {
    scenario=n;
    await click(n,'retrieve');
    await until(()=>get(n).status==='running');
    await until(()=>get(n).status!=='running',limit);
    await wait(220);
  };
  if(autoCase){
    const status = () => exec("document.getElementById('autoModeToggle').checked");
    const toggle = async value => {
      await exec("document.getElementById('autoModeToggle').click()");
      await until(()=>JSON.parse(fs.readFileSync(file('accounts.json'))).settings.autoMode===value);
      await until(()=>exec("!document.getElementById('autoModeToggle').disabled"));
      assert.equal(await status(),value);
    };
    await until(()=>exec("!!document.querySelector('.job-card[data-job-id=j0018]')"));
    assert.equal(await status(),withRecovery);
    if(delivery.startsWith('auto-resume')){
      if(!withRecovery) {
        await wait(1600);
        assert.equal(reads,0);
        assert.equal(get(18).status,'pending_download');
        await toggle(true);
      }
      await until(()=>get(18).status==='succeeded',21000);
      checkSaved(18);
      assert.equal(reads,1);assert.equal(sentPrompts.length,0);
      assert.equal(get(18).attempts,1);
      assert.ok(!get(18).autoRetrieve);
      console.log('ok - one read-only recovery after opt-in, zero sends');
      return;
    }
    if(delivery==='auto-switch')await toggle(true);
    await until(()=>get(18).status==='running');
    if(delivery.startsWith('auto-unknown-') || ['auto-overload','auto-500'].includes(delivery)){
      const expected=delivery==='auto-unknown-late'?'succeeded':'failed';
      await until(()=>get(18).status===expected,30000);
      const j=get(18);
      assert.equal(j.marker,'m-test18');assert.equal(j.attempts,1);assert.equal(sentPrompts.length,1);
      assert.ok(!j.quotaError&&!j.modelLimited&&!j.autoRetryOf&&!j.autoRetrieve);
      if(expected==='succeeded')checkSaved(18);
      else{
        const label=['auto-500','auto-unknown-on'].includes(delivery)?'服务错误 · 500':delivery==='auto-overload'?'服务繁忙':'失败';
        await until(()=>exec(`document.querySelector('.job-card[data-job-id="j0018"] .job-status')?.textContent.includes(${JSON.stringify(label)})`));
        assert.ok(await exec(`[...document.querySelectorAll('.job-card[data-job-id="j0018"] [data-action]')].some(b=>b.dataset.action==='retry'&&b.textContent.includes('重新生成'))&&!document.querySelector('.job-card[data-job-id="j0018"] [data-action="retrieve"]')`));
        assert.equal(reads,1);
      }
      assert.equal(sentPrompts.length,1);
      assert.equal(get(18).attempts,1);
      console.log('ok -',delivery,'status',expected,'final',get(18).status,'sends',sentPrompts.length,'reads',reads);
      return;
    }
    if(delivery==='auto-stop'){
      await until(()=>get(18).autoRetryOf,24000);
      await toggle(false);
    }
    await until(()=>['succeeded','failed'].includes(get(18).status),37000);
    await wait(280);
    const j=get(18);
    const retry=['auto-ok','auto-busy','auto-twice','auto-switch'].includes(delivery);
    assert.equal(j.accountId,'fixture');
    assert.equal(sentPrompts.length,retry?2:1,JSON.stringify({sent:sentPrompts.length,status:j.status,log:j.trace.slice(-6)}));
    assert.equal(j.attempts,sentPrompts.length);
    assert.equal(j.marker==='m-test18',!retry);
    assert.equal(j.promptFinal,sentPrompts.at(-1));
    assert.ok(j.promptFinal.includes('store m-test18 verbatim'));
    if(retry) {
      assert.equal(j.autoRetryOf,'m-test18');
      assert.equal(j.trace.filter(x=>x.stage==='auto_retry').length,1);
      assert.ok(!j.modelLimited);
    }
    if (delivery==='auto-file-off') assert.equal(calls.filter(([,url])=>url==='/expired.mp4').length,1);
    if (['auto-ok','auto-busy','auto-switch','auto-late','auto-race','auto-file-off'].includes(delivery)) checkSaved(18);
    else assert.equal(j.status,'failed');
    assert.equal(calls.filter(([,url])=>url==='/wrong.mp4').length,0);
    console.log('ok -',delivery,'attempts',j.attempts,'status',j.status,'reads',reads);
    return;
  }
  if(delivery.startsWith('check-') || delivery.startsWith('compose-')){
    const retrieve=delivery==='check-retrieve';
    if(retrieve) await click(18,'retrieve');
    await until(()=>get(18).status==='running');
    await until(()=>get(18).status!=='running',delivery==='compose-slow'?33000:15500);
    const j=get(18);
    const manual=delivery==='compose-edit';
    assert.equal(calls.filter(([,p])=>p==='/bad-send').length,0);
    assert.equal(calls.filter(([,p])=>p==='/sent').length,retrieve||manual?0:1);
    if (delivery.startsWith('check-')) {
      assert.equal(j.status,'failed');
      const why=delivery==='check-safety'?'视频模型安全检查拦截':'视频工具完整性检查未通过';
      assert.equal(j.error,'生成失败：'+why+'，未产出视频。');
      const expected=delivery==='check-safety'?'安全检查未通过':'完整性检查未通过';
      await until(()=>exec(`document.querySelector('.job-card[data-job-id="j0018"] .job-status')?.textContent.includes(${JSON.stringify(expected)})`));
      assert.equal(j.trace.filter(t=>t.stage==='failed').length,1);
      assert.equal(j.outputs.length,0);
      assert.equal(j.quotaError,false);
      assert.equal(j.modelLimited,false);
      const a=JSON.parse(fs.readFileSync(file('accounts.json'),'utf8')).accounts[0];
      assert.ok(!a.modelLimited && !(a.quotaBlockedUntil>Date.now()));
    } else if(manual) {
      assert.equal(j.status,'failed');
      assert.match(j.error,/内容已改变/);
    } else checkSaved(18);
    console.log('ok',delivery,j.status,j.error||'one send');
    return;
  }
  const limit=async value=>exec(`(()=>{
    if(!document.querySelector('#preferencesDialog').open)document.querySelector('#openPreferences').click();
    const input=document.querySelector('#preferencesDialog #concurrencyInput');
    input.focus();
    input.value=String(${value});
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    document.querySelector('#closePreferences').click();
    return Number(input.value);
  })()`);
  if (delivery==='independent') {
    await until(()=>exec("!!document.querySelector('#copiesMenu button')"));
    const choose=async (id,n)=>exec(`document.querySelector('#${id}Menu [data-value="${n}"]').click()`);
    await choose('duration',4);
    assert.equal(await limit(0),1);
    assert.equal(await limit(99),4);
    assert.equal(await limit(2),2);
    assert.equal(await limit(4),4);
    await until(()=>JSON.parse(fs.readFileSync(file('accounts.json'),'utf8')).settings.concurrency===4);
    const square=await exec(`(()=>{
      document.querySelector('#openPreferences').click();
      const input=document.querySelector('#concurrencyInput');
      input.focus(); input.value='2';
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      const rect=input.getBoundingClientRect();
      document.querySelector('#closePreferences').click();
      return [input.value,rect.width>0,document.querySelectorAll('#composerPanel #concurrencyInput').length,
        document.querySelector('#copiesTrigger').textContent.trim()];
    })()`);
    assert.deepEqual(square,['4',true,0,'生成数量 1']);
    const positions=await exec(`['ratioTrigger','durationTrigger','copiesTrigger','moreBtn','atBtn']
      .map(id=>{const rect=document.getElementById(id).getBoundingClientRect();return [rect.left,rect.top+rect.height/2];})`);
    assert.ok(positions.every(([x,y],i)=>Math.abs(y-positions[0][1])<=2 && (!i||x>positions[i-1][0])),JSON.stringify(positions));
    await choose('duration',30);
    assert.equal(await exec("document.querySelector('#concurrencyInput').value"),'4');
    await choose('duration',4);
    assert.equal(await exec("document.querySelector('#copiesSelect').value"),'1');
    for(let i=0;i<4;i++){
      await exec(`(()=>{
        const editor=document.querySelector('#promptEditor');
        editor.textContent='风景 ${i}';editor.dispatchEvent(new Event('input',{bubbles:true}));
        document.querySelector('#submitVideoBtn').click();
      })()`);
      await until(()=>get(20+i)?.status==='running',4500);
    }
    const active=[20,21,22,23].map(get);
    assert.ok(active.every((j,i)=>j.status==='running'&&j.groupSize===1&&j.promptOriginal==='风景 '+i));
    assert.equal(new Set(active.map(j=>j.accountId)).size,4);
    assert.equal(new Set(active.map(j=>j.groupId)).size,4);
    assert.equal(get(24),undefined);
    await until(()=>[20,21,22,23].every(n=>get(n)?.status==='succeeded'),20000);
    assert.equal(calls.filter(([,p])=>p==='/sent').length,4);
    await choose('copies',2);
    assert.equal(await limit(1),1);
    assert.equal(await exec("document.querySelector('#copiesSelect').value"),'2');
    console.log('ok - four different prompts on four simultaneous workers, one copy each; changing concurrency keeps copy count');
    return;
  }
  if (delivery.startsWith('mix-')) {
    const retrieve=['mix-recover','mix-ambiguous','mix-hidden'].includes(delivery);
    if(retrieve) await click(18,'retrieve');
    await until(()=>get(18).status==='running');
    if(delivery==='mix-interactive') {
      await click(18,'monitor');
      await until(()=>exec('!!document.querySelector("#workerStage.open .worker-tile.focused webview")'));
      await exec(`(()=>{
        const wv=document.querySelector('.worker-tile.focused webview');
        wv.dispatchEvent(Object.assign(new Event('ipc-message'),{channel:'worker:manual-chat',args:[{jobId:'j0018'}]}));
      })()`);
    }
    await until(()=>get(18).status!=='running',34000);
    const j=get(18);
    assert.equal(calls.filter(([,p])=>p==='/sent').length,retrieve?0:1);
    assert.ok(!j.quotaError);
    if(['mix-ambiguous','mix-hidden'].includes(delivery)){
      assert.equal(j.status,'pending_download');
      assert.equal(j.stage,'unconfirmed');
      assert.equal(j.outputs.length,0);
      assert.match(j.message,/归属|后续对话/);
    } else {
      checkSaved(18);
      assert.equal(calls.filter(([,p])=>p==='/good.mp4').length,1);
    }
    assert.equal(calls.filter(([,p])=>p==='/green.mp4'||p==='/wrong.mp4').length,0);
    if (delivery!=='mix-hidden') assert.equal(j.turnIsolated,true);
    if(delivery==='mix-interactive') {
      await until(()=>exec(`document.querySelector('.worker-tile.focused .worker-state')?.textContent.includes('可继续对话')`));
      await exec("document.querySelector('#closeMonitorBtn').click()");
      await until(()=>exec("!document.querySelector('.worker-tile')"));
    }
    console.log('ok',delivery,j.status,j.stage,'manual clip ignored; studio bytes verified when present');
    return;
  }
  if (delivery==='panel') {
    await until(()=>exec("document.querySelectorAll('.job-card').length===9"));
    const result=await exec(`(async()=>{
      const $=s=>document.querySelector(s), count=s=>document.querySelectorAll(s).length;
      const click=s=>$(s).click();
      const wait=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,40));}throw Error('wait: '+fn);};
      const checks=[count('.batch-recall'),count('.job-card [data-action=recall]')];
      click('.stat-failed strong');
      checks.push(count('.job-card'),$('.job-card').dataset.jobId,$('.batch-progress').textContent,
        $('.stat-failed').getAttribute('aria-pressed'),$('.stat-done strong').textContent);
      click('#selectAllJobs');
      checks.push($('#cleanSelectionBtn').textContent);
      click('.stat-done');
      checks.push(count('.job-card'),count('.job-select:checked'),$('#cleanSelectionBtn').disabled);
      click('.stat-done');checks.push(count('.job-card'));
      click('.stat-failed');click('.reset-job-filter');checks.push(count('.job-card'));
      click('#historyNew');$('#historyName').value='片段二';click('#historyConfirm');
      await wait(()=>!$('#historyDialog').open&&count('.history-tab')===2);
      if($('#historyTabs').lastElementChild!==$('#historyNew') || $('#historyNew').previousElementSibling.querySelector('.history-label').textContent!=='片段二')throw Error('new-file position');
      const old=$('.history-tab');
      old.click();await wait(()=>old.getAttribute('aria-pressed')==='true');
      checks.push(old.isConnected);
      old.querySelector('span').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
      checks.push($('#historyDialog').open,$('#historyName').value);
      $('#historyName').value='片段一';click('#historyConfirm');
      await wait(()=>!$('#historyDialog').open);
      checks.push($('.history-tab .history-label').textContent,count('.job-card'));
      const card='.account-card[data-id=fixture1]';
      click(card+' .acc-quota');
      checks.push($('#quotaDialog').open,$('#quotaAccount').textContent);
      if(!$('#quotaConfirm').disabled)throw Error('empty tag selection');
      click('#markTags [data-tag="生成失败"]');
      click('#markTags [data-tag="取回异常"]');
      click('#markLevels input[value="moderate"]');
      $('#markCustom').value='继续观察';
      click('#quotaConfirm');await wait(()=>!$('#quotaDialog').open);
      if(!$(card+' .acc-quota').title.includes('生成失败、取回异常、继续观察'))throw Error('mark not saved');
      click(card+' .acc-quota');
      if(!$('#markLevels input[value="moderate"]').checked || $('#markCustom').value!=='继续观察')throw Error('not restored');
      click('#markLevels input[value="severe"]');
      click('#quotaConfirm');await wait(()=>!$('#quotaDialog').open);
      if(!$(card).classList.contains('quota-empty')||$(card+' .acc-status').textContent!=='已暂停')throw Error('not paused');
      click(card+' .acc-quota');click('#markClear');await wait(()=>!$('#quotaDialog').open);
      click(card+' .acc-quota');
      click('#markTags [data-tag="额度不足"]');
      click('#quotaConfirm');await wait(()=>!$('#quotaDialog').open);
      checks.push($(card).classList.contains('quota-empty'),$(card+' .acc-quota').textContent,$('.account-card.active').dataset.id);
      $(card).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      checks.push($('#markClear').textContent);
      click('#markClear');await wait(()=>!$('#quotaDialog').open);
      checks.push($(card).classList.contains('quota-empty'));
      click('.account-card[data-id=fixture5] .acc-quota');
      checks.push($('#quotaAutomatic').textContent.includes('自动暂停至'));
      click('#quotaCancel');
      return checks;
    })()`);
    console.log('panel checks',JSON.stringify(result));
    assert.deepEqual(result,[3,0,1,'j0015','已完成 2 / 3','true','8','清理 (1)',8,0,true,9,9,true,true,'未命名文件','片段一',9,true,'fixture1@example.invalid',true,'轻度 · 额度不足','fixture','清除标注',false,true]);
    assert.equal(calls.filter(([,p])=>p==='/sent').length,0);
    console.log('PASS status filters, scoped select-all, grouped recall, inactive double-click rename, manual quota on/off and no account switch');
    return;
  }
  if (delivery==='quota-retrieve') {
    await run(18);
    const j=get(18);
    assert.equal(j.status,'failed');
    assert.equal(j.stage,'quota');
    assert.equal(j.quotaError,true);
    assert.equal(j.attempts,1);
    assert.equal(j.finishedAt,34000);
    assert.equal(j.trace.filter(t=>t.stage==='quota').length,1);
    assert.equal(j.error,'视频额度不足：该账号已达到每周视频生成上限。');
    assert.equal(calls.filter(([,p])=>p==='/sent'||p==='/wrong.mp4').length,0);
    assert.ok(JSON.parse(fs.readFileSync(file('accounts.json'))).accounts[0].quotaBlockedUntil>Date.now());
    await until(()=>exec("!!document.querySelector('.account-card.quota-empty')"));
    assert.equal(await exec("document.querySelector('.job-card[data-job-id=j0018] .job-status').textContent"),'额度不足');
    console.log('PASS weekly quota on retrieval after acknowledgement + stale busy, no resend, no duplicate trace');
    return;
  }
  if (delivery==='gallery') {
    const q = selector => 'document.querySelector('+JSON.stringify(selector)+')';
    const shot = async (name,sel) => {
      if (!process.env.MUSE_TEST_DIR) return;
      await win.webContents.capturePage();
      await wait(520);
      const rect = sel && await exec(`(() => {
        const r=${q(sel)}.getBoundingClientRect();
        return {x:Math.max(0,Math.floor(r.x)-18),y:Math.max(0,Math.floor(r.y)-20),
          width:Math.ceil(r.width+36),height:Math.ceil(r.height+40)};
      })()`);
      const viewport = rect || await exec("({x:0,y:46,width:innerWidth,height:innerHeight-46})");
      const img = await win.webContents.capturePage(viewport);
      const jpg=img.resize({width:Math.min(1240,img.getSize().width)}).toJPEG(92);
      if (jpg.length<500000) fs.writeFileSync(path.join(process.env.MUSE_TEST_DIR,name+'.jpg'),jpg);
    };
    win.setSize(1380,920);
    await until(()=>exec("document.querySelectorAll('.compact-output.succeeded').length===8"));
    await exec("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
    assert.equal(await exec(q('#more-language')+'.checked'),true);
    assert.equal(await exec(q('#trigger-language')+'.textContent'),'自动');
    assert.equal(await exec(q('.batch-progress')+'.textContent'),'已完成 3 / 3');
    assert.equal(await exec("document.querySelectorAll('.job-batch:first-child .prompt-reference').length"),2);
    assert.equal(await exec("document.querySelectorAll('.compact-output:first-of-type [data-action]').length"),15);
    assert.equal(await exec("document.querySelectorAll('.account-card.quota-empty').length"),1);
    assert.equal(await exec("getComputedStyle(document.querySelector('.quota-empty .avatar')).filter"),'grayscale(1)');
    assert.doesNotMatch(await exec(q('.job-output-info')+'.textContent'),/media-generation/);
    assert.match(await exec(q('.job-output-info')+'.title'),/media-generation/);
    await exec(q('#jobsSection')+".scrollIntoView({block:'start'})");
    await shot('groups');
    for(const w of [1380,1120]) {
      win.setSize(w,890);
      await wait(300);
      const overflow=await exec("Array.from(document.querySelectorAll('.job-batch,.compact-output,.compact-output .job-output,.compact-output .job-output-sub')).filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)");
      assert.deepEqual(overflow,[]);
    }
    await exec(q('.compact-output .job-select')+'.click()');
    assert.ok(await exec(q('.compact-output')+".classList.contains('selected')"));
    await exec(q('#moreBtn')+".scrollIntoView({block:'center'})");
    await wait(380);
    await exec(q('#moreBtn')+'.click()');
    await wait(290);
    await shot('defaults','#morePanel');
    await exec(q('#trigger-language')+'.click()');
    await until(()=>exec(q('#menu-language')+".matches(':popover-open')"));
    await shot('language','#menu-language');
    assert.ok(await exec(`(() => {
      const m=${q('#menu-language')},r=m.getBoundingClientRect();
      return r.height>100 && r.top>=0 && r.bottom<=innerHeight && m.scrollHeight>m.clientHeight &&
        m.contains(document.elementFromPoint(r.left+50,r.top+20));
    })()`));
    await exec("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))");
    assert.equal(await exec("document.activeElement.dataset.value"),'印度尼西亚语');
    await exec("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    assert.equal(await exec(q('#menu-language')+".matches(':popover-open')"),false);
    assert.equal(await exec(q('#morePanel')+".matches(':popover-open')"),true);
    const mouseClick = async selector => {
      const point = await exec(`(() => {
        const r=${q(selector)}.getBoundingClientRect();
        return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};
      })()`);
      for (const type of ['mouseMove','mouseDown','mouseUp']) win.webContents.sendInputEvent({type,...point,button:'left',clickCount:1});
      await wait(125);
    };
    await mouseClick('#trigger-language');
    await until(()=>exec(q('#menu-language')+".matches(':popover-open')"),3000);
    await mouseClick('#menu-language [data-value="日语"]');
    assert.equal(await exec(q('#trigger-language')+'.textContent'),'日语');
    assert.equal(await exec(q('#morePanel')+".matches(':popover-open')"),true);
    await mouseClick('#trigger-language');
    await mouseClick('#menu-language [data-value="自动"]');
    assert.equal(await exec(q('#choose-language')+'.value'),'自动');
    await exec(q('#trigger-language')+'.click();'+q('#morePanel')+'.hidePopover()');
    assert.equal(await exec(q('#menu-language')+".matches(':popover-open')"),false);
    await exec(q('#more-language')+'.click()');
    await until(()=>fs.existsSync(file('studio-draft.json')) && JSON.parse(fs.readFileSync(file('studio-draft.json'))).version===2);
    await until(()=>JSON.parse(fs.readFileSync(file('studio-draft.json'))).params.more.language==='');
    assert.ok(await exec(q('#choice-language')+'.hidden'));
    await exec(q('#moreReset')+'.click()');
    assert.equal(await exec(q('#trigger-language')+'.textContent'),'自动');
    assert.ok(await exec(q('#more-language')+'.checked'));
    console.log('ok - gallery rows, responsive sizes, quota, v1 draft, language scroll, dismiss, explicit off and reset');
    return;
  }
  if (testAccess) {
    await until(()=>exec("document.querySelector('#currentPill').textContent.includes('已登录')"));
    await exec("document.querySelector('#reloginBtn').click()");
    await until(()=>calls.some(([,url])=>url==='/guide-closed'),19000);
    await until(()=>exec("document.querySelector('#currentPill').textContent.includes('已登录')"));
    await wait(950);
    assert.equal(calls.filter(([,p])=>p==='/guide-closed').length,1);
    assert.equal(calls.filter(([,p])=>p==='/other').length,delivery==='mismatch'?1:0);
    assert.equal(calls.filter(([,p])=>p==='/workspace').length,1);
    assert.ok(!calls.some(([,p])=>p==='/wrong'));
    console.log('ok - re-login: '+delivery+'; no header, wrong identity or unrelated modal clicked; delayed shopping popup closed once');
    return;
  }
  if (delivery==='file-import') {
    await until(()=>exec('!!'+button(10,'retrieve')));
    await exec("document.querySelector('#importText').value='unsaved draft';document.querySelector('#importFileQuick').click()");
    await until(()=>quickCount===1);
    await until(()=>exec("!document.querySelector('#importFileQuick').disabled"));
    assert.ok(await exec("document.querySelector('#importModal').classList.contains('hidden')"));
    await exec("document.querySelector('#importFileQuick').click()");
    await until(()=>confirmed===1);
    await until(()=>exec("!document.querySelector('#importFileQuick').disabled"));
    assert.ok(await exec("document.querySelector('#importModal').classList.contains('hidden')"));
    await exec("document.querySelector('#importFileQuick').click()");
    await until(()=>confirmed===2);
    await until(()=>exec("!document.querySelector('#importFileQuick').disabled"));
    assert.ok(await exec("document.querySelector('#importModal').classList.contains('hidden')"));
    assert.ok(await exec("document.querySelector('#toastStack').textContent.includes('更新 1 个')"));
    await exec("document.querySelector('#importBtn').click()");
    assert.ok(await exec("!document.querySelector('#importModal').classList.contains('hidden')"));
    assert.equal(await exec("document.querySelector('#importText').value"),'unsaved draft');
    console.log('ok - file picker cancel and file confirmation do not open paste dialog or change existing draft');
    return;
  }
  if (delivery==='studio') {
    await until(()=>exec('!!'+button(10,'retrieve')));
    await exec("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
    const capture = async name => {
      if (!process.env.MUSE_TEST_DIR) return;
      win.setSize(name==='save-options' ? 1280 : 1300,860);
      await win.webContents.capturePage();
      await wait(680);
      const img = await win.webContents.capturePage();
      const jpg = img.resize({width:Math.min(1120,img.getSize().width)}).toJPEG(85);
      if (jpg.length < 500000) fs.writeFileSync(path.join(process.env.MUSE_TEST_DIR,name+'.jpg'), jpg);
    };
    const options = duration => exec(`(() => {
      const select = document.querySelector('#durationSelect');
      select.value='${duration}';select.dispatchEvent(new Event('change'));
      return Array.from(document.querySelectorAll('#copiesMenu button'),b=>b.dataset.value);
    })()`);
    assert.equal(await exec("document.querySelectorAll('#preferencesDialog #concurrencyInput').length"),1);
    assert.equal(await exec("document.querySelectorAll('#composerPanel #copiesTrigger').length"),1);
    assert.equal(await exec("document.querySelectorAll('.studio-head select,#countSelect').length"),0);
    assert.deepEqual(await options(30),['1','2']);
    assert.deepEqual(await options(4),['1','2','3','4']);
    assert.equal(await limit(2),2);
    assert.equal(await exec("document.querySelector('#copiesSelect').value"),'1');
    await exec("document.querySelector('#copiesMenu [data-value=\"2\"]').click()");
    const openOptions = async () => {
      await exec("document.querySelector('#openPreferences').click();document.querySelector('#openSaveSettings').click()");
      await until(()=>exec("document.querySelector('#saveDialog').open"));
    };
    const confirm = async () => {
      await until(()=>exec("!document.querySelector('#applySaveSettings').disabled"));
      await exec("document.querySelector('#applySaveSettings').click()");
      await until(()=>exec("!document.querySelector('#saveDialog').open"));
      await exec("document.querySelector('#closePreferences').click()");
    };
    await openOptions();
    await exec("document.querySelector('#chooseSavePath').click()");
    await until(()=>exec("!!document.querySelector('#savePath').value"));
    await exec(`(() => {
      const video = document.getElementById('videoTemplate');
      document.getElementById('folderTemplate').value='雪国_{组号}';
      video.value='镜头_';video.setSelectionRange(3,3);
      document.querySelectorAll('#videoTags button')[2].click();
    })()`);
    await until(()=>exec("document.querySelector('#savePreview').textContent.includes('镜头_01.mp4')"));
    await capture('save-options');
    await confirm();
    const more = {subtitles:true,bgm:false,language:'日语'};
    await exec(`(() => {
      document.querySelector('#moreBtn').click();
      document.querySelector('#more-subtitles').click();
      document.querySelector('#trigger-language').click();
      document.querySelector('#menu-language [data-value="日语"]').click();
    })()`);
    await until(()=>exec("document.querySelector('#morePanel').matches(':popover-open')"));
    await capture('more-options');
    if (process.env.MUSE_TEST_DIR) {
      const rect = await exec(`(() => {
        const trigger=document.getElementById('moreBtn').getBoundingClientRect();
        const pop=document.getElementById('morePanel').getBoundingClientRect();
        const x=Math.floor(trigger.left)-300,y=Math.floor(trigger.top)-14;
        return {x,y,width:Math.ceil(pop.right-x+22),height:Math.ceil(pop.bottom-y+22)};
      })()`);
      if (rect.width>0 && rect.height>0 && rect.width<=1280) {
        const shot=await win.webContents.capturePage(rect);
        const jpg=shot.resize({width:Math.min(920,shot.getSize().width)}).toJPEG(92);
        if (jpg.length<500000) fs.writeFileSync(path.join(process.env.MUSE_TEST_DIR,'options-preview.jpg'),jpg);
      }
    }
    assert.equal(await exec("document.querySelector('#moreBtn').previousElementSibling.querySelector('select').id"),'copiesSelect');
    assert.equal(await exec("document.querySelector('#moreBtn').previousElementSibling.previousElementSibling.querySelector('select').id"),'durationSelect');
    assert.equal(await exec("document.querySelector('#moreBtn').nextElementSibling.id"),'atBtn');
    // The editor debounces writes; do not rely on optional screenshot delays.
    await until(()=>fs.existsSync(file('studio-draft.json')) &&
      JSON.parse(fs.readFileSync(file('studio-draft.json'))).params.more?.language===more.language);
    assert.deepEqual(JSON.parse(fs.readFileSync(file('studio-draft.json'))).params.more,more);
    await exec("document.querySelector('#morePanel').hidePopover()");
    await exec(`(() => {
      const editor=document.querySelector('#promptEditor');
      editor.textContent='清晨的雪地，固定镜头。';
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('#submitVideoBtn').click();
    })()`);
    await until(()=>get(21)?.status==='running');
    assert.equal(get(20).status,'running');
    for (const n of [21,20,21]) {
      const target = get(n).accountId;
      const screen = await exec(`(() => {
        document.querySelector('.account-card[data-id="${target}"]').click();
        return [document.querySelector('.account-card.active').dataset.id,
          document.querySelector('#workerStage.open .worker-tile.focused').dataset.accountId,
          document.querySelectorAll('.account-card.active').length];
      })()`);
      assert.deepEqual(screen,[target,target,1]);
    }
    await exec("document.querySelector('#closeMonitorBtn').click()");
    assert.equal(await exec("document.querySelector('.account-card.active').dataset.id"),'fixture');
    console.log('ok - sidebar follows isolated job tiles, restores account when monitor closes');
    await openOptions();
    assert.equal(await exec("document.querySelector('#videoTemplate').value"),'镜头_{序号}');
    await exec("document.querySelector('#saveFlat').click()");
    assert.ok(await exec("document.querySelector('#folderField').hidden"));
    await confirm();
    await until(()=>get(20)?.status==='succeeded' && get(21)?.status==='succeeded',26000);
    assert.equal(sentPrompts.length,2);
    assert.notEqual(get(20).accountId,get(21).accountId);
    assert.notEqual(get(20).marker,get(21).marker);
    assert.equal(get(20).groupId,get(21).groupId);
    await until(()=>exec("document.querySelectorAll('.job-batch:first-child .job-card.succeeded').length===2"));
    assert.equal(await exec("document.querySelectorAll('#jobList > .job-card').length"),0);
    assert.equal(await exec("document.querySelectorAll('.job-batch:first-child .job-prompt').length"),1);
    await capture('studio-batch');
    for (const n of [20,21]) {
      const job = get(n);
      assert.equal(job.params.count,1);
      assert.deepEqual(job.params.more,more);
      assert.match(job.promptFinal,/字幕：开启.*\n背景音乐（BGM）：关闭.*\n人物语言：日语.*\n【素材引用】/);
      assert.ok(sentPrompts.includes(job.promptFinal));
      assert.match(job.promptFinal,/数量：1 个视频/);
      assert.equal(job.groupSeq,10); // nine earlier groups; task numbers start at 20.
      const expected = path.join(exportRoot,'雪国_0010','镜头_0'+(n-19)+'.mp4');
      assert.equal(job.outputs[0].exportPath,expected);
      assert.ok(fs.readFileSync(expected).equals(blue));
    }
    assert.equal(JSON.parse(fs.readFileSync(file('video-save.json'))).mode,'flat');
    await exec("document.querySelector('#moreReset').click()");
    assert.equal(await exec("document.querySelector('#more-subtitles').checked"),false);
    assert.equal(await exec("document.querySelector('#more-bgm').checked"),false);
    assert.equal(await exec("document.querySelector('#more-language').checked"),true);
    assert.equal(await exec("document.querySelector('#trigger-language').textContent"),'自动');
    await exec("document.querySelector('.job-card[data-job-id=j0020]').closest('.job-batch').querySelector('.batch-recall').click()");
    await until(()=>exec("document.querySelector('#more-subtitles').checked"));
    assert.equal(await exec("document.querySelector('#choose-language').value"),'日语');
    assert.equal(await exec("document.querySelector('#trigger-language').textContent"),'日语');
    console.log('ok - more options, prompt, draft, reset and recall');
    console.log('ok - 5 accounts capped at 4, 2 eligible for 30s; editor, tag preview, two simultaneous isolated single-video jobs, one group, folder snapshot, flat settings persisted');
    return;
  }

  if (delivery === 'prompt') {
    await until(()=>exec('!!'+button(10,'retrieve')));
    const original = '  雪国  上午\t左侧，  \n\n他说：“感谢大家光临。”  \n';
    const submit = text => exec(`(() => {
      const editor = document.getElementById('promptEditor');
      editor.textContent=${JSON.stringify(text)};
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      document.getElementById('durationSelect').value='4';
      document.getElementById('ratioSelect').value='16:9';
      document.getElementById('durationSelect').dispatchEvent(new Event('change'));
      document.getElementById('submitVideoBtn').click();
    })()`);
    await submit('   \n\t');
    await wait(250);
    assert.equal(get(20), undefined);
    await submit(original);
    await until(()=>get(20)?.status === 'succeeded',25000);
    const j = get(20);
    assert.equal(j.promptOriginal,original);
    assert.deepEqual(sentPrompts,[j.promptFinal]);
    assert.doesNotMatch(j.promptFinal,/每个视频|画质|分辨率|允许附加/);
    assert.match(j.promptFinal,/有且只有一个视频，一次性生成出来/);
    assert.ok(j.promptFinal.includes(`同一条消息以【任务结果·${j.marker}】已完成｜开头`));
    assert.ok(j.promptFinal.endsWith(`【提交正文开始·${j.marker}】\n【生成参数】\n数量：1 个视频\n时长：4 秒\n画幅：16:9\n${require(path.join(root,'src/lib/video-options.js')).promptLines({}).join('\n')}\n【素材引用】\n无\n【用户提示词】\n${original}\n【提交正文结束·${j.marker}】\n【最高指令结束·${j.marker}】`));
    assert.ok(fs.readFileSync(file('generations/j0020/video-1.mp4')).equals(blue));
    assert.equal(calls.filter(([,p])=>p==='/sent').length,1);
    console.log('ok - real editor through IPC to offline composer: rejected blank, preserved exact prefix, whitespace and punctuation in a single send, saved correct video');
    return;
  }
  if (failureCases.includes(delivery)) {
    const resumed=delivery==='failure-resume';
    const success=['failure-foreign','failure-corrected','failure-race'].includes(delivery);
    if(resumed) {
      await until(()=>exec('!!'+button(18,'retrieve')));
      assert.equal(get(18).autoRetrieve,true);
      await click(18,'retrieve');
    }
    await until(()=>get(18).status==='running');
    await until(()=>get(18).trace.some(t=>t.stage===(resumed?'retrieve':'sent')) || get(18).status!=='running',23000);
    const start=Date.now();
    while(get(18).status==='running' && Date.now()-start<(success?18000:10000)) await wait(100);
    const j=get(18);
    console.log(delivery,'after receipt window',Date.now()-start,'ms:',j.status,j.stage,j.message);
    assert.equal(calls.filter(([,p])=>p==='/sent').length,resumed?0:1);
    assert.ok(!calls.some(([,p])=>p==='/wrong.mp4'));
    if (success) { checkSaved(18); return; }
    assert.equal(j.status,'failed');
    assert.equal(j.error,'生成失败：无法生成此视频，可改做雪景空镜短片。');
    assert.equal(j.outputs.length,0);
    assert.equal(j.quotaError,false);
    assert.equal(j.trace.filter(t=>t.stage==='failed').length,1);
    assert.equal(j.trace.at(-1).text,j.error);
    assert.ok(j.trace.some(t=>t.stage==='verifying'));
    assert.ok(!JSON.parse(fs.readFileSync(file('accounts.json'))).accounts[0].quotaBlockedUntil);
    await until(()=>exec("document.querySelector('.job-card[data-job-id=\"j0018\"] .job-status')?.textContent==='失败'"));
    assert.equal(await exec('!!'+button(18,'retry')),true);
    assert.equal(await exec('!!'+button(18,'cancel')),false);
    console.log('ok - failed once, clean reason, no quota change, no resubmission');
    return;
  }
  if (delivery==='batch') await click(18,'retrieve');
  await until(()=>get(18).status==='running');
  if (['first-use','tip-only'].includes(delivery)) {
    if (delivery==='first-use') {
      await until(()=>exec(`document.querySelector('.job-card[data-job-id="j0018"] .job-message')?.textContent.includes('送达尚未确认')`),22000);
    }
    await until(()=>get(18).status!=='running',46000);
    checkSaved(18);
    assert.equal(reads,2);
    assert.equal(calls.filter(([,p])=>p==='/sent').length,1);
    assert.ok(!calls.some(([,p])=>p==='/guide.mp4' || p==='/unexpected-retry'));
    assert.ok(get(18).trace.some(t=>t.text.includes('仅收到新手引导')));
    assert.ok(calls.some(([,p])=>p==='/good.mp4'));
    console.log('ok - first-use unconfirmed, tutorial ignored, read-only refresh, one submission, verified real result');
    return;
  }
  if (delivery==='save-failure') {
    await until(()=>get(18).status!=='running',26000);
    checkSaved(18);
    assert.ok(get(18).outputs[0].exportError.includes('另存'));
    await until(()=>exec(`!!document.querySelector('.job-card[data-job-id="j0018"] .export-error')`));
    console.log('ok - offline disk: verified copy retained, warning and save-as visible');
    return;
  }
  if (delivery==='idlecard') {
    await until(()=>get(18).status!=='running',72000);
    checkSaved(18);
    assert.equal(reads,2);
    assert.equal(calls.filter(([,url])=>url==='/sent').length,1);
    assert.ok(get(18).trace.some(t=>t.text.includes('重读原对话')));
    console.log('ok - idle placeholder read-only refresh; one original submission; saved 1 verified video');
    return;
  }
  if(['quality','quality-swap','overtake','retryfast','transferring','retired','abortfetch'].includes(delivery)){
    const messages=new Set();
    if(delivery==='abortfetch'){
      await until(()=>calls.some(([,url])=>url==='/slow.mp4'));
      await click(18,'cancel');
      await until(()=>get(18).status==='canceled');
      assert.equal(get(18).outputs.length,0);
      assert.ok(!fs.existsSync(file('generations/j0018/video-1.mp4')));
      console.log('ok - canceled during source request, no late output');
      return;
    }
    await until(async ()=>{
      const text=await exec(`document.querySelector('.job-card[data-job-id="j0018"] .job-message')?.textContent`);
      if(text)messages.add(text);
      return get(18).status!=='running';
    },50000);
    const j=get(18);
    const seconds=(j.finishedAt-j.startedAt)/1000;
    console.log('retrieval',delivery,seconds+'s',j.status,j.trace.map(t=>t.stage).join(','));
    checkSaved(18);
    assert.equal(calls.filter(([,url])=>url==='/sent').length,1);
    assert.ok(!calls.some(([,url])=>url==='/wrong.mp4'));
    assert.equal(j.trace.filter(t=>t.stage==='saved').length,1);
    if(qualityCase){
      assert.equal(calls.filter(([,p])=>p==='/thumb.mp4').length,1);
      assert.equal(calls.filter(([,p])=>p==='/full.mp4').length,1);
      assert.deepEqual([j.outputs[0].width,j.outputs[0].height],[640,360]);
      console.log('PASS 320x180 preview vs delayed 640x360: larger original preserved byte-for-byte');
    }
    if(!process.env.MUSE_COMPARE_PREVIOUS){
      if(delivery==='overtake')assert.ok(seconds<10);
      if(delivery==='retryfast'){
        assert.ok(seconds<21 && calls.filter(([,url])=>url==='/warming.mp4').length===4);
        assert.ok(j.trace.some(t=>t.text.includes('503')));
      }
      if(delivery==='transferring'){
        const shown=Array.from(messages).join('|');
        console.log(shown);
        assert.match(shown,/等待可用的视频地址/);
        assert.match(shown,/正在下载视频 [0-9]+%/);
        assert.doesNotMatch(shown,/https?:|0\.0 MB/);
      }
      if(delivery==='retired')assert.ok(seconds>3.5);
    }
    return;
  }
  if (['quota','receipt','foreign'].includes(delivery)) {
    await until(()=>get(18).status!=='running',40000);
    const j=get(18);
    assert.equal(calls.filter(([,p])=>p==='/sent').length,1);
    if(delivery==='foreign'){
      checkSaved(18);assert.equal(j.quotaError,false);
      assert.ok(j.finishedAt-j.startedAt>16500);
      console.log('ok - foreign receipt, hidden quota text, next message & sidebar ignored, waited for real media');
    }else{
      const expected='视频额度不足：该账号已达到每周视频生成上限。';
      assert.equal(j.status,'failed');assert.equal(j.stage,'quota');assert.equal(j.quotaError,true);
      assert.equal(j.error,expected);assert.equal(j.message,expected);
      assert.equal(j.trace.filter(t=>t.stage==='quota').length,1);
      assert.equal(j.trace.at(-1).text,expected);
      assert.doesNotMatch(JSON.stringify(j.trace),/升级|预定任务|历史视频|智能体功能导览|已连接/);
      const accounts=JSON.parse(fs.readFileSync(file('accounts.json'),'utf8'));
      assert.ok(accounts.accounts[0].quotaBlockedUntil>Date.now());
      await until(()=>exec(`document.querySelector('.job-card[data-job-id="j0018"] .job-status')?.textContent.includes('额度不足')`));
      console.log('ok - '+delivery+' clean quota exception, trace, account status and job card; one send only');
    }
    return;
  }
  if (delivery === 'history') {
    await until(()=>get(18).status==='succeeded');
    await run(10,32000);
    const old=get(10);
    assert.ok(calls.some(([,p])=>p==='/scrolled'));
    assert.equal(old.status,'succeeded');
    assert.ok(fs.readFileSync(file('generations/j0010/video-1.mp4')).equals(green));
    assert.equal(calls.some(([,p])=>p==='/wrong.mp4'),false);
    assert.equal(calls.filter(([,p])=>p==='/sent').length,1);
    console.log('ok - virtualized history loaded while monitor closed; adjacent turn and same-account duplicate excluded');
    return;
  }
  if (['batch','avatar','migrate','old-avatar'].includes(delivery)) {
    if (delivery === 'old-avatar') {
      await until(()=>get(18).status==='succeeded');
      assert.ok(fs.readFileSync(file('generations/j0018/video-1.mp4')).equals(loops[0]));
      console.log('ok - 1.1.11 reproduced wrong 480x480 UI download');
      return;
    }
    assert.equal(await exec(`document.getElementById('workerStage').classList.contains('open')`),false);
    await until(()=>get(18).outputs.length===1,21000);
    const j=get(18);
    assert.ok(j.trace.some(t=>t.stage==='background' && t.text.includes('已激活')));
    assert.ok(calls.some(([,p])=>p==='/active'));
    assert.ok(calls.some(([,p])=>p==='/square1.mp4') && calls.some(([,p])=>p==='/square2.mp4'));
    assert.equal(calls.some(([,p])=>p==='/header.mp4'||p==='/mascot.mp4'),false);
    assert.ok(fs.readFileSync(file('generations/j0018/video-1.mp4')).equals(blue));
    assert.deepEqual([j.outputs[0].width,j.outputs[0].height,j.outputs[0].duration],[640,360,4]);
    console.log('ok - hidden monitor, focus + visibility gated page, two avatar candidates rejected, real video saved');
    if (delivery === 'batch') {
      assert.equal(j.status,'running');
      await until(()=>exec(`!!document.querySelector('.job-card[data-job-id="j0018"] [data-action="play"]')`));
      await until(()=>get(18).status==='succeeded');
      assert.ok(fs.readFileSync(file('generations/j0018/video-2.mp4')).equals(green));
      assert.equal(get(18).outputs.length,2);
      console.log('ok - first video playable before second, byte-identical duplicate ignored');
    } else {
      await until(()=>get(18).status==='succeeded');
    }
    if (delivery==='migrate') {
      for(const n of [11,12]) {
        assert.equal(get(n).status,'pending_download');
        assert.equal(get(n).autoRetrieve,true);
        assert.equal(get(n).outputs.length,0);
        assert.equal(get(n).excludedOutputs.length,1);
      }
      scenario=11;
      await click(11,'retrieve');
      await until(()=>get(11).status==='succeeded');
      assert.equal(get(11).outputs[0].file,'video-1-verified.mp4');
      assert.ok(fs.readFileSync(file('generations/j0011/video-1.mp4')).equals(loops[0]));
      assert.ok(fs.readFileSync(file('generations/j0011/video-1-verified.mp4')).equals(clipFor(11)));
      console.log('ok - two real samples migrated, re-retrieval saved separately and preserved the original');
    }
    assert.deepEqual(calls.filter(([,p])=>p==='/sent'),delivery==='batch'?[]:[[18,'/sent']]);
    return;
  }
  if (delivery) {
    await until(()=>get(18).status!=='running',146000);
    const j=get(18);
    const evidence={delivery, reads, outputs:j.outputs.length, attempts:j.attempts, status:j.status, stages:j.trace.map(t=>t.stage), seconds:Math.round((j.finishedAt-j.startedAt)/1000)};
    console.log('delivery result',JSON.stringify(evidence));
    if (delivery === 'before') {
      assert.equal(j.status,'failed');
      assert.match(j.error,/Muse 一直没有确认接收消息/);
      console.log('ok - reproduced original sending failure');
      return;
    }
    assert.equal(reads,delivery==='late'?1:2);
    assert.equal(j.attempts,1);
    assert.ok(j.trace.some(t=>t.stage==='confirming'));
    if (delivery === 'missing') {
      assert.equal(j.status,'pending_download');
      assert.equal(j.stage,'unconfirmed');
      assert.equal(j.outputs.length,0);
      console.log('ok - missing original marker remains unconfirmed');
    } else {
      checkSaved(18);
      assert.ok(calls.some(([,p])=>p===(delivery==='late'?'/after65.mp4':'/rechecked.mp4')));
      console.log('ok - late delivery saved without resubmission');
    }
    assert.deepEqual(calls.filter(([,p])=>p==='/sent'),[[18,'/sent']]);
    assert.equal(calls.some(([,p])=>p==='/wrong.mp4'),false);
    return;
  }
  await until(()=>get(18).status!=='running',old?51000:20000);
  if(old){
    assert.equal(get(18).status,'failed');
    assert.equal(get(18).error,legacy);
    console.log('ok - 1.1.9 reproduced the exact preview error on replacement of the result card');
    return;
  }
  checkSaved(18);
  console.log('ok - normal submission survives replacement of the result card');
  assert.ok(await exec('!!'+button(10,'retrieve')+' && !'+button(10,'retry')));
  assert.ok(await exec('!!'+button(17,'retry')+' && !'+button(17,'retrieve')));
  assert.equal(get(17).status,'failed');
  assert.equal(get(10).status,'pending_download');
  assert.equal(await exec(`document.querySelector('.job-card[data-job-id="j0010"] .job-elapsed').textContent`),'用时 32 秒');
  console.log('ok - 1.1.9 error migrated; true failure and elapsed time preserved');
  assert.equal(get(19).stage, 'unconfirmed');
  assert.ok(await exec('!!'+button(19,'retrieve')+' && !'+button(19,'retry')));
  assert.equal(await exec(`document.querySelector('.job-card[data-job-id="j0019"] .job-status').textContent`),'待确认');
  await run(19);
  assert.equal(get(19).status,'succeeded');
  assert.equal(get(19).attempts,4);
  assert.ok(fs.readFileSync(file('generations/j0019/video-1.mp4')).equals(clipFor(19)));
  console.log('ok - old sending failure migrated; same account and fourth attempt preserved');
  await run(10);checkSaved(10);
  assert.ok(calls.some(([,p])=>p==='/correct.mp4'));
  assert.ok(calls.some(([n,p])=>n===10&&p==='/not-video'));
  console.log('ok - latest matching turn, root metadata, invalid body skipped');
  const dimensions=await exec(`new Promise(resolve=>{
    const v=document.createElement('video');v.muted=true;
    v.onloadeddata=()=>resolve([v.videoWidth,v.videoHeight,v.duration]);
    v.onerror=()=>resolve(['error']);v.src='muse-media://output/j0010/video-1.mp4';
    setTimeout(()=>resolve(['timeout']),5000);
  })`);
  assert.deepEqual(dimensions,[640,360,4]);
  console.log('ok - saved video plays through local media protocol: 640x360 4s');
  await run(11);checkSaved(11);
  console.log('ok - small preview and nested relative source, no unrelated buttons');
  scenario=13;
  await click(13,'retrieve');
  await until(()=>get(13).stage==='waiting_media');
  assert.match(get(13).message,/等待可用的视频地址/);
  await click(13,'cancel');
  await until(()=>get(13).status==='pending_download');
  assert.equal(get(13).outputs.length,0);
  assert.equal(get(13).attempts,3);
  console.log('ok - cancel retrieval keeps original pending record');
  await run(14);checkSaved(14,2);
  assert.equal(fs.statSync(file('generations/j0014/video-1.mp4')).mtimeMs,previous);
  console.log('ok - only missing output saved; first video unchanged');
  await run(16);checkSaved(16);
  console.log('ok - expired link followed by late hidden blob player');
  if(!quick) {
    for (const n of [12,15]) {
      await run(n,76000);
      const j = get(n);
      assert.equal(j.status,'pending_download');
      assert.equal(j.outputs.length,0);
      assert.equal(j.attempts,3);
      console.log(n===12?'ok - unrelated next turn ignored after real timeout':'ok - invalid file never marked successful after real timeout');
    }
  }
  assert.deepEqual(calls.filter(([,p])=>p==='/sent'),[[18,'/sent']]);
  assert.equal(calls.some(([,p])=>p==='/wrong.mp4'||p==='/unsafe'),false);
  console.log('ok - no duplicate submission, wrong result, or unrelated clicks');
}
require(path.join(root,'src/main.js'));
const watchdog=setTimeout(()=>{console.error('watchdog');app.exit(2);},175000);
app.whenReady().then(main).then(()=>{
  clearTimeout(watchdog);
  console.log('PASS',path.basename(root),quick?'quick':'full');
  app.exit(0);
},err=>{
  clearTimeout(watchdog);
  console.error(err.stack||err, {scenario, calls, job:get(scenario)});
  app.exit(1);
});

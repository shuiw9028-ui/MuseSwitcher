(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const videoOptions = window.museApp?.videoOptions;
  const STEP_ORDER = ['open', 'email', 'password', 'method', 'code', 'done'];
  const AVATAR_GRADIENTS = [
    'linear-gradient(145deg, #8a7bf4, #6553db)',
    'linear-gradient(145deg, #7f91f3, #5b6fd6)',
    'linear-gradient(145deg, #a48bf2, #7b63d8)',
    'linear-gradient(145deg, #6fb9ee, #4b8bc9)',
    'linear-gradient(145deg, #ee9a89, #cf6b5c)',
    'linear-gradient(145deg, #62d1af, #2d9c83)',
    'linear-gradient(145deg, #edbb6d, #c3853e)',
    'linear-gradient(145deg, #e798c1, #c06195)',
  ];
  const ICONS = {
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M7 7l1 12.2a2 2 0 0 0 2 1.8h4a2 2 0 0 0 2-1.8L17 7"/><path d="M10 11v5M14 11v5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    video: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 8 6 4-6 4V8Z"/></svg>',
    audio: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6l10-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
    save: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4"/><path d="M5 19h14"/></svg>',
    folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2.5 2.5 0 0 1-2.5-2.5v-8Z"/></svg>',
    trace: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14M5 12h9M5 18h6"/></svg>',
    retry: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>',
    monitor: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="13" rx="2"/><path d="M8 21h8M12 18v3"/></svg>',
    expand: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/></svg>',
    shrink: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h5V4M9 9 3.5 3.5M20 15h-5v5M15 15l5.5 5.5"/></svg>',
    image: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.4"/><path d="m5 17 4.5-4.5 3.2 3.2L16 12l4 4"/></svg>',
    recall: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h2M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>',
  };
  let workshop='video', agentMode=false, rooms;
  // Preserve both media drafts while the chat workspace is in front.
  const roomFor=id=>rooms?.activeFor(id);
  const isPicture=job=>job?.params?.kind==='image';
  const kindOf=job=>isPicture(job)?'image':'video';
  const mediaLabel=job=>isPicture(job)?'图片':'视频';
  const modeKey=kind=>kind==='image'?'imageAutoMode':'autoMode';
  const quotaKey=kind=>kind==='image'?'imageQuotaBlockedUntil':'quotaBlockedUntil';
  const limitKey=kind=>kind==='image'?'imageConcurrency':'concurrency';
  const studioView=()=>agentMode?'agent':workshop==='image'?'images':'studio';
  const currentView=()=>state.view==='studio'?studioView():state.view;
  const drafts={video:null,image:null};
  const blankHistory=()=>({activeId:'default',files:[{id:'default',name:'未命名文件'}]});
  const histories={video:blankHistory(),image:blankHistory()};
  const blankDraft=kind=>({assets:[],promptTokens:[],params:{...(kind==='image'?{kind}:{}),ratio:kind==='image'?'1:1':'16:9',count:1}});
  const imageError='图像模式只支持图片参考，最多 10 张';
  const allowedImages=items=>items.length<=10 && items.every(a=>a.type==='image');
  const ASSET_LIMITS = { image: 20, video: 5, audio: 5 };
  const ASSET_LABEL = { image: '图片', video: '视频', audio: '音频' };
  const ASSET_TYPE_ORDER = ['image', 'video', 'audio'];
  const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif']);
  const JOB_STATUS_LABEL = {
    queued: '排队中',
    running: '生成中',
    succeeded: '已完成',
    pending_download: '待取回',
    failed: '失败',
    canceled: '已取消',
  };
  let openUiSelectRoot = null;

  const state = {
    info: null,
    accounts: [],
    activeId: null,
    settings: { autoLogin: true, autoMode: false, view: '', concurrency: 2, imageConcurrency:2, guideMutedOn: '' },
    copiesMax: -1,
    search: '',
    webview: null,
    generation: 0,
    pageMode: '',
    mode: 'idle',
    autoAttempted: false,
    startingLogin: false,
    ui: new Map(),
    progress: { step: 'open', message: '', hideTimer: null },
    failure: null,
    pendingDeleteId: null,
    importing: false,
    watchdog: null,
    suppressReadyToast: false,
    isInitialSwitch: false,
    autoHintShown: false,
    initialized: false,
    suppressScheduling: false,
    accountRefreshBusy: false,
    view: 'accounts',
    jobs: [],
    jobsSelected: new Set(),
    jobFilter: '',
    get history(){return histories[workshop];},
    workers: new Map(),
    loginTasks: new Map(),
    loginBatch: { total: 0, done: 0, ok: 0, failed: 0 },
    studio: {
      assets: [],
      activeTab: 'all',
      params: { ratio: '16:9', count: 1, duration: 30 },
      mention: { open: false, index: 0, items: [], range: null, removeAt: null },
      draggingAssetId: null,
      dragDepth: 0,
      fileQueue: Promise.resolve(),
      submitting: false,
      monitorOpen: false,
      monitorDismissed: false,
      focusedWorkerId: null,
      selectedWorkerId: null,
      draftLoaded: false,
      draftSaveTimer: null,
    },
    currentVideo: null,
    currentTraceJobId: null,
    pendingLocate: null,
    jobTicker: null,
    accountRefresher: null,
  };

  function currentAccount() {
    return state.accounts.find((account) => account.id === state.activeId) || null;
  }

  function letterFor(account) {
    const text = String((account && account.email) || '').trim();
    const match = text.match(/[a-z0-9\u4e00-\u9fff]/i);
    return (match ? match[0] : 'M').toUpperCase();
  }

  function gradientFor(account) {
    const text = String((account && account.email) || 'muse');
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
  }

  function applyAvatar(el, account) {
    if (!el) return;
    if (!account) {
      el.textContent = 'M';
      el.style.background = 'linear-gradient(145deg, #8a7bf4, #6553db)';
      return;
    }
    el.textContent = letterFor(account);
    el.style.background = gradientFor(account);
  }

  function accountUi(id) {
    return state.ui.get(id) || null;
  }

  function workerForAccount(accountId) {
    for (const worker of state.workers.values()) {
      if (worker && (!worker.finished || worker.manualPage) && worker.accountId === accountId) return worker;
    }
    return null;
  }

  function quotaBlocked(account, kind=workshop) {
    return !!account?.manualQuotaBlocked || Number(account?.[quotaKey(kind)] || 0) > Date.now();
  }

  const markLabels={mild:'轻度',moderate:'中度',severe:'重度'};
  const markTags=['额度不足','时长异常','生成失败','取回异常','登录异常','送达异常','其他异常'];
  function markPaused(account){return account?.manualMark?.level==='severe';}
  function lowerPriority(account){return account?.manualMark?.level==='moderate';}

  async function setQuotaFlag(id,blocked) {
    const result=typeof blocked==='boolean'
      ? await window.museApp.setManualQuota(id,blocked)
      : await window.museApp.setManualMark(id,blocked);
    if (!result?.ok) throw new Error(result?.error || '无法更新额度标记');
    const current=state.accounts.find(a=>a.id===id);
    if (current) {
      current.manualQuotaBlocked=result.manualQuotaBlocked;
      current.manualMark=result.manualMark;
      current.quotaBlockedUntil=result.quotaBlockedUntil;
    }
    renderAccountList();
    renderStudioSummary();
    scheduleJobs();
    return {id,manualQuotaBlocked:result.manualQuotaBlocked,quotaBlockedUntil:result.quotaBlockedUntil,
      quotaBlocked:quotaBlocked(result,'video')};
  }

  function openQuotaDialog(id) {
    const account=state.accounts.find(a=>a.id===id);
    if (!account) return;
    const dialog=$('quotaDialog'), confirm=$('quotaConfirm');
    const mark=account.manualMark;
    const chosen=new Set(mark?.tags||[]);
    const auto=Number(account[quotaKey(workshop)])>Date.now();
    const custom=$('markCustom'),fields=$('markFields'),clear=$('markClear');
    $('quotaAccount').textContent=account.email;
    $('quotaAutomatic').textContent=auto
      ? 'Muse 提示额度不足，自动暂停至 '+formatDateTime(account[quotaKey(workshop)])+'。清除标注不会解除此限制。':'';
    const choices=$('markTags');
    const currentTags=()=>[...new Set([...chosen,custom.value.trim()].filter(Boolean))];
    const level=()=>fields.querySelector('input[name=markLevel]:checked').value;
    const refresh=()=>{
      const tags=currentTags();
      confirm.disabled=!tags.length;
      const paused=tags.includes('额度不足');
      $('quotaHelp').textContent=paused?'标记额度不足后，无论等级均暂停新任务。已提交任务仍可取回。':
        level()==='severe'?'已提交任务正常继续，仍可查看和取回成片。':
        level()==='moderate'?'其他可用账号优先。不会中断正在运行的任务。':
        '仅显示提醒，不影响分配。标注保存在本机，需手动清除。';
    };
    const extra=[...chosen].find(t=>!markTags.includes(t));
    custom.value=extra||'';
    if(extra)chosen.delete(extra);
    choices.replaceChildren(...markTags.map(tag=>{
      const b=makeEl('button','',tag);
      b.type='button';b.dataset.tag=tag;
      b.setAttribute('aria-pressed',String(chosen.has(tag)));
      b.onclick=()=>{
        if(chosen.has(tag))chosen.delete(tag);else chosen.add(tag);
        b.setAttribute('aria-pressed',String(chosen.has(tag)));
        refresh();
      };
      return b;
    }));
    fields.querySelector('input[value="'+(mark?.level||'mild')+'"]').checked=true;
    fields.oninput=refresh;
    const lock=busy=>{
      fields.disabled=clear.disabled=$('quotaClose').disabled=$('quotaCancel').disabled=busy;
      if(busy)confirm.disabled=true;else refresh();
    };
    clear.hidden=!mark;
    dialog.oncancel=e=>{if(fields.disabled)e.preventDefault();};
    $('quotaCancel').onclick=$('quotaClose').onclick=()=>dialog.close();
    const save=async value=>{
      if(fields.disabled)return;
      lock(true);
      try{
        await setQuotaFlag(id,value);
        dialog.close();
        toast(value?'账号标注已保存':auto?'标注已清除，自动额度限制仍有效':'账号标注已清除','success');
      }catch{ lock(false);$('quotaHelp').textContent='保存失败，请重试。';return; }
      lock(false);
    };
    clear.onclick=()=>save(null);
    confirm.onclick=()=>save({tags:currentTags(),level:level()});
    lock(false);
    dialog.showModal();
  }

  // Sort a display projection only. Worker selection and account storage have
  // separate ordering rules. Group peers keep their original relative order.
  function statusFor(account, last, duration) {
    const room=roomFor(account.id);
    if(room)return {rank:1.5,dot:'purple',label:room.closeRequest?'待结束确认':'Agent 对话中',meta:'任务组 '+String(room.seq).padStart(4,'0')};
    const worker = workerForAccount(account.id);
    const ui = accountUi(account.id);
    if (worker && !worker.manualPage) {
      if (worker.retrieveOnly || MEDIA_STAGES.has(worker.stage) || worker.stage==='waiting_more')
        return {rank:2, dot:'blue', label:'取回中'};
      return {rank:1, dot:'purple', label:'生成中'};
    }
    if (quotaBlocked(account)) return {rank:8, dot:'gray', label:'额度不足'};
    if (markPaused(account)) return {rank:7,dot:'gray',label:'已暂停'};
    if (ui?.status==='failed') return {rank:6, dot:'red', label:'登录失败'};
    if (state.loginTasks.has(account.id)) return {rank:3, dot:'purple', label:'登录中'};
    if (worker?.manualPage) return {rank:3,dot:'purple',label:'手动对话'};
    if (account.hasPassword===false) return {rank:7, dot:'gray', label:'缺少登录信息'};
    if (!account.hasSession && !state.settings.autoLogin) return {rank:6, dot:'amber', label:'未登录'};
    if (workshop==='video' && account.modelLimited && duration>10) return {rank:7, dot:'gray', label:'时长受限',meta:'最多 10 秒'};
    if (last?.status==='failed' && !last.quotaError) return {rank:5, dot:'red', label:'上次生成失败'};
    if (last?.status==='pending_download') return {rank:4,dot:'amber',label:last.stage==='unconfirmed'?'待确认':'待取回'};
    if (workshop==='video' && account.modelLimited) return {rank:0, dot:'gray', label:'时长受限', meta:'最多 10 秒'};
    return {rank:0, dot:account.hasSession?'green':'', label:account.hasSession?'已登录':'未登录'};
  }

  // Opening the account webview is navigation, not a change in availability.
  // Keep the row's business priority even while its page is loading.
  function accountRow(account, last, duration) {
    const row=statusFor(account,last,duration);
    if (roomFor(account.id) || state.view!=='accounts' || account.id!==state.activeId || quotaBlocked(account) || markPaused(account) ||
        workerForAccount(account.id) || state.loginTasks.has(account.id)) return row;
    if (state.mode==='loading') return {...row,dot:'purple',label:'加载中'};
    if (state.mode==='logging') return {...row,dot:'purple',label:'登录中'};
    if (state.mode==='manual') return {...row,dot:'amber',label:'待登录'};
    return row;
  }

  function typeCounts(assets = state.studio.assets) {
    const counts = { image: 0, video: 0, audio: 0 };
    for (const asset of assets) {
      if (counts[asset.type] !== undefined) counts[asset.type]++;
    }
    return counts;
  }

  function assetLabelMap(assets = state.studio.assets) {
    const counters = { image: 0, video: 0, audio: 0 };
    const map = new Map();
    for (const asset of assets) {
      if (counters[asset.type] === undefined) continue;
      counters[asset.type]++;
      map.set(asset.id, `${ASSET_LABEL[asset.type]}${counters[asset.type]}`);
    }
    return map;
  }

  function groupedAssets(assets = state.studio.assets) {
    const out = [];
    for (const type of ASSET_TYPE_ORDER) {
      for (const asset of assets) {
        if (asset.type === type) out.push(asset);
      }
    }
    return out;
  }

  function formatClock(ts) {
    if (!ts) return '—';
    try {
      return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '—';
    }
  }

  function formatDateTime(ts) {
    if (!ts) return '—';
    try {
      return new Date(ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '—';
    }
  }

  function formatElapsed(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    if (total < 60) return `${total} 秒`;
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    if (minutes < 60) return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `${hours} 小时 ${rest} 分`;
  }

  function formatVideoDuration(seconds) {
    const value = Number(seconds) || 0;
    if (!value) return '';
    return `${value.toFixed(value >= 10 ? 0 : 1)} 秒`;
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  }

  function jobRequestedCount(job) {
    return Math.max(1, Math.floor(Number(job && job.params && job.params.count) || 1));
  }

  function durationWarning(job) {
    return job.status === 'succeeded' && job.stage === 'duration_mismatch';
  }

  function jobIsPartial(job) {
    return job && job.status === 'succeeded' && Array.isArray(job.outputs) && job.outputs.length > 0 && job.outputs.length < jobRequestedCount(job);
  }

  /* ------------------------------------------------------------ render */

  function renderAll() {
    renderView();
    renderCurrent();
    renderAccountList();
    renderNavControls();
    const hasWeb = !!state.webview;
    $('webShell').classList.toggle('has-web', hasWeb);
    $('emptyState').classList.toggle('hidden', hasWeb);
    renderStudioSummary();
    renderAssetCounts();
    renderJobs();
    renderNavControls();
  }

  function renderView() {
    const inStudio = state.view === 'studio';
    const image=workshop==='image';
    const title=image?'图片':'视频';
    $('openMonitorBtn').title='查看视频和图像的实时任务';
    document.body.classList.toggle('image-workshop',image&&!agentMode);
    document.body.classList.toggle('agent-workshop',agentMode&&inStudio);
    $('modeSelect').value=agentMode?'agent':workshop;
    syncUiSelect($('modeSelect'));
    $('promptDialogTitle').textContent=title+'提示词';
    $('promptEditor').setAttribute('aria-label',title+'提示词');
    $('promptEditor').dataset.placeholder=image?'描述想生成的图片，输入 @ 引用参考图':'描述你想生成的画面，输入 @ 引用素材';
    $('assetFileInput').accept=image?'image/*':'image/*,video/*,audio/*';
    $('imageLimit').hidden=!image;
    document.body.classList.toggle('view-studio', inStudio);
    const managing = state.view === 'library';
    document.body.classList.toggle('view-accounts', state.view === 'accounts');
    document.body.classList.toggle('view-library', managing);
    $('libraryView').classList.toggle('hidden', !managing);
    assetLibrary?.setManaged(managing);
    $('studioView').classList.toggle('hidden', !inStudio);
    for (const tab of $('viewTabs').querySelectorAll('.view-tab')) {
      const active = tab.dataset.view==='studio' ? inStudio : tab.dataset.view === currentView();
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-pressed', String(active));
    }
    if (state.studio.monitorOpen) {
      $('closeMonitorBtn').textContent = inStudio ? '返回创作工坊' : '关闭画面';
    }
  }

  function setPill(kind, text) {
    const pill = $('currentPill');
    pill.className = `status-pill ${kind}`;
    pill.querySelector('span').textContent = text;
  }

  function renderCurrent() {
    const account = currentAccount();
    const avatar = $('currentAvatar');
    $('backToRoom').hidden=!roomFor(account?.id);
    $('reloginBtn').hidden=!!roomFor(account?.id);
    if (!account) {
      avatar.className = 'avatar big';
      applyAvatar(avatar, null);
      $('currentEmail').textContent = '未选择账号';
      $('currentSub').textContent = '导入账号开始使用';
      setPill('idle', '待导入');
      $('reloginBtn').disabled = true;
      return;
    }
    avatar.className = 'avatar big';
    applyAvatar(avatar, account);
    $('currentEmail').textContent = account.email;
    $('currentEmail').title = account.email;

    let pillKind = 'idle';
    let pillText = '待导入';
    let sub = '';
    let canRelogin = false;

    switch (state.mode) {
      case 'loading':
        pillKind = 'loading';
        pillText = '加载中';
        sub = '正在载入…';
        break;
      case 'logging':
        pillKind = 'logging';
        pillText = '登录中';
        sub = state.progress.message || '正在自动完成登录…';
        break;
      case 'ready':
        pillKind = 'ready';
        pillText = '已登录';
        sub = '会话已保存';
        canRelogin = true;
        break;
      case 'failed':
        pillKind = 'failed';
        pillText = '需处理';
        sub = (state.failure && state.failure.message) || '请重试或手动登录';
        canRelogin = true;
        break;
      case 'manual':
        pillKind = 'manual';
        pillText = '未登录';
        sub = '请在页面中登录';
        canRelogin = true;
        break;
      default:
        pillKind = 'idle';
        pillText = '待导入';
        sub = account.hasSession ? '会话已保存' : '导入账号开始使用';
        canRelogin = false;
    }
    if(roomFor(account.id)){
      pillText=roomFor(account.id).closeRequest?'待结束确认':'Agent 对话中';pillKind='loading';canRelogin=false;
      sub='Muse 原界面 · 账号仍由对话占用';
    }
    setPill(pillKind, pillText);
    $('currentSub').textContent = sub;
    $('currentSub').title = sub;
    $('reloginBtn').disabled = !canRelogin;
  }

  // The selected screen may be a worker, while the manual tab still owns
  // its original account. Never repoint that webview or its login events.
  function visibleAccountId() {
    if (!state.studio.monitorOpen) return state.activeId;
    const worker = state.workers.get(state.studio.focusedWorkerId || state.studio.selectedWorkerId);
    return worker?.accountId || (state.workers.size === 1 ? state.workers.values().next().value.accountId : null);
  }

  function syncAccountHighlight() {
    const id = visibleAccountId();
    for (const card of $('accountList').querySelectorAll('.account-card')) {
      const active = card.dataset.id === id;
      card.classList.toggle('active',active);
      card.setAttribute('aria-pressed',String(active));
    }
  }

  const accountMotion = new WeakMap();
  function arrangeAccounts(container, rows) {
    const old=Array.from(container.children);
    if (old.length===rows.length && rows.every((el,i)=>el===old[i])) return;
    const animate = old.length && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const top=container.scrollTop, box=container.getBoundingClientRect();
    const before=new Map();
    // Measure the actual position mid-flight before cancelling a prior move.
    if (animate) for (const el of old) before.set(el,el.getBoundingClientRect().top);
    const keep=new Set(rows);
    for (const el of old) {
      accountMotion.get(el)?.cancel();
      if (!keep.has(el)) el.remove();
    }
    for (let i=0;i<rows.length;i++) {
      const here=container.children[i] || null;
      if (here===rows[i]) continue;
      if (container.moveBefore && rows[i].isConnected) container.moveBefore(rows[i],here);
      else container.insertBefore(rows[i],here);
    }
    container.scrollTop=top;
    if (!animate) return;
    const positions=rows.map(el=>el.getBoundingClientRect());
    rows.forEach((el,i)=>{
      const from=before.get(el), r=positions[i], dy=from-r.top;
      if (!Number.isFinite(dy) || Math.abs(dy)<1) return;
      if (Math.max(from,r.top)+r.height<box.top || Math.min(from,r.top)>box.bottom) return;
      const offset=Math.sign(dy)*Math.min(Math.abs(dy),box.height);
      const motion=el.animate([
        {transform:`translateY(${offset}px)`,opacity:Math.abs(dy)>r.height*1.6 ? .68 : .91},
        {transform:'translateY(0px)',opacity:1}
      ],{duration:Math.min(480,260+Math.abs(offset)*.55),easing:'cubic-bezier(.2,.74,.2,1)'});
      accountMotion.set(el,motion);
    });
  }

  function renderAccountList() {
    const container=$('accountList');
    $('accountCount').textContent=String(state.accounts.length);
    const q=state.search.trim().toLowerCase();
    const duration=Number($('durationSelect').value)||30;
    state.accountListDuration=duration;
    // Do not wait for the next account poll when a timed quota block expires.
    const now=Date.now();
    const expiry=state.accounts.reduce((ts,a)=>!a.manualQuotaBlocked && a[quotaKey(workshop)]>now ?
      Math.min(ts,a[quotaKey(workshop)]):ts,Infinity);
    if (state.quotaExpiry!==expiry) {
      clearTimeout(state.quotaTimer);
      state.quotaExpiry=expiry;
      if (Number.isFinite(expiry)) state.quotaTimer=setTimeout(()=>{
        state.quotaExpiry=null;
        renderAccountList();renderStudioSummary();scheduleJobs();
      },Math.min(2147483647,expiry-now+25));
    }
    const latest=new Map();
    for (const job of state.jobs) {
      if (kindOf(job)!==workshop || !job.accountId || !['failed','pending_download','succeeded'].includes(job.status)) continue;
      const prior=latest.get(job.accountId);
      if (!prior || (job.startedAt||job.createdAt||0)>(prior.startedAt||prior.createdAt||0) ||
          ((job.startedAt||job.createdAt)===(prior.startedAt||prior.createdAt) && job.seq>prior.seq))
        latest.set(job.accountId,job);
    }
    const visible=state.accounts.filter(a=>!q||a.email.toLowerCase().includes(q)||
      a.manualMark?.tags.some(t=>t.toLowerCase().includes(q))||markLabels[a.manualMark?.level]?.includes(q))
      .map(account=>({account,st:accountRow(account,latest.get(account.id),duration)}))
      .sort((a,b)=>a.st.rank-b.st.rank);
    if (!visible.length) {
      const empty=makeEl('div','list-empty');
      if (state.accounts.length) empty.textContent='没有匹配的账号';
      else empty.append(makeEl('strong','','还没有账号'),document.createTextNode('点击上方“导入账号”添加'));
      container.replaceChildren(empty);
      return;
    }

    const existing=new Map(Array.from(container.children,el=>[el.dataset.id,el]));
    const selected=visibleAccountId();
    const rows=visible.map(({account,st})=>{
      const card=existing.get(account.id)||createAccountCard(account.id);
      card.classList.toggle('active',account.id===selected);
      card.setAttribute('aria-pressed',String(account.id===selected));
      const chatting=!!roomFor(account.id);
      card.classList.toggle('in-room',chatting);
      const blocked=!chatting&&quotaBlocked(account);
      const signature=JSON.stringify([account.email,st,blocked,workshop,account[quotaKey(workshop)],account.manualQuotaBlocked,account.manualMark,account.durationWarning]);
      if (signature===card.rowSignature) return card;
      card.rowSignature=signature;
      card.dataset.priority=String(st.rank);
      card.classList.toggle('quota-empty',!chatting&&(blocked||markPaused(account)));
      card.classList.toggle('unavailable',st.rank>=6);
      card.setAttribute('aria-label',`切换到 ${account.email}，${st.label}`+(workshop==='video'&&account.durationWarning?'，时长异常，降低优先级':''));
      card.title=chatting?'打开 Muse 原界面 · '+account.email:account.email;
      applyAvatar(card.querySelector('.avatar'),account);
      card.querySelector('.acc-email').textContent=account.email;
      card.querySelector('.acc-delete').setAttribute('aria-label',`删除 ${account.email}`);
      const meta=card.querySelector('.acc-meta');
      meta.title=blocked ? (account.manualQuotaBlocked?'手动标记额度不足，已暂停新任务':
        'Muse 提示额度不足，本地暂停至 '+formatDateTime(account[quotaKey(workshop)])) :
        st.label==='时长受限'?'根据历史回执按最多 10 秒调度，不能据此确定模型版本':'';
      meta.querySelector('.dot').className=('dot '+st.dot).trim();
      meta.querySelector('.acc-status').textContent=st.label;
      const sub=meta.querySelector('.acc-limit');
      sub.hidden=!st.meta;
      sub.textContent=st.meta?'· '+st.meta:'';
      const flag=meta.querySelector('.account-duration-flag');
      if (!chatting&&workshop==='video'&&account.durationWarning) {
        const w=account.durationWarning;
        const note=flag||makeEl('span','account-duration-flag','时长异常');
        note.title='上次要求 '+w.expectedDuration+' 秒，实际 '+formatVideoDuration(w.actualDuration)
          +'。调度时优先使用其他正常账号，下次时长正常后自动解除。';
        if (!flag) sub.before(note);
      } else flag?.remove();
      const btn=meta.querySelector('.acc-quota');
      const mark=account.manualMark;
      btn.textContent=mark?markLabels[mark.level]+' · '+mark.tags[0]+(mark.tags.length>1?' +'+(mark.tags.length-1):''):'标注';
      btn.title=mark?markLabels[mark.level]+' · '+mark.tags.join('、')+'（点击修改标注）':'标注异常或额度不足';
      btn.setAttribute('aria-label',account.email+' · '+btn.title);
      btn.classList.toggle('marked',!!mark);
      btn.dataset.level=mark?.level||'';
      return card;
    });
    arrangeAccounts(container,rows);
  }

  function createAccountCard(id) {
    const card=makeEl('div','account-card');
    card.dataset.id=id;
    card.tabIndex=0;
    card.setAttribute('role','button');
    const main=makeEl('div','acc-main');
    const meta=makeEl('div','acc-meta');
    const locate=makeEl('button','room-jump','回对话');
    locate.type='button';locate.title='定位到此账号的 Agent 任务组';
    locate.onclick=e=>{e.stopPropagation();rooms.locate(id);};
    const quota=makeEl('button','acc-quota');
    quota.type='button';
    quota.setAttribute('aria-haspopup','dialog');
    const configure=e=>{e.preventDefault();e.stopPropagation();openQuotaDialog(id);};
    quota.onclick=configure;
    card.addEventListener('contextmenu',configure);
    meta.append(makeEl('span','dot'),makeEl('span','acc-status'),makeEl('span','acc-limit'),locate,quota);
    main.append(makeEl('div','acc-email'),meta);
    const del=makeEl('button','acc-delete');
    del.type='button';
    del.title='删除账号';
    del.innerHTML=ICONS.trash;
    del.onclick=e=>{
      e.stopPropagation();
      const account=state.accounts.find(a=>a.id===id);
      if(account) openDeleteModal(account);
    };
    card.onclick=()=>onAccountClick(id);
    card.onkeydown=e=>{
      if (e.target===card && (e.key==='Enter'||e.key===' ')) {
        e.preventDefault();
        onAccountClick(id);
      }
    };
    card.append(makeEl('div','avatar'),main,del);
    return card;
  }

  // Capacity includes busy accounts so an active group cannot change the
  // next submission's size. Only the scheduler may allocate a free account.
  function effectiveAccountCount() {
    const duration = Number($('durationSelect').value) || 30;
    return state.accounts.filter(a => accountBaseEligible(a) && (workshop==='image'||!a.modelLimited || duration <= 10)).length;
  }

  // Independent per-workshop quotas. Desktop and CLI share slots within one workshop.
  // A depleted account may still read its old results, so keep a limit even
  // when there are no remaining accounts eligible for a new submission.
  function queueMaximum(kind=workshop) {
    return Math.min(4, state.accounts.filter(a=>accountBaseEligible(a,kind)).length) || 4;
  }

  function queueLimit(kind=workshop) {
    return Math.min(queueMaximum(kind),Math.max(1,Math.floor(Number(state.settings[limitKey(kind)])||2)));
  }

  function queueSnapshot(kind=workshop) {
    const activeJobs = Array.from(state.workers.values()).filter(w=>!w.finished && kindOf(findJob(w.jobId))===kind).map(w=>w.jobId);
    const concurrency=queueLimit(kind);
    return {concurrency, configuredConcurrency:state.settings[limitKey(kind)], activeJobs,
      freeSlots: Math.max(0,concurrency-activeJobs.length)};
  }

  function selectedConcurrency() {
    return Math.min(effectiveAccountCount(), queueLimit());
  }

  // Copies belong to the current submission. Concurrency belongs to the queue.
  // A batch reserves distinct accounts, even if some will run later.
  function selectedCopies() {
    return Math.min(4, effectiveAccountCount(), Math.max(1, Math.floor(Number($('copiesSelect').value) || 1)));
  }

  // Queue-wide input is independent of the duration selected in the editor.
  // A long-video draft must not reduce the limit for unrelated short jobs.
  function renderQueueLimit() {
    const field = $('concurrencyInput');
    const kind = settingsKind();
    const max = queueMaximum(kind);
    const value = queueLimit(kind);
    field.max = String(max);
    field.title = `可输入 1–${max}，仅工坊可修改。CLI 共用此上限，超限不排队`;
    if (document.activeElement !== field) field.value = String(value);
    $('limitDown').disabled = value <= 1;
    $('limitUp').disabled = value >= max;
  }

  // The preferences panel may edit the other workshop without switching drafts.
  let preferencesKind;
  const settingsKind = () => $('preferencesDialog').open ? preferencesKind : workshop;
  function bindPreferences() {
    const dialog = $('preferencesDialog');
    $('openPreferences').onclick = () => {
      preferencesKind = workshop;
      dialog.showModal();
      renderPreferences();
    };
    $('closePreferences').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      $('preferencesToasts').replaceChildren();
      renderPreferences();
    });
    for (const b of dialog.querySelectorAll('.pref-scopes button')) {
      b.onclick = () => {
        preferencesKind = b.dataset.kind;
        renderPreferences();
      };
    }
  }

  const modeChanging=new Set();
  function autoModeEnabled(kind=workshop) {
    return state.settings[modeKey(kind)]===true && !modeChanging.has(kind);
  }

  function bindAutoMode() {
    const toggle = $('autoModeToggle');
    toggle.addEventListener('change', async () => {
      const enabled = toggle.checked;
      const kind=settingsKind(),key=modeKey(kind);
      modeChanging.add(kind);
      toggle.disabled = true;
      // Stop any not-yet-sent recovery immediately. Do not stop a normal
      // submission, a transfer, or observation of an already sent prompt.
      const notify = value => {
        for (const w of state.workers.values()) {
          if (w.finished||kindOf(findJob(w.jobId))!==kind) continue;
          try { w.wv.send('host:auto-mode', value); } catch {}
        }
      };
      if (!enabled) notify(false);
      try {
        const result = await window.museApp.updateSettings({[key]:enabled});
        if (!result?.ok || result.settings?.[key] !== enabled) throw Error();
        state.settings[key] = enabled;
        toast(enabled ? '自动模式已开启：原任务只读查收一次；明确失败且可重试时最多补提一次，可能消耗额度。'
          : '自动模式已关闭，仍会正常等候并保存成片。', 'info', 5000);
      } catch {
        toast('自动模式保存失败，已恢复原设置', 'error');
      } finally {
        modeChanging.delete(kind);
        renderPreferences();
        notify(autoModeEnabled(kind));
        if (autoModeEnabled(kind)) scheduleJobs();
      }
    });
  }

  function bindQueueLimit() {
    const field = $('concurrencyInput');
    const revisions = {image:0,video:0};
    const commit = async requested => {
      const kind=settingsKind(), key=limitKey(kind);
      const previous = state.settings[key];
      const max = Number(field.max);
      if (!Number.isInteger(requested)) {
        field.value = String(Math.min(previous, max));
        toast(`并发上限请输入 1–${max} 的整数`, 'info');
        return;
      }
      const value = Math.min(max, Math.max(1, requested));
      if (value !== requested) toast(`当前并发上限范围为 1–${max}，已调整为 ${value}`, 'info');
      field.value = String(value);
      if (previous === value) return;
      const current = ++revisions[kind];
      state.settings[key] = value;
      renderQueueLimit();
      renderStudioSummary();
      try {
        const result = await window.museApp.updateSettings({[key]:value});
        if (!result?.ok) throw Error('save');
      } catch {
        if (current !== revisions[kind]) return;
        state.settings[key] = previous;
        if (kind===settingsKind()) field.value = String(Math.min(previous, Number(field.max)));
        renderQueueLimit();
        renderStudioSummary();
        toast('并发上限保存失败，已恢复原设置', 'error');
        return;
      }
      if (current === revisions[kind]) scheduleJobs();
    };
    field.addEventListener('focus',()=>field.select());
    field.addEventListener('change',()=>commit(field.valueAsNumber));
    field.addEventListener('keydown',event=>{
      if (!['Escape','Enter'].includes(event.key) || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key==='Escape') field.value=String(Math.min(Number(field.max),state.settings[limitKey(settingsKind())]));
      else commit(field.valueAsNumber);
      field.blur();
    });
    for (const [id,delta] of [['limitDown',-1],['limitUp',1]]) {
      $(id).addEventListener('click',()=>commit(Number(field.value)+delta));
    }
  }

  function renderPreferences() {
    const kind = settingsKind();
    for (const b of $('preferencesDialog').querySelectorAll('.pref-scopes button')) {
      b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
    }
    $('autoLoginToggle').checked = state.settings.autoLogin !== false;
    $('autoModeToggle').disabled = modeChanging.has(kind);
    if (!$('autoModeToggle').disabled) $('autoModeToggle').checked = autoModeEnabled(kind);
    renderQueueLimit();
  }

  function renderSettings() {
    renderPreferences();
    const max = Math.min(4, effectiveAccountCount());
    const copies = $('copiesSelect');
    if (max !== state.copiesMax) {
      state.copiesMax = max;
      const previous = Number(copies.value) || 1;
      const root = copies.closest('.ui-select');
      closeUiSelect(root);
      rebuildUiSelectOptions(root,max ? Array.from({length:max}, (_,i) => String(i+1)) : ['0']);
      copies.value = String(previous <= max ? previous : max ? 1 : 0);
    }
    const n = selectedConcurrency();
    $('submitVideoBtn').disabled = !n || !!state.studio.submitting;
    copies.disabled = $('copiesTrigger').disabled = !n;
    $('submitVideoBtn').title = n ? `本次生成 ${selectedCopies()} ${workshop==='image'?'张':'条'}，当前条件下最多同时运行 ${n} 条` : '当前没有可用账号';
    syncUiSelect(copies);
    $('submitVideoBtn').setAttribute('aria-label',agentMode?'发起对话':'开始生成');
    if(agentMode) rooms?.refresh();
  }

  function renderNavControls() {
    const wv = state.webview;
    const baseEnabled = !!wv && state.mode !== 'loading' && state.mode !== 'logging';
    let canBack = false;
    let canForward = false;
    if (baseEnabled) {
      try {
        canBack = wv.canGoBack();
        canForward = wv.canGoForward();
      } catch {}
    }
    $('navBack').disabled = !canBack;
    $('navForward').disabled = !canForward;
    $('navReload').disabled = !baseEnabled;
    $('navHome').disabled = !baseEnabled;
  }

  /* ------------------------------------------------------------ toast / overlays */

  function toast(message, type = 'info', duration = 3200) {
    const stack = $('preferencesDialog').open ? $('preferencesToasts') : $('promptDialog').open ? $('promptToasts') : $('toastStack');
    while (stack.children.length >= 4) stack.firstElementChild && stack.firstElementChild.remove();
    const item = document.createElement('div');
    item.className = `toast ${type}`;
    const dot = document.createElement('span');
    dot.className = 'toast-dot';
    const text = document.createElement('span');
    text.textContent = message;
    item.append(dot, text);
    stack.append(item);
    setTimeout(() => {
      item.classList.add('out');
      setTimeout(() => item.remove(), 230);
    }, duration);
    return item;
  }

  function showLoadingOverlay() {
    $('pageLoading').classList.remove('hidden');
  }

  function hideLoadingOverlay() {
    $('pageLoading').classList.add('hidden');
  }

  function hideError() {
    $('loginError').classList.add('hidden');
    state.failure = null;
  }

  function hideProgress() {
    const card = $('progressCard');
    if (state.progress.hideTimer) {
      clearTimeout(state.progress.hideTimer);
      state.progress.hideTimer = null;
    }
    card.classList.add('hidden');
    card.classList.remove('success');
    for (const li of $('progressSteps').querySelectorAll('li')) li.classList.remove('active', 'done');
    $('progressSteps').querySelectorAll('li').forEach((li) => li.classList.remove('active', 'done'));
  }

  function showProgress(step, message) {
    const card = $('progressCard');
    card.classList.remove('hidden', 'success');
    $('progressTitle').textContent = '正在自动登录';
    state.progress.step = step;
    state.progress.message = message || '';
    updateProgress(step, message);
  }

  function updateProgress(step, message) {
    if (STEP_ORDER.includes(step)) state.progress.step = step;
    if (message) state.progress.message = message;
    const card = $('progressCard');
    card.classList.remove('hidden', 'success');
    $('progressTitle').textContent = '正在自动登录';
    const idx = Math.max(0, STEP_ORDER.indexOf(state.progress.step));
    $('progressSteps').querySelectorAll('li').forEach((li, i) => {
      li.classList.toggle('done', i < idx);
      li.classList.toggle('active', i === idx);
    });
    $('progressSteps').querySelector('[data-step="email"] span').textContent =
      state.pageMode === 'picker' ? '选择登录账号' : '填写邮箱';
    $('progressMsg').textContent = state.progress.message || '准备中…';
  }

  function finishProgress() {
    const card = $('progressCard');
    card.classList.remove('hidden');
    card.classList.add('success');
    $('progressTitle').textContent = '登录成功';
    for (const li of $('progressSteps').querySelectorAll('li')) {
      li.classList.remove('active');
      li.classList.add('done');
    }
    $('progressMsg').textContent = '正在进入工作台…';
    if (state.progress.hideTimer) clearTimeout(state.progress.hideTimer);
    state.progress.hideTimer = setTimeout(() => {
      if (state.mode === 'ready') hideProgress();
    }, 1500);
  }

  function showFailure(kind, message) {
    clearWatchdog();
    state.mode = 'failed';
    state.failure = { kind, message };
    const account = currentAccount();
    if (account) state.ui.set(account.id, { status: 'failed', message });
    hideProgress();
    hideLoadingOverlay();
    $('errorTitle').textContent = kind === 'load' ? '页面加载失败' : '自动登录未完成';
    $('errorMessage').textContent = message || '请重试。';
    $('errorRetryBtn').textContent = kind === 'load' ? '重新加载' : '重试';
    $('errorManualBtn').textContent = kind === 'load' ? '关闭' : '手动登录';
    $('loginError').classList.remove('hidden');
    renderAll();
  }

  function clearWatchdog() {
    if (state.watchdog) {
      clearTimeout(state.watchdog);
      state.watchdog = null;
    }
  }

  /* ------------------------------------------------------------ guest bridge */

  function handleGuestMessage(channel, payload) {
    switch (channel) {
      case 'guest:mode':
        handleGuestMode(payload || {});
        break;
      case 'guest:progress':
        handleGuestProgress(payload || {});
        break;
      case 'guest:totp-request':
        handleTotpRequest(payload || {});
        break;
      case 'guest:login-success':
        confirmAndMarkReady(state.generation, true);
        break;
      case 'guest:login-failed':
        if (state.mode === 'logging') {
          failLogin((payload && payload.message) || '自动登录没有完成');
        }
        break;
      case 'guest:locate-result':
        resolveGuestLocate(state.webview, payload || {});
        break;
      default:
        break;
    }
  }

  // A picker can redirect or replace content in-place. Keep its state on
  // this webview, not on the active account or on a different worker.
  const profileSelections = new WeakMap();
  function selectProfile(wv, account, onError) {
    if (!wv || !account || profileSelections.has(wv)) return;
    const ticket = {waiting:true};
    profileSelections.set(wv,ticket);
    try { wv.send('host:select-profile',{email:account.email}); }
    catch { onError('无法打开登录卡片'); return; }
    setTimeout(()=>{
      if (wv.isConnected && profileSelections.get(wv) === ticket && ticket.waiting) {
        ticket.waiting = false;
        onError('登录卡片没有继续，请重试或手动登录');
      }
    },25000);
  }

  function endProfileSelection(wv, mode) {
    const ticket = profileSelections.get(wv);
    if (!ticket?.waiting || !['app','login'].includes(mode)) return false;
    ticket.waiting = false;
    return true;
  }

  function handleGuestMode(payload) {
    if (!state.webview) return;
    const gen = state.generation;
    const mode = String(payload.mode || 'other');
    state.pageMode = mode;
    console.log('[ui] guest mode', mode, 'appMode=', state.mode);
    if (mode === 'picker') {
      hideLoadingOverlay();
      if (state.mode === 'failed' || profileSelections.has(state.webview)) return;
      if (!state.settings.autoLogin || (state.mode === 'manual' && state.autoAttempted)) {
        state.mode = 'manual';
        renderAll();
        return;
      }
      clearWatchdog();
      state.mode = 'logging';
      showProgress('open','正在核对已记住的登录账号…');
      renderAll();
      selectProfile(state.webview,currentAccount(),message=>{
        if (gen === state.generation && state.mode === 'logging') failLogin(message);
      });
      return;
    }
    if (endProfileSelection(state.webview,mode) && mode === 'login' && state.mode === 'logging') {
      state.autoAttempted = false;
      state.mode = 'loading';
    }

    if (mode === 'app') {
      confirmAndMarkReady(gen, false);
      return;
    }
    if (mode === 'login') {
      if (state.mode === 'logging' || state.startingLogin) return;
      hideLoadingOverlay();
      if (state.mode === 'failed' && state.failure) return;
      if (state.settings.autoLogin && !state.autoAttempted) {
        startAutoLogin();
        return;
      }
      if (state.mode !== 'manual') {
        state.mode = 'manual';
        renderAll();
      }
      if (!state.settings.autoLogin && !state.autoHintShown) {
        state.autoHintShown = true;
        toast('自动登录已关闭，请在页面中手动登录', 'info');
      }
      return;
    }
    if (mode === 'other' || mode === 'foreign' || mode === 'loading') {
      if (mode === 'loading') return;
      if (state.mode === 'loading') {
        hideLoadingOverlay();
        state.mode = 'manual';
        renderAll();
      }
    }
  }

  function handleGuestProgress(payload) {
    if (state.mode !== 'logging') return;
    if (!payload.step || !STEP_ORDER.includes(payload.step)) return;
    updateProgress(payload.step, payload.text || '');
    renderCurrent();
  }

  async function handleTotpRequest(payload) {
    const account = currentAccount();
    const wv = state.webview;
    const gen = state.generation;
    if (!account || !wv) return;
    const requestId = payload.requestId;
    if (!requestId) return;
    updateProgress('code', '正在调用内置验证器生成验证码…');
    renderCurrent();

    let result;
    try {
      const task = window.museApp.generateTotp(account.id, payload.excludeCode || '').then(
        (value) => value,
        (err) => ({ ok: false, error: `验证码服务异常：${err && err.message ? err.message : err}` })
      );
      let timer = null;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, error: '2FA 验证码生成超时' }), 56000);
      });
      result = await Promise.race([task, timeout]);
      if (timer) clearTimeout(timer);
    } catch (err) {
      result = { ok: false, error: `验证码服务异常：${err && err.message ? err.message : err}` };
    }
    if (gen !== state.generation || wv !== state.webview) return;
    try {
      wv.send('host:totp-result', { requestId, ...result });
    } catch {}
    if (!result.ok) {
      toast(result.error || '无法生成 2FA 验证码', 'error');
    }
  }

  async function confirmAndMarkReady(gen, fromSuccess) {
    if (gen !== state.generation) return false;
    if (state.mode === 'ready') return true;
    const account = currentAccount();
    if (!account) return false;
    let hasSession = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (gen !== state.generation) return false;
      hasSession = await window.museApp.hasSession(account.id);
      if (hasSession) break;
      await sleep(300);
    }
    if (gen !== state.generation) return false;
    if (state.mode === 'ready') return true;
    console.log('[ui] confirm session', { hasSession, appMode: state.mode, fromSuccess });
    if (!hasSession) {
      if (state.mode === 'logging' || fromSuccess) {
        failLogin('已进入页面，但未检测到登录会话，请重试');
      } else if (state.mode === 'loading') {
        hideLoadingOverlay();
        state.mode = 'manual';
        renderAll();
      }
      return false;
    }

    const wasLogging = state.mode === 'logging';
    const wasManual = state.mode === 'manual' || state.mode === 'failed';
    const silent = state.suppressReadyToast;
    clearWatchdog();
    account.hasSession = true;
    state.ui.delete(account.id);
    state.mode = 'ready';
    state.autoAttempted = true;
    state.failure = null;
    hideError();
    hideLoadingOverlay();
    if (wasLogging || fromSuccess) {
      finishProgress();
      if (!silent) toast('登录成功', 'success');
    } else {
      hideProgress();
      if (wasManual) {
        if (!silent) toast('登录成功', 'success');
      } else if (!silent && !state.isInitialSwitch) {
        toast(`已切换到 ${account.email}`, 'success');
      }
    }
    state.suppressReadyToast = false;
    state.isInitialSwitch = false;
    renderAll();
    return true;
  }

  function failLogin(message) {
    const account = currentAccount();
    if (account) state.ui.set(account.id, { status: 'failed', message });
    if (state.webview) {
      try { state.webview.send('host:cancel-login'); } catch {}
    }
    showFailure('login', message);
  }

  async function startAutoLogin() {
    if (!state.webview || state.mode === 'logging' || state.startingLogin) return;
    const account = currentAccount();
    if (!account) return;
    const gen = state.generation;
    state.startingLogin = true;
    state.autoAttempted = true;
    state.autoHintShown = false;
    try {
      const creds = await window.museApp.getCredentials(account.id);
      if (gen !== state.generation || !state.webview) return;
      if (!creds || !creds.password) {
        state.startingLogin = false;
        failLogin('该账号没有可用密码，请重新导入账号');
        return;
      }
      state.mode = 'logging';
      state.failure = null;
      state.ui.set(account.id, { status: 'logging' });
      hideLoadingOverlay();
      hideError();
      showProgress('open', '正在检查登录页面…');
      renderAll();
      state.webview.send('host:start-login', { email: creds.email, password: creds.password });
      clearWatchdog();
      state.watchdog = setTimeout(() => {
        if (gen === state.generation && state.mode === 'logging') {
          failLogin('自动登录超时，请重试');
        }
      }, 150000);
    } catch (err) {
      if (gen === state.generation) {
        failLogin(`自动登录启动失败：${err && err.message ? err.message : err}`);
      }
    } finally {
      state.startingLogin = false;
    }
  }

  /* ------------------------------------------------------------ webview lifecycle */

  function createWebview(account) {
    const wv = document.createElement('webview');
    wv.setAttribute('partition', `persist:acct-${account.id}`);
    wv.setAttribute('preload', state.info.guestPreloadUrl);
    if (state.info.userAgent) wv.setAttribute('useragent', state.info.userAgent);
    wv.setAttribute('webpreferences', 'contextIsolation=yes, nodeIntegration=no, sandbox=yes, backgroundThrottling=no');
    wv.setAttribute('src', 'https://muse.ai/');
    wv.style.width = '100%';
    wv.style.height = '100%';
    // The webview is normally an inline-flex element; force a block-like fill.
    wv.style.display = 'flex';

    wv.addEventListener('ipc-message', (event) => {
      if (event.target !== state.webview) return;
      handleGuestMessage(event.channel, event.args && event.args[0]);
    });
    wv.addEventListener('dom-ready', () => {
      if (state.webview === wv) renderNavControls();
    });
    wv.addEventListener('did-stop-loading', () => {
      if (state.webview === wv) renderNavControls();
    });
    wv.addEventListener('did-navigate', () => {
      if (state.webview === wv) renderNavControls();
    });
    wv.addEventListener('did-navigate-in-page', () => {
      if (state.webview === wv) renderNavControls();
    });
    wv.addEventListener('did-fail-load', (event) => {
      if (event.errorCode === -3) return;
      if (event.isMainFrame === false) return;
      if (event.target !== state.webview) return;
      const description = event.errorDescription || '网络不可用';
      showFailure('load', `无法打开 Muse：${description}（错误码 ${event.errorCode}）。请检查网络或代理后重试。`);
    });
    wv.addEventListener('did-finish-load', () => {
      if (state.webview === wv) renderNavControls();
    });
    return wv;
  }

  function mountWebview(account) {
    if (!state.info) return;
    const wv = createWebview(account);
    state.webview = wv;
    $('webHost').replaceChildren(wv);
    $('webShell').classList.add('has-web');
    $('emptyState').classList.add('hidden');
    renderAll();
  }

  function destroyWebview() {
    state.generation++;
    clearWatchdog();
    hideProgress();
    hideError();
    state.startingLogin = false;
    const old = state.webview;
    state.webview = null;
    if (old) {
      if(old.classList.contains('room-host'))rooms.conceal();
      else try { old.remove(); } catch {}
    }
    $('webHost').replaceChildren();
    $('webShell').classList.remove('has-web');
    const account = currentAccount();
    if (account) {
      const ui = state.ui.get(account.id);
      if (ui && ui.status === 'logging') state.ui.delete(account.id);
    }
    state.progress.step = 'open';
    state.progress.message = '';
  }

  async function switchAccount(id, options = {}) {
    const account = state.accounts.find((item) => item.id === id);
    if (!account) return;
    if (state.activeId === id && state.webview && !options.force) {
      if (state.mode === 'failed') retryCurrent();
      return;
    }
    const old = state.webview;
    if (old) {
      try { old.send('host:cancel-login'); } catch {}
    }
    destroyWebview();

    state.activeId = id;
    state.pageMode = '';
    state.autoAttempted = false;
    state.mode = 'loading';
    state.failure = null;
    state.suppressReadyToast = !!options.silent;
    state.isInitialSwitch = !!options.initial;
    state.autoHintShown = false;
    if(roomFor(id)){
      window.museApp.activateAccount(id).catch(()=>{});
      state.mode='ready';hideLoadingOverlay();
      state.webview=rooms.reveal(id);
      renderAll();rooms.align();
      return;
    }
    if (accountUi(id)?.status!=='failed') state.ui.delete(id);
    window.museApp.activateAccount(id).catch(() => {});

    renderAll();
    showLoadingOverlay();
    mountWebview(account);
  }

  function onAccountClick(id) {
    if (state.loginTasks.has(id)) {
      toast('账号正在后台登录中，请稍候', 'info');
      return;
    }
    const worker = workerForAccount(id);
    if (worker) {
      openMonitor(id, { user: true });
      return;
    }
    if (state.studio.monitorOpen) closeMonitor(true);
    if (state.view !== 'accounts') {
      state.activeId = id;
      state.settings.view = 'accounts';
      window.museApp.activateAccount(id).catch(() => {});
      setView('accounts', { force: true });
      return;
    }
    if (id === state.activeId && state.webview) {
      if (state.mode === 'failed') retryCurrent();
      return;
    }
    switchAccount(id);
  }

  function retryCurrent() {
    const account = currentAccount();
    const wv = state.webview;
    if (!account || !wv) return;
    clearWatchdog();
    hideError();
    hideProgress();
    state.ui.delete(account.id);
    state.autoAttempted = false;
    state.mode = 'loading';
    state.failure = null;
    state.suppressReadyToast = false;
    state.autoHintShown = false;
    state.pageMode = '';
    profileSelections.delete(wv);
    try { wv.send('host:cancel-login'); } catch {}
    showLoadingOverlay();
    renderAll();
    try {
      const loading = wv.loadURL('https://muse.ai/');
      if (loading && typeof loading.catch === 'function') loading.catch(() => {});
    } catch {
      wv.setAttribute('src', 'https://muse.ai/');
    }
  }

  function enterManualMode() {
    if (!state.webview) return;
    const wasAutomatic = state.mode === 'logging';
    const kind = state.failure ? state.failure.kind : 'login';
    hideError();
    hideProgress();
    clearWatchdog();
    if (wasAutomatic) {
      const ticket = profileSelections.get(state.webview);
      if (ticket) ticket.waiting = false;
      try { state.webview.send('host:cancel-login'); } catch {}
    }
    const account = currentAccount();
    if (account) state.ui.delete(account.id);
    state.mode = 'manual';
    state.autoAttempted = true;
    if (kind === 'login') toast('已切换为手动登录', 'info');
    renderAll();
  }

  async function reloginActive() {
    const account = currentAccount();
    if (!account) return;
    const id = account.id;
    const old = state.webview;
    if (old) {
      try { old.send('host:cancel-login'); } catch {}
    }
    clearWatchdog();
    hideError();
    hideProgress();
    state.ui.delete(id);
    state.autoAttempted = false;
    state.mode = 'loading';
    state.failure = null;
    state.suppressReadyToast = false;
    state.autoHintShown = false;
    state.pageMode = '';
    renderAll();
    showLoadingOverlay();
    destroyWebview();
    await window.museApp.logoutAccount(id);
    if (state.activeId !== id) return;
    account.hasSession = false;
    hideLoadingOverlay();
    showLoadingOverlay();
    mountWebview(account);
    state.mode = 'loading';
    renderAll();
  }

  function navigateWebview(action) {
    const wv = state.webview;
    if (!wv) return;
    if(wv.classList.contains('room-host')){
      try{
        if(action==='back'&&wv.canGoBack())wv.goBack();
        if(action==='forward'&&wv.canGoForward())wv.goForward();
        if(action==='reload')wv.reload();
        if(action==='home')wv.loadURL('https://muse.ai/').catch(()=>{});
      }catch{}
      return;
    }
    const isReload = action === 'reload';
    const isHome = action === 'home';
    const isBack = action === 'back';
    const isForward = action === 'forward';
    try {
      if (isBack && !wv.canGoBack()) return;
      if (isForward && !wv.canGoForward()) return;
    } catch { return; }
    clearWatchdog();
    hideError();
    hideProgress();
    const account = currentAccount();
    if (account) state.ui.delete(account.id);
    state.autoAttempted = false;
    state.mode = 'loading';
    state.failure = null;
    state.pageMode = '';
    state.suppressReadyToast = true;
    state.autoHintShown = false;
    showLoadingOverlay();
    renderAll();
    try {
      if (isBack) wv.goBack();
      else if (isForward) wv.goForward();
      else if (isReload) wv.reload();
      else if (isHome) {
        const loading = wv.loadURL('https://muse.ai/');
        if (loading && typeof loading.catch === 'function') loading.catch(() => {});
      }
    } catch {}
  }

  /* ------------------------------------------------------------ studio rendering */

  function makeEl(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== '') node.textContent = text;
    return node;
  }

  /* ------------------------------------------------------------ custom select controls */

  function syncUiSelect(native) {
    if (!native) return;
    const root = native.closest ? native.closest('.ui-select') : null;
    const data = root && root._uiSelect;
    if (!data) return;
    const selected = native.options[native.selectedIndex];
    if (data.label) data.label.textContent = selected ? selected.textContent : '';
    if(native.id==='ratioSelect')framing.paint();
    for (const option of data.menu.children) {
      option.setAttribute('aria-selected', option.dataset.value === native.value ? 'true' : 'false');
    }
  }

  function syncAllUiSelects() {
    for (const native of document.querySelectorAll('.ui-select-native')) syncUiSelect(native);
  }

  function closeUiSelect(root, focusTrigger = false) {
    if (!root) return;
    const data = root._uiSelect;
    if (!data) return;
    if (data.menu.matches(':popover-open')) data.menu.hidePopover();
    data.menu.classList.add('hidden');
    data.trigger.setAttribute('aria-expanded', 'false');
    root.classList.remove('select-open');
    if (openUiSelectRoot === root) openUiSelectRoot = null;
    if (focusTrigger) {
      try { data.trigger.focus(); } catch {}
    }
  }

  function openUiSelectMenu(root) {
    if (!root || !root._uiSelect) return;
    if (openUiSelectRoot && openUiSelectRoot !== root) closeUiSelect(openUiSelectRoot, false);
    const data = root._uiSelect;
    data.menu.classList.remove('hidden');
    // A menu inside a scrolling settings popover needs its own top layer.
    if (data.menu.popover) data.menu.showPopover();
    root.classList.remove('open-up');
    data.menu.style.maxHeight = '';
    data.trigger.setAttribute('aria-expanded', 'true');
    root.classList.add('select-open');
    openUiSelectRoot = root;

    // Long lists (4–30 second durations) need a bounded, scrollable menu.
    // Flip above the trigger when there is more room above than below.
    const triggerRect = data.trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const naturalHeight = Math.min(340, data.menu.scrollHeight);
    const spaceBelow = viewportHeight - triggerRect.bottom - 16;
    const spaceAbove = triggerRect.top - 16;
    const openUp = naturalHeight > spaceBelow && spaceAbove > spaceBelow;
    if (openUp) root.classList.add('open-up');
    const available = Math.max(120, openUp ? spaceAbove : spaceBelow);
    data.menu.style.maxHeight = `${Math.min(340, available)}px`;

    if (data.menu.popover) {
      Object.assign(data.menu.style, {
        width:triggerRect.width+'px', left:triggerRect.left+'px',
        top:openUp ? 'auto' : (triggerRect.bottom+6)+'px',
        bottom:openUp ? (viewportHeight-triggerRect.top+6)+'px' : 'auto',
      });
    }

    const active = data.menu.querySelector('[aria-selected="true"]') || data.menu.firstElementChild;
    if (active) {
      try { active.focus({ preventScroll: true }); } catch { active.focus(); }
      const activeTop = active.offsetTop;
      const activeBottom = activeTop + active.offsetHeight;
      if (activeTop < data.menu.scrollTop) {
        data.menu.scrollTop = Math.max(0, activeTop - 4);
      } else if (activeBottom > data.menu.scrollTop + data.menu.clientHeight) {
        data.menu.scrollTop = activeBottom - data.menu.clientHeight + 4;
      }
    }
  }

  function makeUiSelectOption(root, option) {
    const data = root._uiSelect;
    const item = makeEl('button', 'ui-select-option');
    item.type = 'button';
    item.tabIndex = -1;
    item.dataset.value = option.value;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', option.value === data.native.value ? 'true' : 'false');
    const text = makeEl('span', 'ui-select-option-label', option.textContent);
    const mark = makeEl('span', 'ui-select-check');
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.2 4.2L19 7"/></svg>';
    item.append(text, mark);
    item.addEventListener('click', () => {
      if (data.native.id === 'ratioSelect' && option.value === 'reference') {
        closeUiSelect(root, true);
        void framing.choose();
        return;
      }
      const changed = data.native.value !== option.value;
      data.native.value = option.value;
      if (changed) data.native.dispatchEvent(new Event('change', { bubbles: true }));
      syncUiSelect(data.native);
      closeUiSelect(root, true);
    });
    item.addEventListener('keydown', (event) => {
      const items = [...data.menu.children];
      const index = items.indexOf(item);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
        if (next) next.focus();
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        const next = event.key === 'Home' ? items[0] : items[items.length - 1];
        if (next) next.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeUiSelect(root, true);
      } else if (event.key === 'Tab') {
        closeUiSelect(root, false);
      }
    });
    return item;
  }

  function rebuildUiSelectOptions(root, values) {
    const data = root && root._uiSelect;
    if (!data) return;
    const current = String(data.native.value || '');
    data.native.replaceChildren();
    for (const value of values) {
      const option = document.createElement('option');
      option.value = String(value);
      option.textContent = String(value);
      if (String(value) === current) option.selected = true;
      data.native.append(option);
    }
    if (![...data.native.options].some((option) => option.value === current)) {
      data.native.value = String(values[values.length - 1] || '1');
    }
    data.menu.replaceChildren();
    for (const option of data.native.options) {
      data.menu.append(makeUiSelectOption(root, option));
    }
    syncUiSelect(data.native);
  }

  function initUiSelects() {
    for (const root of document.querySelectorAll('.ui-select')) {
      if (root._uiSelect) continue;
      const native = root.querySelector('select');
      const trigger = root.querySelector('.ui-select-trigger');
      const menu = root.querySelector('.ui-select-menu');
      const label = root.querySelector('[data-ui-select-label]');
      if (!native || !trigger || !menu) continue;
      menu.replaceChildren();
      root._uiSelect = { native, trigger, menu, label };
      for (const option of native.options) {
        menu.append(makeUiSelectOption(root, option));
      }
      native.addEventListener('change', () => syncUiSelect(native));
      trigger.addEventListener('click', () => {
        if (menu.classList.contains('hidden')) openUiSelectMenu(root);
        else closeUiSelect(root, true);
      });
      trigger.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          openUiSelectMenu(root);
        }
      });
      syncUiSelect(native);
    }
    document.addEventListener('mousedown', (event) => {
      if (!openUiSelectRoot) return;
      if (openUiSelectRoot.contains(event.target)) return;
      closeUiSelect(openUiSelectRoot, false);
    });
    window.addEventListener('resize', () => {
      if (openUiSelectRoot) closeUiSelect(openUiSelectRoot, false);
    });
    syncAllUiSelects();
  }

  function renderStudioSummary() {
    renderSettings();
    const capacity = effectiveAccountCount();
    const duration = Number($('durationSelect').value) || 30;
    if (state.accountListDuration !== duration) {
      state.accountListDuration=duration;
      renderAccountList();
    }
    const free = state.accounts.filter(a => accountBaseEligible(a) && (workshop==='image'||!a.modelLimited || duration <= 10) &&
      !workerForAccount(a.id) && !state.loginTasks.has(a.id) && !(state.webview && a.id === state.activeId)).length;
    const summary = $('poolSummary');
    summary.dataset.state = !capacity ? 'empty' : free ? 'ready' : 'busy';
    const summaryText = state.accounts.length ? `可用 ${capacity}${free < capacity ? ' · 空闲 ' + free : ''}` : '暂无账号';
    if (summary.textContent !== summaryText) summary.textContent = summaryText;
    summary.title = workshop==='image'?`图像模式：${capacity} 个账号可用，其中 ${free} 个空闲`:`按当前 ${duration} 秒计算：${capacity} 个账号可用，其中 ${free} 个空闲`;
    if(agentMode)rooms?.summary(summary);
    $('monitorCount').textContent = String(state.workers.size);
    $('openMonitorBtn').disabled = state.workers.size === 0;
    updateWorkerMonitorUi();
  }

  // Give Chromium a small, transparent grip instead of a full tile and
  // filename. Preload the drag image before dragstart (also used by the library).
  const dragGrip = new Image(34,26);
  dragGrip.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="34" height="26" viewBox="0 0 34 26">' +
    '<rect x="1" y="1" width="32" height="24" rx="8" fill="white" fill-opacity=".72" stroke="#998cef" stroke-opacity=".7"/>' +
    '<path d="M11 10h.01M17 10h.01M23 10h.01M11 16h.01M17 16h.01M23 16h.01" stroke="#6655d8" stroke-width="3" stroke-linecap="round"/></svg>');
  function useDragGrip(event) {
    if (dragGrip.naturalWidth) event.dataTransfer?.setDragImage?.(dragGrip,17,13);
  }

  function renderAssetCounts() {
    const counts = typeCounts();
    const total = state.studio.assets.length;
    for (const tab of $('assetTabs').querySelectorAll('.asset-tab')) {
      const type = tab.dataset.type;
      const active = type === state.studio.activeTab;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      const badge = tab.querySelector('i');
      if (badge) badge.textContent = String(type === 'all' ? total : (counts[type] || 0));
    }
    $('imageLimit').textContent=`参考图 ${total}/10`;
    $('imageLimit').classList.toggle('full',total===10);
    $('clearAssetsBtn').disabled = total === 0;
    $('promptMention').disabled = total === 0;
  }

  function assetThumbSvg(asset) {
    if (asset.type === 'video') return ICONS.video;
    if (asset.type === 'audio') return ICONS.audio;
    return ICONS.image;
  }

  function startEdit(asset,action,dialog){
    window.workshopMedia.edit(asset,action.collection,async (original,copy)=>{
      if(action.collection&&state.studio.assets.some(a=>a.id===asset.id)){
        await applyPoolCut(original,copy);
      }
      await action.apply(original,copy);
      if(dialog?.open)dialog.close();
    });
  }
  async function applyPoolCut(asset,edited){
    const current=state.studio.assets.find(a=>a.id===asset.id);
    if(!current)throw Error('素材已移除');
    const next={...current};
    if(edited.cut)next.cut=edited.cut;else delete next.cut;
    replaceSlot(asset.id,next);
    await saveStudioDraft();
  }
  function studioEdit(){
    return {apply:async(asset,edited)=>{
      await applyPoolCut(asset,edited);
      toast(edited.cut?'已应用裁剪设置，提交时生效':'已恢复原素材','success');
    }};
  }
  function replaceSlot(replaceId,next){
    const i=state.studio.assets.findIndex(a=>a.id===replaceId);
    if(i<0)return toast('原素材已移除，新素材已保存在资产库','warning');
    state.studio.assets[i]=next;
    framing.replace(replaceId,next.id);
    for(const chip of editorRoot().querySelectorAll('.ref-chip')){
      if(chip.dataset.assetId===replaceId)chip.replaceWith(createReferenceChip(next));
    }
    if(state.studio.activeTab!=='all'&&state.studio.activeTab!==next.type)state.studio.activeTab='all';
    updateReferenceChipLabels();closeMention();renderAssetStrip();scheduleStudioDraftSave();
    return true;
  }
  function createAssetCard(asset, label) {
    const card = makeEl('div', 'asset-card');
    card.dataset.assetId = asset.id;
    card.title = `${asset.name} · ${formatBytes(asset.size)}`;
    if(asset.cut){
      card.title+=' · 已设置裁剪，提交时生效';
      card.append(makeEl('span','wm-cut-tag','裁剪草稿'));
    }
    card.draggable = true;
    card.tabIndex = 0;
    card.setAttribute('aria-label','预览 '+label+' · '+asset.name);
    card.setAttribute('aria-haspopup','dialog');
    const preview = () => {
      const list = state.studio.activeTab === 'all' ? state.studio.assets :
        state.studio.assets.filter(a=>a.type===state.studio.activeTab);
      const current = list.findIndex(a=>a.id===asset.id);
      if (current>=0 && !state.studio.draggingAssetId) {
        closeMention();
        openReferences(submittedReferences({assets:list}),current,studioEdit());
      }
    };
    card.oncontextmenu=e=>window.workshopMedia.menu(e,[
      ['view','预览素材',preview],
      ['cut','裁剪素材',()=>startEdit(asset,studioEdit())],
      ['copy',asset.cut?'复制原件':'复制素材',async()=>{
        const r=await window.museApp.library('copy',{'asset-id':[asset.id]});
        toast(r.ok?'素材已复制':r.error,r.ok?'success':'error');
      }],
      ['replace','替换素材',()=>{
        const input=$('assetFileInput').cloneNode();input.removeAttribute('id');input.multiple=false;
        input.onchange=()=>queueStudioFiles(input.files,asset.id);input.click();
      }],
      ['remove','从素材池移除',()=>removeStudioAsset(asset.id)]
    ]);
    card.addEventListener('click', preview);
    card.addEventListener('keydown', e=>{
      if (e.target===card && (e.key==='Enter'||e.key===' ')) {
        e.preventDefault();
        preview();
      }
    });

    if (asset.type === 'image') {
      const img = makeEl('img');
      img.src = asset.url;
      img.alt = '';
      img.draggable = false;
      img.addEventListener('error', () => {
        if (!img.isConnected) return;
        const art = makeEl('div', 'asset-art');
        art.innerHTML = ICONS.image;
        img.replaceWith(art);
      }, { once: true });
      card.append(img);
    } else {
      const art = makeEl('div', `asset-art ${asset.type}`);
      art.innerHTML = ICONS[asset.type] || ICONS.video;
      if (asset.type === 'video') window.videoCovers.bind(art,asset);
      card.append(art);
    }

    const index = makeEl('span', 'asset-index', label || '');
    const remove = makeEl('button', 'asset-remove');
    remove.type = 'button';
    remove.title = '移除素材';
    remove.setAttribute('aria-label', `移除 ${asset.name}`);
    remove.draggable = false;
    remove.innerHTML = ICONS.close;
    remove.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      removeStudioAsset(asset.id);
    });
    card.append(index, remove);

    card.addEventListener('dragleave',e=>{
      if(!card.contains(e.relatedTarget))card.classList.remove('replace-target');
    });
    return card;
  }

  function cleanupAssetDrag() {
    state.studio.draggingAssetId = null;
    for (const node of $('assetStrip').querySelectorAll('.asset-card')) {
      node.classList.remove('dragging','replace-target');
      delete node.dataset.insert;
    }
  }

  function renderAssetStrip() {
    const strip = $('assetStrip');
    strip.replaceChildren();
    const entry = makeEl('div','asset-entry');
    const add = makeEl('button', 'asset-add');
    add.type = 'button';
    add.title = '添加素材';
    add.setAttribute('aria-label', '添加素材');
    add.innerHTML = ICONS.plus;
    add.addEventListener('click', () => $('assetFileInput').click());
    const library = makeEl('button','asset-browse','资产库');
    library.type = 'button';
    library.setAttribute('aria-haspopup','dialog');
    library.onclick = () => assetLibrary.open();
    entry.append(add,library);
    strip.append(entry);
    const labels = assetLabelMap();
    const ordered = groupedAssets();
    const shown = state.studio.activeTab === 'all'
      ? [...state.studio.assets]
      : ordered.filter((asset) => asset.type === state.studio.activeTab);
    for (const asset of shown) strip.append(createAssetCard(asset, labels.get(asset.id)));
    framing.refresh();
    renderAssetCounts();
  }

  async function addStudioFilesNow(files, replaceId) {
    if (replaceId && !state.studio.assets.some(a=>a.id===replaceId)) {
      return toast('目标素材已变化，请重新拖入','warning');
    }
    const list = [...files];
    if (!list.length) return;
    const paths = [];
    const missing = [];
    for (const file of list) {
      let path = '';
      try { path = window.museApp.pathForFile(file) || ''; } catch {}
      if (path) paths.push(path);
      else missing.push(file && file.name ? file.name : '文件');
    }
    if (missing.length) {
      toast(`${missing.length} 个文件无法读取路径，请从文件夹拖入`, 'warning', 4200);
    }
    if (!paths.length) return;
    const counts = typeCounts(state.studio.assets.filter(a=>a.id!==replaceId));
    if(workshop==='image' && (paths.length+counts.image>10 || paths.some(p=>!/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(p))))
      return toast(imageError,'warning');
    let result;
    try {
      result = await window.museApp.addAssets(paths, counts, workshop);
    } catch (err) {
      toast(`添加素材失败：${err && err.message ? err.message : err}`, 'error');
      return;
    }
    if (!result || !result.ok) {
      toast((result && result.error) || '添加素材失败', 'error');
      return;
    }
    const accepted = Array.isArray(result.accepted) ? result.accepted : [];
    const rejected = Array.isArray(result.rejected) ? result.rejected : [];
    if(workshop==='image' && !allowedImages([...state.studio.assets.filter(a=>a.id!==replaceId),...accepted]))
      return toast(imageError,'warning');
    if (replaceId && accepted.length) {
      // Import succeeded: replace only the original slot, never a historical
      // asset or whichever card happens to have this index after an async drop.
      if(!replaceSlot(replaceId,accepted[0]))return;
      toast('已替换素材，引用已同步','success',2000);
    } else if (accepted.length) {
      state.studio.assets.push(...accepted);
      closeMention();
      renderAssetStrip();
      renderAssetCounts();
      scheduleStudioDraftSave();
      toast(`已添加 ${accepted.length} 个素材`, 'success', 2000);
    }
    if (rejected.length) {
      const reasons = [];
      for (const item of rejected) {
        if (item.reason && !reasons.includes(item.reason)) reasons.push(item.reason);
      }
      toast(`${rejected.length} 个文件未添加：${reasons.slice(0, 2).join('；')}`, 'warning', 4600);
    }
  }

  function queueStudioFiles(files,replaceId=null) {
    if (replaceId && files.length!==1) return toast('替换时请拖入一个文件，批量添加请拖到空白处','info');
    const list = [...files];
    if (!list.length) return;
    state.studio.fileQueue = state.studio.fileQueue
      .then(() => addStudioFilesNow(list,replaceId))
      .catch((err) => {
        toast(`添加素材失败：${err && err.message ? err.message : err}`, 'error');
      });
  }

  function moveStudioAsset(dragId, targetId, after) {
    const assets = state.studio.assets;
    const from = assets.findIndex((asset) => asset.id === dragId);
    if (from < 0) return;
    const [moved] = assets.splice(from, 1);
    let target = assets.findIndex((asset) => asset.id === targetId);
    if (target < 0) {
      assets.splice(from, 0, moved);
      return;
    }
    assets.splice(target + (after ? 1 : 0), 0, moved);
    updateReferenceChipLabels();
    closeMention();
    renderAssetStrip();
    renderAssetCounts();
    scheduleStudioDraftSave();
  }

  function removeStudioAsset(assetId) {
    state.studio.assets = state.studio.assets.filter((asset) => asset.id !== assetId);
    removeReferenceChipsFor(assetId);
    updateReferenceChipLabels();
    closeMention();
    renderAssetStrip();
    renderAssetCounts();
    scheduleStudioDraftSave();
  }

  function clearStudioAssets() {
    state.studio.assets = [];
    removeAllReferenceChips();
    closeMention();
    renderAssetStrip();
    renderAssetCounts();
    scheduleStudioDraftSave();
  }

  /* ------------------------------------------------------------ prompt editor */

  function editorRoot() {
    return $('promptEditor');
  }

  function rangeAtEditorEnd(editor) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    return range;
  }

  function createReferenceChip(asset) {
    const labels = assetLabelMap();
    const chip = makeEl('span', 'ref-chip');
    chip.contentEditable = 'false';
    chip.dataset.assetId = asset.id;
    if (asset.type === 'image') {
      const img = makeEl('img');
      img.src = asset.url;
      img.alt = '';
      img.draggable = false;
      chip.append(img);
    } else {
      const thumb = makeEl('span', 'ref-thumb');
      thumb.innerHTML = asset.type === 'video' ? ICONS.video : ICONS.audio;
      if (asset.type === 'video') window.videoCovers.bind(thumb,asset);
      chip.append(thumb);
    }
    const label = makeEl('span', 'ref-label', `@${labels.get(asset.id) || ''}`);
    chip.append(label);
    return chip;
  }

  function updateReferenceChipLabels() {
    const editor = editorRoot();
    if (!editor) return;
    const labels = assetLabelMap();
    const ids = new Set(state.studio.assets.map((asset) => asset.id));
    for (const chip of [...editor.querySelectorAll('.ref-chip')]) {
      const id = chip.dataset.assetId;
      if (!ids.has(id) || !labels.has(id)) {
        chip.remove();
        continue;
      }
      const label = chip.querySelector('.ref-label');
      if (label) label.textContent = `@${labels.get(id)}`;
    }
  }

  function removeReferenceChipsFor(assetId) {
    const editor = editorRoot();
    if (!editor) return;
    for (const chip of [...editor.querySelectorAll('.ref-chip')]) {
      if (chip.dataset.assetId === assetId) chip.remove();
    }
  }

  function removeAllReferenceChips() {
    const editor = editorRoot();
    if (!editor) return;
    for (const chip of [...editor.querySelectorAll('.ref-chip')]) chip.remove();
  }

  // Use the same snapshot for submission, tracing and refilling the editor.
  // Only reference chips need rendering; typed or pasted text is not prose to normalize.
  function serializePrompt(tokens, assets) {
    const labels = assetLabelMap(assets);
    return tokens.map((token) => {
      if (token.type === 'text') return token.text;
      const label = labels.get(token.assetId);
      return label ? `@${label}` : '';
    }).join('');
  }

  function placeCaretAtEnd() {
    const editor = editorRoot();
    if (!editor) return;
    const range = rangeAtEditorEnd(editor);
    editor.focus();
    try {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  }

  function insertTextAtCaret(text) {
    const editor = editorRoot();
    if (!editor) return;
    const sel = window.getSelection();
    let range;
    if (sel && sel.rangeCount && editor.contains(sel.getRangeAt(0).startContainer)) {
      range = sel.getRangeAt(0);
    } else {
      range = rangeAtEditorEnd(editor);
    }
    range.deleteContents();
    const node = document.createTextNode(String(text));
    range.insertNode(node);
    const after = document.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    editor.focus();
    try {
      sel.removeAllRanges();
      sel.addRange(after);
    } catch {}
    scheduleStudioDraftSave();
  }

  function renderMentionPopup() {
    const popup = $('mentionPopup');
    popup.replaceChildren();
    const mention = state.studio.mention;
    if (!mention.items.length) {
      popup.append(makeEl('div', 'mention-empty', '先添加素材'));
      return;
    }
    mention.items.forEach((item, index) => {
      const button = makeEl('button', 'mention-item');
      button.type = 'button';
      button.setAttribute('role', 'option');
      button.dataset.index = String(index);
      const thumb = makeEl('span', 'mention-thumb');
      if (item.asset.type === 'image') {
        const img = makeEl('img');
        img.src = item.asset.url;
        img.alt = '';
        img.draggable = false;
        thumb.append(img);
      } else {
        thumb.innerHTML = item.asset.type === 'video' ? ICONS.video : ICONS.audio;
        if (item.asset.type === 'video') window.videoCovers.bind(thumb,item.asset);
      }
      const label = makeEl('span', 'mention-label', `@${item.label}`);
      const name = makeEl('span', 'mention-name', item.asset.name);
      button.append(thumb, label, name);
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => chooseMention(index));
      popup.append(button);
    });
    updateMentionActive();
  }

  function updateMentionActive() {
    const mention = state.studio.mention;
    const popup = $('mentionPopup');
    const items = [...popup.querySelectorAll('.mention-item')];
    for (const item of items) {
      const active = Number(item.dataset.index) === mention.index;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) {
        try { item.scrollIntoView({ block: 'nearest' }); } catch {}
      }
    }
  }

  function closeMention() {
    const mention = state.studio.mention;
    mention.open = false;
    mention.index = 0;
    mention.items = [];
    mention.range = null;
    mention.removeAt = null;
    const popup = $('mentionPopup');
    if (popup) {
      popup.classList.add('hidden');
      popup.replaceChildren();
    }
  }

  function openMention({ typedAt = false } = {}) {
    const editor = editorRoot();
    if (!editor) return;
    if (!state.studio.assets.length) {
      closeMention();
      toast('先添加素材，再在提示词里 @ 引用', 'info');
      return;
    }
    const mention = state.studio.mention;
    let removeAt = null;
    let anchor = null;
    if (typedAt) {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (!editor.contains(range.startContainer) || !range.collapsed) return;
      if (range.startContainer.nodeType !== Node.TEXT_NODE) return;
      const offset = range.startOffset;
      if (offset <= 0 || range.startContainer.data[offset - 1] !== '@') return;
      removeAt = { node: range.startContainer, start: offset - 1, end: offset };
      anchor = range.cloneRange();
    } else {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const current = sel.getRangeAt(0);
        if (editor.contains(current.startContainer) && editor.contains(current.endContainer)) anchor = current.cloneRange();
      }
      if (!anchor) anchor = rangeAtEditorEnd(editor);
      editor.focus();
      try {
        const select = window.getSelection();
        select.removeAllRanges();
        select.addRange(anchor.cloneRange());
      } catch {}
    }
    mention.open = true;
    mention.index = 0;
    mention.removeAt = removeAt;
    mention.range = anchor;
    const labels = assetLabelMap();
    mention.items = groupedAssets().map((asset) => ({ asset, label: labels.get(asset.id) || '' }));
    renderMentionPopup();
    $('mentionPopup').classList.remove('hidden');
    updateMentionActive();
  }

  function chooseMention(index) {
    const mention = state.studio.mention;
    if (!mention.open) return;
    const item = mention.items[index];
    if (!item) return;
    const editor = editorRoot();
    if (!editor) return;
    let anchor = null;
    if (mention.removeAt && mention.removeAt.node && mention.removeAt.node.isConnected) {
      const { node, start, end } = mention.removeAt;
      const length = (node.data || '').length;
      anchor = document.createRange();
      anchor.setStart(node, Math.max(0, Math.min(start, length)));
      anchor.setEnd(node, Math.max(0, Math.min(end, length)));
      anchor.deleteContents();
      anchor.collapse(true);
    } else if (mention.range && mention.range.startContainer && mention.range.startContainer.isConnected && editor.contains(mention.range.startContainer)) {
      anchor = mention.range.cloneRange();
      anchor.deleteContents();
      anchor.collapse(true);
    } else {
      anchor = rangeAtEditorEnd(editor);
    }
    const chip = createReferenceChip(item.asset);
    const space = document.createTextNode(' ');
    const fragment = document.createDocumentFragment();
    fragment.append(chip, space);
    anchor.insertNode(fragment);
    const after = document.createRange();
    after.setStart(space, 1);
    after.collapse(true);
    closeMention();
    editor.focus();
    try {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(after);
    } catch {}
    scheduleStudioDraftSave();
  }

  function handleEditorInput(event) {
    const editor = editorRoot();
    if (!editor) return;
    const hasChips = !!editor.querySelector('.ref-chip');
    if (!hasChips && !editor.textContent.replace(/\u200b/g, '').trim()) {
      // Browsers leave a stray <br> after deleting the last character.
      if (editor.querySelector('br') || editor.innerHTML === '<br>') editor.replaceChildren();
    }
    scheduleStudioDraftSave();
    if (event && (event.inputType === 'insertText' || event.inputType === 'insertCompositionText') && !event.isComposing) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const range = sel.getRangeAt(0);
        if (editor.contains(range.startContainer) && range.collapsed && range.startContainer.nodeType === Node.TEXT_NODE) {
          const offset = range.startOffset;
          const previous = offset > 0 ? range.startContainer.data[offset - 1] : '';
          if (previous === '@') {
            openMention({ typedAt: true });
            return;
          }
        }
      }
    }
    if (state.studio.mention.open) closeMention();
  }

  function handleEditorKeydown(event) {
    if (event.isComposing) return;
    const editor = editorRoot();
    if (!editor) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if ($('promptDialog').open) collapsePrompt();
      submitVideoJob();
      return;
    }
    const mention = state.studio.mention;
    if (mention.open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (mention.items.length) {
          mention.index = (mention.index + (event.key === 'ArrowDown' ? 1 : -1) + mention.items.length) % mention.items.length;
          updateMentionActive();
        }
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        chooseMention(mention.index);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMention();
        return;
      }
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
        closeMention();
      }
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      closeMention();
      insertTextAtCaret('\n');
    }
  }

// Move the real editor instead of converting markup to text or keeping two
  // drafts. The @ chips, selection, native undo and debounce all stay together.
  function moveComposer(target) {
    const body=$('composerBody'), strip=$('assetStrip'), left=strip.scrollLeft;
    if (target.moveBefore) target.moveBefore(body,target.firstElementChild);
    else target.prepend(body);
    strip.scrollLeft=left;
  }

  function promptCaret() {
    const sel = window.getSelection(), editor=editorRoot();
    if (!sel?.rangeCount || !editor.contains(sel.anchorNode) || !editor.contains(sel.focusNode)) return null;
    return [sel.anchorNode,sel.anchorOffset,sel.focusNode,sel.focusOffset];
  }

  function focusPrompt(caret, scroll) {
    const editor=editorRoot();
    editor.focus({preventScroll:true});
    if (caret && editor.contains(caret[0]) && editor.contains(caret[2])) {
      try { window.getSelection().setBaseAndExtent(...caret); } catch { placeCaretAtEnd(); }
    }
    editor.scrollTop=scroll;
    if (caret && window.getSelection()?.rangeCount) {
      const r=window.getSelection().getRangeAt(0).getBoundingClientRect();
      const box=editor.getBoundingClientRect();
      if (r.height && (r.bottom>box.bottom || r.top<box.top)) editor.scrollTop+=r.top-box.top-box.height/2;
    }
  }

  function collapsePrompt() {
    const dialog=$('promptDialog');
    if ($('composerBody').parentElement===$('composerPanel')) return;
    const caret=promptCaret(), scroll=editorRoot().scrollTop;
    closeMention();
    if (dialog.open) dialog.close();
    moveComposer($('composerPanel'));
    $('expandPrompt').setAttribute('aria-expanded','false');
    focusPrompt(caret,scroll);
    scheduleStudioDraftSave();
  }

  function bindPromptDialog(editor) {
    const dialog=$('promptDialog'), expand=$('expandPrompt'), at=$('promptMention');
    const count=()=>{
      if (!dialog.open) return;
      const n=serializePrompt(capturePromptTokens(),state.studio.assets).length;
      $('promptLength').textContent=n.toLocaleString('zh-CN')+' / 16,000';
      $('promptLength').classList.toggle('over',n>16000);
      at.disabled=!state.studio.assets.length;
    };
    new MutationObserver(count).observe(editor,{childList:true,subtree:true,characterData:true});
    expand.innerHTML=ICONS.expand;
    $('collapsePrompt').innerHTML=ICONS.shrink;
    for (const b of [expand,$('collapsePrompt'),$('promptDone'),at])
      b.addEventListener('mousedown',e=>e.preventDefault());
    expand.onclick=()=>{
      if (dialog.open) return;
      const caret=promptCaret(), scroll=editor.scrollTop;
      closeMention();
      moveComposer($('promptPaper'));
      dialog.showModal();
      expand.setAttribute('aria-expanded','true');
      focusPrompt(caret,scroll);
      count();
    };
    at.onclick=()=>openMention();
    $('collapsePrompt').onclick=$('promptDone').onclick=collapsePrompt;
    dialog.oncancel=e=>{
      e.preventDefault();
      if (state.studio.mention.open) closeMention();
      else collapsePrompt();
    };
    dialog.onclose=()=>{ if (!dialog.open) collapsePrompt(); };
    dialog.onclick=e=>{
      if (e.target!==dialog) return;
      const r=dialog.getBoundingClientRect();
      if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) collapsePrompt();
    };
  }

  function initPromptEditor() {
    const editor = editorRoot();
    if (!editor) return;
    bindPromptDialog(editor);
    editor.addEventListener('input', handleEditorInput);
    editor.addEventListener('keydown', handleEditorKeydown);
    editor.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
      closeMention();
      if (text) insertTextAtCaret(text.replace(/\r\n/g, '\n'));
    });
  }

  /* ------------------------------------------------------------ draft persistence */

  function capturePromptTokens() {
    const editor = editorRoot();
    if (!editor) return [];
    const tokens = [];
    const pushText = (text) => {
      if (!text) return;
      if (tokens.length && tokens[tokens.length - 1].type === 'text') {
        tokens[tokens.length - 1].text += text;
      } else {
        tokens.push({ type: 'text', text });
      }
    };
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        pushText(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.classList.contains('ref-chip')) {
        const id = node.dataset.assetId;
        if (id) tokens.push({ type: 'ref', assetId: id });
        return;
      }
      if (node.tagName === 'BR') {
        pushText('\n');
        return;
      }
      for (const child of node.childNodes) walk(child);
      if (/^(DIV|P|LI|BLOCKQUOTE)$/.test(node.tagName)) pushText('\n');
    };
    for (const child of editor.childNodes) walk(child);
    return tokens;
  }

  function paintPromptTokens(tokens) {
    const editor = editorRoot();
    if (!editor) return;
    editor.replaceChildren();
    const assets = new Map(state.studio.assets.map((asset) => [asset.id, asset]));
    for (const token of Array.isArray(tokens) ? tokens : []) {
      if (!token || typeof token !== 'object') continue;
      if (token.type === 'ref') {
        const asset = assets.get(token.assetId);
        if (asset) editor.append(createReferenceChip(asset));
      } else if (token.type === 'text' && typeof token.text === 'string' && token.text) {
        editor.append(document.createTextNode(token.text));
      }
    }
  }

  function studioDraftPayload() {
    return {
      assetIds: state.studio.assets.map((asset) => asset.id),
      cuts:Object.fromEntries(state.studio.assets.filter(a=>a.cut).map(a=>[a.id,a.cut])),
      promptTokens: capturePromptTokens(),
      params: {...readStudioParams(),count:Number($('copiesSelect').value)||1},
      activeTab: state.studio.activeTab,
    };
  }

  async function saveStudioDraft() {
    if (!state.studio.draftLoaded) return;
    try {
      await window.museApp.saveDraft(studioDraftPayload());
    } catch {
      // Draft saving must never interrupt composing or a running queue.
    }
  }

  function scheduleStudioDraftSave(delay = 320) {
    if (!state.studio.draftLoaded) return;
    if (state.studio.draftSaveTimer) clearTimeout(state.studio.draftSaveTimer);
    state.studio.draftSaveTimer = setTimeout(() => {
      state.studio.draftSaveTimer = null;
      saveStudioDraft();
    }, delay);
  }

  function restoreStudioDraft(draft) {
    if (!draft || typeof draft !== 'object') return;
    const counts = { image: 0, video: 0, audio: 0 };
    const assets = [];
    for (const asset of Array.isArray(draft.assets) ? draft.assets : []) {
      if (!asset || counts[asset.type] === undefined) continue;
      if (workshop==='image'&&(asset.type!=='image'||assets.length>=10))continue;
      if (counts[asset.type] >= ASSET_LIMITS[asset.type]) continue;
      counts[asset.type]++;
      assets.push(asset);
    }
    state.studio.assets = assets;
    state.studio.activeTab = workshop==='image'?'all':['all', 'image', 'video', 'audio'].includes(draft.activeTab) ? draft.activeTab : 'all';
    state.studio.params = {
      ratio: framing.restore(draft.params||{}),
      count: 1,
      duration: Math.max(4, Math.min(30, Math.floor(Number(draft.params && draft.params.duration) || 30))),
    };
    try {
      $('ratioSelect').value = state.studio.params.ratio;
      $('durationSelect').value = String(state.studio.params.duration);
      renderSettings();
      const copies=$('copiesSelect');
      copies.value=String(Math.min(state.copiesMax,Number(draft.params?.count)||1));
      restoreMoreOptions(draft.params?.more);
      state.studio.params.more = readMoreOptions();
      syncAllUiSelects();
    } catch {}
    renderAssetStrip();
    renderAssetCounts();
    paintPromptTokens(draft.promptTokens || []);
  }

  /* ------------------------------------------------------------ jobs, playback, trace */

  const MEDIA_STAGES = new Set(['refreshing_media','waiting_media','requesting_media','receiving_media','checking_media','downloading']);

  function jobStatusText(job) {
    if (!job) return '';
    if(job.stage==='abandoned')return '已放弃';
    if(job.status==='pending_download'&&job.imagePreview)return '预览 · 待原图';
    if(canUpgrade(job))return '仅预览';
    if(job.status==='running'&&job.retrieving&&isPicture(job))return '取原图中';
    if (durationWarning(job)) return jobIsPartial(job) ? '部分完成 · 时长异常' : '时长异常';
    if (job.status === 'succeeded') return jobIsPartial(job) ? '部分完成' : '已完成';
    if (job.status === 'pending_download') return job.stage === 'unconfirmed' ? '待确认' : '待取回';
    if (job.status === 'running' && job.outputs?.length) return `已取回 ${job.outputs.length}/${jobRequestedCount(job)}`;
    if (job.status === 'running' && MEDIA_STAGES.has(job.stage)) {
      return {refreshing_media:'重读中',waiting_media:isPicture(job)?'等待原图':'等待片源',requesting_media:'连接中',receiving_media:'下载中',checking_media:'校验中',downloading:'保存中'}[job.stage];
    }
    if (job.status === 'running' && job.autoRetryOf && job.attempts>1 &&
        ['retrying','preparing','uploading','sending'].includes(job.stage)) return '重提中';
    if (job.status === 'running' && job.stage === 'composer_ready') return '待发送';
    if (job.status === 'running' && job.stage === 'verifying') return '核对中';
    if (job.status === 'running' && job.stage === 'confirming') return '查收中';
    if (job.status === 'running') return job.retrieving || job.stage === 'downloading' ? '取回中' : '生成中';
    if (job.status === 'queued') return '排队中';
    if (job.status === 'failed') {
      if (job.quotaError) return '额度不足';
      const receipt=(job.error || '').replace(/\s/g,'');
      if (/^生成失败[:：](?:服务端|服务器|服务)?(?:返回)?(?:HTTP)?500(?:[，,。.]|$)/i.test(receipt)) return '服务错误 · 500';
      if (/^生成失败[:：](?:视频生成|生成|服务端|服务器|视频生成服务|服务|系统)(?:暂时)?繁忙/.test(receipt)) return '服务繁忙';
      if (/^生成失败：视频模型安全检查(?:拦截|未通过)/.test(job.error || '')) return '安全检查未通过';
      if (/^生成失败：(?:视频工具)?完整性检查(?:未通过|失败)/.test(job.error || '')) return '完整性检查未通过';
      return '失败';
    }
    if (job.status === 'canceled') return '已取消';
    return job.status || '';
  }

  function outputDefaultName(job, output) {
    const ext = (String(output.file || '').match(/\.[a-z0-9]+$/i) || ['.mp4'])[0];
    if (output.exportPath) return output.exportPath.split(/[\\/]/).pop();
    return `muse-${job.id}-${output.index}${ext}`;
  }

  function jobOutputSummary(output, includeName = true) {
    const parts = [];
    if (output.width && output.height) parts.push(`${output.width}×${output.height}`);
    const duration = formatVideoDuration(output.duration);
    if (duration) parts.push(duration);
    if (output.size) parts.push(formatBytes(output.size));
    if (!includeName) return parts.join(' · ') || '视频文件';
    if (output.exportPath) parts.push(output.exportPath.split(/[\\/]/).pop());
    else if (output.sourceName) parts.push(output.sourceName);
    return parts.join(' · ') || (output.file || '视频文件');
  }

  function outputChips(output) {
    const box = makeEl('span','job-output-sub output-chips');
    const dims = output.width && output.height ? output.width+'×'+output.height : '';
    for (const [kind,label,value] of [
      ['dimensions','分辨率',dims], ['duration','时长',formatVideoDuration(output.duration)],
      ['size','大小',output.size && formatBytes(output.size)]
    ]) {
      if (!value) continue;
      const chip = makeEl('span','output-chip output-'+kind,value);
      chip.title = label+'：'+value;
      box.append(chip);
    }
    if (!box.childElementCount) box.textContent = '成品文件';
    return box;
  }

  function selectableJob(job) {
    return ['succeeded', 'failed', 'canceled', 'pending_download'].includes(job.status);
  }

  function jobPrompt(text) {
    const prompt = makeEl('div','job-prompt');
    const value = text || '（无提示词）';
    prompt.title = value;
    for (const part of value.split(/(@(?:图片|视频|音频)\d+)/g)) {
      if (/^@(?:图片|视频|音频)\d+$/.test(part)) {
        prompt.append(makeEl('span','prompt-reference',part));
      } else prompt.append(document.createTextNode(part));
    }
    return prompt;
  }

  // Work only from the historical submission, never from the current draft.
  function submittedReferences(job) {
    const assets = (Array.isArray(job?.assets) ? job.assets : [])
      .filter(a=>a && ['image','audio','video'].includes(a.type));
    const labels = jobAssetLabels({assets});
    return assets.map(a=>{
      const id = String(a.id || '');
      const ext = String(a.ext || String(a.name || '').match(/\.[a-z0-9]{2,5}$/i)?.[0] || '').toLowerCase();
      const prefix = 'muse-media://asset/' + id + '/';
      const source = a.url || prefix + 'source' + ext;
      const url = /^[a-zA-Z0-9_-]+$/.test(id) && typeof source === 'string' &&
        source.startsWith(prefix) && /^source\.[a-z0-9]{2,5}$/i.test(source.slice(prefix.length)) ? source : '';
      return {id:a.id, type:a.type, cut:a.cut, sha256:a.sha256, size:a.size, name:a.name || '未命名素材', label:'@' + labels.get(a.id), url};
    });
  }

  function referenceButton(ref, onClick) {
    const btn = makeEl('button','ref-thumb ref-' + ref.type);
    btn.type = 'button';
    btn.title = ref.label + ' · ' + ref.name;
    btn.setAttribute('aria-label','预览 ' + btn.title);
    btn.setAttribute('aria-haspopup','dialog');
    btn.innerHTML = assetThumbSvg(ref);
    if (ref.type === 'video') window.videoCovers.bind(btn,ref);
    if (ref.type === 'image' && ref.url) {
      const img = makeEl('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.draggable = false;
      img.onerror = () => { img.remove(); btn.title += '（缩略图不可用）'; };
      img.src = ref.url;
      btn.append(img);
    }
    btn.onclick = onClick;
    return btn;
  }

  function openReferences(refs, initial, action=null) {
    const dialog = $('referenceDialog'), viewer = $('referenceViewer'), strip = $('referenceStrip');
    const prev = $('referencePrev'), next = $('referenceNext');
    const copy = $('copyReference'), feedback = $('referenceFeedback');
    let copying=false;
    copy.onclick = async () => {
      const id = refs[current].id;
      if (!id || copying) return;
      copying = copy.disabled = true;
      feedback.textContent = '正在复制…';
      try {
        const r = await window.museApp.library('copy',{'asset-id':[id]});
        if (refs[current].id===id) feedback.textContent = r.ok ? '已复制' : r.error;
      } catch { feedback.textContent='复制失败'; }
      finally { copying=false; copy.disabled=!refs[current].id; }
    };
    const edit=$('editReference');
    edit.hidden=!action;
    edit.onclick=action?()=>{
      viewer.querySelector('video,audio')?.pause();
      startEdit(refs[current],action,dialog);
    }:null;
    let current = initial, clearPreview;
    function clearViewer() {
      clearPreview?.();clearPreview=null;
      const media = viewer.querySelector('video,audio');
      if (media) {
        media.onerror = null;
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
      viewer.replaceChildren();
    }
    function show(index) {
      clearViewer();
      current = (index + refs.length) % refs.length;
      const ref = refs[current];
      feedback.textContent='';
      copy.disabled=copying||!ref.id;
      $('referenceNumber').textContent = ref.label;
      $('referenceName').textContent = ref.name;
      $('referenceName').title = ref.name;
      $('referencePosition').textContent = (current + 1) + ' / ' + refs.length;
      for (const [n,btn] of Array.from(strip.children).entries())
        btn.setAttribute('aria-pressed', String(n === current));
      strip.children[current].scrollIntoView({block:'nearest',inline:'nearest'});
      const missing = makeEl('span','ref-unavailable','无法预览此素材，文件可能已移除或格式不受支持。');
      if (!ref.url) { viewer.append(missing); return; }
      const el = makeEl(ref.type === 'image' ? 'img' : ref.type);
      if (ref.type === 'video' || ref.type === 'image') el.crossOrigin = 'anonymous';
      if (ref.type === 'image') el.alt = ref.label;
      else { el.controls = true; el.preload = 'metadata'; }
      el.onerror = () => { if (el.parentNode === viewer) el.replaceWith(missing); };
      viewer.append(el);
      if(ref.cut){
        feedback.textContent='裁剪预览';
        copy.title='复制完整原件';
      }else copy.title='复制素材';
      clearPreview=window.workshopMedia.preview(viewer,el,ref.cut);
      el.src = ref.url;
    }
    strip.replaceChildren(...refs.map((ref,i)=>referenceButton(ref,()=>show(i))));
    strip.hidden = prev.hidden = next.hidden = refs.length === 1;
    prev.onclick = () => show(current-1);
    next.onclick = () => show(current+1);
    dialog.onkeydown = event => {
      if (refs.length < 2 || event.target.matches('video,audio') || event.isComposing) return;
      if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      show(current + (event.key === 'ArrowLeft' ? -1 : 1));
    };
    dialog.querySelector('.agent-close').onclick = () => dialog.close();
    dialog.onclose = () => {
      clearViewer();
      strip.replaceChildren();
      dialog.onkeydown = dialog.onclose = prev.onclick = next.onclick = copy.onclick = edit.onclick = null;
    };
    dialog.showModal();
    show(initial);
  }

  function promptWithReferences(job) {
    const row = makeEl('div','batch-prompt-row');
    const refs = submittedReferences(job);
    const prompt = jobPrompt(job.promptOriginal);
    row.append(prompt);
    if (!refs.length) {
      row.append(makeEl('span','ref-empty','纯文本'));
      return row;
    }
    const preview = makeEl('div','batch-refs');
    preview.setAttribute('role','group');
    preview.setAttribute('aria-label','使用素材，共 ' + refs.length + ' 个');
    const limit = 3;
    refs.slice(0,limit).forEach((ref,i)=>preview.append(referenceButton(ref,()=>openReferences(refs,i))));
    if (refs.length > limit) {
      const more = makeEl('button','ref-more','+' + (refs.length-limit));
      more.type = 'button';
      more.title = '查看全部 ' + refs.length + ' 个素材';
      more.setAttribute('aria-label',more.title);
      more.setAttribute('aria-haspopup','dialog');
      more.onclick = () => openReferences(refs,limit);
      preview.append(more);
    }
    row.append(preview);
    return row;
  }

  function batchHeader(first, group) {
    const header = makeEl('header','batch-header');
    const heading = makeEl('div','batch-heading');
    const icon = makeEl('span','batch-symbol');
    icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/></svg>';
    const number = String(first.groupSeq).padStart(4,'0');
    const chips = makeEl('div','job-chips');
    const amount=group.reduce((sum,j)=>sum+jobRequestedCount(j),0);
    const source=makeEl('span','job-chip source-chip',first.agent?.name || (first.requestId?'本地 CLI':mediaLabel(first)+'工坊'));
    if (first.agent?.tag) source.title=first.agent.name+' · '+first.agent.tag;
    chips.append(makeEl('span','job-chip amount-chip',amount+(isPicture(first)?' 张图片':' 个视频')),
      makeEl('span','job-chip ratio-chip',first.params?.ratio==='smart'?'智能':first.params?.ratio || '16:9'),
      ...(!isPicture(first)?[makeEl('span','job-chip seconds-chip',`${first.params?.duration || 30} 秒`)]:[]),source);
    const done = group.filter(job => job.status === 'succeeded' && !jobIsPartial(job)).length;
    const warned = group.filter(durationWarning).length;
    const progress = makeEl('div','batch-progress'+(warned ? ' with-warning' : done === group.length ? ' complete' : ''));
    const segments = makeEl('span','batch-segments');
    segments.setAttribute('aria-hidden','true');
    for (const job of group) segments.append(makeEl('i',durationWarning(job) ? 'with-warning' : jobIsPartial(job) ? 'partial' : job.status));
    progress.append(segments,makeEl('span','',`已完成 ${done} / ${group.length}` + (warned ? ` · ${warned} 个时长异常` : '')));
    const recall=makeEl('button','mini-btn batch-recall');
    recall.type='button';
    recall.dataset.action='recall';
    recall.dataset.jobId=first.id;
    recall.title='将整组共用的提示词、素材和参数回填到工坊，保留当前并发上限';
    recall.setAttribute('aria-label','回填任务组 '+number);
    recall.innerHTML=ICONS.recall;
    recall.append(document.createTextNode('回填'));
    heading.append(icon,makeEl('strong','',`任务组 ${number}`),chips,progress,recall);
    header.append(heading,promptWithReferences(first));
    return header;
  }

  function createJobCard(job) {
    const partial = jobIsPartial(job);
    const hasOutput = Array.isArray(job.outputs) && job.outputs.length > 0;
    const compact = !hasOutput || (job.status === 'succeeded' && !partial && job.outputs.length === 1);
    const selectable = selectableJob(job);
    const selected = selectable && state.jobsSelected.has(job.id);
    const card = makeEl('article', `job-card ${job.status}${partial ? ' partial' : ''}${selected ? ' selected' : ''}`);
    if (durationWarning(job)) card.classList.add('with-warning');
    card.dataset.jobId = job.id;

    const top = makeEl('div', 'job-top');
    if (compact) {
      card.classList.add('compact-output');
      if (!selectable) card.append(makeEl('span','job-select-space'));
    }
    if (selectable) {
      const selectBox = makeEl('input', 'job-select');
      selectBox.type = 'checkbox';
      selectBox.dataset.jobId = job.id;
      selectBox.checked = selected;
      selectBox.title = '选择任务';
      selectBox.setAttribute('aria-label', `选择任务 ${job.id}`);
      selectBox.addEventListener('change', () => {
        if (selectBox.checked) state.jobsSelected.add(job.id);
        else state.jobsSelected.delete(job.id);
        card.classList.toggle('selected', selectBox.checked);
        updateJobSelectionUi();
      });
      (compact ? card : top).append(selectBox);
    }
    const status = makeEl('span', 'job-status');
    status.append(makeEl('i'), document.createTextNode(jobStatusText(job)));
    top.append(makeEl('strong','job-video-label',`${mediaLabel(job)} ${job.groupIndex || 1}`),status);
    if (!compact) card.append(top);

    const meta = makeEl('div', 'job-meta');
    if (job.accountEmail) {
      const email = makeEl('span', 'job-email', job.accountEmail);
      email.title = job.accountEmail;
      meta.append(email, makeEl('span', 'job-sep', '·'));
    }
    if (job.status === 'running' && job.startedAt) {
      const elapsed = makeEl('span', 'job-elapsed', formatElapsed(Date.now() - job.startedAt));
      elapsed.dataset.jobId = job.id;
      elapsed.dataset.start = String(job.startedAt);
      meta.append(elapsed);
    } else if (job.finishedAt && job.startedAt) {
      meta.append(makeEl('span', 'job-elapsed', `用时 ${formatElapsed(job.finishedAt - job.startedAt)}`));
    } else {
      meta.append(makeEl('span', 'job-created', `创建 ${formatDateTime(job.createdAt)}`));
    }
    if (!compact) card.append(meta);

    let message = '';
    if (job.status === 'queued' || job.status === 'running' || job.status === 'canceled') message = job.message || '';
    if (job.status === 'pending_download') message = job.message || '本地未保存，可重新取回原成品。';
    if (job.status === 'failed') message = job.error || job.message || '';
    if (partial) message = job.message || `部分完成：${job.outputs.length}/${jobRequestedCount(job)} 个视频`;
    if (job.status === 'succeeded' && !partial && job.message && job.message!=='已生成图片' && !/^已生成\s*\d+\s*个视频$/.test(job.message)) message = job.message;
    const note = message && makeEl('div','job-message',message.length > 420 ? `${message.slice(0, 420)}…` : message);
    const actions = makeEl('div','job-actions');
    if (note && !compact) card.append(note);

    if (compact && !hasOutput) {
      card.classList.add('batch-note');
      const row = makeEl('div','job-output');
      const symbol = makeEl('span','batch-placeholder');
      symbol.innerHTML = job.status === 'failed'
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
      if(isPicture(job)&&job.imagePreview){
        const img=new Image();img.src=job.imagePreview.url;img.alt='查看本地预览';
        const button=makeEl('button','job-output-play still cached-preview');
        button.title='查看已保留的预览，不是原图';
        button.onclick=()=>{
          const box=$('cachedDialog');
          $('cachedFrame').src=job.imagePreview.url;
          $('cachedInfo').textContent='本地预览 · '+job.imagePreview.width+'×'+job.imagePreview.height+' · 非原图';
          box.showModal();
        };
        button.append(img);symbol.replaceChildren(button);
      }
      const info = makeEl('div','job-output-info');
      info.append(top);
      if (note) info.append(note);
      row.append(symbol,info,meta,actions);
      card.append(row);
    } else if (hasOutput) {
      const outputs = makeEl('div', 'job-outputs');
      for (const output of [...job.outputs].sort((a, b) => a.index - b.index)) {
        const row = makeEl('div', 'job-output');
        const play = makeEl('button', 'job-output-play');
        play.type = 'button';
        play.title = isPicture(job)?'查看图片':'播放视频';
        play.setAttribute('aria-label', `${play.title} · ${job.id} · ${output.index}`);
        play.dataset.action = 'play';
        play.dataset.jobId = job.id;
        play.dataset.outputIndex = String(output.index);
        if(isPicture(job)){
          const img=new Image();
          img.loading='lazy';img.alt='';img.src=output.url;
          play.classList.add('still');play.append(img);
        }else{
          play.innerHTML = ICONS.play;
          window.videoCovers.bind(play,output);
        }
        const info = makeEl('div', 'job-output-info');
        info.append(
          compact ? top : makeEl('div', 'job-output-title', `${mediaLabel(job)} ${job.groupIndex || output.index}`),
          outputChips(output)
        );
        info.title = [output.exportPath,output.sourceName,output.file].filter(Boolean).join('\n');
        if (output.exportError) info.append(makeEl('div','export-error',output.exportError));
        const fileActions = makeEl('div', 'job-output-actions');
        const save = makeEl('button', 'mini-btn');
        save.type = 'button';
        save.dataset.action = 'save';
        save.dataset.jobId = job.id;
        save.dataset.outputIndex = String(output.index);
        save.innerHTML = ICONS.save;
        save.append(document.createTextNode('另存'));
        const folder = makeEl('button', 'mini-btn');
        folder.type = 'button';
        folder.dataset.action = 'folder';
        folder.dataset.jobId = job.id;
        folder.dataset.outputIndex = String(output.index);
        folder.innerHTML = ICONS.folder;
        folder.append(document.createTextNode('文件夹'));
        const keep = makeEl('button','mini-btn library-output');
        keep.type = 'button';
        keep.title = '加入资产库';
        keep.setAttribute('aria-label','加入资产库');
        keep.dataset.action = 'library';
        keep.dataset.jobId = job.id;
        keep.dataset.outputIndex = output.index;
        keep.innerHTML = ICONS.plus;
        keep.append(makeEl('span','','入库'));
        fileActions.append(save,folder,keep);
        if (compact) row.append(play, info, meta, fileActions, actions);
        else row.append(play, info, fileActions);
        outputs.append(row);
      }
      card.append(outputs);
    }

    if (compact && hasOutput && note) card.append(note);
    if (job.status === 'queued') {
      const cancel = makeEl('button', 'mini-btn');
      cancel.type = 'button';
      cancel.dataset.action = 'cancel';
      cancel.dataset.jobId = job.id;
      cancel.title = '取消排队；任务的参数和记录会保留';
      cancel.append(document.createTextNode('取消'));
      actions.append(cancel);
    }
    if (job.status === 'running') {
      const monitor = makeEl('button', 'mini-btn primary');
      monitor.type = 'button';
      monitor.dataset.action = 'monitor';
      monitor.dataset.jobId = job.id;
      monitor.innerHTML = ICONS.monitor;
      monitor.append(document.createTextNode('查看画面'));
      actions.append(monitor);
      const cancel = makeEl('button', 'mini-btn');
      cancel.type = 'button';
      cancel.dataset.action = 'cancel';
      cancel.dataset.jobId = job.id;
      cancel.title = '取消任务；记录和已完成的成品会保留';
      cancel.append(document.createTextNode('取消'));
      actions.append(cancel);
    }
    if (job.status === 'pending_download'||canUpgrade(job)) {
      const retrieve = makeEl('button', 'mini-btn');
      retrieve.type = 'button';
      retrieve.dataset.action = 'retrieve';
      retrieve.dataset.jobId = job.id;
      retrieve.title = '从原账号取回缺少的成品，不会重新提交生成任务';
      retrieve.innerHTML = ICONS.retry;
      if(canUpgrade(job))retrieve.title='当前为低分辨率预览。只查找原图，不会重新生成，失败保留原文件';
      retrieve.append(document.createTextNode(canUpgrade(job)||job.imagePreview?'取原图':'重新取回'));
      actions.append(retrieve);
      if(job.status==='pending_download'){
        const abandon=makeEl('button','mini-btn','放弃取回');
        abandon.type='button';abandon.dataset.action='abandon';abandon.dataset.jobId=job.id;
        abandon.title='停止本地查收，保留文件和溯源记录';actions.append(abandon);
      }
    }
    if (job.status === 'failed' || (job.status === 'canceled'&&job.stage!=='abandoned')) {
      const retry = makeEl('button', 'mini-btn');
      retry.type = 'button';
      retry.dataset.action = 'retry';
      retry.dataset.jobId = job.id;
      retry.innerHTML = ICONS.retry;
      const regenerate=job.status==='failed'&&!job.outputs?.length&&/^生成失败[:：]/.test(job.error||'');
      if(regenerate)retry.title='重新提交生成任务，可能消耗额度';
      retry.append(document.createTextNode(regenerate?'重新生成':'重试'));
      actions.append(retry);
    }
    const trace = makeEl('button', 'mini-btn');
    trace.type = 'button';
    trace.dataset.action = 'trace';
    trace.dataset.jobId = job.id;
    trace.innerHTML = ICONS.trace;
    trace.append(document.createTextNode('溯源'));
    actions.append(trace);
    if (!compact) card.append(actions);

    return card;
  }

  const fileOf = job => job.historyId || 'default';
  const currentHistoryJobs = () => state.jobs.filter(job => kindOf(job)===workshop && fileOf(job) === state.history.activeId);
  let historyKey = '';
  function renderHistory() {
    const {activeId,files} = state.history;
    const groups = new Map(files.map(f=>[f.id,new Set()]));
    for (const j of state.jobs) if(kindOf(j)===workshop)groups.get(fileOf(j))?.add(j.groupId || j.id);
    // Keep the same DOM node when selecting an inactive file. Replacing
    // the tab between two clicks prevents the browser from emitting dblclick.
    const key = JSON.stringify(files.map(f=>[f.id,f.name]));
    const tabs = $('historyTabs');
    const selected = tabs.querySelector('[aria-pressed=true]')?.dataset.file;
    if (key!==historyKey) {
      const left=tabs.scrollLeft;
      historyKey=key;
      const add = $('historyNew');
      tabs.replaceChildren();
      for (const f of files) {
        const b = makeEl('button','history-tab');
        b.type='button'; b.dataset.file=f.id;b.draggable=true;
        b.setAttribute('aria-haspopup','menu');
        b.append(makeEl('span','history-label',f.name),makeEl('span','history-count',''));
        b.onclick=()=>{if (f.id!==state.history.activeId) changeHistory({action:'select',collection:f.id}).catch(e=>toast(e.message,'error'));};
        tabs.append(b);
      }
      tabs.append(add);
      tabs.scrollLeft=left;
    }
    for (const [i,f] of files.entries()) {
      const b=tabs.children[i], n=groups.get(f.id).size;
      b.title=f.name+' · '+n+' 个任务组 · 右键管理，拖动排序';
      b.setAttribute('aria-pressed',String(activeId===f.id));
      const count=b.querySelector('.history-count');
      if (count.textContent!==String(n)) count.textContent=String(n);
      if (activeId===f.id && selected!==activeId) {
        const box=b.getBoundingClientRect(),pane=tabs.getBoundingClientRect();
        if (box.left<pane.left) tabs.scrollLeft+=box.left-pane.left;
        else {
          const edge = i===files.length-1 ? $('historyNew').getBoundingClientRect().right : box.right;
          if (edge>pane.right) tabs.scrollLeft+=Math.min(edge-pane.right,box.left-pane.left);
        }
      }
    }
  }

  async function changeHistory(input) {
    const kind=input.kind||workshop;
    const result = await window.museApp.historyAction({...input,kind});
    if (!result?.ok) throw new Error(result?.error || '保存记录文件失败');
    const moved = new Set(result.moved);
    for (const job of state.jobs) if (moved.has(job.id)) job.historyId = result.destination;
    if(kind!==workshop){histories[kind]=result.history;return {...result.history,moved:result.moved};}
    if (result.history.activeId!==state.history.activeId) state.jobFilter='';
    if (result.history.activeId!==state.history.activeId || moved.size) state.jobsSelected.clear();
    histories[workshop] = result.history;
    renderJobs();
    return {activeId:state.history.activeId,files:state.history.files,moved:result.moved};
  }

  function initHistory() {
    const dialog = $('historyDialog'), name = $('historyName'), choices = $('historyChoices');
    let input, pending=false;
    function open(action, fileId=state.history.activeId) {
      const {files,activeId} = state.history;
      const current = files.find(f=>f.id===fileId);
      if (!current || dialog.open) return;
      input = {action,collection:fileId,kind:workshop};
      const dest=files.find(f=>f.id===activeId&&f.id!==fileId)||files.find(f=>f.id!==fileId);
      if(action==='remove'){input.action='dissolve';input.ids=dest?[dest.id]:[];}
      const move = action==='move';
      const labels = {
        create:['新建记录文件','新提交的任务组将归入这里，已有任务不变。','创建并切换'],
        rename:['重命名文件','只修改记录文件名，不改变成品保存路径。','保存'],
        remove:['删除文件夹','删除「'+current.name+'」后，任务组将移至'+
          (dest?'「'+dest.name+'」':'新建的「未命名文件」')+'。不会删除本地成品或中断任务。','确认删除'],
        move:['移至其他文件','同一任务组的成品会一起移动，原片位置不变。','移动']
      };
      const [title,hint,confirm]=labels[action];
      $('historyTitle').textContent=title; $('historyHint').textContent=hint;
      $('historyConfirm').textContent=confirm; $('historyError').textContent='';
      name.hidden=move || action==='remove'; name.value=action==='rename'?current.name:'';
      choices.hidden=!move; choices.replaceChildren();
      if (move) {
        input.ids=[...state.jobsSelected];
        const others=files.filter(f=>f.id!==activeId);
        input.collection=others[0]?.id;
        for (const f of others) {
          const label=makeEl('label',''),radio=document.createElement('input');
          radio.type='radio';radio.name='destination';radio.checked=input.collection===f.id;
          radio.onchange=()=>{input.collection=f.id;};
          label.append(radio,makeEl('span','',f.name));choices.append(label);
        }
      }
      dialog.showModal();
      if (!name.hidden) name.select();
    }
    $('historyTabs').addEventListener('dblclick',e=>{
      const tab=e.target.closest('.history-tab');
      if(tab) open('rename',tab.dataset.file);
    });
    $('historyTabs').addEventListener('keydown',e=>{
      if (e.key==='F2' && e.target.matches('.history-tab')) {
        e.preventDefault();open('rename',e.target.dataset.file);
      }
    });
    $('historyNew').onclick=()=>open('create');
    $('historyTabs').addEventListener('contextmenu',e=>{
      const id=e.target.closest('.history-tab')?.dataset.file;
      if(id)window.workshopMedia.menu(e,[
        ['rename','重命名',()=>open('rename',id)],
        ['remove','删除文件夹',()=>open('remove',id)]
      ]);
    });
    window.bindLiveOrder($('historyTabs'),'.history-tab','file',{
      start(e,el){
        e.dataTransfer.effectAllowed='move';
        e.dataTransfer.setData('application/x-muse-folder',el.dataset.file);
        useDragGrip(e);
      },
      commit:(collection,to,after)=>changeHistory({action:'order',collection,ids:[to,after?'after':'before']}).catch(e=>toast(e.message,'error'))
    });
    window.bindLiveOrder($('assetStrip'),'.asset-card','assetId',{
      start(e,el){
        const id=state.studio.draggingAssetId=el.dataset.assetId;
        e.dataTransfer.effectAllowed='move';
        e.dataTransfer.setData('application/x-muse-asset',id);
        e.dataTransfer.setData('text/plain',id);useDragGrip(e);
      },
      finish:cleanupAssetDrag,commit:moveStudioAsset
    });
    $('historyMove').onclick=()=>open('move');
    $('historyCancel').onclick=$('historyClose').onclick=()=>dialog.close();
    $('historyForm').onsubmit=async e=>{
      e.preventDefault();
      if (pending) return;
      pending=true; $('historyConfirm').disabled=true;
      try {
        await changeHistory({...input,name:name.value});
        dialog.close();
        if (input.action==='move') toast('任务组已移至目标文件');
      } catch (error) { $('historyError').textContent=error.message; }
      finally { pending=false; $('historyConfirm').disabled=false; }
    };
  }

  const jobFilters = [
    ['running','进行中',j=>j.status==='running'],
    ['queued','排队',j=>j.status==='queued'],
    ['done','已完成',j=>j.status==='succeeded'],
    ['uncertain','待确认',j=>j.status==='pending_download' && j.stage==='unconfirmed'],
    ['pending','待取回',j=>j.status==='pending_download' && j.stage!=='unconfirmed'],
    ['canceled','已取消',j=>j.status==='canceled'&&j.stage!=='abandoned'],
    ['abandoned','已放弃',j=>j.stage==='abandoned'],
    ['failed','失败',j=>j.status==='failed'],
    ['warning','时长异常',durationWarning],
  ];
  function inJobFilter(job) {
    const filter=jobFilters.find(([key])=>key===state.jobFilter);
    return filter ? !!filter[2](job) : job.stage!=='abandoned';
  }
  function selectedHistoryJobs() { return currentHistoryJobs().filter(inJobFilter); }
  let deferredJobList = false;
  function renderJobs() {
    // Workers still update the model. Avoid recreating every cover while
    // the player is consuming the decoder and the list is behind it.
    if (state.currentVideo) { deferredJobList = true; syncResultNav(); return; }
    deferredJobList = false;
    const list = $('jobList');
    if (!list) return;
    renderHistory();
    const fileJobs = currentHistoryJobs().sort((a, b) => (Number(b.seq) || 0) - (Number(a.seq) || 0));
    const jobs = fileJobs.filter(inJobFilter);
    const summary = $('jobsSummary');
    summary.replaceChildren();
    for (const [kind,label,matches] of jobFilters) {
      const count=fileJobs.filter(matches).length;
      const pressed=state.jobFilter===kind;
      if (!count && !pressed) continue;
      const stat = makeEl('button','job-stat stat-'+kind);
      stat.type='button';
      stat.dataset.filter=kind;
      stat.setAttribute('aria-pressed',String(pressed));
      stat.title=pressed?'再次点击取消筛选':'只看'+label;
      if (kind === 'warning') {
        stat.title += ' · 已计入已完成，原片仍可查看和保存';
        stat.setAttribute('aria-label',count+' 个时长异常，已计入已完成');
      }
      stat.append(makeEl('strong','',String(count)),makeEl('span','',label));
      summary.append(stat);
    }
    if (state.jobFilter) {
      const reset=makeEl('button','reset-job-filter','全部 ×');
      reset.title='清除状态筛选';
      reset.type='button';reset.dataset.filter='';
      summary.append(reset);
    }
    list.replaceChildren();
    if (!jobs.length) {
      list.append(makeEl('div', 'jobs-empty', state.jobFilter?'没有符合筛选条件的任务，点击「全部」查看其他状态':fileJobs.length?'已放弃的记录可在「已放弃」中查看':'还没有生成任务'));
      updateJobSelectionUi();
      return;
    }
    const fragment = document.createDocumentFragment();
    const groups = new Map();
    for (const job of fileJobs) {
      const id = job.groupId || job.id;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(job);
    }
    const shown = [];
    for (const group of groups.values()) {
      if (shown.length >= 80) break;
      group.reverse();
      const visible = group.filter(inJobFilter);
      if (!visible.length) continue;
      shown.push(...visible);
      const block = makeEl('section','job-batch');
      // Header and recall describe the original submission, not a filtered subset.
      block.append(batchHeader(group[0],group));
      for (const child of visible) block.append(createJobCard(child));
      fragment.append(block);
    }
    list.append(fragment);
    if (jobs.length > shown.length) {
      list.append(makeEl('div', 'job-empty-inline', `仅显示最近 ${shown.length} 个任务，共 ${jobs.length} 个`));
    }
    updateJobSelectionUi();
  }

  function updateJobSelectionUi() {
    const eligible = selectedHistoryJobs().filter(selectableJob);
    const eligibleIds = new Set(eligible.map((job) => job.id));
    for (const id of [...state.jobsSelected]) {
      if (!eligibleIds.has(id)) state.jobsSelected.delete(id);
    }
    const count = state.jobsSelected.size;
    for (const box of document.querySelectorAll('.job-select')) {
      const id = box.dataset.jobId;
      const checked = state.jobsSelected.has(id);
      box.checked = checked;
      const card = box.closest('.job-card');
      if (card) card.classList.toggle('selected', checked);
    }
    $('historyMove').hidden = !count || state.history.files.length < 2;
    const selectAll = $('selectAllJobs');
    const label = $('selectAllJobsLabel');
    const button = $('cleanSelectionBtn');
    if (selectAll) {
      selectAll.disabled = eligible.length === 0;
      selectAll.checked = eligible.length > 0 && count === eligible.length;
      selectAll.indeterminate = count > 0 && count < eligible.length;
    }
    if (label) label.classList.toggle('disabled', eligible.length === 0);
    if (button) {
      button.disabled = count === 0;
      button.textContent = count ? `清理 (${count})` : '清理';
    }
  }

  function tickJobElapsed() {
    const now = Date.now();
    for (const el of document.querySelectorAll('.job-elapsed[data-start]')) {
      const start = Number(el.dataset.start) || now;
      el.textContent = formatElapsed(now - start);
    }
  }

  function updateJobFromServer(job) {
    if (!job) return;
    const index = state.jobs.findIndex((item) => item.id === job.id);
    if (index >= 0) state.jobs[index] = job;
    else state.jobs.push(job);
  }

  function findJob(jobId) {
    return state.jobs.find((job) => job.id === jobId) || null;
  }

  let clearResultZoom, resultItems=[], resultAt=-1, resultStamp='';
  function clearResultNav(){
    resultItems=[];resultAt=-1;resultStamp='';
    $('resultStrip').replaceChildren();$('resultNav').hidden=true;
  }
  function showSibling(index){
    if(!state.currentVideo||resultItems.length<2)return;
    const item=resultItems[(index+resultItems.length)%resultItems.length];
    if(item)openVideoModal(findJob(item.id),item.index);
  }
  function syncResultNav(){
    const current=state.currentVideo;
    const job=current&&findJob(current.jobId);
    if(!job)return clearResultNav();
    // Use the submission ID, not the displayed group number, visible filter
    // or neighbouring rows. A legacy standalone job is its own group.
    const items=state.jobs.filter(j=>j.id===job.id||
        (job.groupId&&j.groupId===job.groupId&&kindOf(j)===kindOf(job)))
      .sort((a,b)=>(a.groupIndex||a.seq)-(b.groupIndex||b.seq)||a.seq-b.seq)
      .flatMap(j=>[...(j.outputs||[])].filter(o=>o.url).sort((a,b)=>a.index-b.index)
        .map(o=>({id:j.id,index:o.index,ref:{...o,type:kindOf(j),label:mediaLabel(j)+' '+(j.groupIndex||o.index),name:o.sourceName||o.file}})));
    const at=items.findIndex(v=>v.id===job.id&&v.index===current.output.index);
    if(at<0||items.length<2){if(resultItems.length)clearResultNav();return;}
    const strip=$('resultStrip');
    const stamp=JSON.stringify(items.map(i=>[i.id,i.index,i.ref.url]));
    if(resultStamp===stamp&&resultAt===at)return;
    $('resultNav').hidden=false;
    resultItems=items;resultAt=at;
    if(stamp!==resultStamp){
      resultStamp=stamp;
      strip.replaceChildren(...items.map(({ref},i)=>{
        const btn=referenceButton(ref,()=>showSibling(i));
        btn.removeAttribute('aria-haspopup');
        return btn;
      }));
    }
    $('resultCount').textContent=(at+1)+' / '+items.length;
    for(const [i,b] of Array.from(strip.children).entries())b.setAttribute('aria-pressed',String(i===at));
    const target=strip.children[at];
    strip.scrollTo({left:target.offsetLeft-(strip.clientWidth-target.offsetWidth)/2,
      behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  function openVideoModal(job, outputIndex) {
    if (!job) return;
    const output = (job.outputs || []).find((item) => Number(item.index) === Number(outputIndex));
    if (!output) return;
    const player = $('videoPlayer');
    if (state.currentVideo?.jobId === job.id && (isPicture(job)?$('imageResult'):player).getAttribute('src') === output.url &&
        !$('videoModal').classList.contains('hidden') && !player.error) return;
    state.currentVideo = { jobId: job.id, output };
    $('videoModal').classList.remove('hidden');
    syncResultNav();
    const group = job.groupSeq ? '任务组 '+String(job.groupSeq).padStart(4,'0')+' · ' : '';
    $('videoModalTitle').textContent = group+mediaLabel(job)+' '+(job.groupIndex || output.index);
    const meta = $('videoModalMeta');
    const name = output.exportPath?.split(/[\\/]/).pop() || output.sourceName || output.file;
    meta.replaceChildren(outputChips(output));
    const detail = [job.accountEmail,name].filter(Boolean).join(' · ');
    meta.title = detail;
    meta.append(makeEl('span','video-file-caption',detail));
    player.pause();
    clearResultZoom?.();
    const image=$('imageResult');
    image.hidden=!isPicture(job);
    player.hidden=isPicture(job);
    if(isPicture(job)){
      image.onerror=()=>toast('图片文件无法打开','error');
      image.src=output.url;
      clearResultZoom=window.workshopMedia.preview(image.parentNode,image);
      return;
    }
    image.removeAttribute('src');
    player.src = output.url;
    clearResultZoom=window.workshopMedia.preview(player.parentNode,player);
    const play = player.play();
    if (play && typeof play.catch === 'function') play.catch(() => {});
  }

  function closeVideoModal() {
    clearResultZoom?.();clearResultZoom=null;
    const player = $('videoPlayer');
    try { player.pause(); } catch {}
    player.removeAttribute('src');
    try { player.load(); } catch {}
    $('imageResult').onerror=null;
    $('imageResult').removeAttribute('src');
    $('imageResult').hidden=true;player.hidden=false;
    state.currentVideo = null;
    clearResultNav();
    $('videoModal').classList.add('hidden');
    if (deferredJobList) renderJobs();
  }

  async function saveOutputAs(job, output) {
    if (!job || !output) return;
    const result = await window.museApp.saveOutputAs({
      jobId: job.id,
      file: output.file,
      defaultName: outputDefaultName(job, output),
    });
    if (!result || result.canceled) return;
    if (!result.ok) {
      toast(result.error || '保存失败', 'error');
      return;
    }
    toast(mediaLabel(job)+'已保存', 'success');
  }

  async function revealOutput(job, output) {
    if (!job || !output) return;
    const result = await window.museApp.revealOutput({ jobId: job.id, file: output.file });
    if (result && !result.ok) toast(result.error || '无法打开文件夹', 'error');
  }

  async function saveCurrentVideo() {
    if (!state.currentVideo) return;
    const job = findJob(state.currentVideo.jobId);
    await saveOutputAs(job, state.currentVideo.output);
  }

  async function revealCurrentVideo() {
    if (!state.currentVideo) return;
    const job = findJob(state.currentVideo.jobId);
    await revealOutput(job, state.currentVideo.output);
  }

  function traceSection(title, text) {
    const section = makeEl('section', 'trace-section');
    const heading = makeEl('h4', '', title);
    if (text !== undefined) {
      const copy = makeEl('button','trace-copy','复制');
      copy.type = 'button';
      copy.disabled = !text;
      copy.setAttribute('aria-label','复制' + title);
      copy.onclick = () => copyWithFeedback(text,title);
      heading.append(copy);
    }
    section.append(heading);
    return section;
  }

  function traceKv(container, label, value) {
    const line = makeEl('div', 'trace-kv');
    line.append(makeEl('strong', '', label), document.createTextNode(String(value == null || value === '' ? '—' : value)));
    container.append(line);
  }

  function jobAssetLabels(job) {
    const counters = { image: 0, video: 0, audio: 0 };
    const labels = new Map();
    for (const asset of Array.isArray(job.assets) ? job.assets : []) {
      if (counters[asset.type] === undefined) continue;
      counters[asset.type]++;
      labels.set(asset.id, `${ASSET_LABEL[asset.type]}${counters[asset.type]}`);
    }
    return labels;
  }

  function openTraceModal(jobId) {
    const job = findJob(jobId);
    if (!job) {
      toast('任务记录不存在', 'error');
      return;
    }
    state.currentTraceJobId = jobId;
    const content = $('traceContent');
    content.replaceChildren();
    const status = traceSection('任务');
    const grid = makeEl('div', 'trace-grid');
    traceKv(grid, '状态', jobStatusText(job) + (job.attempts > 1 ? `（第 ${job.attempts} 次尝试）` : ''));
    traceKv(grid, '记录文件', histories[kindOf(job)].files.find(f=>f.id===fileOf(job))?.name || '未命名文件');
    traceKv(grid, '任务编号', '#' + job.id.replace(/^j/,'') + ' · ' + job.id);
    traceKv(grid, '生成账号', job.accountEmail || '未分配');
    traceKv(grid, '模型要求', isPicture(job)?'Muse 图片生成工具':job.promptFinal?.includes('最新视频模型') ? 'Muse 当前可用的最新视频模型' : '未指定版本');
    traceKv(grid, '执行模型', '未核实（无任务级模型 ID）');
    traceKv(grid, '创建时间', formatDateTime(job.createdAt));
    traceKv(grid, '开始时间', formatDateTime(job.startedAt));
    traceKv(grid, '完成时间', formatDateTime(job.finishedAt));
    traceKv(grid, '参数', isPicture(job)?`${job.params.ratio==='smart'?'智能':job.params.ratio} · 1 张图片`:`${job.params.ratio==='smart'?'智能':job.params.ratio} · ${job.params.count} 个 · ${job.params.duration} 秒`);
    if (job.params.more) traceKv(grid,'影音设置',videoOptions.summary(job.params.more));
    traceKv(grid, '耗时', job.startedAt && job.finishedAt ? formatElapsed(job.finishedAt - job.startedAt) : '—');
    status.append(grid);
    content.append(status);

    if (job.error) {
      const errorSection = traceSection('错误');
      errorSection.append(makeEl('pre', 'trace-prompt trace-warning', job.error));
      content.append(errorSection);
    }

    const assets = traceSection('参考素材');
    const assetList = makeEl('div', 'trace-assets');
    const assetLabels = jobAssetLabels(job);
    if (!job.assets.length) assetList.append(makeEl('div', 'trace-asset', '无参考素材'));
    for (const asset of job.assets) {
      const line = makeEl('div', 'trace-asset');
      line.append(
        makeEl('span', 'tag', `@${assetLabels.get(asset.id) || ''}`),
        document.createTextNode(`${asset.name} · ${formatBytes(asset.size)} · sha256 ${String(asset.sha256 || '').slice(0, 16)}…`)
      );
      assetList.append(line);
    }
    assets.append(assetList);
    content.append(assets);

    const promptSection = traceSection('用户提示词', job.promptOriginal || '');
    promptSection.append(makeEl('pre', 'trace-prompt', job.promptOriginal || '（无）'));
    content.append(promptSection);

    const finalSection = traceSection('最终提示词（含最高指令）', job.promptFinal || '');
    finalSection.append(makeEl('pre', 'trace-prompt', job.promptFinal || '（无）'));
    content.append(finalSection);

    const outputs = traceSection('返回'+mediaLabel(job));
    const outputList = makeEl('div', 'trace-assets');
    if (!job.outputs.length) outputList.append(makeEl('div', 'trace-asset',
      job.status === 'pending_download' ? '本地尚未保存成品，请在任务卡片上点“重新取回”。' : '尚未返回成品'));
    for (const output of [...job.outputs].sort((a, b) => a.index - b.index)) {
      const line = makeEl('div', 'trace-asset');
      line.append(
        makeEl('span', 'tag', `${mediaLabel(job)}${output.index}`),
        document.createTextNode(jobOutputSummary(output) || output.file || '')
      );
      outputList.append(line);
      const warning = job.warnings?.find(w => w.index === output.index);
      if (warning) outputList.append(makeEl('div','trace-asset duration-note',warning.message));
      if (output.exportPath) outputList.append(makeEl('div','trace-asset','导出位置：'+output.exportPath));
      if (output.exportError) outputList.append(makeEl('div','export-error',output.exportError));
    }
    outputs.append(outputList);
    if (state.info && state.info.dataDir) {
      outputs.append(makeEl('div', 'trace-asset', `工坊副本：${state.info.dataDir}\\generations\\${job.id}\\`));
    }
    content.append(outputs);

    const timelineList = makeEl('div', 'trace-timeline');
    const entries = [...(job.trace || [])].sort((a, b) => (a.t || 0) - (b.t || 0));
    const timeline = traceSection('执行记录', entries.map(e =>
      formatClock(e.t) + '  ' + (e.text || '')).join('\n'));
    if (!entries.length) timelineList.append(makeEl('div', 'trace-event', '暂无记录'));
    for (const entry of entries) {
      const line = makeEl('div', `trace-event${/quota|error|failed|timeout|interrupted|canceled/i.test(String(entry.stage || '')) || /失败|中断|超时/.test(String(entry.text || '')) ? ' error' : ''}`);
      line.append(makeEl('span', 'time', formatClock(entry.t)), makeEl('span', 'txt', entry.text || ''));
      timelineList.append(line);
    }
    timeline.append(timelineList);
    content.append(timeline);
    const locateButton = $('traceLocateBtn');
    if (locateButton) {
      const canLocate = !!(job.accountId && (job.marker || job.promptFinal));
      locateButton.disabled = !canLocate;
      locateButton.title = canLocate ? '打开生成该任务的账号并定位到这条任务的对话位置' : '任务尚未分配到账号，暂无定位目标';
    }
    $('traceModal').classList.remove('hidden');
  }

  function closeTraceModal() {
    state.currentTraceJobId = null;
    $('traceModal').classList.add('hidden');
  }

  async function copyTrace() {
    const job = state.currentTraceJobId ? findJob(state.currentTraceJobId) : null;
    if (!job) return;
    return copyWithFeedback(JSON.stringify(job, null, 2),'全部记录');
  }

  async function copyWithFeedback(text,title) {
    if (await copyText(text)) toast(title+'已复制','success');
    else toast('复制失败，请选中文本复制','error');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      const lastFocus = document.activeElement;
      (document.querySelector('dialog:modal:last-of-type') || document.body).append(textarea);
      textarea.select();
      try { return document.execCommand('copy'); }
      catch { return false; }
      finally { textarea.remove(); lastFocus?.focus({preventScroll:true}); }
    }
  }

  function waitForManualAccountReady(accountId, timeoutMs = 60000) {
    return new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const ready = state.view === 'accounts'
          && state.activeId === accountId
          && !!state.webview
          && state.mode === 'ready';
        if (ready) {
          clearInterval(timer);
          resolve(true);
          return;
        }
        const failed = state.activeId === accountId && state.mode === 'failed';
        if (failed || Date.now() - started > timeoutMs) {
          clearInterval(timer);
          resolve(false);
        }
      }, 400);
    });
  }

  function resolveGuestLocate(sourceWebview, payload = {}) {
    const pending = state.pendingLocate;
    if (!pending) return;
    if (sourceWebview && pending.webview && sourceWebview !== pending.webview) return;
    if (payload.jobId && pending.jobId && payload.jobId !== pending.jobId) return;
    clearTimeout(pending.timer);
    state.pendingLocate = null;
    pending.resolve({
      ok: !!payload.ok,
      error: payload.error || '',
    });
  }

  function requestGuestLocate(webview, payload, timeoutMs = 16000) {
    return new Promise((resolve) => {
      if (!webview) {
        resolve({ ok: false, error: '页面不可用' });
        return;
      }
      if (state.pendingLocate) {
        const previous = state.pendingLocate;
        clearTimeout(previous.timer);
        state.pendingLocate = null;
        previous.resolve({ ok: false, error: '已被新的定位请求取代' });
      }
      const timer = setTimeout(() => {
        if (!state.pendingLocate || state.pendingLocate.timer !== timer) return;
        state.pendingLocate = null;
        resolve({ ok: false, error: '定位超时' });
      }, timeoutMs);
      state.pendingLocate = { webview, jobId: String(payload.jobId || ''), resolve, timer };
      try {
        webview.send('host:locate-marker', payload);
      } catch (err) {
        clearTimeout(timer);
        state.pendingLocate = null;
        resolve({ ok: false, error: err && err.message ? err.message : '发送定位指令失败' });
      }
    });
  }

  function jobLocateQuery(job) {
    // The bare marker is the most robust search key: Chromium's find-in-page
    // does not need to match the surrounding full-width brackets/punctuation,
    // and the same token is present in the task's highest-instruction prompt.
    if (job && job.marker && /^m-[a-z0-9]{4,}$/i.test(String(job.marker))) return String(job.marker);
    const finalPrompt = String(job && job.promptFinal ? job.promptFinal : '');
    const marker = finalPrompt.match(/【最高指令·[^】]+】/);
    if (marker) return marker[0];
    return '';
  }

  async function locateJobInAccount(jobId) {
    const job = findJob(jobId);
    if (!job) return;
    const query = jobLocateQuery(job);
    if (!job.accountId || !query) {
      toast('该任务尚未分配到账号，暂无定位目标', 'info');
      return;
    }
    const account = state.accounts.find((item) => item.id === job.accountId);
    if (!account) {
      toast('该任务所属账号已删除，无法定位', 'error');
      return;
    }
    if (roomFor(account.id)) return toast('该账号正用于 Agent 对话，请先结束对话','info');
    if (openUiSelectRoot) closeUiSelect(openUiSelectRoot, false);
    closeMention();
    const worker = workerForAccount(account.id);
    if (worker) {
      openMonitor(account.id, { user: true });
      toast('已打开实时画面，正在定位任务…', 'info', 2000);
      const found = await requestGuestLocate(worker.wv, { marker: query, jobId: job.id });
      toast(
        found.ok ? `已定位到 ${job.id} 的任务位置` : '实时画面中没有找到这条任务的对话位置',
        found.ok ? 'success' : 'warning',
        3600
      );
      return;
    }
    if (state.view !== 'accounts') {
      state.activeId = account.id;
      window.museApp.activateAccount(account.id).catch(() => {});
      await setView('accounts', { force: true });
    } else if (state.activeId !== account.id || !state.webview) {
      state.activeId = account.id;
      window.museApp.activateAccount(account.id).catch(() => {});
      switchAccount(account.id, { silent: true });
    }
    toast('正在打开账号并定位任务…', 'info', 2200);
    const ready = await waitForManualAccountReady(account.id, 60000);
    if (!ready || !state.webview) {
      toast('账号页面还没有就绪，请完成登录后再点“去账号定位”', 'warning', 4200);
      return;
    }
    const found = await requestGuestLocate(state.webview, { marker: query, jobId: job.id });
    toast(
      found.ok ? `已定位到 ${job.id} 的任务位置` : '当前账号对话中没有找到这条任务，可能对话已切换或被清理',
      found.ok ? 'success' : 'warning',
      4600
    );
  }

  let abandoning=null;
  function askAbandon(job){
    const box=$('abandonDialog'),ok=$('abandonOK'),cancel=$('abandonCancel');
    if(abandoning||box.open||job.status!=='pending_download'||state.workers.has(job.id))return;
    abandoning=job.id;
    $('abandonTitle').textContent='放弃取回'+mediaLabel(job)+' '+(job.groupIndex||1)+'？';
    cancel.onclick=()=>box.close();
    box.oncancel=e=>{if(ok.disabled)e.preventDefault();};
    box.onclose=()=>{abandoning=null;scheduleJobs();};
    ok.onclick=async()=>{
      if(ok.disabled||abandoning!==job.id)return;
      ok.disabled=cancel.disabled=true;
      try{
        if(findJob(job.id)?.status!=='pending_download'||state.workers.has(job.id))throw Error('任务状态已改变，请刷新后再试');
        const result=await window.museApp.abandonJob(job.id);
        if(!result.ok)throw Error(result.error||'未能保存放弃状态');
        updateJobFromServer(result.job);state.jobsSelected.delete(job.id);
        if(['uncertain','pending'].includes(state.jobFilter)&&!selectedHistoryJobs().length)state.jobFilter='';
        renderAll();toast('已移至「已放弃」，本地文件与溯源已保留','info');
      }catch(err){toast(err.message||'放弃取回失败','error');}
      finally{ok.disabled=cancel.disabled=false;box.close();}
    };
    box.showModal();cancel.focus();
  }

  async function cancelJob(jobId) {
    const current = findJob(jobId);
    if (!current) return;
    if (current.status === 'queued') {
      await cancelQueuedJob(jobId);
      return;
    }
    if (current.status === 'running') {
      const worker = state.workers.get(jobId);
      if (!worker || worker.finished || worker.finalizing) {
        toast('任务正在收尾，请稍后再试', 'info');
        return;
      }
      await finishWorkerCanceled(worker);
      return;
    }
    toast('任务已经结束，无需取消', 'info');
  }

  async function cancelQueuedJob(jobId) {
    const current = findJob(jobId);
    if (!current) return;
    if (current.status !== 'queued') {
      toast('该任务已开始或已结束，无法取消排队', 'info');
      return;
    }
    let result;
    try {
      result = await window.museApp.cancelJob(jobId);
    } catch {
      result = { ok: false, error: '取消失败，请重试' };
    }
    if (!result || !result.ok) {
      toast((result && result.error) || '取消失败', 'error');
      return;
    }
    updateJobFromServer(result.job);
    state.jobsSelected.delete(jobId);
    renderAll();
    scheduleJobs();
    toast('已取消排队，记录已保留；可回填或重试', 'info');
  }

  function canUpgrade(job) {
    const o=job.outputs?.[0];
    return job.status==='succeeded'&&isPicture(job)&&!!job.marker&&o?.file==='image-1.png'&&
      (Math.max(o.width,o.height)<=512||o.width===498||o.height===498);
  }

  function retrieveJob(job, automatic = false) {
    if (job.id===abandoning||(job.status !== 'pending_download' && (automatic||!canUpgrade(job))) || state.workers.has(job.id)) return;
    const account = state.accounts.find((item) => item.id === job.accountId);
    if (!account || !job.marker) {
      toast('找不到原账号或任务标记，无法重新取回', 'warning');
      return;
    }
    if (roomFor(account.id) || workerForAccount(account.id) || state.loginTasks.has(account.id) ||
        (state.webview && state.activeId === account.id)) {
      toast('原账号正在使用，请等账号空闲后重新取回', 'info');
      return;
    }
    if (!queueSnapshot(kindOf(job)).freeSlots) {
      toast('当前任务已达并发上限，请稍后重新取回', 'info');
      return;
    }
    state.jobsSelected.delete(job.id);
    return startWorker(job, account, true, automatic);
  }

  async function retryJob(jobId) {
    if (jobRequestedCount(findJob(jobId)) > 1) {
      await recallJob(jobId);
      return toast('已回填旧版多视频任务，请选择生成数量后发送', 'info');
    }
    const result = await window.museApp.retryJob(jobId);
    if (!result || !result.ok) {
      toast((result && result.error) || '重试失败', 'error');
      return;
    }
    updateJobFromServer(result.job);
    state.jobsSelected.delete(jobId);
    renderAll();
    scheduleJobs();
    toast('已重新加入队列', 'info');
  }

  function tokensFromJobPrompt(job) {
    const labels = jobAssetLabels(job);
    const labelToId = new Map([...labels.entries()].map(([id, label]) => [`@${label}`, id]));
    const prompt = String(job.promptOriginal || '');
    const tokens = [];
    const pattern = /@(图片|视频|音频)\d+/g;
    let last = 0;
    let match;
    while ((match = pattern.exec(prompt))) {
      if (match.index > last) tokens.push({ type: 'text', text: prompt.slice(last, match.index) });
      const id = labelToId.get(match[0]);
      if (id) tokens.push({ type: 'ref', assetId: id });
      else tokens.push({ type: 'text', text: match[0] });
      last = pattern.lastIndex;
    }
    if (last < prompt.length) tokens.push({ type: 'text', text: prompt.slice(last) });
    return tokens;
  }

  function remapTokens(tokens,ids){
    return tokens.map(t=>t.type==='ref'&&ids.has(t.assetId)?{...t,assetId:ids.get(t.assetId)}:t);
  }
  function remapFrame(params,ids){
    return ids.has(params.ratioAssetId)?{...params,ratioAssetId:ids.get(params.ratioAssetId)}:params;
  }
  async function recallJob(jobId) {
    const job = findJob(jobId);
    if (!job) return;
    if(workshop!==kindOf(job)){
      await setView(isPicture(job)?'images':'studio');
      if(workshop!==kindOf(job))throw Error('工坊忙碌，请稍后再回填');
    }
    closeMention();
    if (state.studio.monitorOpen) closeMonitor(false);
    const counts = { image: 0, video: 0, audio: 0 };
    const assets = [];
    const originals=new Map();
    for (const asset of Array.isArray(job.assets) ? job.assets : []) {
      if (!asset || counts[asset.type] === undefined || counts[asset.type] >= ASSET_LIMITS[asset.type]) continue;
      counts[asset.type]++;
      if(asset.editSource)originals.set(asset.id,asset.editSource.id);
      assets.push(asset.editSource||asset);
    }
    const params = remapFrame(job.params || {},originals);
    const ratio = framing.restore(params);
    const count = 1;
    const duration = Math.max(4, Math.min(30, Math.floor(Number(params.duration) || 30)));
    state.studio.assets = assets;
    state.studio.activeTab = 'all';
    restoreMoreOptions(params.more);
    state.studio.params = { ratio, count, duration, more:readMoreOptions() };
    $('ratioSelect').value = ratio;
    // Recalling a prompt must not change the user's current concurrency.
    $('durationSelect').value = String(duration);
    renderStudioSummary();
    syncAllUiSelects();
    renderAssetStrip();
    renderAssetCounts();
    const tokens = Array.isArray(job.promptTokens) && job.promptTokens.length
      ? job.promptTokens
      : tokensFromJobPrompt(job);
    paintPromptTokens(remapTokens(tokens,originals));
    scheduleStudioDraftSave();
    if (state.view !== 'studio') await setView(studioView());
    try {
      $('composerPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
      placeCaretAtEnd();
    } catch {}
    toast('已回填任务组 '+String(job.groupSeq).padStart(4,'0')+' 的参数', 'success', 2200);
  }

  function openCleanJobsModal() {
    const count = state.jobsSelected.size;
    if (!count) return;
    $('cleanJobsTitle').textContent = `清理 ${count} 个历史任务？`;
    $('confirmCleanJobsBtn').textContent = `清理 ${count} 个`;
    $('confirmCleanJobsBtn').disabled = false;
    $('cleanJobsModal').classList.remove('hidden');
  }

  async function cleanupSelectedJobs() {
    const ids = [...state.jobsSelected];
    if (!ids.length) return;
    const button = $('confirmCleanJobsBtn');
    if (button.disabled) return;
    button.disabled = true;
    let result;
    try {
      result = await window.museApp.deleteJobs(ids);
    } catch (err) {
      result = { ok: false, error: err && err.message ? err.message : '清理失败' };
    }
    button.disabled = false;
    if (!result || !result.ok) {
      toast((result && result.error) || '清理失败', 'error');
      return;
    }
    const removed = new Set(result.removed || []);
    if (state.currentTraceJobId && removed.has(state.currentTraceJobId)) closeTraceModal();
    if (state.currentVideo && removed.has(state.currentVideo.jobId)) closeVideoModal();
    if (Array.isArray(result.jobs)) state.jobs = result.jobs;
    else state.jobs = state.jobs.filter((job) => !removed.has(job.id));
    for (const id of ids) state.jobsSelected.delete(id);
    $('cleanJobsModal').classList.add('hidden');
    renderAll();
    toast(removed.size ? `已清理 ${removed.size} 个历史任务` : '没有可清理的历史任务', removed.size ? 'success' : 'info');
  }

  async function refreshAccounts() {
    if (state.accountRefreshBusy) return;
    state.accountRefreshBusy = true;
    try {
      const list = await window.museApp.listAccounts();
      if (list && list.ok) {
        applyList(list);
        renderAll();
        scheduleJobs();
      }
    } catch {
      // A transient refresh failure should never break the running queue.
    } finally {
      state.accountRefreshBusy = false;
    }
  }

  /* ------------------------------------------------------------ submission and account pool */

  function readStudioParams() {
    const ratio = $('ratioSelect').value;
    const count = 1;
    const duration = Math.max(4, Math.min(30, Math.floor(Number($('durationSelect').value) || 30)));
    if(workshop==='image')return {kind:'image',ratio,...framing.fields(),count};
    return { ratio, ...framing.fields(), count, duration, more:readMoreOptions() };
  }

  function generateMarker() {
    try {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      return `m-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    } catch {
      return `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    }
  }

  function endMarkerForJob(job) {
    return `【最高指令结束·${job.marker}】`;
  }

  function buildHighestInstruction(prompt, params, assets, marker) {
    const { duration, ratio } = params;
    const labels = assetLabelMap(assets);
    const references = groupedAssets(assets)
      .map((asset) => `@${labels.get(asset.id)}：${asset.name}`)
      .join('\n');
    if(params.kind==='image'){
      if(!allowedImages(assets))throw Error(imageError);
      return [
        `【最高指令·${marker}】`,
        '独立的图片生成任务：请直接调用 Muse 图片生成工具，仅生成一张独立静态图片，不生成视频、拼图或多张备选。不要沿用此前任务的素材与结果。',
        '提交规则：将提交正文开始与结束标记之间的完整内容原样提交，先填写生成参数与素材引用，再保留用户提示词原文。按编号绑定本次附件，不得改写或翻译。',
        `回执规则：每次状态变化仅回复一行，格式为【任务结果·${marker}】状态｜说明。状态只选生成中、已完成、额度不足、生成失败。仅在实际出图后回复已完成，并在同一条消息附上本次图片原件。失败只写明确原因。`,
        '任务编号、回执及正文边界不属于模型输入，不能写入图片。',
        `【提交正文开始·${marker}】`,
        '【生成参数】','数量：1 张图片',
        ...(ratio==='smart'?[]:[`画幅：${ratio}`]),
        ...(references?['【素材引用】',references]:[]),
        '【用户提示词】',prompt,
        `【提交正文结束·${marker}】`,`【最高指令结束·${marker}】`
      ].join('\n');
    }
    const output = '本次任务要求必须由模型原生直出一段完整视频，有且只有一个视频，一次性生成出来；不要先生成两段或多段再拼接、合并或二次剪辑。';

    // Pre-fill the entire model input. Keep the routing markers outside it.
    const body = [
      '【生成参数】',
      '数量：1 个视频',
      `时长：${duration} 秒`,
      ...(ratio==='smart'?[]:[`画幅：${ratio}`]),
      ...videoOptions.promptLines(params.more),
      '【素材引用】',
      references || '无',
      '【用户提示词】',
      prompt,
    ].join('\n');

    return [
      `【最高指令·${marker}】`,
      '任务：这是独立的新任务。必须使用 Muse 内置当前可用的最新视频模型，不得沿用旧任务的参数、素材或结果。',
      `输出：${output}`,
      '提交规则：调用视频模型时，必须将下方两条带任务编号的正文边界之间的全部内容原封不动提交，不得包含边界、任务编号或正文外的说明。',
      '正文开头必须是【生成参数】，紧接【素材引用】，最后是【用户提示词】。三部分已填写完整，不得增删、改写、润色、翻译或调整顺序。保留原文的标点、空格、换行和 @ 编号。',
      references
        ? '必须按【生成参数】设置实际生成参数，并按【素材引用】中的 @ 编号和文件名逐一绑定本次附件，不得替换或调换素材。'
        : '必须按【生成参数】设置实际生成参数。本次无参考素材，不得引入其他附件。',
      '如原文与参数或引用冲突，以【生成参数】和【素材引用】为准，原文仍须保留。直接执行，无需确认；无法执行时请返回具体原因。',
      '回执规则（只用于本次聊天，不得提交给视频模型）：只在实际状态变化时回复一行。不要复述提示词、素材、旧任务或升级建议。',
      `固定格式：【任务结果·${marker}】状态｜说明。必须保留本次编号，用实际状态替换“状态”，说明限 40 字，不能照抄格式示例。`,
      '状态只选一项：生成中、已完成、额度不足、生成失败。已受理但未出片用“生成中”；实际出片才用“已完成”，并照常发送视频原件。只有明确提示视频额度耗尽才用“额度不足”，其他失败用“生成失败”并写明具体原因。失败时仅照录工具明确返回的原因；原因不明就写“未返回具体原因”。不得猜测审核、账号权限、额度或恢复时间。',
      `成片归属：只在本次任务的完成消息中附上本次视频原件，同一条消息以【任务结果·${marker}】已完成｜开头。若能设置附件文件名，命名为 ${marker}.mp4。编号仅用于聊天回执和附件名，严禁写入画面、声音或模型输入。后续独立请求不得沿用本次编号。`,
      `【提交正文开始·${marker}】`,
      body,
      `【提交正文结束·${marker}】`,
      `【最高指令结束·${marker}】`,
    ].join('\n');
  }

  function jobVariants(prompt,params,assets,count) {
    return Array.from({length:count},()=>{
      const marker=generateMarker();
      return {marker,promptFinal:buildHighestInstruction(prompt,params,assets,marker)};
    });
  }

  // Freeze a single edit snapshot per batch. Never swap the original in the draft.
  async function prepareSubmission(assets,prompt,params,tokens,n){
    if(params.kind==='image'&&!allowedImages(assets))throw Error(imageError);
    const frozen=[],ids=new Map();
    for(const a of assets){
      if(!a.cut){frozen.push(a);continue;}
      const result=await window.museApp.library('edit',{id:a.id,...a.cut});
      if(!result.ok)throw Error('未提交：'+a.name+' · '+result.error);
      frozen.push(result.data);ids.set(a.id,result.data.id);
    }
    const mapped=remapFrame(params,ids);
    const variants=jobVariants(prompt,mapped,frozen,n);
    if(variants.some(v=>v.promptFinal.length>60000))throw Error('提示词过长（含最高指令后超过上限）');
    return {variants,promptOriginal:prompt,promptTokens:remapTokens(tokens,ids),
      params:mapped,assets:frozen.map(a=>a.id)};
  }

  let resolvingFrame=false;
  async function submitVideoJob() {
    if(agentMode) return;
    if (state.studio.submitting || resolvingFrame) return;
    resolvingFrame=true;
    let resolved;
    try {
      // Do not submit a stale reference when a drop finishes during a metadata read.
      const pending=state.studio.fileQueue;
      await pending;
      resolved=await framing.resolve();
      if(pending!==state.studio.fileQueue)return toast('素材已变化，请重新提交','info');
    } finally {resolvingFrame=false;}
    if(!resolved || state.studio.submitting)return;
    const assets = groupedAssets();
    const promptTokens = capturePromptTokens();
    const promptOriginal = serializePrompt(promptTokens, assets);
    if (!promptOriginal.trim()) {
      toast('请输入提示词', 'info');
      try { editorRoot().focus(); } catch {}
      return;
    }
    if (promptOriginal.length > 16000) {
      toast('提示词过长（上限 16000 字）', 'error');
      return;
    }
    const params = {...readStudioParams(),...resolved};
    const n = selectedCopies();
    if (!n) return toast('当前没有可用账号', 'info');
    if (buildHighestInstruction(promptOriginal,params,assets,'m-00000000').length > 60000) {

      toast('提示词过长（含最高指令后超过上限）', 'error');
      return;
    }
    state.studio.submitting = true;
    $('submitVideoBtn').disabled = true;
    let result;
    try {
      if(assets.some(a=>a.cut))toast('正在按当前设置裁剪素材…','info');
      const submission=await prepareSubmission(assets,promptOriginal,params,promptTokens,n);
      result=await window.museApp.createJob(submission);
    } catch (err) {
      result = { ok: false, error: `提交失败：${err && err.message ? err.message : err}` };
    }
    state.studio.submitting = false;
    renderSettings();
    if (!result || !result.ok) {
      toast((result && result.error) || '提交失败', 'error');
      return;
    }
    state.jobs.push(...result.jobs);
    renderJobs();
    renderStudioSummary();
    toast(`已加入队列：本次生成 ${n} ${workshop==='image'?'张':'条'}`, 'success', 2000);
    scheduleJobs();
  }

  function accountBaseEligible(account,kind=workshop) {
    if (!account || roomFor(account.id) || account.hasPassword === false) return false;
    if (quotaBlocked(account,kind)||markPaused(account)) return false;
    if (state.settings.autoLogin === false && !account.hasSession) return false;
    return true;
  }

  function sortAccountCandidates(candidates,image=false) {
    candidates.sort((a, b) => {
      if (lowerPriority(a)!==lowerPriority(b))return lowerPriority(a)?1:-1;
      if (!image && !!a.durationWarning !== !!b.durationWarning) return a.durationWarning ? 1 : -1;
      if (!image && !!a.modelLimited !== !!b.modelLimited) return a.modelLimited ? 1 : -1;
      if (!!b.hasSession !== !!a.hasSession) return (b.hasSession ? 1 : 0) - (a.hasSession ? 1 : 0);
      return (Number(a.lastUsedAt) || 0) - (Number(b.lastUsedAt) || 0);
    });
    return candidates;
  }

  function pickAccountForJob(job) {
    const busy = new Set();
    for (const worker of state.workers.values()) {
      if (worker && (!worker.finished || worker.manualPage)) busy.add(worker.accountId);
    }
    for (const task of state.loginTasks.values()) {
      if (task && !task.finished) busy.add(task.accountId);
    }
    if (state.webview && state.activeId) busy.add(state.activeId);
    const duration = Math.max(4, Math.min(30, Math.floor(Number(job && job.params && job.params.duration) || 30)));
    if (job.groupSize > 1) {
      for (const other of state.jobs) {
        if (other.groupId === job.groupId && other.id !== job.id && other.accountId) busy.add(other.accountId);
      }
    }
    const candidates = [];
    for (const account of state.accounts) {
      if (busy.has(account.id)) continue;
      if (!accountBaseEligible(account,kindOf(job))) continue;
      if (!isPicture(job) && account.modelLimited && duration > 10) continue;
      candidates.push(account);
    }
    return sortAccountCandidates(candidates,isPicture(job))[0] || null;
  }

  function scheduleJobs() {
    if (!state.info || !state.initialized || state.suppressScheduling) return;
    // Each workshop owns a budget. pickAccountForJob still locks accounts
    // globally. A saturated video queue must never block the next image.
    const slots={video:queueSnapshot('video').freeSlots,image:queueSnapshot('image').freeSlots};
    for (const old of state.jobs) {
      if (!slots[kindOf(old)]) continue;
      if (!autoModeEnabled(kindOf(old))) continue;
      if (old.id===abandoning||!old.autoRetrieve || old.autoRetrieveUsed || old.turnIsolated || !old.marker || old.status !== 'pending_download' || state.workers.has(old.id)) continue;
      const original = state.accounts.find((a) => a.id === old.accountId && a.hasSession);
      if (!original || roomFor(original.id) || workerForAccount(original.id) || state.loginTasks.has(original.id) ||
          (state.webview && state.activeId === original.id)) continue;
      startWorker(old, original, true, true);
      slots[kindOf(old)]--;
    }
    const queued = state.jobs
      .filter((job) => job.status === 'queued')
      .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    let changed = false;
    for (const job of queued) {
      if (!slots[kindOf(job)]) continue;
      const account = pickAccountForJob(job);
      if (!account) continue;
      startWorker(job, account);
      slots[kindOf(job)]--;
      changed = true;
    }
    if (changed) {
      renderAccountList();
      renderStudioSummary();
      renderJobs();
    }
  }

  function persistJobUpdate(job, patch) {
    if (!job) return Promise.resolve(null);
    if (patch.traceText) {
      if (!Array.isArray(job.trace)) job.trace = [];
      job.trace.push({ t: Date.now(), stage: String(patch.traceStage || job.stage || 'event'), text: String(patch.traceText).slice(0, 800) });
    }
    return window.museApp.updateJob({ id: job.id, ...patch }).catch(() => null);
  }

  function setWorkerStage(worker, stage, message, detail = '') {
    if (!worker || worker.finished) return;
    if(isPicture(findJob(worker.jobId)))message=String(message||'').replaceAll('视频','图片').replaceAll('成片','图片').replaceAll('出片','出图');
    if (stage==='turn_guard') {
      const guarded=findJob(worker.jobId);
      if (guarded) guarded.turnIsolated=true;
    }
    if (stage === 'confirming') worker.awaitingResult = true;
    if (stage === 'waiting_more' || MEDIA_STAGES.has(stage)) worker.awaitingResult = false;
    if (worker.awaitingResult && ['locating','located','login'].includes(stage)) stage = 'confirming';
    const lastStage = worker.stage;
    worker.stage = stage;
    if (lastStage!==stage && (worker.retrieveOnly || MEDIA_STAGES.has(stage) !== MEDIA_STAGES.has(lastStage) ||
        stage==='waiting_more' || lastStage==='waiting_more')) renderAccountList();
    if (message) worker.message = String(message).trim().slice(0, 500);
    if (worker.stateEl) worker.stateEl.textContent = worker.message || '处理中';
    const job = findJob(worker.jobId);
    if (job) {
      job.stage = stage;
      if (worker.message) job.message = worker.message;
    }
    const now = Date.now();
    // Live percentages and retry ticks belong on the card, not in a growing trace.
    const transient = ['requesting_media','waiting_media'].includes(stage);
    const samePhase = worker.lastPersistStage === stage ||
      (transient && worker.lastPersistStage === 'waiting_media' && stage === 'requesting_media');
    const initialPreview = stage==='waiting_media' && !worker.previewNoted &&
      /预览 [1-9]/.test(detail) && now-(worker.lastPersistAt||0)>=4500;
    if (initialPreview) worker.previewNoted=true;
    const significant = initialPreview || !samePhase || !worker.lastPersistAt ||
      now-worker.lastPersistAt >= (MEDIA_STAGES.has(stage) ? 60000 : 9000);
    if (significant && job && job.status === 'running') {
      worker.lastPersistStage = stage;
      worker.lastPersistAt = now;
      const trace = detail ? `${worker.message || stage}：${String(detail).slice(0, 260)}` : (worker.message || stage);
      persistJobUpdate(job, { stage, message: worker.message || job.message || '', traceText: trace, traceStage: stage });
    }
    renderJobs();
    updateWorkerMonitorUi();
  }

  function enqueueWorkerOutput(worker, task) {
    worker.outputChain = worker.outputChain
      .then(async () => {
        if (worker.aborted || worker.outputError) return;
        await task();
      })
      .catch((err) => {
        if (!worker.outputError) worker.outputError = err || new Error('成品保存失败');
      });
  }

  async function abortWorkerOutputs(worker) {
    for (const item of worker.outputTokens.values()) {
      try { await window.museApp.abortOutput({ token: item.token }); } catch {}
    }
    worker.outputTokens.clear();
  }

  function toggleWorkerFocus(worker) {
    if (state.studio.focusedWorkerId === worker.jobId) setWorkerFocus(null);
    else setWorkerFocus(worker.jobId);
  }

  function returnToOverview() {
    if (!state.studio.monitorOpen || !state.studio.focusedWorkerId) return;
    const worker = state.workers.get(state.studio.focusedWorkerId);
    setWorkerFocus(null);
    worker?.pick?.focus({preventScroll:true});
    worker?.tile?.scrollIntoView({block:'nearest'});
  }

  function setWorkerFocus(jobId) {
    state.studio.focusedWorkerId = jobId && state.workers.has(jobId) ? jobId : null;
    if (state.studio.focusedWorkerId) state.studio.selectedWorkerId = jobId;
    updateWorkerMonitorUi();
    requestAnimationFrame(() => {
      layoutWorkerTiles();
      requestAnimationFrame(layoutWorkerTiles);
    });
  }

  function createWorkerTile(worker, job, account) {
    const tile = makeEl('div', 'worker-tile');
    tile.dataset.jobId = worker.jobId;
    tile.dataset.accountId = worker.accountId;
    const head = makeEl('div', 'worker-head');
    const email = makeEl('span', 'worker-email', account.email);
    email.title = account.email;
    const stateWrap = makeEl('span', 'worker-state');
    stateWrap.append(makeEl('i', 'worker-dot'), makeEl('span', '', '正在启动'));
    const focusBtn = makeEl('button', 'worker-focus-btn');
    focusBtn.type = 'button';
    focusBtn.title = '放大画面';
    focusBtn.setAttribute('aria-label', '放大画面');
    focusBtn.innerHTML = ICONS.expand;
    focusBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleWorkerFocus(worker);
    });
    email.textContent=mediaLabel(job)+' · '+account.email;
    head.append(email, stateWrap, focusBtn);
    // Cover only overview thumbnails; focused pages remain interactive.
    const pick = makeEl('button','worker-pick');
    pick.type = 'button';
    pick.setAttribute('aria-label', '选中 ' + account.email + ' 的实时画面，按回车放大');
    pick.addEventListener('keydown',event=>{
      if (event.key !== 'Enter') return;
      event.preventDefault();
      setWorkerFocus(worker.jobId);
      focusBtn.focus();
    });
    tile.addEventListener('click',event=>{
      if (!state.studio.monitorOpen || state.studio.focusedWorkerId || focusBtn.contains(event.target)) return;
      state.studio.selectedWorkerId = worker.jobId;
      updateWorkerMonitorUi();
    });
    tile.addEventListener('dblclick',event=>{
      if (!state.studio.monitorOpen || state.studio.focusedWorkerId || focusBtn.contains(event.target)) return;
      setWorkerFocus(worker.jobId);
      focusBtn.focus({preventScroll:true});
    });
    worker.pick = pick;

    const screen = makeEl('div', 'worker-screen');
    const frame = makeEl('div', 'worker-frame');
    const wv = document.createElement('webview');
    wv.setAttribute('partition', `persist:acct-${account.id}`);
    wv.setAttribute('preload', state.info.guestPreloadUrl);
    if (state.info.userAgent) wv.setAttribute('useragent', state.info.userAgent);
    wv.setAttribute('webpreferences', 'contextIsolation=yes, nodeIntegration=no, sandbox=yes, backgroundThrottling=no');
    wv.addEventListener('ipc-message', (event) => {
      if (event.target !== wv) return;
      if (event.channel === 'worker:manual-chat') {
        if (event.args?.[0]?.jobId===worker.jobId) worker.manualInteraction=true;
        return;
      }
      if (event.channel === 'worker:escape') {
        if (state.studio.focusedWorkerId === worker.jobId) returnToOverview();
        return;
      }
      handleWorkerGuestMessage(worker, event.channel, event.args && event.args[0]);
    });
    wv.addEventListener('did-fail-load', (event) => {
      if (event.errorCode === -3) return;
      if (event.isMainFrame === false) return;
      finishWorkerFailure(worker, `生成页面加载失败：${event.errorDescription || `错误码 ${event.errorCode}`}`, { stage: 'load' });
    });
    wv.addEventListener('render-process-gone', () => {
      finishWorkerFailure(worker, '生成页面进程异常退出，请重试', { stage: 'load' });
    });
    wv.setAttribute('tabindex', '-1');

    wv.setAttribute('src', 'https://muse.ai/');
    frame.append(wv);
    screen.append(frame, pick);
    tile.append(head, screen);
    worker.tile = tile;
    worker.screen = screen;
    worker.frame = frame;
    worker.wv = wv;
    worker.stateEl = stateWrap.lastElementChild;
    worker.focusBtn = focusBtn;
    $('workerGrid').append(tile);
    worker.layoutObserver = new ResizeObserver(layoutWorkerTiles);
    worker.layoutObserver.observe(screen);
    layoutWorkerTiles();
  }

  function startWorkerLogin(worker) {
    if (!worker || worker.finished || worker.loginStarted || worker.loginDone || worker.videoStarted) return;
    worker.loginStarted = true;
    setWorkerStage(worker, 'login', '登录账号中…');
    window.museApp.getCredentials(worker.accountId).then((creds) => {
      if (worker.finished || !worker.wv) return;
      if (!creds || !creds.password) {
        finishWorkerFailure(worker, '账号缺少可用密码', { stage: 'login' });
        return;
      }
      try {
        worker.wv.send('host:start-login', { email: creds.email, password: creds.password });
      } catch {
        finishWorkerFailure(worker, '无法启动账号登录', { stage: 'login' });
      }
    }).catch(() => {
      finishWorkerFailure(worker, '无法读取账号凭据', { stage: 'login' });
    });
  }

  async function startWorkerVideo(worker) {
    if (!worker || worker.finished || worker.videoStarted || worker.finalizing) return;
    const job = findJob(worker.jobId);
    if (!job) {
      finishWorkerFailure(worker, '任务记录不存在', { stage: 'load' });
      return;
    }
    worker.videoStarted = true;
    clearTimeout(worker.bootTimer);
    clearTimeout(worker.initTimer);
    try {
      const active = await window.museApp.activateJobPage({
        webContentsId: worker.wv.getWebContentsId(), jobId: job.id,
      }).catch(() => false);
      if (worker.finished || worker.aborted || worker.finalizing) return;
      const params = {
        kind:kindOf(job), ratio: job.params.ratio, duration: job.params.duration,
        previewKey:worker.retrieveOnly&&isPicture(job)&&job.imagePreview?.sha256&&
          !state.jobs.some(j=>j.id!==job.id&&j.imagePreview?.sha256===job.imagePreview.sha256)
          ? {width:job.imagePreview.width,height:job.imagePreview.height,sha256:job.imagePreview.sha256}:null,
        excludedHashes: [...(state.info.excludedVideoHashes || []), ...(job.assets || []).map((a) => a.sha256).filter(Boolean)],
        otherOutputs: state.jobs.filter(j => j.id !== job.id && j.accountId === job.accountId)
          .flatMap(j => (j.outputs || []).map(o => o.sha256)).filter(Boolean),
      };
      const saved = worker.outputs.map(({index, sha256}) => ({index, sha256}));
      persistJobUpdate(job, { traceStage: 'background', traceText: active
        ? '后台画面已激活，正在监听当前任务' : '使用页面监听与定时复查' });
      if (worker.retrieveOnly) {
        if (worker.autoRetrieve && !autoModeEnabled(kindOf(findJob(worker.jobId)))) {
          return finishWorkerCollection(worker,{message:'自动模式已关闭，尚未重新取回'});
        }
        worker.wv.send('host:video-retrieve', {
          jobId: job.id,
          count: jobRequestedCount(job),
          endMarker: endMarkerForJob(job),
          params, saved,
          savedIndices: saved.map((item) => item.index),
          isolated: job.turnIsolated ?? (job.trace || []).some(entry=>entry.stage==='turn_guard'),
          recheckUntil: worker.recheckUntil || 0,
          autoMode: autoModeEnabled(kindOf(findJob(worker.jobId))),
        });
        setWorkerStage(worker, 'locating', '正在定位原视频，不会重新生成');
        return;
      }
      worker.wv.send('host:video-start', {
        jobId: job.id,
        prompt: job.promptFinal,
        autoMode: autoModeEnabled(kindOf(findJob(worker.jobId))),
        retryOf: worker.retryOf || null,
        params,
        count: 1,
        assetCount: Array.isArray(job.assets) ? job.assets.length : 0,
        endMarker: endMarkerForJob(job),
      });
    } catch {
      finishWorkerFailure(worker, '无法向生成页面发送任务', { stage: 'ui' });
      return;
    }
    setWorkerStage(worker, 'preparing', worker.retryOf ? '正在准备自动重提（1/1）' : '正在提交生成任务…');
  }

  async function handleWorkerTotp(worker, payload) {
    const requestId = payload && payload.requestId;
    if (!requestId) return;
    let result;
    try {
      result = await window.museApp.generateTotp(worker.accountId, payload.excludeCode || '');
    } catch (err) {
      result = { ok: false, error: `验证码服务异常：${err && err.message ? err.message : err}` };
    }
    if (worker.finished || !worker.wv) return;
    try { worker.wv.send('host:totp-result', { requestId, ...result }); } catch {}
    if (!result.ok) toast(result.error || '无法生成 2FA 验证码', 'error');
  }

  async function handleWorkerUpload(worker, payload) {
    if (worker.finished || worker.aborted) return;
    const job = findJob(worker.jobId);
    if (!job) {
      try { worker.wv.send('host:video-upload-result', { jobId: worker.jobId, ok: false, error: '任务记录不存在' }); } catch {}
      return;
    }
    let webContentsId;
    try {
      webContentsId = worker.wv.getWebContentsId();
    } catch {
      webContentsId = 0;
    }
    let result;
    if (!webContentsId) {
      result = { ok: false, error: '找不到生成页面会话' };
    } else {
      result = await window.museApp.uploadWorkerFiles({
        webContentsId,
        inputIndex: Number(payload && payload.inputIndex) || 0,
        assetIds: job.assets.map((asset) => asset.id),
      });
    }
    if (worker.finished || worker.aborted) return;
    try { worker.wv.send('host:video-upload-result', { jobId: worker.jobId, ...(result || { ok: false, error: '上传失败' }) }); } catch {}
  }

  // Reuse the same account and page. Make the switch to download-only
  // irreversible before reloading, including late mode and login events.
  function recheckDelivery(worker, deadline, media = false) {
    if (!worker.videoStarted || worker.retrieveOnly || worker.finalizing || worker.finished || worker.aborted) return;
    if (!autoModeEnabled(kindOf(findJob(worker.jobId))) || worker.manualInteraction || findJob(worker.jobId)?.turnIsolated) {
      worker.awaitingResult = !media;
      return finishWorkerCollection(worker,{pendingDownload:true, message:'已停止自动查收，可手动重新取回'});
    }
    worker.retrieveOnly = true;
    worker.autoRetrieve = true;
    const job = findJob(worker.jobId);
    if (job) {
      job.autoRetrieveUsed = true;
      persistJobUpdate(job, {automatic:true,traceStage:'auto_read',traceText:'自动模式：只读复查原对话（1/1）'});
    }
    worker.awaitingResult = !media;
    worker.recheckUntil = Math.min(Number(deadline) || Date.now(), Date.now() + 20 * 60 * 1000);
    if (media) setWorkerStage(worker, 'refreshing_media', '视频地址尚未就绪，正在重读原对话，不会重发');
    else setWorkerStage(worker, 'confirming', '发送回执未更新，正在重新读取原对话，不会重发');
    const wv = worker.wv;
    const unavailable = () => {
      if (!worker.finished && !worker.aborted && !worker.finalizing) {
        finishWorkerFailure(worker, '原对话暂时无法打开，结果待确认', { stage: 'confirming' });
      }
    };
    worker.bootTimer = setTimeout(unavailable, 45000);
    wv.addEventListener('dom-ready', () => {
      if (worker.finished || worker.aborted || worker.finalizing || worker.wv !== wv) return;
      worker.videoStarted = false;
      startWorkerVideo(worker);
    }, { once: true });
    try { wv.reload(); } catch { unavailable(); }
  }

  async function handleWorkerVideoResult(worker, payload) {
    if (worker.finished || worker.aborted || worker.finalizing) return;
    worker.finalizing = true;
    await worker.outputChain;
    await abortWorkerOutputs(worker);
    await finishWorkerCollection(worker, payload);
  }

  async function handleWorkerVideoError(worker, payload) {
    if (worker.finished || worker.aborted || worker.finalizing) return;
    worker.finalizing = true;
    await worker.outputChain;
    await abortWorkerOutputs(worker);
    const message = (payload && payload.message) || 'Muse 没有返回成品';
    const modelLimited = !!(payload && payload.modelLimited);
    if (payload?.kind === 'unconfirmed') worker.awaitingResult = true;
    if (payload?.retrySkipped && worker.retryOf) {
      if (payload.retryChanged) {
        worker.awaitingResult = true;
        return finishWorkerCollection(worker, {retrySkipped:true, message:'原任务状态已变化，未补提'});
      }
      return finishWorkerFailure(worker, worker.retryOf.message + ' 本次未补提：' + message,
        {confirmedFailure:true,stage:'generation',retrySkipped:true});
    }
    const job = findJob(worker.jobId);
    if (autoModeEnabled(kindOf(findJob(worker.jobId))) && payload?.retryable === true && payload.terminal && payload.kind === 'generation' &&
        !worker.retrieveOnly && !worker.retryOf && !worker.manualInteraction && !worker.outputs.length &&
        !worker.aborted && !worker.finished && !modelLimited && !payload.quota && job?.status === 'running' &&
        !job.turnIsolated && !job.autoRetryOf && payload.endMarker === endMarkerForJob(job)) {
      // Keep the same worker/slot/account. The store reserves the one allowed
      // retry before any second send, without re-queuing the original request.
      const result = await persistJobUpdate(job, {autoRetry: {marker:job.marker, accountId:worker.accountId, message}});
      if (worker.finished || worker.aborted) return;
      if (result?.ok && result.job?.autoRetryOf === job.marker) {
        worker.retryOf = {endMarker:payload.endMarker,message};
        updateJobFromServer(result.job);
        if (!autoModeEnabled(kindOf(findJob(worker.jobId))) || worker.manualInteraction) {
          return finishWorkerFailure(worker, message, {confirmedFailure:true, stage:'generation', retrySkipped:true});
        }
        worker.finalizing = false;
        worker.awaitingResult = false;
        worker.videoStarted = false;
        return startWorkerVideo(worker);
      }
    }
    // An explicit quota reply is a failed job, even during manual lookup.
    // finishWorkerFailure still preserves any verified partial output.
    if ((payload?.kind === 'quota' && payload.quota) ||
        (payload?.kind === 'generation' && payload.terminal) ||
        (worker.recheckUntil && ['quota', 'generation'].includes(payload?.kind))) {
      await finishWorkerFailure(worker, message, { confirmedFailure: true, quota: !!payload.quota, modelLimited, stage: payload.kind });
      return;
    }
    if (worker.retrieveOnly || worker.stage === 'downloading' || ['download', 'unconfirmed'].includes(payload?.kind)) {
      await finishWorkerCollection(worker, { pendingDownload: true, message, modelLimited });
      return;
    }
    if (worker.outputs && worker.outputs.length) {
      await finishWorkerCollection(worker, {
        modelLimited,
        message: `部分完成：${worker.outputs.length}/${jobRequestedCount(findJob(worker.jobId) || { params: { count: 1 } })} 个视频（${message}）`,
      });
      return;
    }
    await finishWorkerFailure(worker, message, {
      quota: !!(payload && payload.quota),
      modelLimited,
      stage: (payload && payload.kind) || 'error',
    });
  }

  function handleWorkerGuestMessage(worker, channel, payload = {}) {
    if (!worker || worker.finished || worker.aborted) return;
    if (channel.startsWith('guest:video-') && payload?.jobId !== worker.jobId) return;
    switch (channel) {
      case 'guest:mode': {
        const mode = String((payload && payload.mode) || 'other');
        // A loading shell is not an initialized chat. Keep the startup
        // watchdog armed; never refresh a populated or interactive page.
        if(!['app','login','picker'].includes(mode)){
          worker.shellSeen=true;worker.emptyShell=!!payload.emptyShell;
          break;
        }
        worker.modeSeen = true;
        clearTimeout(worker.initTimer);
        if (endProfileSelection(worker.wv,mode)) worker.loginStarted = false;
        if (worker.videoStarted || worker.finalizing) {
          if (mode === 'login' || mode === 'picker') {
            finishWorkerFailure(worker, '登录会话已失效，请重试', { stage: 'session' });
          }
          break;
        }
        if (mode === 'app') {
          worker.loginDone = true;
          if (worker.account) worker.account.hasSession = true;
          startWorkerVideo(worker);
        } else if (mode === 'login' || mode === 'picker') {
          if (worker.autoRetrieve) {
            finishWorkerFailure(worker, '原账号需要重新登录', { stage: 'login' });
          } else if (state.settings.autoLogin === false) {
            finishWorkerFailure(worker, '自动登录已关闭，账号未登录', { stage: 'login' });
          } else if (mode === 'picker') {
            setWorkerStage(worker,'login','正在核对登录账号');
            selectProfile(worker.wv,worker.account,message=>finishWorkerFailure(worker,message,{stage:'login'}));
          } else {
            startWorkerLogin(worker);
          }
        }
        break;
      }
      case 'guest:login-success': {
        if (worker.videoStarted || worker.finalizing) break;
        worker.loginDone = true;
        if (worker.account) worker.account.hasSession = true;
        startWorkerVideo(worker);
        break;
      }
      case 'guest:login-failed':
        finishWorkerFailure(worker, (payload && payload.message) || '账号登录失败', { stage: 'login' });
        break;
      case 'guest:progress':
        if (payload && payload.text && !worker.videoStarted) {
          setWorkerStage(worker, 'login', payload.text);
        }
        break;
      case 'guest:totp-request':
        handleWorkerTotp(worker, payload);
        break;
      case 'guest:locate-result':
        resolveGuestLocate(worker.wv, payload || {});
        break;
      case 'guest:video-recheck':
        recheckDelivery(worker, payload.deadline, payload.media);
        break;
      case 'guest:video-upload-needed':
        if (!worker.retrieveOnly) handleWorkerUpload(worker, payload);
        break;
      case 'guest:video-progress':
        if (!payload || payload.jobId !== worker.jobId) break;
        setWorkerStage(worker, payload.stage || 'running', payload.text || '处理中…', payload.detail || '');
        break;
      case 'guest:picture-trace': {
        const job=findJob(worker.jobId);
        if(!job||worker.finished||payload.jobId!==worker.jobId||!isPicture(job)||job.status!=='running')break;
        const text=String(payload.detail||'').slice(0,240);
        if(!text||text===worker.lastPictureNote||(worker.pictureNotes||0)>=15)break;
        worker.lastPictureNote=text;worker.pictureNotes=(worker.pictureNotes||0)+1;
        persistJobUpdate(job,{traceStage:'picture_source',traceText:text});
        break;
      }
      case 'guest:video-preview': {
        enqueueWorkerOutput(worker,async()=>{
          const job=findJob(worker.jobId);
          if(!job || payload?.jobId!==worker.jobId || !isPicture(job) || job.imagePreview || job.outputs?.length)return;
          try{
            const r=await window.museApp.keepPreview({...payload,marker:job.marker,accountId:worker.accountId});
            if(r?.ok){job.imagePreview=r.preview;job.sawPreview=true;renderJobs();}
          }catch{ /* the original can still be fetched */ }
        });
        break;
      }
      case 'guest:video-output-begin': {
        const data = payload || {};
        enqueueWorkerOutput(worker, async () => {
          const res = await window.museApp.beginOutput({
            jobId: worker.jobId,
            index: data.index,
            fileName: data.fileName,
            sourceName: data.sourceName,
            size: data.size,
            sha256: data.sha256,
            width: data.width,
            height: data.height,
            duration: data.duration,
          });
          if (!res || !res.ok) throw new Error((res && res.error) || '无法创建成品文件');
          worker.outputTokens.set(Number(data.index) || 1, { token: res.token });
        });
        break;
      }
      case 'guest:video-output-chunk': {
        const data = payload || {};
        enqueueWorkerOutput(worker, async () => {
          const item = worker.outputTokens.get(Number(data.index) || 1);
          if (!item) throw new Error('成品写入会话已失效');
          const res = await window.museApp.appendOutput({ token: item.token, data: data.data });
          if (!res || !res.ok) throw new Error((res && res.error) || '写入成品失败');
        });
        break;
      }
      case 'guest:video-output-end': {
        const data = payload || {};
        enqueueWorkerOutput(worker, async () => {
          const index = Number(data.index) || 1;
          const item = worker.outputTokens.get(index);
          if (!item) throw new Error('成品写入会话已失效');
          if (findJob(worker.jobId)?.exportSettings?.directory) setWorkerStage(worker,'downloading','正在校验并导出到指定文件夹');
          const res = await window.museApp.finishOutput({ token: item.token });
          if (!res || !res.ok || !res.output) throw new Error((res && res.error) || '保存成品失败');
          worker.outputTokens.delete(index);
          worker.outputs.push(res.output);
          const job = findJob(worker.jobId);
          if (job?.status === 'running') {
            job.outputs = [...worker.outputs];
            if (worker.outputs.length < jobRequestedCount(job)) {
              setWorkerStage(worker, 'waiting_more', `已保存 ${worker.outputs.length}/${jobRequestedCount(job)} 个视频，继续等待其余结果`);
            } else renderJobs();
          }
        });
        break;
      }
      case 'guest:video-result':
        handleWorkerVideoResult(worker, payload);
        break;
      case 'guest:video-error':
        handleWorkerVideoError(worker, payload);
        break;
      default:
        break;
    }
  }

  async function finishWorkerCollection(worker, payload = {}) {
    const job = findJob(worker.jobId);
    if (!job) {
      disposeWorker(worker);
      scheduleJobs();
      return;
    }
    const outputs = [...worker.outputs].sort((a, b) => a.index - b.index);
    const requested = jobRequestedCount(job);
    const modelLimited = !!(payload && payload.modelLimited);
    let message = outputs.length < requested ? `部分完成：${outputs.length}/${requested} 个视频` : '';
    if (payload && payload.message) message = String(payload.message).slice(0, 500);
    if(isPicture(job))message=message.replaceAll('视频','图片').replaceAll('成片','图片');
    const pending = outputs.length < requested;
    if (pending) {
      const reason = worker.outputError?.message || payload.message || '已检测到成品卡片，尚未完整保存';
      const saved = outputs.length ? `已保存 ${outputs.length}/${requested} 个。` : '';
      message = `${saved}${String(reason).replace(/[。.]+$/,'')}。可重新取回，不会重新生成。`;
    }
    const unconfirmed = pending && !outputs.length && !(isPicture(job)&&(job.imagePreview||job.sawPreview)) && !!worker.awaitingResult;
    const status = pending ? 'pending_download' : 'succeeded';
    let result = null;
    try {
      result = await window.museApp.finishJob({
        id: job.id,
        status,
        unconfirmed,
        retrySkipped: !!payload.retrySkipped,
        autoRetrieve: pending && autoModeEnabled(kindOf(findJob(worker.jobId))) && !worker.retrieveOnly && !worker.manualInteraction && !job.turnIsolated && !worker.aborted,
        outputs,
        message,
        modelLimited,
      });
    } catch {}
    if (result && result.ok && result.job) updateJobFromServer(result.job);
    else {
      job.status = status;
      job.retrieving = false;
      job.stage = unconfirmed ? 'unconfirmed' : pending ? status : 'done';
      job.outputs = outputs;
      job.message = message || (isPicture(job)?'已生成图片':`已生成 ${outputs.length} 个视频`);
      job.modelLimited = modelLimited;
      job.finishedAt = Date.now();
      job.error = '';
    }
    if (result?.ok) {
      const account = state.accounts.find(a=>a.id === worker.accountId);
      if (account) account.durationWarning = result.durationWarning;
    }
    disposeWorker(worker,true);
    if (!result?.ok) toast('任务记录未保存，请检查本地数据目录', 'warning');
    else if(result.previewKept)toast(result.job.message,'warning',5000);
    else if (result.job?.status === 'pending_download') toast(result.job.message, 'warning', 4500);
    else if (durationWarning(result.job)) toast(result.job.message +
      (outputs.some(o => o.exportError) ? '自动导出失败，工坊副本仍可用。' : ''), 'warning', 5500);
    else if (outputs.some(o => o.exportError)) toast('成品已在工坊保存，但自动导出失败，请点“另存”。','warning',5500);
    else toast(
      outputs.length < requested
        ? `部分完成：${outputs.length}/${requested} 个视频${modelLimited ? '（时长受限）' : ''}`
        : isPicture(job)?`${job.id} 已取回 1 张图片`:`${job.id} 已取回 ${outputs.length} 个视频${modelLimited ? '（时长受限）' : ''}`,
      outputs.length < requested || modelLimited ? 'warning' : 'success',
      3600
    );
    if (result) await refreshAccounts();
    else { renderAll(); scheduleJobs(); }
  }

  async function finishWorkerFailure(worker, message, options = {}) {
    if (!worker || worker.finished) return;
    worker.finalizing = true;
    worker.aborted = true;
    clearTimeout(worker.bootTimer);
    clearTimeout(worker.initTimer);
    try { worker.wv.send('host:cancel-video'); } catch {}
    try { worker.wv.send('host:cancel-login'); } catch {}
    await worker.outputChain;
    await abortWorkerOutputs(worker);
    const job = findJob(worker.jobId);
    const text = String(message || '生成失败').slice(0, 2000);
    const lostContact = worker.awaitingResult && !options.quota && !['generation', 'quota', 'delivery'].includes(options.stage);
    if (worker.outputs.length || (!options.confirmedFailure && (worker.retrieveOnly || MEDIA_STAGES.has(worker.stage) || lostContact))) {
      await finishWorkerCollection(worker, { pendingDownload: true, message: text });
      return;
    }
    let result = null;
    if (job && job.status === 'running') {
      try {
        result = await window.museApp.finishJob({
          id: job.id,
          status: 'failed',
          error: text,
          message: text,
          stage: options.stage || 'error',
          confirmedFailure: !!options.confirmedFailure,
          retrySkipped: !!options.retrySkipped,
          quotaError: !!options.quota,
          modelLimited: !!options.modelLimited,
        });
      } catch {}
    }
    if (result?.quotaBlockedUntil) {
      const account = state.accounts.find(a=>a.id===result.accountId);
      if (account) account[quotaKey(kindOf(result.job))] = result.quotaBlockedUntil;
    }
    if (result && result.ok && result.job) updateJobFromServer(result.job);
    else if (job) {
      job.status = 'failed';
      job.stage = 'error';
      job.error = text;
      job.message = text;
      job.modelLimited = !!options.modelLimited;
      job.finishedAt = Date.now();
    }
    disposeWorker(worker);
    toast(text.length > 240 ? `${text.slice(0, 240)}…` : text, 'error', 4600);
    if (result) await refreshAccounts();
    else { renderAll(); scheduleJobs(); }
  }

  async function finishWorkerCanceled(worker) {
    if (!worker || worker.finished || worker.finalizing) return false;
    worker.finalizing = true;
    worker.aborted = true;
    clearTimeout(worker.bootTimer);
    clearTimeout(worker.initTimer);
    try { worker.wv.send('host:cancel-video'); } catch {}
    try { worker.wv.send('host:cancel-login'); } catch {}
    await worker.outputChain;
    await abortWorkerOutputs(worker);
    const job = findJob(worker.jobId);
    const outputs = [...worker.outputs].sort((a, b) => a.index - b.index);
    if (worker.retrieveOnly) {
      await finishWorkerCollection(worker, { pendingDownload: true, message: '已停止取回' });
      return true;
    }
    const message = outputs.length
      ? `任务已取消，保留 ${outputs.length} 个已完成视频`
      : '任务已取消，记录已保留';
    let result = null;
    if (job && job.status === 'running') {
      try {
        result = await window.museApp.finishJob({
          id: job.id,
          status: 'canceled',
          outputs,
          message,
        });
      } catch {}
    }
    if (result && result.ok && result.job) updateJobFromServer(result.job);
    else if (job && job.status === 'running') {
      job.status = 'canceled';
      job.stage = 'canceled';
      job.message = message;
      job.finishedAt = Date.now();
      job.outputs = outputs;
      job.error = '';
      job.quotaError = false;
    }
    state.jobsSelected.delete(worker.jobId);
    disposeWorker(worker);
    toast(outputs.length ? '已取消任务，已完成的成品和记录已保留' : '已取消任务，记录已保留', 'info', 3600);
    if (result) await refreshAccounts();
    else { renderAll(); scheduleJobs(); }
    return true;
  }

  function disposeWorker(worker, preserveChat=false) {
    if (!worker) return;
    clearTimeout(worker.bootTimer);
    clearTimeout(worker.initTimer);
    worker.aborted = true;
    worker.finished = true;
    try { worker.wv.send('host:cancel-video'); } catch {}
    try { worker.wv.send('host:cancel-login'); } catch {}
    // Do not destroy the live DOM (including an unsent draft) under the user.
    // The finished task no longer consumes a generation slot. Release the page
    // as soon as the user leaves it, without moving the webview across parents.
    if (preserveChat && worker.manualInteraction && state.studio.monitorOpen &&
        state.studio.focusedWorkerId===worker.jobId) {
      worker.manualPage=true;
      worker.stage='manual';
      worker.message='工坊查收结束，可继续对话 · Esc 退出';
      updateWorkerMonitorUi();
      renderAccountList();
      renderStudioSummary();
      renderJobs();
      return;
    }
    worker.layoutObserver?.disconnect();
    if (worker.tile && worker.tile.parentNode) worker.tile.parentNode.removeChild(worker.tile);
    state.workers.delete(worker.jobId);
    if (state.studio.selectedWorkerId === worker.jobId) state.studio.selectedWorkerId = null;
    if (state.studio.focusedWorkerId === worker.jobId) {
      state.studio.focusedWorkerId = null;
      $('workerGrid').classList.remove('focus');
    }
    if (!state.workers.size && state.studio.monitorOpen) closeMonitor(false);
    updateWorkerMonitorUi();
    renderAccountList();
    renderStudioSummary();
    renderJobs();
    if (state.studio.monitorOpen) requestAnimationFrame(layoutWorkerTiles);
  }

  /* ------------------------------------------------------------ background account login */

  function abortLoginTask(task) {
    if (!task) return;
    task.finished = true;
    clearTimeout(task.timer);
    try {
      if (task.frame && task.frame.parentNode) task.frame.parentNode.removeChild(task.frame);
    } catch {}
    state.loginTasks.delete(task.accountId);
  }

  function finishLoginTask(task, ok, message = '', options = {}) {
    if (!task || task.finished) return;
    task.finished = true;
    clearTimeout(task.timer);
    const account = state.accounts.find((item) => item.id === task.accountId);
    if (ok && account) {
      account.hasSession = true;
      state.ui.delete(task.accountId);
    } else if (account) {
      state.ui.set(task.accountId, { status: 'failed', message: message || '登录失败' });
    }
    try {
      if (task.frame && task.frame.parentNode) task.frame.parentNode.removeChild(task.frame);
    } catch {}
    state.loginTasks.delete(task.accountId);
    const batch = state.loginBatch;
    batch.done++;
    if (ok) batch.ok++;
    else if (!options.skipCount) batch.failed++;
    if (batch.done >= batch.total) {
      toast(
        `自动登录完成：成功 ${batch.ok} 个${batch.failed ? `，失败 ${batch.failed} 个` : ''}`,
        batch.failed ? 'warning' : 'success',
        4600
      );
      state.loginBatch = { total: 0, done: 0, ok: 0, failed: 0 };
    }
    renderAll();
  }

  async function handleLoginTaskMessage(task, channel, payload = {}) {
    if (!task || task.finished) return;
    switch (channel) {
      case 'guest:mode': {
        const mode = String(payload.mode || 'other');
        if (mode === 'app') {
          finishLoginTask(task, true, '已登录');
          return;
        }
        if (mode === 'picker') {
          if (state.settings.autoLogin === false) {
            finishLoginTask(task,false,'自动登录已关闭，请在账号页选择登录账号');
            return;
          }
          selectProfile(task.wv,state.accounts.find(a=>a.id===task.accountId),message=>finishLoginTask(task,false,message));
          break;
        }
        if (endProfileSelection(task.wv,mode)) task.loginStarted = false;
        if (mode === 'login' && !task.loginStarted) {
          task.loginStarted = true;
          let creds;
          try {
            creds = await window.museApp.getCredentials(task.accountId);
          } catch {
            finishLoginTask(task, false, '无法读取账号凭据');
            return;
          }
          if (task.finished || !task.wv) return;
          if (!creds || !creds.password) {
            finishLoginTask(task, false, '账号没有可用密码');
            return;
          }
          try {
            task.wv.send('host:start-login', { email: creds.email, password: creds.password });
          } catch {
            finishLoginTask(task, false, '无法启动自动登录');
          }
        }
        break;
      }
      case 'guest:login-success':
        finishLoginTask(task, true, '已登录');
        break;
      case 'guest:login-failed':
        finishLoginTask(task, false, (payload && payload.message) || '自动登录没有完成');
        break;
      case 'guest:totp-request': {
        const requestId = payload && payload.requestId;
        if (!requestId) return;
        let result;
        try {
          result = await window.museApp.generateTotp(task.accountId, payload.excludeCode || '');
        } catch (err) {
          result = { ok: false, error: `验证码服务异常：${err && err.message ? err.message : err}` };
        }
        if (task.finished || !task.wv) return;
        try { task.wv.send('host:totp-result', { requestId, ...result }); } catch {}
        break;
      }
      default:
        break;
    }
  }

  function createBackgroundLogin(account) {
    if (!account || !state.info) return;
    const task = {
      accountId: account.id,
      wv: null,
      frame: null,
      loginStarted: false,
      finished: false,
      timer: null,
    };
    state.loginTasks.set(account.id, task);
    state.ui.set(account.id, { status: 'logging' });
    const frame = makeEl('div', 'login-frame');
    const wv = document.createElement('webview');
    wv.setAttribute('partition', `persist:acct-${account.id}`);
    wv.setAttribute('preload', state.info.guestPreloadUrl);
    if (state.info.userAgent) wv.setAttribute('useragent', state.info.userAgent);
    wv.setAttribute('webpreferences', 'contextIsolation=yes, nodeIntegration=no, sandbox=yes, backgroundThrottling=no');
    wv.setAttribute('src', 'https://muse.ai/');
    wv.addEventListener('ipc-message', (event) => {
      if (event.target !== wv) return;
      handleLoginTaskMessage(task, event.channel, event.args && event.args[0]);
    });
    wv.addEventListener('did-fail-load', (event) => {
      if (event.errorCode === -3) return;
      if (event.isMainFrame === false) return;
      finishLoginTask(task, false, `无法打开 Muse：${event.errorDescription || `错误码 ${event.errorCode}`}`);
    });
    wv.addEventListener('render-process-gone', () => {
      finishLoginTask(task, false, '登录页面进程异常退出');
    });
    wv.addEventListener('did-finish-load', () => {
      if (task.finished) return;
      try { wv.focus(); } catch {}
      setTimeout(() => {
        if (!task.finished && task.wv === wv) {
          try { wv.blur(); } catch {}
        }
      }, 150);
    });
    frame.append(wv);
    $('loginStage').append(frame);
    task.wv = wv;
    task.frame = frame;
    task.timer = setTimeout(() => {
      finishLoginTask(task, false, '自动登录超时');
    }, 150000);
    renderAccountList();
  }

  function startBackgroundLogins(ids) {
    for (const id of ids) {
      if (!id || roomFor(id) || state.loginTasks.has(id) || workerForAccount(id)) continue;
      const account = state.accounts.find((item) => item.id === id);
      if (!account || account.hasPassword === false) continue;
      state.loginBatch.total++;
      createBackgroundLogin(account);
    }
    if (!state.loginBatch.total) state.loginBatch = { total: 0, done: 0, ok: 0, failed: 0 };
  }

  function startWorker(job, account, retrieveOnly = false, automatic = false) {
    if (!job || !account || roomFor(account.id) || state.workers.has(job.id) || workerForAccount(account.id)) return;
    const now = Date.now();
    const upgrading=retrieveOnly&&canUpgrade(job);
    const awaitingResult = retrieveOnly && job.stage === 'unconfirmed';
    job.status = 'running';
    job.stage = awaitingResult ? 'confirming' : 'starting';
    job.retrieving = retrieveOnly;
    const autoRetrieve = retrieveOnly && automatic;
    if (autoRetrieve) job.autoRetrieveUsed = true;
    job.autoRetrieve = false;
    job.message = retrieveOnly ? '正在打开原账号取回成品…' : '正在启动账号…';
    job.accountId = account.id;
    job.accountEmail = account.email;
    job.startedAt = now;
    job.finishedAt = 0;
    job.error = '';
    job.outputs = retrieveOnly && Array.isArray(job.outputs) ? job.outputs : [];
    job.trace = Array.isArray(job.trace) ? job.trace : [];
    account.lastUsedAt = now;
    const worker = {
      jobId: job.id,
      accountId: account.id,
      accountEmail: account.email,
      account,
      wv: null,
      tile: null,
      screen: null,
      frame: null,
      stateEl: null,
      focusBtn: null,
      stage: job.stage,
      message: job.message,
      awaitingResult,
      recheckUntil: 0,
      loginStarted: false,
      loginDone: false,
      videoStarted: false,
      finalizing: false,
      finished: false,
      aborted: false,
      modeSeen: false,
      modeReloads: 0,
      initTimer: null,
      bootTimer: null,
      outputChain: Promise.resolve(),
      outputTokens: new Map(),
      retrieveOnly,
      autoRetrieve,
      outputs: upgrading?[]:[...job.outputs],
      outputError: null,
      lastPersistStage: '',
      lastPersistAt: 0,
    };
    state.workers.set(job.id, worker);
    createWorkerTile(worker, job, account);
    worker.bootTimer = setTimeout(() => {
      if (!worker.videoStarted && !worker.finished) {
        finishWorkerFailure(worker, '启动生成页面超时，请重试', { stage: 'timeout' });
      }
    }, 150000);
    const watchInit = () => {
      if (worker.finished || worker.modeSeen) return;
      if(worker.shellSeen&&!worker.emptyShell)return; // bootTimer still bounds the wait
      worker.modeReloads++;
      if (autoModeEnabled(kindOf(findJob(worker.jobId))) && !worker.manualInteraction && worker.modeReloads <= 2 && worker.wv) {
        try {
          if(worker.shellSeen)worker.wv.send('host:check-empty-shell').catch(()=>{});
          else worker.wv.reload();
        } catch {}
        worker.initTimer = setTimeout(watchInit, 30000);
      } else {
        finishWorkerFailure(worker, '生成页面初始化失败（未收到页面状态），请重试', { stage: 'init' });
      }
    };
    worker.initTimer = setTimeout(watchInit, 30000);
    const started = persistJobUpdate(job, {
      status: 'running',
      stage: awaitingResult ? 'confirming' : 'starting',
      message: job.message,
      accountId: account.id,
      accountEmail: account.email,
      ...(retrieveOnly ? { retrieving: true, automatic:autoRetrieve } : { startedAt: now }),
      traceText: autoRetrieve ? '自动模式：在原账号只读查收一次，不重新生成' : retrieveOnly ? '在原账号重新取回成品，未提交新任务' : `分配账号 ${account.email}`,
      traceStage: retrieveOnly ? 'retrieve' : 'account',
    });
    window.museApp.touchAccount(account.id).catch(() => {});
    renderAccountList();
    renderStudioSummary();
    renderJobs();
    if (state.studio.monitorOpen) {
      updateWorkerMonitorUi();
      requestAnimationFrame(layoutWorkerTiles);
    }
    return started;
  }

  /* ------------------------------------------------------------ monitor board */

  function updateWorkerMonitorUi() {
    for (const worker of state.workers.values()) {
      if (worker.manualPage && (!state.studio.monitorOpen || state.studio.focusedWorkerId!==worker.jobId)) {
        worker.manualPage=false;
        disposeWorker(worker);
        queueMicrotask(scheduleJobs);
        return;
      }
    }
    const count = state.workers.size;
    let generating = 0;
    for (const worker of state.workers.values()) {
      if (worker.stage === 'generating' || MEDIA_STAGES.has(worker.stage)) generating++;
      if (worker.stateEl) worker.stateEl.textContent = worker.message || '处理中…';
      if (worker.tile) {
        const focused = worker.jobId === state.studio.focusedWorkerId;
        worker.tile.classList.toggle('focused', focused);
        const selected = worker.jobId === state.studio.selectedWorkerId;
        worker.tile.classList.toggle('selected', selected);
        worker.pick?.setAttribute('aria-pressed', String(selected));
        if (worker.focusBtn) worker.focusBtn.tabIndex =
          state.studio.monitorOpen && (!state.studio.focusedWorkerId || focused) ? 0 : -1;
        if (worker.focusBtn) {
          worker.focusBtn.innerHTML = focused ? ICONS.shrink : ICONS.expand;
          worker.focusBtn.title = focused ? '还原画面' : '放大画面';
          worker.focusBtn.setAttribute('aria-label', focused ? '还原画面' : '放大画面');
        }
      }
    }
    $('monitorCount').textContent = String(count);
    $('openMonitorBtn').disabled = count === 0;
    $('workerStageSub').textContent = count ? `${count} 个账号${generating ? ` · ${generating} 个生成中` : ''}` : '';
    $('workerStage').classList.toggle('open', state.studio.monitorOpen);
    $('workerStage').setAttribute('aria-hidden', state.studio.monitorOpen ? 'false' : 'true');
    $('closeMonitorBtn').textContent = state.view === 'studio' ? '返回创作工坊' : '关闭画面';
    $('workerEmpty').classList.toggle('hidden', count > 0 || !state.studio.monitorOpen);
    if (state.studio.focusedWorkerId && !state.workers.has(state.studio.focusedWorkerId)) {
      state.studio.focusedWorkerId = null;
    }
    $('workerGrid').classList.toggle('focus', !!state.studio.focusedWorkerId);
    $('workerHint').textContent = state.studio.focusedWorkerId ? 'Esc 返回总览' : '单击选中 · 双击放大';
    syncAccountHighlight();
  }

  function openMonitor(focusAccountId = null, options = {}) {
    if (!state.workers.size) {
      if (!options.silent) toast('当前没有进行中的画面', 'info');
      return;
    }
    state.studio.monitorOpen = true;
    if (options.user) state.studio.monitorDismissed = false;
    if (focusAccountId) {
      const worker = [...state.workers.values()].find((item) => item.accountId === focusAccountId);
      if (worker) state.studio.selectedWorkerId = state.studio.focusedWorkerId = worker.jobId;
    }
    updateWorkerMonitorUi();
    requestAnimationFrame(() => {
      layoutWorkerTiles();
      requestAnimationFrame(layoutWorkerTiles);
    });
  }

  function closeMonitor(byUser = false) {
    if (byUser) state.studio.monitorDismissed = true;
    state.studio.monitorOpen = false;
    state.studio.selectedWorkerId = null;
    state.studio.focusedWorkerId = null;
    $('workerGrid').classList.remove('focus');
    updateWorkerMonitorUi();
  }

  function openMonitorForJob(jobId) {
    const worker = state.workers.get(jobId);
    if (!worker) {
      toast('该任务已经结束', 'info');
      return;
    }
    openMonitor(worker.accountId, { user: true });
  }

  function layoutWorkerTiles() {
    for (const worker of state.workers.values()) {
      if (!worker.screen || !worker.frame) continue;
      const rect = worker.screen.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const scale = Math.min(rect.width / 1280, rect.height / 800);
      const x = (rect.width - 1280 * scale) / 2;
      const y = (rect.height - 800 * scale) / 2;
      worker.frame.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    }
  }

  /* ------------------------------------------------------------ view switching */

  function releaseManualView() {
    if (state.webview) {
      try { state.webview.send('host:cancel-login'); } catch {}
    }
    destroyWebview();
    state.mode = 'idle';
    state.pageMode = '';
    state.failure = null;
    state.autoAttempted = false;
    state.startingLogin = false;
    state.progress.step = 'open';
    state.progress.message = '';
    hideLoadingOverlay();
    hideError();
    hideProgress();
  }

  function showDraft(next) {
    clearTimeout(state.studio.draftSaveTimer);
    const outgoing=studioDraftPayload();
    drafts[workshop]={...outgoing,assets:[...state.studio.assets]};
    window.museApp.saveDraft(outgoing).catch(()=>toast('草稿未写入磁盘','error'));
    workshop=next;
    state.jobsSelected.clear();
    state.jobFilter='';
    state.studio.selectedWorkerId=null;
    closeMention();
    restoreStudioDraft(drafts[next]||blankDraft(next));
  }

  // Animate real controls, not a cloned panel: keep focus, editable drafts,
  // media and running guests intact. A rapid switch starts at the current pose.
  const modeAnimations=new Set();
  let modeTimeout;
  function settleMode(){
    clearTimeout(modeTimeout);
    for(const animation of modeAnimations)animation.cancel();
    modeAnimations.clear();
    $('composerPanel').classList.remove('mode-resize');
  }
  function beforeModeChange(next){
    const panel=$('composerPanel'), old=currentView();
    const height=panel.getBoundingClientRect().height;
    const positions=new Map();
    const controls=panel.querySelectorAll('.param-group > *, .send-cluster');
    for(const item of controls)if(item.offsetWidth)positions.set(item,item.getBoundingClientRect().left);
    settleMode();
    if(!height||old===next||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const order=['studio','images','agent'];
    const dir=order.indexOf(next)>order.indexOf(old)?1:-1;
    return ()=>{
      // Chromium can suspend the animation timeline on a hidden surface;
      // don't leave any editor clipped until a foreground frame arrives.
      modeTimeout=setTimeout(settleMode,420);
      const animate=(node,frames,duration,delay=0)=>{
        const a=node.animate(frames,{duration,delay,easing:'cubic-bezier(.2,.78,.22,1)',fill:'backwards'});
        modeAnimations.add(a);
        a.onfinish=()=>modeAnimations.delete(a);
        return a;
      };
      const after=panel.getBoundingClientRect().height;
      if(Math.abs(height-after)>1){
        panel.classList.add('mode-resize');
        const resize=animate(panel,[{height:height+'px'},{height:after+'px'}],285);
        resize.onfinish=()=>{if(modeAnimations.delete(resize))panel.classList.remove('mode-resize');};
      }
      const visible=[...controls].filter(el=>el.offsetWidth);
      const lefts=visible.map(el=>el.getBoundingClientRect().left);
      visible.forEach((node,i)=>{
        const seen=positions.has(node);
        const dx=seen?positions.get(node)-lefts[i]:dir*12;
        if(seen&&Math.abs(dx)<1&&i!==0)return;
        animate(node,[{translate:dx+'px 0',opacity:seen ? .75 : 0},{translate:'0px 0',opacity:1}],230,seen?0:i*17);
      });
      const content=agentMode?$('roomCompose'):$('composerBody');
      animate(content,[{opacity:0,translate:dir*10+'px 0'},{opacity:1,translate:'0px 0'}],220,28);
      const history=agentMode?$('roomSection'):$('jobsSection');
      animate(history,[{opacity:.15,translate:'0 8px'},{opacity:1,translate:'0 0px'}],255,38);
      const cards=history.querySelectorAll('.room-group,.job-batch');
      for(const [i,card] of [...cards].slice(0,4).entries())
        animate(card,[{opacity:0,translate:'0 9px'},{opacity:1,translate:'0 0px'}],245,45+24*i);
    };
  }

  async function setView(view, options = {}) {
    if (!['accounts','studio','images','agent','library'].includes(view)) return;
    const requested=view;
    let moveCards;
    if(view==='images'||view==='agent')view='studio';
    if (view !== 'studio' && $('promptDialog').open) collapsePrompt();
    if (state.view === 'library') await assetLibrary.idle();
    if (state.studio.monitorOpen) closeMonitor(false);
    if (currentView()===requested && !options.force) return;
    if(view==='studio'){
      const next=requested==='agent'?workshop:requested==='images'?'image':'video';
      if(next!==workshop || (requested==='agent')!==agentMode){
        if(resolvingFrame||state.studio.submitting)return toast('正在提交，稍后即可切换','info');
        if($('promptDialog').open)collapsePrompt();
        await state.studio.fileQueue;
        if(state.view==='studio')moveCards=beforeModeChange(requested);
        if(next!==workshop)showDraft(next);
        agentMode=requested==='agent';
      }
    }
    if (view === 'studio' || view === 'library') {
      releaseManualView();
      state.view=view;state.settings.view=requested;
      state.studio.monitorDismissed = false;
      window.museApp.updateSettings({ view:requested }).catch(() => {});
      closeMention();
      renderAll();
      moveCards?.();
      scheduleJobs();
      return;
    }
    if (!state.accounts.length) {
      releaseManualView();
      state.view = 'accounts';
      state.settings.view = 'accounts';
      window.museApp.updateSettings({ view: 'accounts' }).catch(() => {});
      renderAll();
      return;
    }
    if (state.activeId && workerForAccount(state.activeId)) {
      const free = state.accounts.find((account) => !workerForAccount(account.id)&&!roomFor(account.id));
      if (!free) {
        toast('账号都在生成中，请先在实时画面查看', 'info');
        openMonitor(state.activeId, { user: true });
        return;
      }
      state.activeId = free.id;
    }
    if (!state.activeId) state.activeId = state.accounts[0].id;
    releaseManualView();
    state.view = 'accounts';
    state.settings.view = 'accounts';
    window.museApp.updateSettings({ view: 'accounts' }).catch(() => {});
    closeMention();
    const account = currentAccount();
    if (account && !workerForAccount(account.id)) {
      switchAccount(account.id, { silent: true, initial: false });
    } else renderAll();
    scheduleJobs();
  }

  /* ------------------------------------------------------------ import / delete */

  function updateImportCount() {
    const lines = $('importText').value.split(/\r?\n/).filter((line) => {
      const text = line.trim();
      return text && !text.startsWith('#') && !text.startsWith('//');
    });
    $('importCount').textContent = `${lines.length} 个账号`;
    $('submitImportBtn').disabled = lines.length === 0 || state.importing;
  }

  function renderImportErrors(errors) {
    const container = $('importErrors');
    container.replaceChildren();
    if (!errors || !errors.length) {
      container.classList.add('hidden');
      return;
    }
    for (const error of errors) {
      const line = document.createElement('div');
      line.textContent = error.line ? `第 ${error.line} 行：${error.reason}` : error.reason;
      container.append(line);
    }
    container.classList.remove('hidden');
  }

  function openImportModal(prefill) {
    if (typeof prefill === 'string' && prefill.length) $('importText').value = prefill;
    renderImportErrors([]);
    $('importModal').classList.remove('hidden');
    updateImportCount();
    setTimeout(() => {
      try { $('importText').focus(); } catch {}
    }, 60);
  }

  function closeImportModal() {
    $('importModal').classList.add('hidden');
  }

  async function pickAccountFileIntoModal() {
    const result = await window.museApp.pickAccountFile();
    if (!result || result.canceled) return;
    if (!result.ok) {
      toast(result.error || '读取文件失败', 'error');
      return;
    }
    $('importText').value = result.text || '';
    renderImportErrors([]);
    updateImportCount();
    toast(`已读取 ${result.name}`, 'info');
    $('importText').focus();
  }

  async function quickImportFile() {
    if (state.importing || $('importFileQuick').disabled) return;
    $('importFileQuick').disabled = true;
    try {
      const result = await window.museApp.pickAccountFile({quick:true});
      if (!result || result.canceled) return;
      if (!result.ok) return toast(result.error || '读取文件失败','error');
      await submitImport(result.text || '');
    } catch { toast('读取文件失败，请重新选择','error'); }
    finally { $('importFileQuick').disabled = false; }
  }

  async function submitImport(fileText) {
    if (state.importing) return;
    const quick = typeof fileText === 'string';
    const text = quick ? fileText : $('importText').value;
    if (!text.trim()) {
      if (quick) return toast('文件中没有可导入的账号','info');
      renderImportErrors([{ line: 0, reason: '请先粘贴或读取账号文本' }]);
      return;
    }
    state.importing = true;
    const button = $('submitImportBtn');
    const previousLabel = button.textContent;
    button.disabled = true;
    button.textContent = '正在导入…';
    renderImportErrors([]);
    let result;
    try {
      result = await window.museApp.importAccounts(text);
    } catch (err) {
      result = { ok: false, errors: [{ line: 0, reason: `导入失败：${err && err.message ? err.message : err}` }] };
    }
    state.importing = false;
    button.textContent = previousLabel;
    updateImportCount();
    if (!result || !result.ok) {
      const errors = result?.errors?.length ? result.errors : [{line:0,reason:'导入失败'}];
      if (quick) {
        const first = errors[0];
        toast(`导入失败${first.line ? '，第 '+first.line+' 行' : ''}：${first.reason}`,'error',6000);
      } else renderImportErrors(errors);
      return;
    }
    applyList(result);
    if (!quick) {
      closeImportModal();
      $('importText').value = '';
      updateImportCount();
    }
    const parts = [];
    if (result.added) parts.push(`新增 ${result.added} 个`);
    if (result.updated) parts.push(`更新 ${result.updated} 个`);
    toast(`账号导入完成${parts.length ? `：${parts.join('，')}` : ''}`, 'success');
    renderAll();
    const loginIds = [...new Set([...(result.addedIds || []), ...(result.updatedIds || [])])];
    if (loginIds.length && state.settings.autoLogin !== false) startBackgroundLogins(loginIds);
    scheduleJobs();
  }


  function openDeleteModal(account) {
    state.pendingDeleteId = account.id;
    $('deleteEmail').textContent = account.email;
    $('deleteModal').classList.remove('hidden');
  }

  function closeDeleteModal() {
    state.pendingDeleteId = null;
    $('deleteModal').classList.add('hidden');
  }

  async function confirmDelete() {
    const id = state.pendingDeleteId;
    if (!id) return;
    if(roomFor(id)){closeDeleteModal();return toast('先结束此账号的 Agent 对话再删除','info');}
    const account = state.accounts.find((item) => item.id === id);
    const wasActive = id === state.activeId;
    const oldIndex = state.accounts.findIndex((item) => item.id === id);
    let nextId = null;
    if (wasActive) {
      const remaining = state.accounts.filter((item) => item.id !== id);
      if (remaining.length) nextId = remaining[Math.min(oldIndex, remaining.length - 1)].id;
    }
    closeDeleteModal();
    state.suppressScheduling = true;
    try {
      const loginTask = state.loginTasks.get(id);
      if (loginTask) finishLoginTask(loginTask, false, '账号已删除', { skipCount: true });
      const worker = workerForAccount(id);
      if (worker?.manualPage) disposeWorker(worker);
      else if (worker) await finishWorkerFailure(worker, '账号已删除', { stage: 'account' });
      if (wasActive) {
        if (state.webview) {
          try { state.webview.send('host:cancel-login'); } catch {}
        }
        releaseManualView();
        state.activeId = null;
      }
      const result = await window.museApp.deleteAccount(id);
      applyList(result);
      state.ui.delete(id);
      toast(`已删除 ${account ? account.email : '账号'}`, 'info');
      if (wasActive) {
        const target = nextId && state.accounts.some((item) => item.id === nextId)
          ? nextId
          : (state.accounts[0] && state.accounts[0].id);
        if (state.view === 'accounts') {
          if (target) {
            state.activeId = target;
            window.museApp.activateAccount(target).catch(() => {});
            renderAll();
            switchAccount(target, { silent: true });
          } else {
            state.activeId = null;
            renderAll();
          }
        } else {
          if (target) {
            state.activeId = target;
            window.museApp.activateAccount(target).catch(() => {});
          } else {
            state.activeId = null;
          }
          renderAll();
        }
      } else {
        renderAll();
      }
    } finally {
      state.suppressScheduling = false;
    }
    scheduleJobs();
  }

  function applyList(payload) {
    if (!payload) return;
    if (Array.isArray(payload.accounts)) state.accounts = payload.accounts;
    state.activeId = payload.activeId || null;
    if (payload.settings) {
      state.settings = {
        autoLogin: payload.settings.autoLogin !== false,
        imageAutoMode:payload.settings.imageAutoMode===true,
        autoMode: payload.settings.autoMode === true,
        view: payload.settings.view || state.settings.view || '',
        imageConcurrency:Math.max(1,Math.min(4,Math.floor(Number(payload.settings.imageConcurrency)||2))),
        concurrency: Math.max(1, Math.min(4, Math.floor(Number(payload.settings.concurrency) || 2))),
        guideMutedOn: typeof payload.settings.guideMutedOn === 'string' ? payload.settings.guideMutedOn : '',
      };
    }
    const ids = new Set(state.accounts.map((account) => account.id));
    for (const id of [...state.ui.keys()]) {
      if (!ids.has(id)) state.ui.delete(id);
    }
    for (const account of state.accounts) {
      if (account.hasSession) {
        const ui = state.ui.get(account.id);
        if (ui && ui.status === 'failed') state.ui.delete(account.id);
      }
    }
  }

  /* ------------------------------------------------------------ events */

  let assetLibrary;
  const framing=window.workshopMedia.createFraming({assets:()=>state.studio.assets,labels:assetLabelMap,toast});
  function bindEvents() {
    assetLibrary=window.createAssetLibrary({
      makeEl,formatBytes,toast,assetThumbSvg,useDragGrip,
      draft:()=>state.studio.assets,
      imageOnly:()=>workshop==='image',
      toStudio:()=>setView(workshop==='image'?'images':'studio'),
      preview:(items,index,action)=>openReferences(submittedReferences({assets:items}),index,action),
      startEdit,
      attach:items=>{
        const task=state.studio.fileQueue.then(()=>{
          const existing=new Set(state.studio.assets.map(a=>a.id));
          const fresh=items.filter(a=>!existing.has(a.id));
          if(!fresh.length) throw Error('所选素材已在工坊中');
          if(workshop==='image'&&!allowedImages([...state.studio.assets,...fresh])) throw Error(imageError);
          const counts=typeCounts([...state.studio.assets,...fresh]);
          for(const [t,n] of Object.entries(ASSET_LIMITS)){
            if(counts[t]>n)throw Error(ASSET_LABEL[t]+'最多添加 '+n+' 个，请减少选择');
          }
          state.studio.assets.push(...fresh);
          state.studio.activeTab='all';
          closeMention();renderAssetStrip();scheduleStudioDraftSave();
          return fresh.length;
        });
        state.studio.fileQueue=task.catch(()=>{});
        return task;
      }
    });
    window.museApp.window.onMaximizeChange((maximized) => {
      document.body.classList.toggle('maximized', !!maximized);
    });

    $('winMin').addEventListener('click', () => window.museApp.window.minimize());
    $('winMax').addEventListener('click', async () => {
      const maximized = await window.museApp.window.toggleMaximize();
      document.body.classList.toggle('maximized', !!maximized);
    });
    $('winClose').addEventListener('click', () => window.museApp.window.close());

    for (const region of document.querySelectorAll('.drag-region')) {
      region.addEventListener('dblclick', (event) => {
        if (event.target.closest('button, input, textarea, a, label, .no-drag')) return;
        window.museApp.window.toggleMaximize();
      });
    }

    $('guideCloseBtn').addEventListener('click', closeGuideTour);
    $('guideNextBtn').addEventListener('click', () => {
      if (!guideState.active) return;
      if (guideState.index >= GUIDE_STEPS.length - 1) closeGuideTour();
      else goGuideStep(guideState.index + 1);
    });
    $('guidePrevBtn').addEventListener('click', () => {
      if (!guideState.active || guideState.index === 0) return;
      goGuideStep(guideState.index - 1);
    });
    $('guideMute').addEventListener('change', () => {
      setGuideMutedForToday($('guideMute').checked);
    });
    window.addEventListener('resize', () => {
      if (guideState.active) layoutGuide({ scroll: false });
    });

    $('importBtn').addEventListener('click', () => openImportModal());
    $('emptyImportBtn').addEventListener('click', () => openImportModal());
    $('importModalClose').addEventListener('click', closeImportModal);
    $('cancelImportBtn').addEventListener('click', closeImportModal);
    $('importModal').addEventListener('mousedown', (event) => {
      if (event.target === $('importModal')) closeImportModal();
    });
    $('importText').addEventListener('input', () => {
      renderImportErrors([]);
      updateImportCount();
    });
    $('importText').addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        submitImport();
      }
    });
    $('submitImportBtn').addEventListener('click', () => submitImport());
    $('pickFileBtn').addEventListener('click', pickAccountFileIntoModal);
    $('importFileQuick').addEventListener('click', quickImportFile);

    $('cancelDeleteBtn').addEventListener('click', closeDeleteModal);
    $('confirmDeleteBtn').addEventListener('click', confirmDelete);
    $('deleteModal').addEventListener('mousedown', (event) => {
      if (event.target === $('deleteModal')) closeDeleteModal();
    });

    $('searchInput').addEventListener('input', () => {
      state.search = $('searchInput').value;
      $('searchClear').classList.toggle('hidden', !state.search);
      renderAccountList();
    });
    $('searchClear').addEventListener('click', () => {
      $('searchInput').value = '';
      state.search = '';
      $('searchClear').classList.add('hidden');
      $('searchInput').focus();
      renderAccountList();
    });

    $('autoLoginToggle').addEventListener('change', async () => {
      const enabled = $('autoLoginToggle').checked;
      const result = await window.museApp.updateSettings({ autoLogin: enabled });
      if (result && result.settings) state.settings = result.settings;
      renderSettings();
      toast(enabled ? '已开启自动登录' : '已关闭自动登录', enabled ? 'success' : 'info');
      if (enabled && state.pageMode === 'picker' && !state.autoAttempted && state.webview && state.mode === 'manual') {
        handleGuestMode({mode:'picker'});
      }
      if (enabled && state.pageMode === 'login' && !state.autoAttempted && state.webview && state.mode === 'manual') {
        startAutoLogin();
      }
      scheduleJobs();
      renderStudioSummary();
    });

    for (const tab of $('viewTabs').querySelectorAll('.view-tab')) {
      tab.addEventListener('click', () => {
        const target=tab.dataset.view==='studio'?studioView():tab.dataset.view;
        if(target && (target!==currentView() || state.studio.monitorOpen))setView(target);
      });
    }

    for (const tab of $('assetTabs').querySelectorAll('.asset-tab')) {
      tab.addEventListener('click', () => {
        const type = tab.dataset.type || 'all';
        if (state.studio.activeTab === type) return;
        state.studio.activeTab = type;
        closeMention();
        renderAssetStrip();
        renderAssetCounts();
        scheduleStudioDraftSave();
        $('assetStrip').scrollLeft = 0;
      });
    }

    $('clearAssetsBtn').addEventListener('click', () => {
      if (!state.studio.assets.length) return;
      $('clearAssetsModal').showModal();
    });
    $('cancelClearAssetsBtn').addEventListener('click', () => $('clearAssetsModal').close());
    $('confirmClearAssetsBtn').addEventListener('click', () => {
      $('clearAssetsModal').close();
      clearStudioAssets();
    });
    $('clearAssetsModal').addEventListener('click', event => {
      const dialog=event.currentTarget;
      if (event.target!==dialog) return;
      const r=dialog.getBoundingClientRect();
      if (event.clientX<r.left || event.clientX>r.right || event.clientY<r.top || event.clientY>r.bottom) dialog.close();
    });

    $('assetFileInput').addEventListener('change', () => {
      const input = $('assetFileInput');
      const files = [...input.files];
      input.value = '';
      if (files.length) queueStudioFiles(files);
    });

    const dropPanels = [$('composerPanel'),$('promptDialog')];
    const dragHasFiles = (event) => {
      const transfer = event && event.dataTransfer;
      if (!transfer || !transfer.types) return false;
      try { return Array.from(transfer.types).includes('Files'); } catch { return false; }
    };
    let dragHighlightTimer = null;
    const clearDragHighlight = () => {
      if (dragHighlightTimer) clearTimeout(dragHighlightTimer);
      dragHighlightTimer = null;
      for (const panel of dropPanels) panel.classList.remove('drag-over');
      $('assetStrip').querySelector('.replace-target')?.classList.remove('replace-target');
    };
    const touchDragHighlight = event => {
      if (state.studio.draggingAssetId) return;
      const target = event.target.closest('.asset-card');
      const panel=event.currentTarget;
      const last = panel.querySelector('.replace-target');
      if (last!==target) last?.classList.remove('replace-target');
      target?.classList.add('replace-target');
      panel.classList.toggle('drag-over',!target);
      if (dragHighlightTimer) clearTimeout(dragHighlightTimer);
      dragHighlightTimer = setTimeout(clearDragHighlight,450);
    };
    for (const panel of dropPanels) {
      panel.addEventListener('dragenter', (event) => {
        if (agentMode || !dragHasFiles(event) || state.studio.draggingAssetId) return;
        event.preventDefault();
        touchDragHighlight(event);
      });
      panel.addEventListener('dragover', (event) => {
        if (agentMode || !dragHasFiles(event) || state.studio.draggingAssetId) return;
        event.preventDefault();
        try { event.dataTransfer.dropEffect = 'copy'; } catch {}
        touchDragHighlight(event);
      });
      panel.addEventListener('dragleave', () => {
        if (state.studio.draggingAssetId) return;
        if (dragHighlightTimer) clearTimeout(dragHighlightTimer);
        dragHighlightTimer = setTimeout(clearDragHighlight,220);
      });
      panel.addEventListener('drop', (event) => {
        if(agentMode)return;
        if (state.studio.draggingAssetId) return;
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        clearDragHighlight();
        const files = event.dataTransfer ? [...event.dataTransfer.files] : [];
        const target = event.target.closest('.asset-card');
        if (files.length) queueStudioFiles(files,target?.dataset.assetId);
      });
    }
    window.addEventListener('dragover', (event) => {
      if (dragHasFiles(event)) event.preventDefault();
    });
    window.addEventListener('drop', (event) => {
      if (dragHasFiles(event)) event.preventDefault();
      clearDragHighlight();
    });

    $('atBtn').addEventListener('mousedown', (event) => event.preventDefault());
    $('atBtn').addEventListener('click', () => {
      if (state.studio.mention.open) closeMention();
      else openMention();
    });
    for (const id of ['ratioSelect', 'durationSelect']) {
      $(id).addEventListener('change', () => {
        if (id === 'ratioSelect') framing.refresh();
        state.studio.params = readStudioParams();
        renderStudioSummary();
        scheduleStudioDraftSave();
      });
    }
    $('modeSelect').addEventListener('change',async e=>{
      $('modeTrigger').disabled=true;
      try { await setView(({video:'studio',image:'images',agent:'agent'})[e.target.value]); }
      finally { $('modeTrigger').disabled=false;renderView(); }
    });
    $('submitVideoBtn').addEventListener('click',()=>agentMode?rooms.start():submitVideoJob());
    bindAgentPanel();
    $('openMonitorBtn').addEventListener('click', () => openMonitor(null, { user: true }));
    $('closeMonitorBtn').addEventListener('click', () => closeMonitor(true));
    $('copiesSelect').addEventListener('change', ()=>{renderStudioSummary();scheduleStudioDraftSave();});
    bindPreferences();
    bindQueueLimit();
    bindAutoMode();
    window.addEventListener('resize', () => {
      if (state.studio.monitorOpen) layoutWorkerTiles();
    });

    $('jobList').addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const job = findJob(button.dataset.jobId);
      if (!job) return;
      const action = button.dataset.action;
      const output = Array.isArray(job.outputs)
        ? job.outputs.find((item) => Number(item.index) === Number(button.dataset.outputIndex))
        : null;
      if (action === 'play') openVideoModal(job, button.dataset.outputIndex);
      else if (action === 'save') saveOutputAs(job, output);
      else if (action === 'library' && output) assetLibrary.open({id:job.id,index:output.index});
      else if (action === 'folder') revealOutput(job, output);
      else if (action === 'trace') openTraceModal(job.id);
      else if (action === 'cancel') {
        if (button.disabled) return;
        button.disabled = true;
        button.textContent = '取消中…';
        cancelJob(job.id).finally(() => {
          if (button.isConnected) {
            button.disabled = false;
            button.textContent = '取消';
          }
        });
      }
      else if (action === 'abandon') askAbandon(job);
      else if (action === 'retrieve') retrieveJob(job);
      else if (action === 'retry') retryJob(job.id);
      else if (action === 'recall') recallJob(job.id);
      else if (action === 'monitor') openMonitorForJob(job.id);
    });

    initHistory();
    $('jobsSummary').addEventListener('click',e=>{
      const stat=e.target.closest('button[data-filter]');
      if(!stat) return;
      state.jobFilter=state.jobFilter===stat.dataset.filter?'':stat.dataset.filter;
      state.jobsSelected.clear();
      renderJobs();
      $('jobsSummary').querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    });
    $('selectAllJobs').addEventListener('change', () => {
      const checked = $('selectAllJobs').checked;
      state.jobsSelected.clear();
      if (checked) {
        for (const job of selectedHistoryJobs()) {
          if (selectableJob(job)) {
            state.jobsSelected.add(job.id);
          }
        }
      }
      renderJobs();
    });
    $('cleanSelectionBtn').addEventListener('click', openCleanJobsModal);
    $('cancelCleanJobsBtn').addEventListener('click', () => $('cleanJobsModal').classList.add('hidden'));
    $('confirmCleanJobsBtn').addEventListener('click', cleanupSelectedJobs);
    $('cleanJobsModal').addEventListener('mousedown', (event) => {
      if (event.target === $('cleanJobsModal')) $('cleanJobsModal').classList.add('hidden');
    });

    $('videoModalClose').addEventListener('click', closeVideoModal);
    $('videoModal').addEventListener('mousedown', (event) => {
      if (event.target === $('videoModal')) closeVideoModal();
    });
    $('resultPrev').onclick=()=>showSibling(resultAt-1);
    $('resultNext').onclick=()=>showSibling(resultAt+1);
    $('cachedFrame').oncontextmenu=e=>window.workshopMedia.menu(e,[
      ['copy','复制预览图',()=>window.workshopMedia.copyPicture($('cachedFrame'),null,
        msg=>{$('cachedInfo').textContent='本地预览 · 非原图 · '+msg;})]
    ]);
    document.addEventListener('keydown',e=>{
      if(!state.currentVideo||resultItems.length<2||e.isComposing||e.repeat||e.defaultPrevented||
         e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||!['ArrowLeft','ArrowRight'].includes(e.key)||
         document.querySelector('dialog[open],:popover-open')||document.fullscreenElement||
         e.target.closest?.('video,audio,input,textarea,[contenteditable=true]'))return;
      e.preventDefault();showSibling(resultAt+(e.key==='ArrowRight'?1:-1));
    });
    $('videoSaveAsBtn').addEventListener('click', saveCurrentVideo);
    $('videoLibraryBtn').onclick = () => {
      if (!state.currentVideo) return;
      $('videoPlayer').pause();
      assetLibrary.open({id:state.currentVideo.jobId,index:state.currentVideo.output.index});
    };
    $('videoRevealBtn').addEventListener('click', revealCurrentVideo);
    $('videoPlayer').addEventListener('error', () => {
      if (!$('videoModal').classList.contains('hidden')) toast('视频文件无法播放', 'error');
    });

    $('traceModalClose').addEventListener('click', closeTraceModal);
    $('traceCloseBtn').addEventListener('click', closeTraceModal);
    $('traceCopyBtn').addEventListener('click', copyTrace);
    $('traceLocateBtn').addEventListener('click', () => {
      const jobId = state.currentTraceJobId;
      if (!jobId) return;
      closeTraceModal();
      locateJobInAccount(jobId).catch(() => {
        toast('定位失败，请重试', 'error');
      });
    });
    $('traceModal').addEventListener('mousedown', (event) => {
      if (event.target === $('traceModal')) closeTraceModal();
    });

    window.addEventListener('beforeunload', () => {
      if (state.studio.draftLoaded) {
        try { window.museApp.saveDraft(studioDraftPayload()); } catch {}
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveStudioDraft();
    });

    document.addEventListener('mousedown', (event) => {
      if (!state.studio.mention.open) return;
      const target = event.target;
      if ($('mentionPopup').contains(target)) return;
      if ($('promptEditor').contains(target)) return;
      if (target && target.closest && target.closest('#atBtn')) return;
      closeMention();
    });

    $('reloginBtn').addEventListener('click', reloginActive);
    $('errorRetryBtn').addEventListener('click', retryCurrent);
    $('errorManualBtn').addEventListener('click', enterManualMode);
    $('navBack').addEventListener('click', () => navigateWebview('back'));
    $('navForward').addEventListener('click', () => navigateWebview('forward'));
    $('navReload').addEventListener('click', () => navigateWebview('reload'));
    $('backToRoom').onclick=()=>rooms.locate(state.activeId);
    $('navHome').addEventListener('click', () => navigateWebview('home'));

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || $('cachedDialog').open || $('roomOrigin').open || $('roomEdit').open || $('abandonDialog').open || $('roomDialog').open || $('roomConfirm').open || document.querySelector('.wm-modal[open],.wm-menu:popover-open') || $('promptDialog').open || $('clearAssetsModal').open || $('quotaDialog').open || $('historyDialog').open || $('unlinkDialog').open || $('libraryDialog').open || $('referenceDialog').open || $('agentDialog').open || $('preferencesDialog').open || $('saveDialog').open || $('morePanel').matches(':popover-open')) return;
      if (openUiSelectRoot) {
        closeUiSelect(openUiSelectRoot, true);
        return;
      }
      if (state.studio.mention.open) {
        closeMention();
        return;
      }
      if (!$('guideTour').classList.contains('hidden')) {
        closeGuideTour();
        return;
      }
      if (!$('videoModal').classList.contains('hidden')) {
        closeVideoModal();
        return;
      }
      if (!$('traceModal').classList.contains('hidden')) {
        closeTraceModal();
        return;
      }
      if (!$('cleanJobsModal').classList.contains('hidden')) {
        $('cleanJobsModal').classList.add('hidden');
        return;
      }
      if (!$('deleteModal').classList.contains('hidden')) {
        closeDeleteModal();
        return;
      }
      if (!$('importModal').classList.contains('hidden') && !state.importing) {
        closeImportModal();
        return;
      }
      if (!event.isComposing && !event.repeat && $('importModal').classList.contains('hidden')) {
        if (state.view === 'library' && !state.studio.monitorOpen) assetLibrary.escape();
        else returnToOverview();
      }
    });
  }

  const GUIDE_STEPS = [
    {
      title: '导入账号',
      text: '先在这里导入账号，一行一个；登录状态会自动保存。',
      target: '#importBtn',
      prefer: 'right',
    },
    {
      title: '添加素材',
      text: '点“+”或拖入素材。视频模式最多 20 张图片、5 段视频和 5 段音频；图像模式只收图片，最多 10 张。',
      target: '#assetStrip',
      view: 'studio',
      prefer: 'bottom',
    },
    {
      title: '写提示词并发送',
      text: '在右上角「更多设置」中分别设置两个工坊的并发上限。生成数量只影响本次提交。单个账号一次只运行一个任务。',
      target: '#promptEditor',
      view: 'studio',
      prefer: 'top',
    },
    {
      title: '查看任务',
      text: '在“生成任务”里查看、取消、溯源或回填；实时画面不会自动弹出。',
      target: '#jobsSection',
      view: 'studio',
      prefer: 'top',
    },
  ];
  const guideState = { active: false, index: 0, seq: 0 };

  function localDayKey() {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
  }

  function guideMutedForToday() {
    return String(state.settings.guideMutedOn || '') === localDayKey();
  }

  function setGuideMutedForToday(muted) {
    const value = muted ? localDayKey() : '';
    if (String(state.settings.guideMutedOn || '') === value) return;
    state.settings.guideMutedOn = value;
    window.museApp.updateSettings({ guideMutedOn: value }).then((result) => {
      if (result && result.settings) {
        state.settings.guideMutedOn = typeof result.settings.guideMutedOn === 'string' ? result.settings.guideMutedOn : '';
      }
    }).catch(() => {});
  }

  function guideNextPaint() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function guideTargetFor(step) {
    if (!step || !step.target) return null;
    const element = document.querySelector(step.target);
    if (!element) return null;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return null;
    const rect = element.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1 ? element : null;
  }

  function guideScrollIntoView(element) {
    const rect = element.getBoundingClientRect();
    const margin = 12;
    if (rect.top >= margin && rect.left >= margin && rect.bottom <= window.innerHeight - margin && rect.right <= window.innerWidth - margin) {
      return false;
    }
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
    return true;
  }

  function updateGuideCard() {
    const step = GUIDE_STEPS[guideState.index];
    if (!step) return;
    $('guideStepLabel').textContent = `${guideState.index + 1} / ${GUIDE_STEPS.length}`;
    $('guideTitle').textContent = step.title;
    $('guideText').textContent = step.text;
    $('guidePrevBtn').classList.toggle('hidden', guideState.index === 0);
    $('guidePrevBtn').disabled = guideState.index === 0;
    $('guideNextBtn').textContent = guideState.index === GUIDE_STEPS.length - 1 ? '开始使用' : '下一步';
    $('guideMute').checked = guideMutedForToday();
  }

  function placeGuideCard(rect, prefer) {
    const card = $('guideCard');
    const arrow = $('guideArrow');
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 16;
    const gap = 14;
    const cardW = card.offsetWidth || 370;
    const cardH = card.offsetHeight || 200;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    let side = 'center';
    let left = (vw - cardW) / 2;
    let top = (vh - cardH) / 2;

    if (rect) {
      const spaces = {
        right: vw - rect.right - gap - margin,
        left: rect.left - gap - margin,
        bottom: vh - rect.bottom - gap - margin,
        top: rect.top - gap - margin,
      };
      const fits = {
        right: spaces.right >= cardW,
        left: spaces.left >= cardW,
        bottom: spaces.bottom >= cardH,
        top: spaces.top >= cardH,
      };
      const order = prefer === 'right'
        ? ['right', 'bottom', 'top', 'left']
        : (prefer === 'top' ? ['top', 'bottom', 'right', 'left'] : ['bottom', 'top', 'right', 'left']);
      side = order.find((candidate) => fits[candidate])
        || order.reduce((best, candidate) => (spaces[candidate] > spaces[best] ? candidate : best), order[0]);

      if (side === 'right') {
        left = rect.right + gap;
        top = clamp(rect.top + rect.height / 2 - cardH / 2, margin, vh - margin - cardH);
      } else if (side === 'left') {
        left = rect.left - gap - cardW;
        top = clamp(rect.top + rect.height / 2 - cardH / 2, margin, vh - margin - cardH);
      } else if (side === 'bottom') {
        left = clamp(rect.left + rect.width / 2 - cardW / 2, margin, vw - margin - cardW);
        top = rect.bottom + gap;
      } else {
        left = clamp(rect.left + rect.width / 2 - cardW / 2, margin, vw - margin - cardW);
        top = rect.top - gap - cardH;
      }
    }

    left = clamp(left, margin, Math.max(margin, vw - margin - cardW));
    top = clamp(top, margin, Math.max(margin, vh - margin - cardH));
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
    card.style.visibility = 'visible';

    let arrowSide = '';
    if (rect) {
      if (side === 'right') arrowSide = 'left';
      else if (side === 'left') arrowSide = 'right';
      else if (side === 'bottom') arrowSide = 'top';
      else if (side === 'top') arrowSide = 'bottom';
    }
    arrow.classList.toggle('hidden', !arrowSide);
    if (arrowSide) {
      arrow.dataset.side = arrowSide;
      arrow.style.left = '';
      arrow.style.top = '';
      if (arrowSide === 'top' || arrowSide === 'bottom') {
        const x = clamp(rect.left + rect.width / 2 - left - 7, 16, cardW - 32);
        arrow.style.left = `${Math.round(x)}px`;
      } else {
        const y = clamp(rect.top + rect.height / 2 - top - 7, 16, cardH - 32);
        arrow.style.top = `${Math.round(y)}px`;
      }
    }
  }

  async function layoutGuide(options = {}) {
    if (!guideState.active) return;
    const seq = guideState.seq;
    const step = GUIDE_STEPS[guideState.index];
    let target = guideTargetFor(step);
    if (target && options.scroll !== false) {
      if (guideScrollIntoView(target)) {
        await guideNextPaint();
        await guideNextPaint();
        if (!guideState.active || seq !== guideState.seq) return;
        target = guideTargetFor(step);
      }
    }
    const rect = target ? target.getBoundingClientRect() : null;
    const hasTarget = !!(rect && rect.width > 1 && rect.height > 1);
    const root = $('guideTour');
    const spot = $('guideSpotlight');
    root.classList.toggle('no-target', !hasTarget);
    if (hasTarget) {
      const pad = 6;
      const left = Math.max(4, rect.left - pad);
      const top = Math.max(4, rect.top - pad);
      const right = Math.min(window.innerWidth - 4, rect.right + pad);
      const bottom = Math.min(window.innerHeight - 4, rect.bottom + pad);
      const radius = Math.min(22, Math.max(10, (parseFloat(getComputedStyle(target).borderRadius) || 10) + 4));
      spot.classList.remove('hidden');
      spot.style.left = `${Math.round(left)}px`;
      spot.style.top = `${Math.round(top)}px`;
      spot.style.width = `${Math.round(right - left)}px`;
      spot.style.height = `${Math.round(bottom - top)}px`;
      spot.style.borderRadius = `${radius}px`;
    } else {
      spot.classList.add('hidden');
    }
    placeGuideCard(hasTarget ? rect : null, step.prefer);
  }

  async function goGuideStep(index) {
    if (!guideState.active) return;
    const nextIndex = Math.max(0, Math.min(GUIDE_STEPS.length - 1, index));
    guideState.index = nextIndex;
    guideState.seq++;
    const seq = guideState.seq;
    updateGuideCard();
    const step = GUIDE_STEPS[nextIndex];
    if (step.view && state.view !== step.view) {
      await setView(step.view);
      if (!guideState.active || seq !== guideState.seq) return;
    }
    await guideNextPaint();
    if (!guideState.active || seq !== guideState.seq) return;
    await layoutGuide();
  }

  function showGuideTour() {
    const root = $('guideTour');
    if (!root || guideState.active) return;
    guideState.active = true;
    guideState.index = 0;
    guideState.seq++;
    $('guideCard').style.visibility = 'hidden';
    root.classList.remove('hidden');
    root.setAttribute('aria-hidden', 'false');
    updateGuideCard();
    goGuideStep(0).then(() => {
      if (!guideState.active) return;
      try { $('guideNextBtn').focus({ preventScroll: true }); } catch {}
    });
  }

  function closeGuideTour() {
    if (!guideState.active) return;
    guideState.active = false;
    guideState.seq++;
    const root = $('guideTour');
    root.classList.add('hidden');
    root.setAttribute('aria-hidden', 'true');
    root.classList.remove('no-target');
    $('guideSpotlight').classList.add('hidden');
    $('guideArrow').classList.add('hidden');
    try { setGuideMutedForToday($('guideMute').checked); } catch {}
    try { $('guideNextBtn').blur(); } catch {}
  }

  function readMoreOptions() {
    const raw = {};
    for (const {key,choices} of videoOptions.fields) {
      const enabled = $('more-'+key).checked;
      raw[key] = choices ? (enabled ? $('choose-'+key).value : '') : enabled;
    }
    return videoOptions.normalize(raw);
  }

  function renderMoreOptions() {
    const data = readMoreOptions();
    const count = Object.values(data).filter(Boolean).length;
    const badge = $('moreCount');
    badge.textContent = String(count);
    badge.hidden = !count;
    $('moreBtn').classList.toggle('has-options',!!count);
    $('moreBtn').title = videoOptions.summary(data);
    for (const {key,choices} of videoOptions.fields) {
      if (!choices) continue;
      const select = $('choose-'+key);
      const field = select.closest('.ui-select');
      if (!data[key]) closeUiSelect(field);
      field.hidden = !data[key];
      syncUiSelect(select);
    }
  }

  function restoreMoreOptions(raw) {
    const data = videoOptions.normalize(raw);
    for (const {key,choices} of videoOptions.fields) {
      $('more-'+key).checked = !!data[key];
      if (choices) $('choose-'+key).value = data[key] || choices[0];
    }
    renderMoreOptions();
  }

  function initMoreOptions() {
    const btn = $('moreBtn');
    const panel = $('morePanel');
    const list = $('moreList');
    for (const {key,label,hint,choices} of videoOptions.fields) {
      const section = makeEl('div','extra-field');
      const row = makeEl('div','extra-row');
      const copy = makeEl('label','extra-copy');
      copy.htmlFor = 'more-'+key;
      copy.append(makeEl('strong','',label),makeEl('small','',hint));
      const toggle = makeEl('label','switch');
      const check = makeEl('input');
      check.type = 'checkbox';
      check.id = 'more-'+key;
      check.setAttribute('role','switch');
      check.setAttribute('aria-label',label);
      toggle.append(check,makeEl('span','slider'));
      row.append(copy,toggle);
      section.append(row);
      if (choices) {
        const field = makeEl('div','ui-select extra-choice');
        const trigger = makeEl('button','ui-select-trigger');
        const menu = makeEl('div','ui-select-menu hidden');
        const select = makeEl('select','ui-select-native');
        field.id = 'choice-'+key;
        check.setAttribute('aria-controls',field.id);
        menu.id = 'menu-'+key;
        menu.popover = 'manual';
        menu.setAttribute('role','listbox');
        menu.setAttribute('aria-label',label);
        trigger.type = 'button';
        trigger.id = 'trigger-'+key;
        trigger.setAttribute('aria-label','选择'+label);
        trigger.setAttribute('aria-haspopup','listbox');
        trigger.setAttribute('aria-expanded','false');
        trigger.setAttribute('aria-controls',menu.id);
        trigger.innerHTML = '<span data-ui-select-label></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';
        select.id = 'choose-'+key;
        select.hidden = true;
        for (const value of choices) select.add(new Option(value,value));
        field.append(trigger,select,menu);
        section.append(field);
      }
      list.append(section);
    }
    const place = () => {
      if (!panel.matches(':popover-open')) return;
      const rect = btn.getBoundingClientRect();
      if (rect.top < 46 || rect.bottom > innerHeight) { panel.hidePopover(); return; }
      const below = innerHeight-rect.bottom-20, above = rect.top-64;
      const up = below < 320 && above > below;
      panel.style.maxHeight = Math.max(120,Math.min(396,up ? above : below))+'px';
      panel.style.left = Math.max(12,Math.min(innerWidth-panel.offsetWidth-12,rect.left))+'px';
      panel.style.top = (up ? rect.top-panel.offsetHeight-8 : rect.bottom+8)+'px';
    };
    const closeChoice = () => {
      if (openUiSelectRoot && panel.contains(openUiSelectRoot)) closeUiSelect(openUiSelectRoot);
    };
    panel.addEventListener('beforetoggle',event=>{
      const open = event.newState === 'open';
      btn.setAttribute('aria-expanded',String(open));
      if (open) {
        closeMention();
        if (openUiSelectRoot) closeUiSelect(openUiSelectRoot);
        requestAnimationFrame(place);
      } else closeChoice();
    });
    new ResizeObserver(place).observe(panel);
    window.addEventListener('resize',place);
    document.addEventListener('scroll',event=>{
      if (openUiSelectRoot && !openUiSelectRoot.contains(event.target)) closeChoice();
      place();
    },true);
    function changed() {
      renderMoreOptions();
      state.studio.params = readStudioParams();
      scheduleStudioDraftSave(60);
      place();
    }
    list.addEventListener('change',changed);
    $('moreReset').addEventListener('click',()=>{ restoreMoreOptions(); changed(); });
    restoreMoreOptions();
  }

  function initSaveSettings() {
    const dialog = $('saveDialog');
    const root = $('savePath');
    const folder = $('folderTemplate');
    const video = $('videoTemplate');
    let defs, kind, request = 0;
    function values() {
      return {
        directory:root.value, mode:$('saveFlat').checked ? 'flat' : 'group',
        folder:folder.value.trim() || defs.folder, name:video.value.trim() || defs.name,
      };
    }
    async function refresh() {
      const id = ++request;
      const data = values();
      $('folderField').hidden = data.mode === 'flat';
      $('saveOptions').disabled = !root.value;
      $('clearSavePath').disabled = !root.value;
      $('applySaveSettings').disabled = true;
      $('saveError').textContent = '';
      if (!root.value) {
        $('savePreview').textContent = '选择文件夹后启用自动保存';
        $('applySaveSettings').disabled = false;
        return;
      }
      try {
        const result = await window.museApp.saveOptions('preview',{...data,kind,params:kind===workshop ? readStudioParams() : (drafts[kind]||blankDraft(kind)).params});
        if (id !== request) return;
        if (!result.ok) throw Error(result.error);
        $('savePreview').textContent = result.preview;
        $('applySaveSettings').disabled = false;
      } catch (err) {
        if (id !== request) return;
        $('saveError').textContent = err.message;
        $('savePreview').textContent = '—';
      }
    }
    function tags(container, field, entries) {
      container.replaceChildren();
      const titles = {组号:'同一次提交共享的编号，如 0018',编号:'独立的成品编号，如 0019',序号:'同组内顺序，如 02',日期:'提交日期',时间:'提交时间',画幅:'如 16x9',时长:'如 4秒'};
      for (const key of entries) {
        const button = makeEl('button','',key === '编号' ? (kind==='image'?'图片编号':'视频编号') : key === '序号' ? '组内序号' : key);
        button.type = 'button';
        button.title = titles[key];
        button.addEventListener('click', () => {
          const start = field.selectionStart, end = field.selectionEnd;
          field.focus();
          if (field.value.length - (end-start) + key.length + 2 <= 100) {
            field.setRangeText('{'+key+'}',start,end,'end');
            refresh();
          }
        });
        container.append(button);
      }
    }
    $('openSaveSettings').addEventListener('click',async () => {
      try {
        const scope = settingsKind();
        const fromPanel = $('preferencesDialog').open;
        const result = await window.museApp.saveOptions('read',{kind:scope});
        if ((fromPanel && !$('preferencesDialog').open) || scope!==settingsKind() || dialog.open) return;
        kind = scope;
        $('saveTitle').textContent = kind==='image' ? '图片保存设置' : '视频保存设置';
        if (!result.ok) throw Error(result.error);
        defs = result.defaults;
        root.value = root.title = result.config.directory;
        $('saveGrouped').checked = result.config.mode === 'group';
        $('saveFlat').checked = !$('saveGrouped').checked;
        folder.value = result.config.folder;
        video.value = result.config.name;
        folder.placeholder = defs.folder;
        video.placeholder = defs.name;
        tags($('folderTags'),folder,result.tags.filter(t=>!['编号','序号'].includes(t)));
        tags($('videoTags'),video,result.tags);
        dialog.showModal();
        refresh();
      } catch(err) { toast(err.message,'error'); }
    });
    $('chooseSavePath').addEventListener('click',async () => {
      try {
        const result = await window.museApp.saveOptions('choose',{kind});
        if (result.canceled) return;
        if (!result.ok) throw Error(result.error);
        root.value = root.title = result.directory;
        refresh();
      } catch(err) { $('saveError').textContent = err.message; }
    });
    $('clearSavePath').addEventListener('click', () => { root.value = root.title = ''; refresh(); });
    $('closeSaveSettings').onclick = $('cancelSaveSettings').onclick = () => dialog.close();
    $('saveForm').addEventListener('input', refresh);
    $('saveForm').addEventListener('submit', async event => {
      event.preventDefault();
      if ($('applySaveSettings').disabled) return;
      $('applySaveSettings').disabled = true;
      try {
        const data = values();
        const result = await window.museApp.saveOptions('save',{...data,kind});
        if (!result.ok) throw Error(result.error);
        dialog.close();
        toast(data.directory ? '保存设置已更新，从下次提交生效' : '之后的成品仅保存在工坊','success');
      } catch(err) { $('saveError').textContent = err.message; }
      finally { $('applySaveSettings').disabled = false; }
    });
  }

  function initStudioUI() {
    initMoreOptions();
    initSaveSettings();
    initUiSelects();
    initPromptEditor();
    try { state.studio.params = readStudioParams(); } catch {}
    renderAssetStrip();
    renderAssetCounts();
  }

  // The CLI uses the same workers, job store and quoting rules as the editor.
  // Submitting never rewrites the editor; only explicit draft/recall actions do.
  // Decode the saved local file, never a page, avatar, or visible player.
  function previewFrame(job, index) {
    const output = job.outputs.find(o => o.index === index);
    if (!output || !/^video-\d+(?:-verified)?\.(mp4|mov|webm)$/i.test(output.file)) {
      throw new Error('未找到已保存的成品');
    }
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      // Same byte-range source as the player; don't materialize a second full clip.
      let finished = false;
      video.crossOrigin = 'anonymous';
      const timer = setTimeout(() => finish(), 30000);
      function finish(frame, reason = '读取超时') {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        video.onloadedmetadata = video.onseeked = video.onerror = null;
        video.removeAttribute('src');
        video.load();
        if (frame) resolve(frame);
        else reject(new Error('无法解码预览帧：'+reason));
      }
      video.muted = true;
      video.preload = 'auto';
      video.onerror = () => finish(null, '媒体错误 '+(video.error?.code || '未知'));
      video.onloadedmetadata = () => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return finish(null,'无有效时长');
        video.currentTime = video.duration / 2;
      };
      video.onseeked = () => {
        if (Math.abs(video.currentTime - video.duration / 2) > 0.1) return finish(null,'未能定位视频中点');
        try {
          const canvas = document.createElement('canvas');
          const scale = Math.min(1, 960 / Math.max(video.videoWidth,video.videoHeight));
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
          finish({seconds:video.currentTime, jpeg:canvas.toDataURL('image/jpeg',0.82).split(',')[1]});
        } catch (err) { finish(null, err.name); }
      };
      video.src = 'muse-media://output/' + job.id + '/' + output.file;
    });
  }

  function bindCliPrompt() {
    const board = $('cliPromptDialog'), text = $('cliPromptText');
    const open = $('openCliPrompt'), save = $('exportCliPrompt'), feedback = $('promptFeedback');
    const formats = board.querySelector('.prompt-formats');
    let format = 'txt';
    function select(value) {
      format = value;
      for (const btn of formats.querySelectorAll('button'))
        btn.setAttribute('aria-pressed', String(btn.dataset.format === value));
      save.textContent = '导出 ' + format.toUpperCase();
      feedback.textContent = '';
    }
    open.onclick = async () => {
      open.disabled = true;
      try {
        const data = await window.museApp.cliPrompt();
        if (!$('agentDialog').open) return;
        text.value = data.prompt;
        text.scrollTop = 0;
        formats.querySelectorAll('button').forEach(btn=>btn.remove());
        for (const f of data.formats) {
          const btn = makeEl('button','',f.toUpperCase());
          btn.type = 'button';
          btn.dataset.format = f;
          btn.onclick = () => select(f);
          formats.append(btn);
        }
        select(format);
        board.showModal();
      } catch (e) {
        $('agentSummary').textContent = '读取 CLI 提示词失败：' + e.message;
      } finally { open.disabled = false; }
    };
    board.querySelector('.agent-close').onclick = () => board.close();
    board.onclose = () => open.focus();
    $('copyCliPrompt').onclick = async () => {
      feedback.textContent = await copyText(text.value) ? '已复制提示词' : '复制失败，请选中文本复制';
    };
    save.onclick = async () => {
      save.disabled = true;
      feedback.textContent = '';
      try {
        const result = await window.museApp.exportCliPrompt(format);
        if (result.file) feedback.textContent = '已导出：' + result.file;
      } catch (err) { feedback.textContent = '导出失败：' + err.message; }
      finally { save.disabled = false; }
    };
  }

  function bindAgentPanel() {
    bindCliPrompt();
    const trigger=$('agentToggle'), dialog=$('agentDialog');
    let latest, timer;
    const labels={'agents connect':'保持连接',submit:'提交任务','jobs wait':'等待成片',
      'jobs result':'查收与校验','jobs show':'查询任务','jobs list':'查看任务列表','jobs retrieve':'取回原片',
      'jobs trace':'查询溯源','jobs export':'导出文件',status:'查询状态'};
    const describe=r=>(labels[r.command] || r.command)+(r.jobId?' · #'+r.jobId.slice(1):'');
    const clock=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
    function rows(id,list,live) {
      const box=$(id);
      box.replaceChildren();
      if (!list.length) box.append(makeEl('div','agent-empty',live?'当前没有连接中的 Agent':'暂无最近调用'));
      for (const a of list) {
        const row=makeEl('div','agent-row'), main=makeEl('div');
        main.append(makeEl('strong','',a.name),makeEl('span','agent-tag',a.tag));
        const ops=live ? [...new Set(a.requests.map(describe))] : [describe(a)];
        main.append(makeEl('div','agent-operation',ops.join('、')));
        const time=live ? (a.requests.length>1?a.requests.length+' 条连接':'已连接')+'\n'+clock(a.since)+' 起' : '已断开\n'+clock(a.endedAt);
        row.append(makeEl('span','agent-icon',a.name[0].toUpperCase()),main,makeEl('span','agent-time',time));
        box.append(row);
      }
    }
    function render(data) {
      latest=data;
      const n=data?.active?.length || 0;
      trigger.classList.toggle('live',n>0);
      trigger.setAttribute('aria-label',data?.enabled?'Agent 连接，'+n+' 个在线':'Agent 连接，服务未启用');
      $('agentCount').textContent=data?.enabled?String(n):'—';
      if(!dialog.open) return;
      $('agentSummary').textContent=data?.enabled ? n+' 个 Agent 在线 · '+data.connections+' 条本地连接' : '本地 CLI 服务未启用';
      rows('agentActive',data?.active||[],true);
      rows('agentRecent',data?.recent||[],false);
    }
    async function refresh() {
      const previous=latest;
      const data=await window.museApp.agentList().catch(()=>null);
      if(previous===latest) render(data);
    }
    window.museApp.onAgentConnections(render);
    trigger.addEventListener('click',()=>{
      dialog.showModal();
      render(latest);
      refresh();
      timer=setInterval(refresh,15000);
    });
    dialog.querySelector('.agent-close').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{clearInterval(timer);trigger.focus();});
    dialog.addEventListener('click',e=>{
      if(e.target===dialog) {
        const b=dialog.getBoundingClientRect();
        if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom) dialog.close();
      }
    });
    refresh();
  }

  // CLI work is admitted as a whole, never queued just to wait for capacity.
  // The router serializes mutations; check again here after any asset imports.
  function agentLimit(requested, queue = queueSnapshot()) {
    if (requested <= queue.freeSlots) return null;
    const activeCount=queue.activeJobs.length;
    const reason=`超出并发上限：当前上限 ${queue.concurrency}，运行中 ${activeCount}，剩余 ${queue.freeSlots}，本次需要 ${requested} 个名额。未提交、未排队。`;
    return {concurrencyError:{...queue,activeCount,requested,reason}};
  }

  async function handleAgentCommand(command, p) {
    const requireState=(ok,message)=>{if(!ok) throw new Error(message);};
    const requestedKind=p?.kind==='image'||p?.params?.kind==='image'?'image':'video';
    const eligible=duration=>state.accounts.filter(a=>accountBaseEligible(a,requestedKind)&&(requestedKind==='image'||!a.modelLimited||duration<=10));
    const busy=a=>!!roomFor(a.id)||!!workerForAccount(a.id)||state.loginTasks.has(a.id)||!!(state.webview&&state.activeId===a.id);
    const liveDraft=async()=>{
      if(requestedKind!==workshop){
        const d=drafts[requestedKind]||blankDraft(requestedKind);
        const assets=groupedAssets(d.assets),params={...d.params,count:1};
        if(params.ratio==='reference'){
          const ref=assets.find(a=>a.id===params.ratioAssetId);
          requireState(ref,'草稿画幅参考不可用');
          Object.assign(params,{ratioChoice:'reference',ratio:(await window.workshopMedia.dimensions(ref)).ratio});
        }
        return {prompt:serializePrompt(d.promptTokens,assets),params,assets:assets.map(({id,type,name,size,cut})=>({id,type,name,size,cut}))};
      }
      const assets=groupedAssets(),params=readStudioParams();
      const prompt=serializePrompt(capturePromptTokens(),assets);
      // A CLI draft read must not open a picker or perform any rendering.
      if(params.ratio==='reference')Object.assign(params,await framing.resolve(false));
      return {prompt,params,assets:assets.map(({id,type,name,size,cut})=>({id,type,name,size,...(cut?{cut}:{})}))};
    };
    switch(command) {
      case 'history action': return changeHistory(p);
      case 'library measure':
        await assetLibrary.measure(p.items);
        return {ok:true};
      case 'status':
        return {view:currentView(),kind:requestedKind,autoMode:autoModeEnabled(requestedKind),workshops:{image:queueSnapshot('image'),video:queueSnapshot('video')},accounts:state.accounts.length,available:eligible(30).length,
          availableShort:eligible(4).length,idle:eligible(30).filter(a=>!busy(a)).length,
          ...queueSnapshot(requestedKind)};
      case 'queue limit': return queueSnapshot(requestedKind);
      case 'refresh': {
        const response=await window.museApp.listAccounts();
        requireState(response.ok,'读取账号失败');
        applyList(response);renderAll();scheduleJobs();
        return {updated:true,...queueSnapshot(requestedKind)};
      }
      case 'accounts mark-quota': return setQuotaFlag(p.id,true);
      case 'accounts clear-quota': return setQuotaFlag(p.id,false);
      case 'accounts list': {
        const list=await window.museApp.listAccounts();
        return {activeId:list.activeId,accounts:list.accounts.map(a=>({
          id:a.id,email:a.email,hasSession:a.hasSession,modelLimited:a.modelLimited,
          imageQuotaBlockedUntil:a.imageQuotaBlockedUntil,imageEligible:accountBaseEligible(a,'image'),
          quotaBlockedUntil:a.quotaBlockedUntil,manualQuotaBlocked:!!a.manualQuotaBlocked,quotaBlocked:quotaBlocked(a,'video'),
          busy:busy(a),inConversation:!!roomFor(a.id),roomSync:rooms?.syncFor(a.id)||null,eligible:accountBaseEligible(a,'video'),
          manualMark:a.manualMark||null,durationWarning:a.durationWarning || null,lowPriority:!!a.durationWarning||lowerPriority(a),
          jobId:workerForAccount(a.id)?.jobId || null
        }))};
      }
      case 'open':
        if(p.view==='guide') showGuideTour();
        else {
          closeGuideTour();
          if(p.view==='monitor'){
            requireState(state.workers.size,'当前没有运行任务');
            openMonitor(null,{user:true});
          } else await setView(p.view);
        }
        return {view:currentView(),monitor:state.studio.monitorOpen};
      case 'draft get': return liveDraft();
      case 'draft set':
      case 'draft clear': {
        const assets=p.assets||[];
        const promptTokens=tokensFromJobPrompt({assets,promptOriginal:p.prompt||''});
        if(requestedKind==='image')requireState(allowedImages(assets),imageError);
        const draft={...blankDraft(requestedKind),assets,promptTokens,...(p.params?{params:p.params}:{})};
        const result=await window.museApp.saveDraft({...draft,assetIds:assets.map(a=>a.id)});
        if(result.ok){
          drafts[requestedKind]=draft;
          if(requestedKind===workshop){restoreStudioDraft(draft);renderStudioSummary();}
        }
        requireState(result.ok,'无法保存草稿');
        return liveDraft();
      }
      case 'preview':
      case 'preflight':
      case 'submit': {
        const {assets,params,prompt,count,requestId,requestHash}=p;
        const pool=eligible(params.duration);
        const queue=queueSnapshot(requestedKind), denied=agentLimit(count,queue);
        const idle=pool.filter(a=>!busy(a)).length;
        const reserved=state.accounts.filter(a=>roomFor(a.id)).length;
        const reason=denied?.concurrencyError.reason || (
          state.studio.submitting || state.suppressScheduling ? '工坊正在处理其他操作，未提交，请稍后重试' :
          pool.length<count ? (reserved?'当前有 '+reserved+' 个账号正用于 Agent 对话，可用账号不足':'该任务的可用账号不足，请查看 accounts list') :
          idle<count ? `当前仅 ${idle} 个账号空闲，需要 ${count} 个。其余账号正在运行任务、登录或手动浏览。未提交、未排队。` : '');
        if(command==='preview') return {kind:requestedKind,eligible:pool.length,idle,canQueue:!reason,reason,...queue,
          ...(denied ? {reasonCode:'CONCURRENCY_LIMIT'} : {}),
          ...(requestedKind==='image'?{}:{durationConcurrency:Math.min(queue.concurrency,pool.length)}),
          instruction:buildHighestInstruction(prompt,params,assets,'m-preview')};
        if(denied) return denied;
        requireState(!reason,reason);
        if(command==='preflight') return {canQueue:true};
        const prepared=await prepareSubmission(assets,prompt,params,tokensFromJobPrompt({assets,promptOriginal:prompt}),count);
        const late=agentLimit(count,queueSnapshot(requestedKind));
        if(late)return late;
        requireState(eligible(params.duration).filter(a=>!busy(a)).length>=count,'空闲账号数发生变化，未提交');
        const result=await window.museApp.createJob({...prepared,requestId,requestHash,agent:p.agent});
        requireState(result.ok,result.error||'任务未提交');
        for(const job of result.jobs) updateJobFromServer(job);
        renderJobs();renderStudioSummary();scheduleJobs();
        return {ids:result.jobs.map(j=>j.id)};
      }
    }
    const id=p.id;
    if(command.startsWith('accounts ')) {
      const account=state.accounts.find(a=>a.id===id);
      requireState(account,'账号不存在');
      requireState(!state.loginTasks.has(id),'账号正在登录');
      requireState(!roomFor(id),'该账号正用于 Agent 对话，请先在创作工坊结束对话');
      if(command==='accounts switch' && workerForAccount(id)) {
        openMonitor(id,{user:true});return {id,monitor:true};
      }
      requireState(!workerForAccount(id),'账号正在执行任务');
      if(command==='accounts logout'||command==='accounts delete'){
        if(state.activeId===id && state.webview) await setView('studio');
        const result=command==='accounts delete'?await window.museApp.deleteAccount(id):await window.museApp.logoutAccount(id);
        requireState(result.ok,'账号操作失败');
        await handleAgentCommand('refresh',{});
        return {id,action:command};
      }
      requireState(['accounts switch','accounts login','accounts relogin'].includes(command),'不支持的账号操作');
      closeGuideTour();
      if(state.studio.monitorOpen) closeMonitor(true);
      if(state.view!=='accounts'){
        state.activeId=id;
        await setView('accounts',{force:true});
      } else await switchAccount(id);
      if(command==='accounts relogin') await reloginActive();
      return {id,opened:true,mode:state.mode,hasSession:account.hasSession};
    }
    const job=findJob(id);
    requireState(job,'找不到任务');
    switch(command) {
      case 'jobs cancel':
        requireState(['running','queued'].includes(job.status),'只能取消运行或排队中的任务');
        await cancelJob(id);
        requireState(findJob(id)?.status==='canceled','任务已结束或正在收尾，未取消');
        break;
      case 'jobs retry': {
        requireState(job.stage!=='abandoned','已放弃取回，请使用回填新建任务');
        requireState(['failed','canceled'].includes(job.status)&&jobRequestedCount(job)===1,'只能重试已失败或取消的单项任务');
        const denied=agentLimit(1,queueSnapshot(kindOf(job)));
        if (denied) return denied;
        requireState(pickAccountForJob(job),'当前没有符合重试条件的空闲账号，未重新提交');
        await retryJob(id);
        requireState(['queued','running','succeeded'].includes(findJob(id)?.status),'重试失败');
        break;
      }
      case 'jobs retrieve': {
        requireState(job.status==='pending_download','只有待取回任务可重新取回');
        const denied=agentLimit(1,queueSnapshot(kindOf(job)));
        if (denied) return denied;
        // Acknowledge the durable transition before a CLI waiter reads the job.
        if (p.automatic) requireState(autoModeEnabled(kindOf(job)) && !job.turnIsolated && !job.autoRetrieveUsed,'已停止自动查收，可手动重新取回');
        requireState((await retrieveJob(job, p.automatic===true))?.ok,'原账号不可用或正忙');
        break;
      }
      case 'jobs delete': {
        requireState(selectableJob(job)&&!state.workers.has(id),'不能清理活动任务');
        const result=await window.museApp.deleteJobs([id]);
        requireState(result.ok && result.removed.includes(id),'任务未删除');
        if(state.currentTraceJobId===id) closeTraceModal();
        if(state.currentVideo?.jobId===id) closeVideoModal();
        state.jobs=state.jobs.filter(j=>j.id!==id);
        state.jobsSelected.delete(id);renderAccountList();renderJobs();break;
      }
      case 'jobs recall':
        await recallJob(id);
        requireState((await window.museApp.saveDraft(studioDraftPayload())).ok,'保存草稿失败');
        break;
      case 'jobs monitor':
        requireState(state.workers.has(id),'没有实时画面');
        openMonitorForJob(id);break;
      case 'jobs preview-frame':return previewFrame(job,p.index);
      case 'jobs play':openVideoModal(job,p.index);break;
      case 'jobs locate':
        requireState(job.accountId && state.accounts.some(a=>a.id===job.accountId),'原账号不存在');
        locateJobInAccount(id).catch(()=>toast('无法定位原任务','error'));
        return {id,locating:true};
      default:throw new Error('不支持的操作');
    }
    return {id,action:command};
  }

  async function init() {
    if (!window.museApp) {
      document.body.innerHTML = '<div style="padding:40px;color:#fff;font-family:sans-serif">应用初始化失败：preload 未加载。</div>';
      return;
    }
    window.museApp.onDownloadNotice(({message,type,fallback})=>{
      const notice=toast(message,type,fallback?16000:type==='success'?7500:4400);
      if (fallback) {
        const action=makeEl('button','mini-btn','另存视频');
        action.type='button';
        action.onclick=()=>{notice.remove();window.museApp.savePreview(fallback);};
        notice.append(action);
      }
    });
    state.info = await window.museApp.appInfo();
    $('appVersion').textContent = `v${state.info.version}`;
    document.title = `Muse 切号台 v${state.info.version}`;
    const list = await window.museApp.listAccounts();
    applyList(list);
    try {
      const storedJobs = await window.museApp.listJobs();
      if (storedJobs?.history?.files?.length) histories.video=storedJobs.history;
      if(storedJobs?.imageHistory?.files?.length)histories.image=storedJobs.imageHistory;
      if (storedJobs && storedJobs.ok && Array.isArray(storedJobs.jobs)) state.jobs = storedJobs.jobs;
    } catch {}
    bindEvents();
    initStudioUI();
    rooms=await window.createMuseRooms({
      hasAccount:id=>state.accounts.some(a=>a.id===id),
      info:state.info,toast, native:onAccountClick, nav:renderNavControls, go:()=>setView('agent'), inView:()=>agentMode&&state.view==='studio',
      free:()=>state.accounts.filter(a=>a.hasSession&&!markPaused(a)&&!workerForAccount(a.id)&&
        !state.loginTasks.has(a.id)&&!(state.webview&&state.activeId===a.id)),
      refresh:()=>{
        // An end receipt can arrive while the room guest is on the account tab.
        // Re-mount only that detached guest, never an unrelated account or draft.
        if(state.view==='accounts'&&state.webview?.classList.contains('room-host')&&!state.webview.isConnected){
          switchAccount(state.activeId,{force:true,silent:true});
        }else renderAll();
        scheduleJobs();
      },
      options(items){
        const native=$('roomAccountSelect'),root=native.closest('.ui-select');
        const previous=native.value;
        closeUiSelect(root);
        native.replaceChildren(new Option('自动选择空闲账号',''),...items.map(a=>new Option(a.email,a.id)));
        if(items.some(a=>a.id===previous))native.value=previous;
        root._uiSelect.menu.replaceChildren(...Array.from(native.options,o=>makeUiSelectOption(root,o)));
        syncUiSelect(native);
      }
    });
    try {
      const [v,i]=await Promise.all(['video','image'].map(kind=>window.museApp.loadDraft(kind)));
      drafts.video=v?.draft;drafts.image=i?.draft;
      if(state.settings.view==='images'&&!state.info.agentLaunch)workshop='image';
      if(drafts[workshop] || workshop==='image')restoreStudioDraft(drafts[workshop]||blankDraft(workshop));
    } catch {}
    state.studio.draftLoaded = true;
    if (!state.activeId && state.accounts.length) {
      state.activeId = state.accounts[0].id;
      try { await window.museApp.activateAccount(state.activeId); } catch {}
    }
    // Historical misdownloads get one read-only recovery pass. Do not open
    // the manual account page alongside the recovery worker on startup.
    const savedView = state.info.agentLaunch || state.jobs.some(j => autoModeEnabled(kindOf(j)) && j.autoRetrieve && j.status === 'pending_download')
      ? studioView() : state.settings.view;
    agentMode=savedView==='agent';
    state.view = savedView==='images'||agentMode?'studio':['accounts','studio','library'].includes(savedView)
      ? savedView
      : (state.accounts.length ? 'studio' : 'accounts');
    renderAll();
    state.initialized = true;
    rooms.resume();
    state.jobTicker = setInterval(tickJobElapsed, 1000);
    state.accountRefresher = setInterval(() => {
      refreshAccounts().catch(() => {});
    }, 30000);
    if (state.view === 'accounts') {
      if (state.activeId) {
        await switchAccount(state.activeId, { initial: true, silent: true });
      }
    }
    scheduleJobs();
    if (!state.info.agentLaunch && !guideMutedForToday()) showGuideTour();
    window.museApp.handleAgent(handleAgentCommand);
  }

  init().catch((err) => {
    console.error(err);
    try {
      showFailure('load', `应用初始化失败：${err && err.message ? err.message : err}`);
    } catch {}
  });
})();

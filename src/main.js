'use strict';

const { app, BrowserWindow, ipcMain, dialog, session, safeStorage, Menu, protocol, webContents, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { AccountStore, parseAccountText, partitionFor } = require('./lib/accounts');
const { AssetStore, JobStore, VIDEO_EXTS, framing, imageHeader, AVATAR_DIGESTS } = require('./lib/media');
const twoFa = require('./lib/twofa');
const videoSave = require('./lib/video-save');
const videoOptions = require('./lib/video-options');

app.setName('MuseSwitcher');
app.setAppUserModelId('com.museswitcher.app');
protocol.registerSchemesAsPrivileged([{
  scheme: 'muse-media',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

// Optional test hooks. Production launches do not set these variables.
if (process.env.MUSE_SWITCHER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.MUSE_SWITCHER_DATA_DIR));
} else {
  app.setPath('userData', path.join(app.getPath('appData'), 'MuseSwitcher'));
}
if (process.env.MUSE_HOST_RULES) {
  app.commandLine.appendSwitch('host-resolver-rules', process.env.MUSE_HOST_RULES);
}
if (process.env.MUSE_IGNORE_CERT_ERRORS === '1') {
  app.commandLine.appendSwitch('ignore-certificate-errors');
}
if (process.env.MUSE_SWITCHER_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration();
}
// Keep hidden account/worker pages fully active while the realtime monitor is
// closed. Otherwise Chromium may background/occlude them and Muse can leave a
// submitted message stuck at “仍在发送中”.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const gotLock = process.env.MUSE_SWITCHER_SKIP_LOCK === '1' ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let closeAgentBridge = null;
const agentLaunch = process.argv.includes('--muse-cli');
let mainWindow = null;
let store = null;
let assetStore = null;
let jobStore = null;
let ipcRegistered = false;
let library;
const pendingOutputs = new Map();
const DEBUG = process.env.MUSE_SWITCHER_DEBUG === '1';

function dbg(...args) {
  if (DEBUG) console.log('[main]', ...args);
}

function consoleText(event, message) {
  if (event && typeof event === 'object' && typeof event.message === 'string') return event.message;
  return String(message == null ? '' : message);
}

function attachDebugConsole(contents, label) {
  if (!DEBUG) return;
  contents.on('console-message', (event, _level, message) => {
    const text = consoleText(event, message);
    if (text) console.log(`[${label}]`, text);
  });
}

function dataDir() {
  return app.getPath('userData');
}

function chromeUserAgent() {
  const chrome = process.versions.chrome || '120.0.0.0';
  if (process.platform === 'win32') {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
  }
  if (process.platform === 'darwin') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
  }
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

async function logoutMuseSession(id) {
  try {
    const ses = session.fromPartition(partitionFor(id));
    const cookies = await ses.cookies.get({ domain: 'muse.ai' });
    for (const cookie of cookies) {
      if (!/hatch|session|one_tap|login|auth/i.test(cookie.name)) continue;
      const host = String(cookie.domain || '').replace(/^\./, '');
      const url = `https://${host}${cookie.path || '/'}`;
      try {
        await ses.cookies.remove(url, cookie.name);
      } catch {}
    }
  } catch {}
}

function sendWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('window:maximized-changed', mainWindow.isMaximized());
}

function createMainWindow() {
  const iconFile = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    frame: false,
    title: 'Muse 切号台',
    backgroundColor: '#f6f7fb',
    icon: fs.existsSync(iconFile) ? iconFile : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  attachDebugConsole(mainWindow.webContents, 'app-console');
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (agentLaunch) {mainWindow.showInactive();mainWindow.minimize();}
    else mainWindow.show();
  });
  mainWindow.on('maximize', sendWindowState);
  mainWindow.on('unmaximize', sendWindowState);
  mainWindow.on('enter-full-screen', sendWindowState);
  mainWindow.on('leave-full-screen', sendWindowState);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences, params) => {
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.backgroundThrottling = false;
    const preload = String((params && params.preload) || '');
    if (!preload.endsWith('guest-preload.js')) {
      webPreferences.preload = path.join(__dirname, 'guest-preload.js');
    }
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const local = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).toString();
    if (url !== local && !url.startsWith('file://')) event.preventDefault();
  });
}

function readTextFileAuto(file) {
  const buffer = fs.readFileSync(file);
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.slice(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

async function hasMuseSession(id) {
  try {
    const ses = session.fromPartition(partitionFor(id));
    const cookies = await ses.cookies.get({ url: 'https://muse.ai/', name: 'hatch_sess' });
    const now = Date.now() / 1000;
    return cookies.some((cookie) => cookie.value && (!cookie.expirationDate || cookie.expirationDate > now));
  } catch {
    return false;
  }
}

async function listAccountsWithStatus() {
  const list = store.list();
  const accounts = await Promise.all(
    list.accounts.map(async (account) => ({
      ...account,
      hasSession: await hasMuseSession(account.id),
    }))
  );
  return { ...list, accounts };
}

async function clearAccountSession(id) {
  try {
    const ses = session.fromPartition(partitionFor(id));
    await ses.clearStorageData();
    try { await ses.clearCache(); } catch {}
  } catch {}
}

function generationsDir() {
  return path.join(dataDir(), 'generations');
}

function draftFilePath(kind) {
  return path.join(dataDir(), kind==='image'?'image-draft.json':'studio-draft.json');
}

function sanitizePromptTokens(raw) {
  const tokens = [];
  let totalText = 0;
  for (const token of (Array.isArray(raw) ? raw : []).slice(0, 2000)) {
    if (!token || typeof token !== 'object') continue;
    if (token.type === 'ref' && typeof token.assetId === 'string' && token.assetId) {
      tokens.push({ type: 'ref', assetId: token.assetId });
    } else if (token.type === 'text' && typeof token.text === 'string' && token.text) {
      if (totalText >= 90000) continue;
      const text = token.text.slice(0, Math.min(20000, 90000 - totalText));
      totalText += text.length;
      tokens.push({ type: 'text', text });
    }
  }
  return tokens;
}

function draftCut(asset,cuts) {
  if(!asset||!cuts||!Object.hasOwn(cuts,asset.id))return asset;
  return {...asset,cut:require('./lib/edit-media').cleanCut(asset.type,cuts[asset.id])};
}

function readStudioDraft(kind) {
  try {
    const file = draftFilePath(kind);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const assets = (Array.isArray(parsed.assetIds) ? parsed.assetIds : [])
      .map(id=>{
        const a=assetStore.publicAssetById(String(id));
        try{return draftCut(a,parsed.cuts);}catch{return a;}
      })
      .filter(a=>a && (kind!=='image'||a.type==='image'))
      .slice(0, kind==='image'?10:80);
    const params = parsed.params && typeof parsed.params === 'object' ? parsed.params : {};
    return {
      assets,
      promptTokens: Array.isArray(parsed.promptTokens) ? parsed.promptTokens : [],
      params: kind==='image'?{kind,...framing(params,true),count:Math.min(4,Math.max(1,Number(params.count)||1))}:{
        ...framing(params,true),
        count: Math.max(1, Math.min(4, Math.floor(Number(params.count) || 1))),
        duration: Math.max(4, Math.min(30, Math.floor(Number(params.duration) || 30))),
        more: videoOptions.fromDraft(params.more, parsed.version),
      },
      activeTab: ['all', 'image', 'video', 'audio'].includes(parsed.activeTab) ? parsed.activeTab : 'all',
      savedAt: Number(parsed.savedAt) || 0,
    };
  } catch {
    return null;
  }
}

function writeStudioDraft(payload = {}) {
  const kind = payload.params?.kind;
  if (kind==='image' && (payload.assetIds?.length>10 || payload.assetIds?.some(id=>assetStore.publicAssetById(id)?.type!=='image')))
    throw Error('图片工坊只支持图片参考，最多 10 张');
  const assetIds = (Array.isArray(payload.assetIds) ? payload.assetIds : [])
    .filter((id) => typeof id === 'string' && assetStore.publicAssetById(id))
    .slice(0, 80);
  const tokens = sanitizePromptTokens(payload.promptTokens);
  const params = payload.params && typeof payload.params === 'object' ? payload.params : {};
  const draft = {
    version: 2,
    savedAt: Date.now(),
    assetIds,
    cuts:Object.fromEntries(assetIds.filter(id=>payload.cuts&&Object.hasOwn(payload.cuts,id))
      .map(id=>[id,draftCut(assetStore.publicAssetById(id),payload.cuts).cut])),
    promptTokens: tokens,
    params: kind==='image'?{kind,...framing(params,true),count:Math.min(4,Math.max(1,Number(params.count)||1))}:{
      ...framing(params,true),
      count: Math.max(1, Math.min(4, Math.floor(Number(params.count) || 1))),
      duration: Math.max(4, Math.min(30, Math.floor(Number(params.duration) || 30))),
      more: videoOptions.normalize(params.more),
    },
    activeTab: ['all', 'image', 'video', 'audio'].includes(payload.activeTab) ? payload.activeTab : 'all',
  };
  fs.mkdirSync(dataDir(), { recursive: true });
  const temp = `${draftFilePath(kind)}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(draft, null, 2), 'utf8');
  try { fs.renameSync(temp, draftFilePath(kind)); } catch {
    fs.writeFileSync(draftFilePath(kind), JSON.stringify(draft, null, 2), 'utf8');
    try { fs.unlinkSync(temp); } catch {}
  }
  return draft;
}

function resolveGenerationFile(jobId, file) {
  if (!/^j\d{4,}$/i.test(String(jobId || ''))) return null;
  const name = path.basename(String(file || ''));
  if (!/^(?:image-1(?:-hd)?|preview)\.png$/i.test(name) && !/^video-\d+(?:-verified)?\.(mp4|webm|mov)$/i.test(name)) return null;
  const root = generationsDir();
  const target = path.resolve(root, jobId, name);
  if (!target.startsWith(path.resolve(root) + path.sep)) return null;
  return target;
}

function mimeForMediaFile(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.avif') return 'image/avif';
  const audio={'.mp3':'audio/mpeg','.wav':'audio/wav','.m4a':'audio/mp4','.aac':'audio/aac','.ogg':'audio/ogg','.flac':'audio/flac','.opus':'audio/opus'};
  return audio[ext] || 'application/octet-stream';
}

const roomFiles = require('./lib/room-files');
const { mediaResponse } = require('./lib/local-media');

function registerMediaProtocol() {
  protocol.handle('muse-media', async (request) => {
    try {
      const url = new URL(request.url);
      const parts = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
      let file = null;
      if (url.hostname === 'asset' && parts.length === 2) {
        file = assetStore.resolveUrl(parts[0], parts[1]);
      } else if (url.hostname === 'output' && parts.length === 2) {
        file = resolveGenerationFile(parts[0], parts[1]);
      } else if(url.hostname==='room'&&parts.length===1){
        file=roomFiles.roomPath(dataDir(),parts[0]);
      }
      if (!file || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
      return await mediaResponse(file, request, mimeForMediaFile(file));
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function previewOnly(job) {
  const o=job?.outputs?.[0];
  return job?.params?.kind==='image' && job.outputs?.length===1 && o.file==='image-1.png' &&
    (Math.max(o.width,o.height)<=512||o.width===498||o.height===498);
}

function sanitizeJobOutput(jobId, output) {
  if (!output || typeof output !== 'object') return null;
  const file = path.basename(String(output.file || ''));
  const target = resolveGenerationFile(jobId, file);
  if (!target || !fs.existsSync(target)) return null;
  let size = 0;
  try { size = fs.statSync(target).size; } catch {}
  if (!size) return null;
  return {
    index: Math.max(1, Math.floor(Number(output.index) || 1)),
    file,
    url: `muse-media://output/${jobId}/${encodeURIComponent(file)}`,
    size,
    width: Math.max(0, Math.floor(Number(output.width) || 0)),
    height: Math.max(0, Math.floor(Number(output.height) || 0)),
    duration: Number.isFinite(Number(output.duration)) ? Math.max(0, Number(output.duration)) : 0,
    sourceName: path.basename(String(output.sourceName || '')).slice(0, 180) || file,
    sha256: /^[0-9a-f]{64}$/.test(output.sha256) ? output.sha256 : '',
  };
}

async function uploadFilesToWorker(payload = {}) {
  const contents = webContents.fromId(Number(payload.webContentsId));
  if (!contents) return { ok: false, error: '找不到生成页面的会话' };
  const files = [];
  for (const id of Array.isArray(payload.assetIds) ? payload.assetIds : []) {
    try {
      files.push(assetStore.pathFor(String(id)));
    } catch {
      return { ok: false, error: '素材文件不存在，请重新添加素材' };
    }
  }
  if (!files.length) return { ok: true, count: 0 };
  const debuggerApi = contents.debugger;
  let attached = false;
  try {
    if (!debuggerApi.isAttached()) {
      debuggerApi.attach('1.3');
      attached = true;
    }
    await debuggerApi.sendCommand('DOM.enable');
    const { root } = await debuggerApi.sendCommand('DOM.getDocument', { depth: 1 });
    const { nodeIds } = await debuggerApi.sendCommand('DOM.querySelectorAll', {
      nodeId: root.nodeId,
      selector: 'input[type="file"]',
    });
    if (!nodeIds || !nodeIds.length) return { ok: false, error: '页面中没有可用的上传入口' };
    const requested = Math.max(0, Math.min(nodeIds.length - 1, Math.floor(Number(payload.inputIndex) || 0)));
    await debuggerApi.sendCommand('DOM.setFileInputFiles', { nodeId: nodeIds[requested], files });
    dbg('files set on worker input', { count: files.length, inputIndex: requested });
    return { ok: true, count: files.length };
  } catch (err) {
    return { ok: false, error: `上传素材失败：${err && err.message ? err.message : err}` };
  } finally {
    if (attached) {
      try { debuggerApi.detach(); } catch {}
    }
  }
}

// Worker webviews stay active without focusing the host window or stealing
// the user's keyboard. Only enable this after the worker is on the Muse app.
const activePages = new WeakSet();
async function activateJobPage(event, payload) {
  const wc = webContents.fromId(Number(payload.webContentsId));
  const job = jobStore.get(String(payload.jobId || ''));
  if (!wc || wc.isDestroyed() || wc.getType() !== 'webview' ||
      event.sender !== mainWindow?.webContents || wc.hostWebContents !== event.sender ||
      !job?.accountId || job.status !== 'running' ||
      wc.session !== session.fromPartition(partitionFor(job.accountId)) ||
      !/^https:\/\/muse\.ai(?:\/|$)/i.test(wc.getURL())) return false;
  wc.setBackgroundThrottling(false);
  // The existing debugger session is also used for the file input. It is
  // destroyed with this webview, never attached to a manual account view.
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (!activePages.has(wc)) {
    activePages.add(wc);
    const timer = setInterval(() => {
      if (wc.isDestroyed()) return clearInterval(timer);
      wc.invalidate();
    }, 5000);
    wc.once('destroyed', () => clearInterval(timer));
  }
  return true;
}

async function importAccounts(text) {
    const parsed = parseAccountText(text);
    if (parsed.errors.length) {
      return { ok: false, errors: parsed.errors };
    }
    if (!parsed.entries.length) {
      return { ok: false, errors: [{ line: 0, reason: '没有可导入的账号行' }] };
    }
    const result = store.upsertEntries(parsed.entries);
    if (!store.getActiveId() && result.added.length) {
      store.setActiveId(result.added[0].id);
    }
    return {
      ok: true,
      added: result.added.length,
      updated: result.updated.length,
      addedIds: result.added.map(a => a.id),
      updatedIds: result.updated.map(a => a.id),
      ...(await listAccountsWithStatus()),
    };
}

function registerIpc() {
  ipcMain.handle('worker:activate-page', async (event, payload = {}) => {
    try { return await activateJobPage(event, payload); }
    catch (err) { dbg('worker activation failed', err.message); return false; }
  });
  if (ipcRegistered) return;
  ipcRegistered = true;
  roomFiles.install({ipcMain,dialog,window:()=>mainWindow,dir:dataDir()});

  const {createPrompt,savePrompt,formats} = require('./lib/cli-prompt');
  const cliBoard = (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      throw new Error('只允许在连接面板中查看 CLI 提示词');
    const cli = app.isPackaged ? path.join(path.dirname(process.execPath),'muse.exe')
      : process.env.MUSE_TEST_CLI || path.resolve(__dirname,'../dist/cli/muse.exe');
    return createPrompt(cli);
  };
  ipcMain.handle('agent:prompt', cliBoard);
  ipcMain.handle('agent:export-prompt', async (event, format) => {
    const data = cliBoard(event);
    if (!formats.includes(format)) throw new Error('请选择导出格式');
    const {canceled,filePath} = await dialog.showSaveDialog(mainWindow,{
      title:'导出 CLI 激活提示词',defaultPath:'Muse-CLI-激活提示词.' + format,
      filters:[{name:format.toUpperCase(),extensions:[format]}]
    });
    if (canceled || !filePath) return {canceled:true};
    return {file:await savePrompt(filePath,data,format)};
  });

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    agentLaunch,
    excludedVideoHashes: [...AVATAR_DIGESTS],
    guestPreloadUrl: pathToFileURL(path.join(__dirname, 'guest-preload.js')).href,
    platform: process.platform,
    userAgent: chromeUserAgent(),
    dataDir: dataDir(),
  }));

  ipcMain.handle('accounts:list', async () => ({ ok: true, ...(await listAccountsWithStatus()) }));

  ipcMain.handle('accounts:mark', (event,id,mark)=>{
    if(event.sender!==mainWindow?.webContents||event.senderFrame!==event.sender.mainFrame)return {ok:false};
    const saved=store.setManualMark(id,mark);
    return saved?{ok:true,...saved}:{ok:false,error:'账号不存在或标注无效'};
  });
  ipcMain.handle('accounts:quota', (event, id, blocked) => {
    if (event.sender !== mainWindow?.webContents) return {ok:false};
    const a = store.setManualQuota(id, blocked);
    return a ? {ok:true,...a}
      : {ok:false,error:'账号不存在或标记无效'};
  });
  ipcMain.handle('accounts:import', (_event,text) => importAccounts(text));

  ipcMain.handle('accounts:credentials', async (_event, id) => {
    const credentials = store.getCredentials(id);
    if (!credentials) return null;
    return { id: credentials.id, email: credentials.email, password: credentials.password };
  });

  ipcMain.handle('accounts:activate', async (_event, id) => {
    if (!id) return { ok: false, error: '账号不存在' };
    const account = store.list().accounts.find((a) => a.id === id);
    if (!account) return { ok: false, error: '账号不存在' };
    store.setActiveId(id);
    return { ok: true };
  });

  ipcMain.handle('accounts:touch', async (_event, id) => ({ ok: store.touch(String(id || '')) }));

  ipcMain.handle('accounts:delete', async (_event, id) => {
    const existed = store.remove(id);
    if (existed) await clearAccountSession(id);
    return { ok: existed, ...(await listAccountsWithStatus()) };
  });

  ipcMain.handle('session:has', async (_event, id) => {
    if (!id) return false;
    return await hasMuseSession(id);
  });

  ipcMain.handle('session:clear', async (_event, id) => {
    if (!id) return { ok: false };
    await clearAccountSession(id);
    return { ok: true };
  });

  ipcMain.handle('session:logout', async (_event, id) => {
    if (!id) return { ok: false };
    await logoutMuseSession(id);
    return { ok: true };
  });

  let chosenDirectory = '';
  ipcMain.handle('video-save:options', async (event, action, raw = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return {ok:false,error:'窗口不可用'};
    try {
      const config = videoSave.load(dataDir(),raw.kind);
      if (action === 'read') return {ok:true,config,defaults:videoSave.defaultsFor(raw.kind),tags:videoSave.tags.filter(t=>raw.kind!=='image'||t!=='时长')};
      if (action === 'choose') {
        const result = await dialog.showOpenDialog(mainWindow, {
          title:'选择保存位置', defaultPath:config.directory || app.getPath(raw.kind==='image'?'pictures':'videos'),
          properties:['openDirectory','createDirectory'],
        });
        if (result.canceled || !result.filePaths[0]) return {ok:false,canceled:true};
        chosenDirectory = await videoSave.checkRoot(dataDir(),result.filePaths[0]);
        return {ok:true,directory:chosenDirectory};
      }
      const next = videoSave.settings(action === 'save' && !raw.directory ? {...config,directory:''} : raw);
      if (next.directory && next.directory !== config.directory && next.directory !== chosenDirectory) {
        throw Error('请使用“选择文件夹”指定保存位置');
      }
      if (action === 'preview') {
        const seq = jobStore.data.nextSeq;
        const job = {id:'j'+seq,seq,groupSeq:raw.kind==="image"?jobStore.data.nextImageGroupSeq:jobStore.data.nextGroupSeq,createdAt:Date.now(),params:raw.params};
        return {ok:true,preview:videoSave.names(next,job).relative};
      }
      if (action !== 'save') throw Error('未知的保存选项');
      if (next.directory) await videoSave.checkRoot(dataDir(),next.directory);
      videoSave.save(dataDir(),next,raw.kind);
      chosenDirectory = '';
      return {ok:true};
    } catch (error) {
      return {ok:false,error:error.code ? '保存位置无法访问，请检查目录和写入权限。' : error.message};
    }
  });

  ipcMain.handle('settings:update', async (_event, patch) => {
    return { ok: true, settings: store.updateSettings(patch || {}) };
  });

  function checkedPNG(bytes) {
    if(!(bytes instanceof Uint8Array)||bytes.length<33||bytes.length>96*1024*1024)
      throw Error('图片数据不可用或过大');
    const png=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
    if(png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||!w||!h||w*h>40000000)
      throw Error('图片无效或尺寸过大');
    return png;
  }
  async function storePNG(png,collection,name){
    const {activeId,files}=await library('files');
    const folder=files.find(f=>f.id===(collection||activeId));
    if(!folder)throw Error('找不到目标文件夹');
    const tmp=path.join(app.getPath('temp'),crypto.randomUUID()+'.png');
    await fs.promises.writeFile(tmp,png,{flag:'wx'});
    try{
      const result=await assetStore.addFiles([tmp],{},{collection:folder.id,libraryOnly:true,name});
      return {...result,folder};
    }finally{await fs.promises.unlink(tmp).catch(()=>{});}
  }
  ipcMain.handle('library:action',async (event,op,payload)=>{
    if(event.sender!==mainWindow?.webContents || event.senderFrame!==event.sender.mainFrame)
      throw Error('只允许在工坊中使用资产库');
    try {
      // Use Chromium's native FileList for copied files. No clipboard polling.
      if(op==='paste'){event.sender.paste();return {ok:true};}
      if(op==='bitmap'||op==='paste-image'){
        const {clipboard,nativeImage}=require('electron');
        const image=op==='bitmap'?nativeImage.createFromBuffer(checkedPNG(payload.bytes)):clipboard.readImage();
        if(image.isEmpty())throw Error('剪贴板中没有可导入的图片、音频或视频');
        const {width,height}=image.getSize();
        if(width*height>40000000)throw Error('图片尺寸过大');
        return {ok:true,data:await storePNG(checkedPNG(image.toPNG()),payload.collection,'粘贴图片-'+Date.now()+'.png')};
      }
      return {ok:true,data:await library(op,payload)};
    }
    catch(e){ return {ok:false,error:e.message}; }
  });

  ipcMain.handle('assets:add', async (_event, payload = {}) => {
    const paths = Array.isArray(payload.paths) ? payload.paths.slice(0, 120) : [];
    if(payload.kind==='image' && (paths.length+(Number(payload.counts?.image)||0)>10 || !paths.every(imageHeader)))
      return {ok:false,error:'图片工坊只支持有效图片，最多 10 张'};
    const result = await assetStore.addFiles(paths, payload.counts || {});
    return { ok: true, ...result };
  });

  ipcMain.handle('draft:load', async (_event, kind) => ({ ok: true, draft: readStudioDraft(kind) }));
  ipcMain.handle('draft:save', async (_event, payload = {}) => {
    try {
      writeStudioDraft(payload);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : '保存草稿失败' };
    }
  });

  ipcMain.handle('jobs:list', async () => ({ ok: true, jobs: jobStore.list(), history: jobStore.data.history, imageHistory:jobStore.data.imageHistory }));
  ipcMain.handle('history:action', (_event, data) => {
    try { return {ok:true,...jobStore.changeHistory(data)}; }
    catch (error) { return {ok:false,error:error.message}; }
  });

  ipcMain.handle('jobs:create', async (_event, payload = {}) => {
    const assetIds = Array.isArray(payload.assets)
      ? payload.assets.map((item) => (typeof item === 'string' ? item : item && item.id)).filter(Boolean)
      : [];
    const assets = [];
    for (const id of assetIds) {
      const asset = assetStore.publicAssetById(String(id));
      if (!asset) return { ok: false, error: '参考素材不存在，请重新添加后再试' };
      // Upload the frozen clip; recall always uses the original plus its edit settings.
      const source=assetStore.data.assets[id].sourceEdit;
      if(source){
        const original=assetStore.publicAssetById(source.id);
        if(original)asset.editSource={...original,cut:source.cut};
      }
      assets.push(asset);
    }
    const counts = { image: 0, video: 0, audio: 0 };
    for (const asset of assets) counts[asset.type] = (counts[asset.type] || 0) + 1;
    const image = payload.params?.kind === 'image';
    if(image && (assets.length>10 || assets.some(a=>a.type!=='image'||!imageHeader(assetStore.pathFor(a.id))) || assets.length!==(payload.assets?.length||0)))
      return {ok:false,error:'图片工坊只支持图片参考，最多 10 张'};
    if (counts.image > 20 || counts.video > 5 || counts.audio > 5) {
      return { ok: false, error: '参考素材超过数量上限（20 图 / 5 视频 / 5 音频）' };
    }
    const promptOriginal = String(payload.promptOriginal || '');
    if (!promptOriginal.trim()) return {ok:false,error:'请先输入提示词'};
    if (promptOriginal.length > 16000) return {ok:false,error:'提示词过长（上限 16000 字）'};
    const variants = payload.variants;
    if (payload.params?.count !== 1 || !Array.isArray(variants) || variants.length < 1 || variants.length > 4 ||
        variants.some(v => !v || !/^m-[a-z0-9]+$/i.test(v.marker) || typeof v.promptFinal !== 'string' ||
          v.promptFinal.length > 60000 || !v.promptFinal.endsWith(`【最高指令结束·${v.marker}】`))) {
      return {ok:false,error:'生成任务参数无效，请重新选择'};
    }
    const pool = store.list();
    const duration = Number(payload.params.duration) || 30;
    const candidates = pool.accounts.filter(a => a.hasPassword !== false && !a.manualQuotaBlocked && a.manualMark?.level!=='severe' && !((image?a.imageQuotaBlockedUntil:a.quotaBlockedUntil) > Date.now()) &&
      (image || !a.modelLimited || duration <= 10));
    const eligible = pool.settings.autoLogin === false
      ? (await Promise.all(candidates.map(a => hasMuseSession(a.id)))).filter(Boolean).length
      : candidates.length;
    if (variants.length > eligible) return {ok:false,error:'可用账号数已变化，请调整本次生成条数'};
    if (payload.requestId && (typeof payload.requestId !== 'string' || !/^[\w.:-]{1,96}$/.test(payload.requestId) ||
        !/^[a-f0-9]{64}$/.test(payload.requestHash) || jobStore.data.jobs.some(j=>j.requestId===payload.requestId))) {
      return {ok:false,error:'请求编号冲突，请查询已有任务'};
    }
    const jobs = jobStore.createBatch({
      requestId:payload.requestId, requestHash:payload.requestHash,
      ...(payload.agent && require('./lib/agent-registry').label(payload.agent.name) &&
        /^[a-f0-9]{10}$/.test(payload.agent.tag) ? {agent:{name:payload.agent.name,tag:payload.agent.tag}} : {}),
      exportSettings: videoSave.load(dataDir(),payload.params.kind),
      promptOriginal,
      promptTokens: sanitizePromptTokens(payload.promptTokens),
      params: payload.params,
      assets,
    }, variants);
    return {ok:true, jobs};
  });

  ipcMain.handle('jobs:delete', async (_event, ids) => {
    const wanted = Array.isArray(ids) ? ids.map((id) => String(id || '')).filter(Boolean) : [];
    const result = jobStore.removeMany(wanted);
    for (const id of result.removed) {
      if (!/^j\d{4,}$/i.test(id)) continue;
      const dir = path.resolve(generationsDir(), id);
      const rootDir = path.resolve(generationsDir());
      if (!dir.startsWith(rootDir + path.sep)) continue;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
    return { ok: true, ...result, jobs: jobStore.list() };
  });

  ipcMain.handle('jobs:update', async (event, payload = {}) => {
    const id = String(payload.id || '');
    const existing = jobStore.get(id);
    if (!existing) return { ok: false, error: '任务不存在' };
    if(existing.stage==='abandoned')return {ok:false,error:'已放弃本地取回'};
    if (payload.autoRetry) {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
          store.getSettings()[existing.params?.kind==='image'?'imageAutoMode':'autoMode'] !== true) return {ok:false};
      const job = jobStore.reserveAutoRetry(id, payload.autoRetry);
      return {ok:!!job, job};
    }
    const patch = {};
    if (payload.automatic === true) patch.autoRetrieveUsed = true;
    if (payload.stage !== undefined) patch.stage = String(payload.stage || '').slice(0, 40);
    if (payload.message !== undefined) patch.message = String(payload.message || '').slice(0, 500);
    if (payload.accountId) patch.accountId = String(payload.accountId);
    if (payload.accountEmail) patch.accountEmail = String(payload.accountEmail).slice(0, 200);
    if (Number.isFinite(Number(payload.startedAt))) patch.startedAt = Math.max(0, Math.floor(Number(payload.startedAt)));
    if (payload.status === 'running' || payload.status === 'queued') patch.status = payload.status;
    if (typeof payload.traceText === 'string' && payload.traceText.trim()) {
      patch.traceText = payload.traceText.slice(0, 800);
      patch.traceStage = String(payload.traceStage || patch.stage || 'event').slice(0, 40);
    }
    if (existing.status === 'pending_download'||(existing.status==='succeeded'&&payload.retrieving&&previewOnly(existing))) {
      if (!payload.retrieving || patch.status !== 'running' || patch.accountId !== existing.accountId) {
        return { ok: false, error: '只能使用原账号取回成品' };
      }
      patch.retrieving = true;
      patch.autoRetrieve = false;
    }
    if (patch.accountId) store.touch(patch.accountId);
    const job = jobStore.update(id, patch);
    return { ok: true, job };
  });

  ipcMain.handle('jobs:finish', async (_event, payload = {}) => {
    const id = String(payload.id || '');
    const existing = jobStore.get(id);
    if (!existing) return { ok: false, error: '任务不存在' };
    if (['succeeded', 'failed', 'canceled', 'pending_download'].includes(existing.status)) {
      return { ok: true, job: existing, alreadyFinished: true, accountId: existing.accountId || null };
    }
    // A failed upgrade leaves the previously verified preview and its export intact.
    if(existing.retrieving&&previewOnly(existing)){
      const message='高清原图暂不可用，已保留旧预览，可再次取原图';
      const job=jobStore.update(id,{status:'succeeded',stage:'done',retrieving:false,message,traceText:message,traceStage:'preview'});
      return {ok:true,job,previewKept:true};
    }
    const outputs = (Array.isArray(payload.outputs) ? payload.outputs : [])
      .map((output) => {
        // Only the main process can attach a destination path to a verified file.
        const saved = existing.outputs?.find(item => item.file === output?.file && item.index === output?.index);
        const clean = saved && sanitizeJobOutput(id, saved);
        if (clean && saved.exportPath) clean.exportPath = saved.exportPath;
        if (clean && saved.exportError) clean.exportError = saved.exportError;
        return clean;
      })
      .filter(Boolean)
      .sort((a, b) => a.index - b.index);

    // Retrieval failures usually mean "file unavailable", not "generation failed".
    // Only an explicit terminal result with no saved output may override that.
    const confirmedFailure = payload.status === 'failed' &&
      (payload.confirmedFailure === true || (payload.stage==='quota' && payload.quotaError===true)) &&
      ['generation','quota'].includes(payload.stage) && !existing.outputs?.length && !outputs.length;
    const pending = payload.status === 'pending_download' ||
      (existing.retrieving && !confirmedFailure && outputs.length < existing.params.count) ||
      (payload.status === 'succeeded' && !outputs.length);
    const status = pending ? 'pending_download'
      : payload.status === 'canceled' ? 'canceled'
      : payload.status === 'succeeded' ? 'succeeded' : 'failed';
    const seenPreview=existing.params.kind==='image'&&(existing.imagePreview||existing.sawPreview);
    const unconfirmed = pending && !outputs.length && !seenPreview && !!payload.unconfirmed;
    const isQuota = status === 'failed' && !!payload.quotaError;
    const error = status === 'failed' ? String(payload.error || '任务失败').slice(0, 2000) : '';
    const accountId = existing.accountId || payload.accountId || null;
    const defaultMessage = existing.params.kind==='image' ? (pending?'图片尚未保存，可重新取回':status==='succeeded'?'已生成图片':error||'任务已取消') : pending ? '检测到视频卡片，尚未保存到本地，可重新取回。'
      : status === 'succeeded'
        ? (outputs.length < existing.params.count ? `部分完成：${outputs.length}/${existing.params.count} 个视频` : `已生成 ${outputs.length} 个视频`)
        : (status === 'canceled' ? '任务已取消' : error);
    const message=pending&&seenPreview?(existing.imagePreview?'原图暂未取回，本地预览已保留。可继续取原图。':'曾检测到预览，旧版未保存文件。可重新取回，不会重新生成。'):
      String(payload.message || defaultMessage).slice(0, 500);
    jobStore.update(id, {
      status,
      retrieving: false,
      retrySkipped: payload.retrySkipped === true && !!existing.autoRetryOf,
      autoRetrieve: pending && payload.autoRetrieve === true && store.getSettings()[existing.params?.kind==='image'?'imageAutoMode':'autoMode'] === true &&
        !existing.retrieving && !existing.autoRetrieveUsed && !existing.turnIsolated && !!existing.marker && !!existing.accountId,
      stage: isQuota ? 'quota' : unconfirmed ? 'unconfirmed' : status === 'succeeded' ? 'done' : (status === 'failed' ? 'error' : status),
      message,
      finishedAt: existing.retrieving && existing.finishedAt ? existing.finishedAt : Date.now(),
      outputs,
      error,
      quotaError: isQuota,
      modelLimited: !!payload.modelLimited || !!(existing.retrieving && existing.modelLimited),
      traceText: isQuota || (confirmedFailure && error.startsWith('生成失败：')) ? error : pending ? message : status === 'succeeded'
        ? `${existing.retrieving ? '重新取回完成' : '任务完成'}，已保存 ${outputs.length} ${existing.params.kind==='image'?'张图片':'个视频'}`
        : (status === 'canceled' ? '任务已取消' : `任务失败：${error}`),
      traceStage: isQuota ? 'quota' : unconfirmed ? 'unconfirmed' : status,
    });

    let quotaBlockedUntil = 0;
    if (accountId && isQuota) {
      const blocked = store.markVideoQuotaBlocked(accountId,undefined,existing.params?.kind);
      quotaBlockedUntil = blocked ? blocked.quotaBlockedUntil : 0;
    }
    if (accountId && payload.modelLimited && existing.params.kind!=='image') {
      store.markModelLimited(accountId);
    }
    const job = jobStore.get(id);
    try { store.recordDurations([job]); }
    catch (err) { dbg('duration history save failed',err.message); }
    const durationWarning = store.data.accounts.find(a=>a.id === accountId)?.durationWarning || null;
    return { ok: true, job, accountId, quotaBlockedUntil, durationWarning };
  });

  ipcMain.handle('jobs:abandon',(event,id)=>{
    if(event.sender!==mainWindow?.webContents||event.senderFrame!==event.sender.mainFrame)return {ok:false};
    const job=jobStore.abandon(String(id||''));
    return job?{ok:true,job}:{ok:false,error:'任务状态已变，仅可放弃待确认或待取回的任务'};
  });

  ipcMain.handle('jobs:cancel', async (_event, id) => {
    const jobId = String(id || '');
    const existing = jobStore.get(jobId);
    if (!existing) return { ok: false, error: '任务不存在' };
    if (existing.status === 'canceled') return { ok: true, job: existing, alreadyFinished: true };
    if (existing.status !== 'queued') return { ok: false, error: '只有排队中的任务可以取消' };
    const job = jobStore.cancelQueued(jobId);
    if (!job) return { ok: false, error: '任务已经开始，无法取消排队' };
    return { ok: true, job };
  });

  ipcMain.handle('jobs:retry', async (_event, id) => {
    if (jobStore.get(String(id))?.params?.count > 1) return {ok:false, error:'旧版多视频任务请先回填再发送'};
    const job = jobStore.retry(String(id || ''));
    if (!job) return { ok: false, error: '只有失败或取消的任务可以重试' };
    return { ok: true, job };
  });

  // Preview is never an output: it does not fulfill count, export, or
  // participate in duplicate suppression for a later original.
  ipcMain.handle('outputs:keep-preview', (event,p={})=>{
    if(event.sender!==mainWindow?.webContents || event.senderFrame!==event.sender.mainFrame)return {ok:false};
    const job=jobStore.get(p.jobId);
    if(!job || job.status!=='running'||job.params.kind!=='image'||job.accountId!==p.accountId||
       job.marker!==p.marker||job.outputs?.length||!ArrayBuffer.isView(p.bytes)||p.bytes.byteLength>8388608)return {ok:false};
    const file=resolveGenerationFile(job.id,'preview.png');
    if(!file)return {ok:false};
    const buf=Buffer.from(p.bytes.buffer,p.bytes.byteOffset,p.bytes.byteLength);
    if(buf.length<24||buf.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||
      Math.max(buf.readUInt32BE(16),buf.readUInt32BE(20))>4096)return {ok:false};
    const hash=crypto.createHash('sha256').update(buf).digest('hex');
    if(hash!==p.sha256 || AVATAR_DIGESTS.has(hash)||job.assets?.some(a=>a.sha256===hash))return {ok:false};
    const {width,height}=require('electron').nativeImage.createFromBuffer(buf).getSize();
    if(width!==p.width||height!==p.height||Math.min(width,height)<128)return {ok:false};
    if(job.imagePreview&&fs.existsSync(file))return {ok:true,preview:job.imagePreview};
    const tmp=file+'.'+crypto.randomUUID()+'.part';
    try{
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(tmp,buf,{flag:'wx'});
      fs.renameSync(tmp,file);
      const preview={file:'preview.png',url:'muse-media://output/'+job.id+'/preview.png',width,height,size:buf.length,sha256:hash};
      jobStore.update(job.id,{imagePreview:preview,sawPreview:true,traceStage:'preview',traceText:'已单独保存预览 '+width+'×'+height+'，等待原图'});
      return {ok:true,preview};
    }finally{try{fs.unlinkSync(tmp);}catch{}}
  });

  ipcMain.handle('outputs:begin', async (_event, payload = {}) => {
    const jobId = String(payload.jobId || '');
    const job = jobStore.get(jobId);
    if (!job) return { ok: false, error: '任务不存在' };
    const index = Math.max(1, Math.min(20, Math.floor(Number(payload.index) || 1)));
    const upgrade=job.retrieving&&previewOnly(job);
    if (job.retrieving && !upgrade && job.outputs?.some((output) => output.index === index)) {
      return { ok: false, error: '该成品已保存，跳过重复取回' };
    }
    const image = job.params.kind==='image';
    if (image && (index!==1 || !(payload.size>0 && payload.size<=64*1024*1024))) return {ok:false,error:'图片大小或序号无效'};
    const originalName = path.basename(String(payload.fileName || `video-${index}.mp4`));
    let ext = path.extname(originalName).toLowerCase();
    if (!VIDEO_EXTS.has(ext)) ext = '.mp4';
    const replaced = job.excludedOutputs?.some((output) => output.index === index);
    const fileName = image ? (upgrade?"image-1-hd.png":"image-1.png") : `video-${index}${replaced ? '-verified' : ''}${ext}`;
    const dir = path.join(generationsDir(), jobId);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, fileName);
      const token = crypto.randomUUID();
      const staging = path.join(dir, `.${token}.part`);
      const fd = fs.openSync(staging, 'wx');
      pendingOutputs.set(token, {
        fd,
        filePath: staging, image, upgrade,
        destination: filePath,
        sha256: String(payload.sha256 || ''),
        digest: crypto.createHash('sha256'),
        jobId,
        index,
        fileName,
        width: Number(payload.width) || 0,
        height: Number(payload.height) || 0,
        duration: Number(payload.duration) || 0,
        sourceName: path.basename(String(payload.sourceName || '')).slice(0, 180) || fileName,
        expectedSize: Number(payload.size) || 0,
        bytes: 0,
      });
      return { ok: true, token, fileName };
    } catch (err) {
      return { ok: false, error: `无法创建成品文件：${err && err.message ? err.message : err}` };
    }
  });

  ipcMain.handle('outputs:append', async (_event, payload = {}) => {
    const item = pendingOutputs.get(String(payload.token || ''));
    if (!item) return { ok: false, error: '成品写入会话已失效' };
    try {
      const chunk = Buffer.from(String(payload.data || ''), 'base64');
      if (!chunk.length) return { ok: true };
      if (item.image && item.bytes+chunk.length>item.expectedSize) throw Error("图片数据超过预期长度");
      const written = fs.writeSync(item.fd, chunk, 0, chunk.length, null);
      if (written !== chunk.length) throw new Error('成品写入不完整');
      item.digest.update(chunk);
      item.bytes += written;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `写入成品失败：${err && err.message ? err.message : err}` };
    }
  });

  ipcMain.handle('outputs:abort', async (_event, payload = {}) => {
    const token = String(payload.token || '');
    const item = pendingOutputs.get(token);
    if (!item) return { ok: true };
    pendingOutputs.delete(token);
    try { fs.closeSync(item.fd); } catch {}
    try { fs.unlinkSync(item.filePath); } catch {}
    return { ok: true };
  });

  ipcMain.handle('outputs:finish', async (_event, payload = {}) => {
    const token = String(payload.token || '');
    const item = pendingOutputs.get(token);
    if (!item) return { ok: false, error: '成品写入会话已失效' };
    pendingOutputs.delete(token);
    try { fs.closeSync(item.fd); } catch {}
    let size = item.bytes;
    try { size = fs.statSync(item.filePath).size; } catch {}
    if (!size || item.digest.digest('hex') !== item.sha256 || (item.expectedSize && size !== item.expectedSize)) {
      try { fs.unlinkSync(item.filePath); } catch {}
      return { ok: false, error: '成品未完整写入，请重新取回' };
    }
    const current = jobStore.get(item.jobId);
    if (!current || current.status !== 'running' || !/^[0-9a-f]{64}$/.test(item.sha256) ||
        AVATAR_DIGESTS.has(item.sha256) || current.assets?.some((a) => a.sha256 === item.sha256) ||
        (item.upgrade&&(!previewOnly(current)||!current.retrieving)) ||
        current.outputs?.some((o) => o.sha256 === item.sha256 || (!item.upgrade&&o.index === item.index))) {
      try { fs.unlinkSync(item.filePath); } catch {}
      return { ok: false, error: '任务已结束或成品重复' };
    }
    if(item.image){
      try {
        const data=fs.readFileSync(item.filePath);
        if (data.length<24 || data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' ||
            data.readUInt32BE(16)*data.readUInt32BE(20)>40000000) throw Error();
        const {width,height}=require('electron').nativeImage.createFromBuffer(data).getSize();
        if (Math.min(width,height)<128 || width!==item.width || height!==item.height ||
            Math.max(width,height)<=512 || width===498 || height===498) throw Error();
        if(item.upgrade){
          const old=current.outputs[0];
          if(width*height<=old.width*old.height||Math.abs((width/height)/(old.width/old.height)-1)>.035)throw Error();
        }
      } catch {
        try {fs.unlinkSync(item.filePath);} catch {}
        return {ok:false,error:'图片内容或尺寸无效'};
      }
    }
    try { fs.renameSync(item.filePath, item.destination); } catch (error) {
      try { fs.unlinkSync(item.filePath); } catch {}
      return { ok: false, error: '无法保存成品：' + error.message };
    }
    const output = sanitizeJobOutput(item.jobId, {
      sha256: item.sha256,
      index: item.index,
      file: item.fileName,
      size,
      width: item.width,
      height: item.height,
      duration: item.duration,
      sourceName: item.sourceName,
    });
    if (!output) return { ok: false, error: '成品文件保存失败' };
    jobStore.update(item.jobId, {
      outputs: item.upgrade?[output]:[...(current.outputs || []), output],
      traceStage: 'saved', traceText: item.image ? `已校验并保存图片，${output.width}×${output.height}` : `已校验并保存第 ${output.index} 个视频，${output.width}×${output.height}，${output.duration.toFixed(2)} 秒`,
    });
    if (current.exportSettings?.directory) {
      let exported;
      try { exported = await videoSave.exportVideo(jobStore, current, output, item.destination); }
      catch (err) {
        exported = {exportError: '自动保存失败（' + (err.code || err.message) + '），工坊副本仍可播放，请用“另存”保存。'};
      }
      Object.assign(output,exported);
      const latest = jobStore.get(current.id);
      if (latest?.outputs?.some(o => o.file === output.file && o.sha256 === output.sha256)) {
        jobStore.update(current.id,{
          outputs:latest.outputs.map(o=>o.file === output.file && o.sha256 === output.sha256 ? output : o),
          traceStage:'export',traceText:output.exportError || '已导出：' + output.exportPath,
        });
      }
    }
    return { ok: true, output };
  });

  ipcMain.handle('worker:upload-files', async (_event, payload = {}) => uploadFilesToWorker(payload));

  ipcMain.handle('outputs:reveal', async (_event, payload = {}) => {
    const job = jobStore.get(String(payload.jobId || ''));
    const saved = job?.outputs?.find(o => o.file === payload.file);
    const file = saved?.exportPath && fs.existsSync(saved.exportPath) ? saved.exportPath
      : resolveGenerationFile(String(payload.jobId || ''), String(payload.file || ''));
    if (!file || !fs.existsSync(file)) return { ok: false, error: '成品文件不存在' };
    try { shell.showItemInFolder(file); return { ok: true }; } catch (err) {
      return { ok: false, error: err && err.message ? err.message : '无法打开文件夹' };
    }
  });

  ipcMain.handle('outputs:save-frame', async (event, bytes, seconds, destination='local') => {
    if (!mainWindow || event.sender!==mainWindow.webContents || event.senderFrame!==event.sender.mainFrame)
      return {ok:false,error:'窗口不可用'};
    const stamp=Number.isFinite(seconds)?Math.max(0,seconds).toFixed(3):'0';
    let temp;
    try {
      const png=checkedPNG(bytes);
      if(destination==='copy'){
        const {clipboard,nativeImage}=require('electron');
        const image=nativeImage.createFromBuffer(png);
        if(image.isEmpty())throw Error('无法读取截帧');
        clipboard.writeImage(image);
        return {ok:true};
      }
      if(destination==='library'){
        const data=await storePNG(png,null,`截帧-${stamp}s.png`);
        if(!data.accepted.length)throw Error(data.rejected[0]?.reason||'截帧入库失败');
        return {ok:true,folder:data.folder};
      }
      if(destination!=='local')throw Error('未知截帧操作');
      const {filePath,canceled}=await dialog.showSaveDialog(mainWindow,{
        title:'保存当前帧', defaultPath:path.join(app.getPath('pictures'),`截帧-${stamp}s.png`),
        filters:[{name:'PNG 图片',extensions:['png']}]
      });
      if (canceled || !filePath) return {ok:false,canceled:true};
      if (path.extname(filePath).toLowerCase()!=='.png')return {ok:false,error:'请使用 .png 扩展名'};
      temp=path.join(path.dirname(filePath),'.'+crypto.randomUUID()+'.part');
      await fs.promises.writeFile(temp,png,{flag:'wx'});
      await fs.promises.rename(temp,filePath);
      return {ok:true};
    } catch(err) {
      if (temp) await fs.promises.unlink(temp).catch(()=>{});
      return {ok:false,error:'截帧保存失败：'+err.message};
    }
  });

  ipcMain.handle('outputs:save-as', async (_event, payload = {}) => {
    const file = resolveGenerationFile(String(payload.jobId || ''), String(payload.file || ''));
    if (!file || !fs.existsSync(file)) return { ok: false, error: '成品文件不存在' };
    if (!mainWindow) return { ok: false, error: '窗口不可用' };
    const defaultName = path.basename(String(payload.defaultName || path.basename(file))).replace(/[<>:"/\\|?*]/g, '_');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: file.endsWith('.png')?'保存图片':'保存视频',
      defaultPath: path.join(app.getPath('downloads'), defaultName || path.basename(file)),
      filters: [
        file.endsWith('.png')?{name:'图片',extensions:['png']}:{ name: '视频', extensions: ['mp4', 'webm', 'mov'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      fs.copyFileSync(file, result.filePath);
      return { ok: true, path: result.filePath };
    } catch (err) {
      return { ok: false, error: `保存失败：${err && err.message ? err.message : err}` };
    }
  });

  ipcMain.handle('twofa:generate', async (_event, payload = {}) => {
    const { accountId, excludeCode } = payload;
    const credentials = store.getCredentials(accountId);
    if (!credentials) return { ok: false, error: '账号不存在' };
    if (!credentials.secret) return { ok: false, error: '该账号没有保存 2FA 密钥' };
    const started = Date.now();
    dbg('twofa start', { account: accountId, exclude: !!excludeCode, source: 'builtin' });
    const task = twoFa.generate(credentials.secret, {
      excludeCode: excludeCode || '',
      minRemaining: 3,
    }).then(
      (result) => ({ ok: true, result }),
      (err) => ({ ok: false, error: err && err.message ? err.message : '无法生成 2FA 验证码' })
    );
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, error: '2FA 验证码生成超时' }), 52000);
    });
    const outcome = await Promise.race([task, timeout]);
    if (timer) clearTimeout(timer);
    if (!outcome.ok) {
      dbg('twofa failed', Date.now() - started, outcome.error);
      return { ok: false, error: outcome.error };
    }
    const result = outcome.result;
    dbg('twofa ready', { ms: Date.now() - started, source: result.source, fallback: !!result.fallbackReason });
    return {
      ok: true,
      code: result.code,
      source: 'builtin',
      remaining: result.remaining,
    };
  });

  ipcMain.handle('dialog:pick-account-file', async (_event, options = {}) => {
    if (!mainWindow) return { ok: false, canceled: true };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择账号文本文件',
      properties: ['openFile'],
      filters: [
        { name: '文本文件', extensions: ['txt', 'csv', 'text', 'log'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    try {
      const file = result.filePaths[0];
      const stat = fs.statSync(file);
      if (stat.size > 2 * 1024 * 1024) return { ok: false, error: '文件过大（上限 2MB）' };
      await new Promise((resolve) => setTimeout(resolve, 120));
      const text = readTextFileAuto(file);
      const name = path.basename(file);
      if (options?.quick) {
        const parsed = parseAccountText(text);
        if (parsed.errors.length) {
          const first = parsed.errors[0];
          return {ok:false,error:`文件第 ${first.line} 行：${first.reason}`};
        }
        if (!parsed.entries.length) return {ok:false,error:'文件中没有可导入的账号'};
        const answer = await dialog.showMessageBox(mainWindow,{
          type:'question', buttons:['确认导入','取消'], defaultId:0, cancelId:1, noLink:true,
          title:'从文件导入',message:`导入 ${parsed.entries.length} 条账号记录？`,
          detail:`文件：${name}\n已存在的账号会更新登录信息。`,
        });
        if (answer.response !== 0) return {ok:false,canceled:true};
      }
      return {ok:true,name,text};
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : '读取文件失败' };
    }
  });

  ipcMain.handle('window:minimize', () => {
    if (mainWindow) mainWindow.minimize();
  });
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    sendWindowState();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', () => {
    if (mainWindow) mainWindow.close();
  });
}

app.on('second-instance', (_event,argv) => {
  if (argv.includes('--muse-cli')) return;
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

const manualDownloads = require('./lib/manual-download').createDownloads({
  directory:()=>app.getPath('downloads'),menu:Menu,host:()=>mainWindow,
  notify:(message,type,fallback)=>{
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('download:notice',{message,type,fallback});
  }
});
ipcMain.on('download:intent',(event,url)=>{
  if (event.sender.hostWebContents===mainWindow?.webContents && event.senderFrame===event.sender.mainFrame &&
      /^https:\/\/muse\.ai\//i.test(event.sender.getURL())) manualDownloads.arm(event.sender,url);
});
ipcMain.on('download:confirm',(event,id)=>{
  if (event.sender===mainWindow?.webContents) manualDownloads.confirm(id);
});
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'webview') {
    // Keep worker pages active while the in-window monitor is closed. Otherwise
    // Chromium can throttle their timers / Page Visibility state, which stalls
    // Muse's attachment upload while the task is still running.
    contents.setBackgroundThrottling(false);
    // Warm the real guest surface during SPA startup, including the period
    // before the first workspace status. No focus change or page interaction.
    let paint;
    const stop=()=>clearInterval(paint);
    contents.on('dom-ready',()=>{
      stop();
      if(!/^https:\/\/(?:www\.)?muse\.ai\//i.test(contents.getURL()))return;
      let left=12;
      const draw=()=>{
        if(contents.isDestroyed()||--left<=0)return stop();
        contents.invalidate();
      };
      paint=setInterval(draw,2200);draw();
    });
    contents.once('destroyed',stop);
    attachDebugConsole(contents, 'guest-console');
    manualDownloads.attach(contents);
  }
});

app.whenReady().then(() => {
  if (!gotLock) return;
  Menu.setApplicationMenu(null);
  store = new AccountStore({ dataDir: dataDir(), safeStorage });
  store.init();
  assetStore = new AssetStore({ dataDir: dataDir() });
  assetStore.init();
  jobStore = new JobStore({ dataDir: dataDir() });
  jobStore.init();
  try { store.recordDurations(jobStore.list()); }
  catch (err) { dbg('duration history restore failed',err.message); }
  library=require('./lib/asset-library').createLibrary({
    assets:assetStore,jobs:jobStore,resolveGenerationFile,
    cliPath:()=>app.isPackaged ? path.join(path.dirname(process.execPath),'muse.exe')
      : process.env.MUSE_TEST_CLI || path.resolve(__dirname,'../dist/cli/muse.exe')
  });
  registerMediaProtocol();
  registerIpc();
  if (process.platform==='win32' && process.env.MUSE_CLI_DISABLED!=='1') {
    closeAgentBridge = require('./lib/cli-bridge').installBridge({
      ipcMain,dir:dataDir(),window:()=>mainWindow,jobs:jobStore,accounts:store,assets:assetStore,
      resolveGenerationFile,readTextFileAuto,importAccounts,library,
    });
  }
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  closeAgentBridge?.();
  for (const item of pendingOutputs.values()) {
    try { fs.closeSync(item.fd); fs.unlinkSync(item.filePath); } catch {}
  }
  pendingOutputs.clear();
});

app.on('before-quit', () => {
  // Make sure each persistent account partition writes its cookie jar to disk.
  try {
    if (!store) return;
    for (const account of store.list().accounts) {
      try { session.fromPartition(partitionFor(account.id)).flushStorageData(); } catch {}
    }
  } catch {}
});

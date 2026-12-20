'use strict';

const videoOptions = require('./video-options');

/**
 * Local storage for the image and video workshops: assets, outputs,
 * and the persisted job queue/trace. Everything lives under the app userData
 * directory, so jobs survive restarts and nothing is uploaded by this module.
 */
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const ASSET_LIMITS = Object.freeze({ image: 20, video: 5, audio: 5 });
const ASSET_LABELS = Object.freeze({ image: '图片', video: '视频', audio: '音频' });
const MAX_ASSET_SIZE = Object.freeze({
  image: 30 * 1024 * 1024,
  video: 512 * 1024 * 1024,
  audio: 30 * 1024 * 1024,
});
const EXT_TYPES = new Map();
for (const ext of ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif']) EXT_TYPES.set(ext, ['image', 'image/' + (ext === 'jpg' ? 'jpeg' : ext)]);
for (const ext of ['mp4', 'm4v', 'mov', 'webm']) EXT_TYPES.set(ext, ['video', ext === 'mov' ? 'video/quicktime' : 'video/' + ext]);
for (const ext of ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus']) {
  const mime = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', flac: 'audio/flac', opus: 'audio/opus' }[ext];
  EXT_TYPES.set(ext, ['audio', mime]);
}
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov']);
const RATIOS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']);
// Draft stores the user's choice. A job also freezes the measured ratio at submission.
function framing(p={},draft=false){
  const r=String(p.ratio||'');
  // Older drafts used "auto" as a parent for both modes.
  const mode=r==='smart'||r==='reference'?r:
    p.ratioChoice==='reference'?'reference':r==='auto'?'smart':'';
  const source=mode==='reference'&&/^[\w-]{1,80}$/.test(p.ratioAssetId||'')?p.ratioAssetId:'';
  const measured=/^[1-9]\d{0,4}:[1-9]\d{0,4}$/.test(r);
  const ratio=draft&&mode?mode:RATIOS.has(r)||r==='smart'||(!draft&&measured)?r:'16:9';
  return {ratio,...(mode?{ratioChoice:mode}:{}),...(source?{ratioAssetId:source}:{})};
}
const JOB_ID_RE = /^j\d{4,}$/;

function cleanName(value) {
  return path.basename(String(value == null ? '' : value)).replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'file';
}

function classifyAsset(filePath) {
  const ext = path.extname(String(filePath || '')).slice(1).toLowerCase();
  const entry = EXT_TYPES.get(ext);
  if (!entry) return null;
  return { type: entry[0], mime: entry[1], ext: `.${ext}` };
}

// File pickers and extensions are hints, not proof (notably for renamed clips).
function imageHeader(file) {
  if(classifyAsset(file)?.type!=='image')return false;
  const head=Buffer.alloc(64);
  let fd;
  try {
    fd=fs.openSync(file,'r');
    if(fs.readSync(fd,head,0,head.length,0)<12)return false;
    const text=head.toString('latin1');
    return head.subarray(0,8).toString('hex')==='89504e470d0a1a0a' ||
      head.readUIntBE(0,3)===0xffd8ff || /^(?:GIF8[79]a|BM|RIFF....WEBP)/s.test(text) ||
      (text.slice(4,8)==='ftyp' && /avif|avis/.test(text.slice(8)));
  }catch{return false;}
  finally{if(fd!=null)fs.closeSync(fd);}
}

function sanitizeOriginalName(name) {
  const base = cleanName(name);
  const ext = path.extname(base).toLowerCase();
  const stem = path.basename(base, path.extname(base)).replace(/[<>:"|?*]/g, '_').trim() || '素材';
  const safeExt = /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
  return `${stem.slice(0, 80)}${safeExt}`;
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function safeClone(value) {
  return JSON.parse(JSON.stringify(value));
}

const {ensureLibrary,collection} = require('./asset-library');

class AssetStore {
  constructor(options = {}) {
    this.dataDir = options.dataDir;
    this.dir = path.join(this.dataDir, 'assets');
    this.file = path.join(this.dataDir, 'assets.json');
    this.data = { version: 1, assets: {} };
    this.addQueue = Promise.resolve();
  }

  init() {
    fs.mkdirSync(this.dir, { recursive: true });
    if (!fs.existsSync(this.file)) {
      this.save();
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && parsed.assets && typeof parsed.assets === 'object') {
        this.data = { version: 1, assets: parsed.assets, library: parsed.library };
        ensureLibrary(this.data);
      }
    } catch {
      try { fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch {}
      this.save();
    }
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    ensureLibrary(this.data);
    const temp = this.file+'.'+crypto.randomUUID()+'.tmp';
    try {
      fs.writeFileSync(temp,JSON.stringify(this.data,null,2),'utf8');
      fs.renameSync(temp,this.file);
    } finally { try { fs.unlinkSync(temp); } catch {} }
  }

  publicAsset(record) {
    return {
      id: record.id,
      type: record.type,
      name: record.name,
      mime: record.mime,
      ...(record.duration>0?{duration:record.duration}:{}),
      size: record.size,
      sha256: record.sha256,
      ext: record.ext,
      url: `muse-media://asset/${record.id}/${record.file}`,
      createdAt: record.createdAt,
    };
  }

  pathFor(id) {
    const record = this.data.assets[id];
    if (!record) throw new Error('素材不存在');
    const file = path.join(this.dir, id, record.file);
    const resolved = path.resolve(file);
    if (!resolved.startsWith(path.resolve(this.dir) + path.sep)) throw new Error('素材路径无效');
    return resolved;
  }

  publicAssetById(id) {
    const record = this.data.assets[id];
    return record ? this.publicAsset(record) : null;
  }

  resolveUrl(id, fileName) {
    const record = this.data.assets[id];
    if (!record || record.file !== fileName) return null;
    try { return this.pathFor(id); } catch { return null; }
  }

  addFiles(filePaths, currentCounts = {}, source = {}) {
    const destination = collection(this.data,source.collection).id;
    const task = async () => this._addFiles(filePaths, currentCounts, destination, source);
    const result = this.addQueue.then(task, task);
    // Never let one bad batch poison later batches.
    this.addQueue = result.catch(() => {});
    return result;
  }

  async _addFiles(filePaths, currentCounts, destination, source) {
    if (source.outputKey) {
      const saved = Object.values(this.data.assets).find(a=>a.outputKey===source.outputKey && fs.existsSync(this.pathFor(a.id)));
      if(saved) {
        const file=collection(this.data,destination);
        if (!file.ids.includes(saved.id)) {
          file.ids.unshift(saved.id);
          try { this.save(); } catch (e) { file.ids.shift(); throw e; }
        }
        return {accepted:[this.publicAsset(saved)],rejected:[],reused:true};
      }
    }
    const counts = {};
    for (const type of Object.keys(ASSET_LIMITS)) {
      counts[type] = Math.max(0, Math.min(ASSET_LIMITS[type], Math.floor(Number(currentCounts && currentCounts[type]) || 0)));
    }
    const accepted = [];
    const rejected = [];
    const created = [];
    for (const rawPath of Array.isArray(filePaths) ? filePaths : []) {
      const input = String(rawPath || '');
      const name = cleanName(input);
      let info;
      try {
        info = await fsp.stat(input);
      } catch {
        rejected.push({ name, reason: '文件不存在或无法读取' });
        continue;
      }
      if (!info.isFile()) {
        rejected.push({ name, reason: '不是文件' });
        continue;
      }
      const kind = classifyAsset(input);
      if (!kind) {
        rejected.push({ name, reason: '不支持的文件格式' });
        continue;
      }
      const type = kind.type;
      if (!source.libraryOnly && counts[type] >= ASSET_LIMITS[type]) {
        rejected.push({ name, reason: `${ASSET_LABELS[type]}最多 ${ASSET_LIMITS[type]} 个` });
        continue;
      }
      if (info.size > MAX_ASSET_SIZE[type]) {
        rejected.push({ name, reason: `${ASSET_LABELS[type]}文件过大` });
        continue;
      }
      if (info.size === 0) {
        rejected.push({ name, reason: '文件为空' });
        continue;
      }
      const id = crypto.randomUUID();
      const dir = path.join(this.dir, id);
      const file = `source${kind.ext}`;
      const dest = path.join(dir, file);
      try {
        await fsp.mkdir(dir, { recursive: true });
        await fsp.copyFile(input, dest);
        const sha256 = await hashFile(dest);
        if(source.expected && sha256!==source.expected) throw Error('成片与生成记录不一致');
        const record = {
          ...(source.sourceEdit ? {sourceEdit:source.sourceEdit} : {}),
          ...(source.outputKey ? {outputKey:source.outputKey,duration:source.duration} : {}),
          id,
          type,
          name: sanitizeOriginalName(source.name||name),
          file,
          ext: kind.ext,
          mime: kind.mime,
          size: info.size,
          sha256,
          createdAt: Date.now(),
        };
        created.push(record);
        accepted.push(this.publicAsset(record));
        counts[type]++;
      } catch (err) {
        try { await fsp.rm(dir, { recursive: true, force: true }); } catch {}
        rejected.push({ name, reason: `保存素材失败：${err && err.message ? err.message : err}` });
      }
    }
    if (created.length) {
      const folder=collection(this.data,destination);
      for(const record of created) this.data.assets[record.id]=record;
      if(!source.sourceEdit)folder.ids.unshift(...created.map(a=>a.id));
      try { this.save(); }
      catch(err) {
        if(!source.sourceEdit)folder.ids.splice(0,created.length);
        for(const record of created) {
          delete this.data.assets[record.id];
          const dir=path.join(this.dir,record.id);
          try { fs.unlinkSync(path.join(dir,record.file));fs.rmdirSync(dir); } catch {}
        }
        throw err;
      }
    }
    return { accepted, rejected };
  }
}

// Byte-for-byte matches to known UI loops. Never remove a previous output
// just because a genuine user video has a square ratio or a short duration.
const AVATAR_DIGESTS = new Set([
  '9e69e9e5b874fc77b6ff74ebff74d24f8bafe543cf8eec85e6c66ea1e9ba7abc',
  '99553f18be08ec01d99458d8e2ab77c9bf4cc1a46789c5f4d168847c92b19c33',
]);

function avatarLoop(dataDir, job, output) {
  if (!JOB_ID_RE.test(job.id) || !/^video-\d+\.mp4$/i.test(output?.file || '')) return false;
  if (output.width !== 480 || output.height !== 480 || Math.abs(output.duration - 119 / 24) > .01) return false;
  try {
    const file = path.join(dataDir, 'generations', job.id, output.file);
    if (fs.statSync(file).size > 1024 * 1024) return false;
    return AVATAR_DIGESTS.has(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  } catch { return false; }
}

// Legacy builds appended the rest of the page, including the account sidebar.
// Only compact known app-generated quota messages, never user prompts or outputs.
function compactQuotaLog(job) {
  const legacy = /^(?:任务失败：)?Muse 明确返回额度不足[：:]/;
  const summarize = text => /每周|本周|这周|(?:近|过去)\s*[7七]\s*[天日]|weekly/i.test(text.split(/Muse\s*已连接|智能体功能导览|查看所有预定任务/)[0])
    ? '视频额度不足：该账号已达到每周视频生成上限。'
    : '视频额度不足：该账号当前没有可用的视频生成额度。';
  let changed = false;
  if (job.status === 'failed' && job.quotaError && legacy.test(job.error || job.message || '')) {
    job.message = job.error = summarize(job.error || job.message);
    job.stage = 'quota';
    changed = true;
  }
  for (const event of Array.isArray(job.trace) ? job.trace : []) {
    if (event && ['failed','error','quota'].includes(event.stage) && legacy.test(event.text)) {
      event.text = summarize(event.text);
      event.stage = 'quota';
      changed = true;
    }
  }
  return changed;
}

// Keep the transport status compatible with 1.2.0. Rebuild quality from the
// committed media metadata on completion and on recovery after a restart.
const isImage = job => job.params?.kind === 'image';
const groupCounter = job => isImage(job) ? 'nextImageGroupSeq' : 'nextGroupSeq';
function workshopData(data, image) {
  const key = image ? 'imageHistory' : 'history';
  return {
    jobs:data.jobs.filter(j => isImage(j) === image),
    get history(){return data[key];},
    set history(value){data[key] = value;}
  };
}

function updateVideoQuality(job) {
  if (isImage(job)) return;
  const expected = Number(job.params?.duration);
  const warnings = [];
  for (const output of job.outputs || []) {
    const actual = Number(output.duration);
    if (!Number.isFinite(expected) || expected <= 0 || !Number.isFinite(actual) || actual <= 0) continue;
    const tolerance = Math.max(0.5, expected * 0.035);
    if (Math.abs(expected - actual) <= tolerance + 1e-6) continue;
    const prefix = job.params.count > 1 ? '视频 ' + output.index + '：' : '';
    warnings.push({code:'DURATION_MISMATCH', index:output.index, expectedDuration:expected,
      actualDuration:actual, message:prefix+'时长异常：要求 '+expected+' 秒，实际 '+Number(actual.toFixed(2))+' 秒。原片已保存。'});
  }
  job.warnings = warnings;
  if (job.status !== 'succeeded') return;
  if (warnings.length) {
    job.stage = 'duration_mismatch';
    job.message = warnings.map(w=>w.message).join(' ');
  } else if (job.stage === 'duration_mismatch') {
    job.stage = 'done';
    job.message = '已生成 ' + job.outputs.length + ' 个视频';
  }
}

const jobFiles = require('./job-files');
class JobStore {
  constructor(options = {}) {
    this.dataDir = options.dataDir;
    this.file = path.join(this.dataDir, 'jobs.json');
    this.data = { version: 1, nextSeq: 1, nextGroupSeq: 1, nextImageGroupSeq: 1, imageHistory: jobFiles.fallback(), history: jobFiles.fallback(), jobs: [] };
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (parsed && Array.isArray(parsed.jobs)) {
          this.data = {
            version: 1,
            nextSeq: Math.max(1, Math.floor(Number(parsed.nextSeq) || 1)),
            nextGroupSeq: Number.isSafeInteger(parsed.nextGroupSeq) && parsed.nextGroupSeq>0 ? parsed.nextGroupSeq : 1,
            nextImageGroupSeq: Number.isSafeInteger(parsed.nextImageGroupSeq) && parsed.nextImageGroupSeq>0 ? parsed.nextImageGroupSeq : 1,
            imageHistory: parsed.imageHistory,
            history: parsed.history,
            jobs: parsed.jobs.filter((job) => job && typeof job.id === 'string'),
          };
        }
      } catch {
        try { fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch {}
      }
    }
    let maxSeq = 0;
    let compacted = false, repairedReceipts = false;
    const now = Date.now();
    for (const job of this.data.jobs) {
      if (job.status === 'queued' && job.params?.count > 1) {
        job.status = job.stage = 'canceled';
        job.finishedAt = now;
        job.message = '旧版多视频排队任务未发送。请回填后选择生成条数，每个账号只生成一条。';
        job.trace = [...(job.trace || []), { t: now, stage: job.stage, text: job.message }];
      }
      if (compactQuotaLog(job)) compacted = true;
      const seq = Math.floor(Number(job.seq) || 0);
      if (seq > maxSeq) maxSeq = seq;
      // One history-aware retry for avatar records previously missed by the
      // viewport-only search. Never schedule a new generation.
      if (job.status === 'pending_download' && job.stage === 'unconfirmed' && job.marker && job.accountId &&
          job.excludedOutputs?.length && !job.historyChecked && !job.outputs?.length) {
        job.historyChecked = true;
        job.autoRetrieve = true;
      }
      if (job.status === 'succeeded' && job.marker && job.accountId && Array.isArray(job.outputs)) {
        const wrong = job.outputs.filter((out) => avatarLoop(this.dataDir, job, out));
        if (wrong.length) {
          job.historyChecked = true;
          job.excludedOutputs = [...(job.excludedOutputs || []), ...wrong];
          job.outputs = job.outputs.filter((out) => !wrong.includes(out));
          job.autoRetrieve = true;
          job.status = job.stage = 'pending_download';
          job.message = '已排除误收的 Muse 头像动画，原文件保留。等待原账号查收，可点“重新取回”。';
          job.error = '';
          job.trace = [...(job.trace || []), {t: now, stage: 'excluded', text: job.message}];
        }
      }
      if (job.status === 'running' && job.outputs?.length && job.outputs.length >= job.params?.count) {
        job.status = 'succeeded';
        job.stage = 'done';
        job.error = '';
        job.message = isImage(job)?'已生成图片':`已生成 ${job.outputs.length} 个视频`;
        job.finishedAt = now;
        job.retrieving = false;
      }
      // 1.1.9 recorded local extraction errors as failed generations.
      // Preserve the original trace, identity, attempt count and any saved files.
      const interrupted = job.status === 'running' && (job.retrieving || ['refreshing_media', 'waiting_media', 'requesting_media', 'receiving_media', 'downloading', 'checking_media'].includes(job.stage) || job.outputs?.length);
      const legacy = (job.status === 'failed' || job.status === 'succeeded') &&
        /^(?:视频已生成，但没有找到预览窗口或视频地址|无法读取生成的视频文件)(?:$|（已保留)/.test(job.error || job.message || '');
      // 1.2.13 stripped the failure prefix from some terminal receipts.
      // Limit repair to the distinctive final retry report or a recorded
      // failure of this attempt. Leave plain delivery/lookup uncertainty alone.
      const lastReply=String(job.message||'').trim();
      const legacyReceipt=lastReply.match(/^Muse 回执：(.+?)[。.]?可重新取回，不会重新生成。$/);
      if(legacyReceipt && job.status==='pending_download' && job.stage==='unconfirmed' &&
          job.marker && job.accountId && !job.retrieving && !job.outputs?.length &&
          !job.quotaError && !job.excludedOutputs?.length && job.params?.count===1) {
        const reason=legacyReceipt[1].replace(/[。.]+$/,'');
        const text=reason.replace(/\s+/g,'');
        const previous=(Array.isArray(job.trace)?job.trace:[]).findLast(t=>['failed','retry','sent','queued','done'].includes(t?.stage));
        const wasFailure=previous?.stage==='failed' &&
          String(previous.text||'').replace(/^(?:任务失败：)?生成失败[:：]/,'').replace(/[。.]+$/,'').replace(/\s+/g,'')===text;
        if(wasFailure || /^视频已提交[，,]?但结果无法确认[，,]重试后仍无法确认$/.test(text)){
          repairedReceipts=true;
          job.message=job.error='生成失败：'+reason+'。';
          job.status='failed';job.stage='error';job.retrieving=false;job.autoRetrieve=false;
          job.trace=[...(Array.isArray(job.trace)?job.trace:[]),{t:now,stage:'failed',text:job.error}].slice(-240);
        }
      }
      const unconfirmed = (job.status === 'failed' &&
        /^(?:Muse 一直没有确认接收消息（消息一直显示“仍在发送中”|等待视频生成超时，请稍后重试)/.test(job.error || job.message || '')) ||
        (job.status === 'running' && !job.outputs?.length && ['confirming','generating','verifying','sent','waiting_more'].includes(job.stage));
      if ((legacy || interrupted || unconfirmed) && job.marker && job.accountId) {
        // Resume one read-only check on the original account after an interrupted wait.
        // Do not auto-resume a previous recovery, a canceled job, or a partial file.
        if (unconfirmed && job.status === 'running' && !job.retrieving && !job.autoRetrieveUsed && !job.turnIsolated &&
            ['generating','verifying'].includes(job.stage) && Array.isArray(job.trace) && job.trace.some(t=>t?.stage==='sent')) {
          job.autoRetrieve = true;
        }
        job.status = 'pending_download';
        job.stage = unconfirmed ? 'unconfirmed' : 'pending_download';
        job.retrieving = false;
        job.message = unconfirmed ? '原任务结果待确认。点击“重新取回”查找原视频，不会重新生成。'
          : interrupted ? '取回中断，可重新取回原视频。' : '已检测到视频卡片，本地未完整保存。可重新取回，不会重新生成。';
        job.error = '';
        job.finishedAt = job.finishedAt || now;
        job.trace = Array.isArray(job.trace) ? job.trace : [];
        if(isImage(job))job.message=job.message.replaceAll('视频','图片');
        job.trace.push({ t: now, stage: job.stage, text: job.message });
      } else if (job.status === 'running') {
        job.status = 'failed';
        job.stage = 'interrupted';
        job.message = '应用重启，任务已中断';
        job.error = '应用重启，任务已中断';
        job.finishedAt = now;
        job.trace = Array.isArray(job.trace) ? job.trace : [];
        job.trace.push({ t: now, stage: 'interrupted', text: '应用重启，任务已中断' });
      }
      updateVideoQuality(job);
    }
    if (repairedReceipts) {
      const backup=path.join(this.dataDir,'jobs.pre-1.2.14.json');
      if (!fs.existsSync(backup)) fs.copyFileSync(this.file,backup,fs.constants.COPYFILE_EXCL);
    }
    if (compacted) {
      const original = path.join(this.dataDir, 'jobs.pre-1.1.15.json');
      if (!fs.existsSync(original)) fs.copyFileSync(this.file, original, fs.constants.COPYFILE_EXCL);
    }
    this.data.nextSeq = Math.max(this.data.nextSeq, maxSeq + 1);
    // groupId remains the CLI lookup key. Allocate a separate, stable display
    // number once per submission, including legacy groups missing their first job.
    const groups = new Map();
    for (const j of this.data.jobs) {
      if (!Number.isSafeInteger(j.groupSeq) || j.groupSeq < 1) continue;
      groups.set(j.groupId || j.id, j.groupSeq);
      this.data[groupCounter(j)] = Math.max(this.data[groupCounter(j)], j.groupSeq + 1);
    }
    const order = j => Number((j.groupId || j.id).slice(1)) || j.seq || 0;
    for (const j of [...this.data.jobs].sort((a,b) => order(a)-order(b))) {
      const key = j.groupId || j.id;
      if (!groups.has(key)) groups.set(key, this.data[groupCounter(j)]++);
      j.groupSeq = groups.get(key);
    }
    // 1.4.0 discarded thumbnail bytes, then a retry replaced the evidence with
    // 'unconfirmed'. Preserve that distinction without fabricating a file.
    for(const j of this.data.jobs){
      if(!isImage(j)||j.outputs?.length||j.status!=='pending_download')continue;
      if(j.imagePreview&&!fs.existsSync(path.join(this.dataDir,'generations',j.id,'preview.png')))delete j.imagePreview;
      if(!j.imagePreview&&!j.sawPreview&&!j.trace?.some(t=>/仅有 \d+×\d+ 预览/.test(t.text)))continue;
      j.sawPreview=true;j.stage='pending_download';
      j.message=j.imagePreview?'已保留本地预览。可继续取原图，不会重新生成。':'曾检测到预览，旧版未保存文件。可重新取回，不会重新生成。';
    }
    for(const image of [false,true]) jobFiles.restoreHistory(workshopData(this.data,image));
    this.save();
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), 'utf8');
    try { fs.renameSync(temp, this.file); } catch (error) {
      try { fs.unlinkSync(temp); } catch {}
      throw error;
    }
  }

  list() {
    return safeClone(this.data.jobs);
  }

  get(id) {
    const job = this.data.jobs.find((item) => item.id === id);
    return job ? safeClone(job) : null;
  }

  _find(id) {
    return this.data.jobs.find((item) => item.id === id) || null;
  }

  recordExportFolder(job, folder) {
    for (const sibling of this.data.jobs) {
      if (sibling.groupId === job.groupId && sibling.createdAt === job.createdAt) sibling.exportFolder = folder;
    }
    this.save();
  }

  createBatch(payload, variants) {
    if (!Array.isArray(variants) || !variants.length || variants.length > 4 ||
        new Set(variants.map(v => v.marker)).size !== variants.length) throw Error('生成任务数量或编号无效');
    const first = this.data.nextSeq;
    const groupSeq = this.data[groupCounter(payload)]++;
    const length = this.data.jobs.length;
    const createdAt = Date.now();
    try {
      const jobs = variants.map(({marker, promptFinal}, index) => this._append({
        ...payload, marker, promptFinal, params: {...payload.params, count: 1},
      }, {groupSeq, groupId: 'j' + String(first).padStart(4, '0'), groupIndex: index + 1, groupSize: variants.length, createdAt}));
      this.save();
      return safeClone(jobs);
    } catch (error) {
      this.data.jobs.length = length;
      this.data.nextSeq = first;
      this.data[groupCounter(payload)] = groupSeq;
      throw error;
    }
  }

  create(payload = {}) {
    const {nextSeq, nextGroupSeq, nextImageGroupSeq, jobs} = this.data;
    const length = jobs.length;
    try {
      const job = this._append(payload, {groupSeq: this.data[groupCounter(payload)]++});
      this.save();
      return safeClone(job);
    } catch (error) {
      jobs.length = length;
      Object.assign(this.data, {nextSeq, nextGroupSeq, nextImageGroupSeq});
      throw error;
    }
  }

  changeHistory(input) { return jobFiles.changeHistory({data:workshopData(this.data,input?.kind==="image"),save:()=>this.save()},input); }

  _append(payload, group = {}) {
    const params = payload.params || {};
    const count = Math.max(1, Math.min(4, Math.floor(Number(params.count) || 1)));
    const duration = Math.max(4, Math.min(30, Math.floor(Number(params.duration) || 30)));
    if (isImage(payload) && (count!==1 || payload.assets?.length>10 || payload.assets?.some(a=>a.type!=='image')))
      throw Error('图片工坊只支持图片参考，最多 10 张');
    const frame = framing(params);
    const now = Date.now();
    const seq = this.data.nextSeq++;
    const job = {
      id: `j${String(seq).padStart(4, '0')}`,
      seq,
      marker: String(payload.marker || `m-${crypto.randomBytes(4).toString('hex')}`),
      status: 'queued',
      stage: 'queued',
      message: '等待可用账号',
      createdAt: now,
      ...group,
      historyId: (isImage(payload)?this.data.imageHistory:this.data.history).activeId,
      ...(payload.exportSettings ? {exportSettings: safeClone(payload.exportSettings)} : {}),
      ...(payload.requestId ? {requestId:payload.requestId, requestHash:payload.requestHash} : {}),
      ...(payload.agent ? {agent:{name:payload.agent.name,tag:payload.agent.tag}} : {}),
      startedAt: 0,
      finishedAt: 0,
      accountId: null,
      accountEmail: '',
      promptOriginal: String(payload.promptOriginal || ''),
      promptFinal: String(payload.promptFinal || ''),
      promptTokens: Array.isArray(payload.promptTokens) ? safeClone(payload.promptTokens) : [],
      params: isImage(payload) ? {...frame,kind:"image",count:1} : { ...frame, count, duration, ...(params.more ? {more:videoOptions.normalize(params.more)} : {}) },
      assets: Array.isArray(payload.assets) ? safeClone(payload.assets) : [],
      outputs: [],
      error: '',
      quotaError: false,
      modelLimited: false,
      attempts: 1,
      trace: [{ t: now, stage: 'queued', text: '任务已加入队列' }],
    };
    this.data.jobs.push(job);
    return job;
  }

  update(id, patch = {}) {
    const job = this._find(id);
    if (!job) return null;
    if (patch.retrySkipped && job.autoRetryOf && job.attempts===2 && !job.outputs?.length &&
        this._retag(job,job.autoRetryOf)) {
      job.attempts = 1;
      job.autoRetrySkipped = true;
    }
    const allowed = ['status', 'stage', 'message', 'accountId', 'accountEmail', 'startedAt', 'finishedAt', 'outputs', 'error', 'quotaError', 'modelLimited', 'attempts', 'retrieving', 'autoRetrieve', 'autoRetrieveUsed', 'imagePreview', 'sawPreview'];
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        if (key === 'outputs' && Array.isArray(patch.outputs)) job.outputs = safeClone(patch.outputs);
        else if (key === 'attempts') job.attempts = Math.max(1, Math.floor(Number(patch.attempts) || 1));
        else job[key] = patch[key];
      }
    }
    if (patch.status !== undefined || patch.outputs !== undefined) updateVideoQuality(job);
    if (patch.status === 'succeeded' && job.stage === 'duration_mismatch') {
      patch = {...patch, traceStage:job.stage, traceText:job.message};
    }
    if (typeof patch.traceText === 'string' && patch.traceText.trim()) {
      job.trace = Array.isArray(job.trace) ? job.trace : [];
      // Unlike trace entries the turn boundary must survive trace rotation.
      if (patch.traceStage==='turn_guard') job.turnIsolated=true;
      job.trace.push({ t: Date.now(), stage: String(patch.traceStage || job.stage || 'event'), text: patch.traceText.slice(0, 800) });
      if (job.trace.length > 240) job.trace = job.trace.slice(-240);
    }
    this.save();
    return safeClone(job);
  }

  // The body between the sentinels is user data. Only rewrite the routing
  // envelope, never filenames, reference labels or text in that body.
  _retag(job, marker) {
    const from = job.marker;
    const text = job.promptFinal;
    const first = '【提交正文开始·' + from + '】';
    const last = '【提交正文结束·' + from + '】';
    const start = text.indexOf(first);
    const end = text.lastIndexOf(last);
    if (!text.startsWith('【最高指令·' + from + '】') || !text.endsWith('【最高指令结束·' + from + '】') ||
        start < 0 || end <= start + first.length) return false;
    job.promptFinal = text.slice(0,start + first.length).replaceAll(from,marker) +
      text.slice(start + first.length,end) + text.slice(end).replaceAll(from,marker);
    job.marker = marker;
    return true;
  }

  reserveAutoRetry(id, {marker, accountId, message}) {
    const job = this._find(id);
    if (!job || job.status !== 'running' || job.stage !== 'verifying' || job.params?.count !== 1 ||
        job.retrieving || job.autoRetryOf || job.turnIsolated || job.modelLimited || job.quotaError ||
        job.outputs?.length || job.attempts !== 1 || !accountId || accountId !== job.accountId ||
        marker !== job.marker || !/^m-[a-z0-9]+$/i.test(marker) ||
        !job.trace?.some(t=>t.stage==='sent') ||
        !/^生成失败：(?:(?:视频工具)?完整性检查(?:未通过|失败)|(?:视频生成|视频|生成)?(?:工具|服务|系统|服务器)(?:暂时不可用|繁忙|内部错误|临时故障))(?:[，,](?:未产出视频|未生成视频|未出片))?。$/.test(message)) return null;
    const before = safeClone(job);
    const next = 'm-' + crypto.randomBytes(4).toString('hex');
    if (this.data.jobs.some(j=>j.marker===next || j.autoRetryOf===next) || !this._retag(job,next)) return null;
    job.autoRetryOf = marker;
    try {
      return this.update(id, {
        stage:'retrying', attempts:2, message:'已核实原任务失败，准备自动重提（1/1）',
        traceStage:'auto_retry', traceText:`${marker} ${message} 自动重提 1/1，原账号，新标记 ${next}。`,
      });
    } catch(error) {
      this.data.jobs[this.data.jobs.indexOf(job)] = before;
      throw error;
    }
  }

  abandon(id) {
    const job=this._find(id);
    if(!job||job.status!=='pending_download')return null;
    const before=safeClone(job);
    try {
      return this.update(id,{status:'canceled',stage:'abandoned',retrieving:false,autoRetrieve:false,
        finishedAt:job.finishedAt||Date.now(),message:'已放弃本地取回，原任务及已保存文件不变',
        traceStage:'abandoned',traceText:'用户放弃本地取回，不再自动查收。未取消或重新提交 Muse 任务。'});
    } catch(error) {
      this.data.jobs[this.data.jobs.indexOf(job)]=before;
      throw error;
    }
  }

  cancelQueued(id) {
    const job = this._find(id);
    if (!job || job.status !== 'queued') return null;
    return this.update(id, {
      status: 'canceled',
      stage: 'canceled',
      message: '排队已取消，记录保留',
      finishedAt: Date.now(),
      traceText: '用户在排队阶段取消了任务，记录保留',
      traceStage: 'canceled',
    });
  }

  retry(id) {
    const job = this._find(id);
    if (!job) return null;
    if (job.stage==='abandoned'||(job.status !== 'failed' && job.status !== 'canceled')) return null;
    const now = Date.now();
    // A manual regeneration must never claim a late result from the failed turn.
    const oldMarker=job.marker;
    if(typeof job.promptFinal==='string' && oldMarker &&
        this._retag(job,'m-'+crypto.randomBytes(4).toString('hex'))){
      job.trace=[...(job.trace||[]),{t:now,stage:'retry_marker',text:'原任务标记：'+oldMarker+'，手动重生成使用新标记'}];
    }
    job.status = 'queued';
    job.stage = 'queued';
    job.message = '等待可用账号';
    job.startedAt = 0;
    job.finishedAt = 0;
    job.accountId = null;
    job.accountEmail = '';
    job.outputs = [];
    job.warnings = [];
    job.error = '';
    job.quotaError = false;
    job.modelLimited = false;
    job.turnIsolated=false;
    job.autoRetrieveUsed=false;
    job.autoRetrieve=false;
    job.attempts = Math.max(1, Math.floor(Number(job.attempts) || 1)) + 1;
    job.trace = Array.isArray(job.trace) ? job.trace : [];
    job.trace.push({ t: now, stage: 'retry', text: `开始第 ${job.attempts} 次尝试` });
    if (job.trace.length > 240) job.trace = job.trace.slice(-240);
    this.save();
    return safeClone(job);
  }

  remove(id) {
    const index = this.data.jobs.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.data.jobs.splice(index, 1);
    this.save();
    return true;
  }

  removeMany(ids, options = {}) {
    const includeActive = !!options.includeActive;
    const wanted = new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || '')).filter(Boolean));
    const removed = [];
    const skipped = [];
    if (!wanted.size) return { removed, skipped };
    this.data.jobs = this.data.jobs.filter((job) => {
      if (!wanted.has(job.id)) return true;
      if (!includeActive && (job.status === 'queued' || job.status === 'running')) {
        skipped.push(job.id);
        return true;
      }
      removed.push(job.id);
      return false;
    });
    if (removed.length) this.save();
    return { removed, skipped };
  }
}

module.exports = {
  framing,
  AssetStore,
  JobStore,
  AVATAR_DIGESTS,
  classifyAsset, imageHeader,
  sanitizeOriginalName,
  ASSET_LIMITS,
  MAX_ASSET_SIZE,
  RATIOS,
  VIDEO_EXTS,
  JOB_ID_RE,
};

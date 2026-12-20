'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const totp = require('./totp');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[\d][\d\s()-]{5,}$/;
const QUOTA_BLOCK_MS = 7 * 24 * 60 * 60 * 1000;
const VIEWS = ['accounts', 'studio', 'images', 'agent', 'library'];

// A manual mark is independent of service deadlines and measured durations.
function cleanMark(mark) {
  if(!mark||!['mild','moderate','severe'].includes(mark.level)||
      !Array.isArray(mark.tags)||!mark.tags.length||mark.tags.length>8||
      mark.tags.some(t=>typeof t!=='string'||!t.trim()||t.length>12||/[\x00-\x1f\x7f]/.test(t)))return null;
  return {level:mark.level,tags:[...new Set(mark.tags.map(t=>t.trim()))]};
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function cleanDateKey(value) {
  const text = String(value || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function cleanSettings(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    autoLogin: src.autoLogin !== false,
    imageAutoMode: src.imageAutoMode===true,
    autoMode: src.autoMode === true,
    view: VIEWS.includes(src.view) ? src.view : '',
    imageConcurrency: clampInt(src.imageConcurrency, 1, 4, 2),
    concurrency: clampInt(src.concurrency, 1, 4, 2),
    guideMutedOn: cleanDateKey(src.guideMutedOn),
  };
}

function looksLikeAccount(value) {
  const s = String(value || '').trim();
  return EMAIL_RE.test(s) || PHONE_RE.test(s);
}

function cleanField(value) {
  return String(value == null ? '' : value).trim();
}

function splitBy(line, separator) {
  return line.split(separator).map(cleanField);
}

function fieldsFromLine(line) {
  if (line.includes('----')) {
    const f = splitBy(line, /----+/);
    if (f.length >= 3) return { email: f[0], password: f.slice(1, -1).join('----'), secret: f[f.length - 1] };
    if (f.length === 2) return { email: f[0], password: f[1], secret: '' };
  }
  if (line.includes('\t')) {
    const f = splitBy(line, /\t+/);
    if (f.length >= 3) return { email: f[0], password: f.slice(1, -1).join('\t'), secret: f[f.length - 1] };
    if (f.length === 2) return { email: f[0], password: f[1], secret: '' };
  }
  if (line.includes('|')) {
    const f = splitBy(line, /\s*\|\s*/);
    if (f.length >= 3) return { email: f[0], password: f.slice(1, -1).join('|'), secret: f[f.length - 1] };
    if (f.length === 2) return { email: f[0], password: f[1], secret: '' };
  }
  if (/[,，;；]/.test(line)) {
    const f = splitBy(line, /\s*[,，;；]\s*/);
    if (f.length >= 3) return { email: f[0], password: f.slice(1, -1).join(','), secret: f[f.length - 1] };
    if (f.length === 2) return { email: f[0], password: f[1], secret: '' };
  }
  if (/\s{2,}/.test(line)) {
    const f = splitBy(line, /\s{2,}/);
    if (f.length === 3) return { email: f[0], password: f[1], secret: f[2] };
  }
  const spaced = line.split(/\s+/);
  if (spaced.length === 3) return { email: spaced[0], password: spaced[1], secret: spaced[2] };
  return null;
}

/**
 * Parse pasted account text. Each non-empty line is one account:
 *   邮箱----密码----2FA密钥
 * Separators: ----, tabs, |, comma, or whitespace. "2FA密钥" may be omitted.
 * Never include raw password material in errors.
 */
function parseAccountText(text) {
  const entries = [];
  const errors = [];
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const lineNo = index + 1;
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;
    const fields = fieldsFromLine(line);
    if (!fields) {
      errors.push({ line: lineNo, reason: '无法识别格式，应为：邮箱----密码----2FA密钥' });
      return;
    }
    const email = cleanField(fields.email).replace(/^["']|["']$/g, '');
    const password = String(fields.password == null ? '' : fields.password).replace(/^["']|["']$/g, '');
    const secretRaw = cleanField(fields.secret).replace(/^["']|["']$/g, '');

    if (!looksLikeAccount(email)) {
      errors.push({ line: lineNo, reason: '第一列不是有效的邮箱或手机号' });
      return;
    }
    if (!password) {
      errors.push({ line: lineNo, reason: '密码不能为空' });
      return;
    }
    let secret = '';
    if (secretRaw) {
      try {
        secret = totp.parseInput(secretRaw).secret;
      } catch (err) {
        errors.push({ line: lineNo, reason: `2FA 密钥无效：${err.message}` });
        return;
      }
    }
    entries.push({ email, password, secret });
  });
  if (!entries.length && !errors.length) {
    errors.push({ line: 0, reason: '没有可导入的账号行' });
  }
  return { entries, errors };
}

function partitionFor(accountId) {
  return `persist:acct-${accountId}`;
}

class AccountStore {
  constructor(options = {}) {
    this.dataDir = options.dataDir;
    this.file = path.join(this.dataDir, 'accounts.json');
    this.safeStorage = options.safeStorage || null;
    this.data = { version: 1, activeId: null, settings: cleanSettings({}), accounts: [] };
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(this.file)) {
      this.save();
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && Array.isArray(parsed.accounts)) {
        let migrated = false;
        this.data = {
          version: 1,
          activeId: parsed.activeId || null,
          settings: cleanSettings(parsed.settings),
          accounts: parsed.accounts.filter(a => a && a.id && a.email).map((account) => {
            const clean = { ...account };
            // The old local weekly counter and its cooldown are intentionally
            // dropped. Keep user pauses separate from service quota deadlines.
            const mark=cleanMark(account.manualMark);
            if(account.manualQuotaBlocked===true && !mark?.tags.includes('额度不足')){
              clean.manualMark={level:mark?.level||'severe',tags:['额度不足',...(mark?.tags||[]).slice(0,7)]};
            }else clean.manualMark=mark;
            clean.manualQuotaBlocked=!!clean.manualMark?.tags.includes('额度不足');
            if (Object.prototype.hasOwnProperty.call(clean, 'videoUsage')) {
              delete clean.videoUsage;
              migrated = true;
            }
            if (Object.prototype.hasOwnProperty.call(clean, 'cooldownUntil')) {
              delete clean.cooldownUntil;
              migrated = true;
            }
            const blocked = Number(clean.quotaBlockedUntil);
            if (!Number.isFinite(blocked) || blocked < 0) {
              clean.quotaBlockedUntil = 0;
              migrated = true;
            } else {
              clean.quotaBlockedUntil = blocked;
            }
            if (clean.modelLimited === undefined) {
              clean.modelLimited = false;
              migrated = true;
            } else {
              clean.modelLimited = !!clean.modelLimited;
            }
            return clean;
          }),
        };
        if (!this.data.accounts.some(a => a.id === this.data.activeId)) this.data.activeId = null;
        if (migrated) this.save();
      }
    } catch (err) {
      const broken = `${this.file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.file, broken);
      } catch {}
      this.save();
    }
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), 'utf8');
    try {
      fs.renameSync(temp, this.file);
    } catch {
      try { fs.unlinkSync(temp); } catch {}
      throw new Error('账号配置写入失败，原文件已保留');
    }
  }

  encrypt(value) {
    if (!value) return '';
    try {
      if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
        return `enc:${this.safeStorage.encryptString(String(value)).toString('base64')}`;
      }
    } catch {}
    return `b64:${Buffer.from(String(value), 'utf8').toString('base64')}`;
  }

  decrypt(value) {
    if (!value) return '';
    try {
      if (value.startsWith('enc:')) {
        if (!this.safeStorage) return '';
        return this.safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
      }
      if (value.startsWith('b64:')) return Buffer.from(value.slice(4), 'base64').toString('utf8');
      return String(value);
    } catch {
      return '';
    }
  }

  getSettings() {
    return { ...this.data.settings };
  }

  updateSettings(patch = {}) {
    const previous = this.getSettings();
    if (typeof patch.imageAutoMode==='boolean')this.data.settings.imageAutoMode=patch.imageAutoMode;
    if (typeof patch.autoMode === 'boolean') this.data.settings.autoMode = patch.autoMode;
    if (typeof patch.autoLogin === 'boolean') this.data.settings.autoLogin = patch.autoLogin;
    if (VIEWS.includes(patch.view)) this.data.settings.view = patch.view;
    if (patch.imageConcurrency !== undefined) {
      this.data.settings.imageConcurrency = clampInt(patch.imageConcurrency, 1, 4, this.data.settings.imageConcurrency);
    }
    if (patch.concurrency !== undefined) {
      this.data.settings.concurrency = clampInt(patch.concurrency, 1, 4, this.data.settings.concurrency);
    }
    if (patch.guideMutedOn !== undefined) {
      this.data.settings.guideMutedOn = cleanDateKey(patch.guideMutedOn);
    }
    try { this.save(); } catch (error) {
      this.data.settings = previous;
      throw error;
    }
    return this.getSettings();
  }

  touch(id) {
    const account = this.data.accounts.find(a => a.id === id);
    if (!account) return false;
    account.lastUsedAt = Date.now();
    this.save();
    return true;
  }

  setManualMark(id, value) {
    const account=this.data.accounts.find(a=>a.id===id);
    const manualMark=cleanMark(value);
    if(!account || (value!==null&&!manualMark))return null;
    const before={manualMark:account.manualMark,manualQuotaBlocked:account.manualQuotaBlocked};
    account.manualMark=manualMark;
    account.manualQuotaBlocked=!!manualMark?.tags.includes('额度不足');
    try {this.save();}
    catch(e){Object.assign(account,before);throw e;}
    return {id,manualMark,manualQuotaBlocked:account.manualQuotaBlocked,quotaBlockedUntil:Number(account.quotaBlockedUntil)||0};
  }

  setManualQuota(id, blocked) {
    const account=this.data.accounts.find(a=>a.id===id);
    if(!account||typeof blocked!=='boolean')return null;
    const tags=(account.manualMark?.tags||[]).filter(t=>t!=='额度不足');
    if(blocked)tags.unshift('额度不足');
    return this.setManualMark(id,tags.length?{level:account.manualMark?.level||'severe',tags}:null);
  }

  markVideoQuotaBlocked(id, until, kind='video') {
    const account = this.data.accounts.find(a => a.id === id);
    if (!account) return null;
    const target = Number(until) > 0 ? Number(until) : Date.now() + QUOTA_BLOCK_MS;
    const key=kind==='image'?'imageQuotaBlockedUntil':'quotaBlockedUntil';
    account[key] = Math.max(Number(account[key]) || 0, target);
    account.updatedAt = Date.now();
    this.save();
    return { quotaBlockedUntil: account[key] };
  }

  // Sequence, not completion time: late retrieval of an older video must
  // not replace a newer assessment. Unknown durations do not clear a flag.
  recordDurations(jobs) {
    const latest = new Map();
    for (const job of jobs) {
      if (job?.status !== 'succeeded' || !job.accountId || !(job.seq > 0) ||
          !(job.params?.duration > 0) || !job.outputs?.some(o=>o.duration > 0)) continue;
      if (Number(job.seq) > (latest.get(job.accountId)?.seq || 0)) latest.set(job.accountId,job);
    }
    let changed = false;
    for (const account of this.data.accounts) {
      const job = latest.get(account.id);
      if (!job || Number(job.seq) < (account.durationSeq || 0)) continue;
      const w = job.warnings?.find(item=>item.code === 'DURATION_MISMATCH');
      if (!w && job.outputs.some(o=>!(o.duration > 0))) continue;
      const warning = w ? {jobId:job.id, expectedDuration:w.expectedDuration, actualDuration:w.actualDuration} : null;
      if (account.durationSeq === job.seq && JSON.stringify(account.durationWarning) === JSON.stringify(warning)) continue;
      account.durationSeq = job.seq;
      account.durationWarning = warning;
      changed = true;
    }
    if (changed) this.save();
  }

  markModelLimited(id) {
    const account = this.data.accounts.find(a => a.id === id);
    if (!account) return null;
    account.modelLimited = true;
    account.updatedAt = Date.now();
    this.save();
    return { modelLimited: true };
  }

  getActiveId() {
    return this.data.activeId;
  }

  setActiveId(id) {
    if (id && !this.data.accounts.some(a => a.id === id)) return false;
    this.data.activeId = id || null;
    if (id) {
      const target = this.data.accounts.find(a => a.id === id);
      if (target) target.lastUsedAt = Date.now();
    }
    this.save();
    return true;
  }

  publicAccount(account) {
    return {
      id: account.id,
      email: account.email,
      hasPassword: !!(account.passwordCipher && this.decrypt(account.passwordCipher)),
      hasSecret: !!(account.secretCipher && this.decrypt(account.secretCipher)),
      createdAt: account.createdAt || 0,
      updatedAt: account.updatedAt || 0,
      lastUsedAt: account.lastUsedAt || 0,
      imageQuotaBlockedUntil: Number(account.imageQuotaBlockedUntil) || 0,
      quotaBlockedUntil: Number(account.quotaBlockedUntil) || 0,
      manualQuotaBlocked: account.manualQuotaBlocked === true,
      manualMark: cleanMark(account.manualMark),
      modelLimited: !!account.modelLimited,
      durationWarning: account.durationWarning || null,
    };
  }

  list() {
    return {
      accounts: this.data.accounts.map(a => this.publicAccount(a)),
      activeId: this.data.activeId,
      settings: this.getSettings(),
    };
  }

  getCredentials(id) {
    const account = this.data.accounts.find(a => a.id === id);
    if (!account) return null;
    return {
      id: account.id,
      email: account.email,
      password: this.decrypt(account.passwordCipher),
      secret: this.decrypt(account.secretCipher),
    };
  }

  getSecret(id) {
    const account = this.data.accounts.find(a => a.id === id);
    if (!account) return '';
    return this.decrypt(account.secretCipher);
  }

  upsertEntries(entries) {
    const added = [];
    const updated = [];
    for (const entry of entries) {
      const emailKey = entry.email.trim().toLowerCase();
      const existing = this.data.accounts.find(a => a.email.trim().toLowerCase() === emailKey);
      if (existing) {
        existing.email = entry.email.trim();
        existing.passwordCipher = this.encrypt(entry.password);
        existing.secretCipher = this.encrypt(entry.secret || '');
        existing.updatedAt = Date.now();
        updated.push(existing);
      } else {
        const now = Date.now();
        const account = {
          id: crypto.randomUUID(),
          email: entry.email.trim(),
          passwordCipher: this.encrypt(entry.password),
          secretCipher: this.encrypt(entry.secret || ''),
          createdAt: now,
          updatedAt: now,
          lastUsedAt: 0,
          quotaBlockedUntil: 0,
          modelLimited: false,
        };
        this.data.accounts.push(account);
        added.push(account);
      }
    }
    this.save();
    return {
      added: added.map(a => this.publicAccount(a)),
      updated: updated.map(a => this.publicAccount(a)),
    };
  }

  remove(id) {
    const index = this.data.accounts.findIndex(a => a.id === id);
    if (index < 0) return false;
    this.data.accounts.splice(index, 1);
    if (this.data.activeId === id) this.data.activeId = null;
    this.save();
    return true;
  }
}

module.exports = {
  parseAccountText,
  partitionFor,
  AccountStore,
  looksLikeAccount,
  QUOTA_BLOCK_MS,
};

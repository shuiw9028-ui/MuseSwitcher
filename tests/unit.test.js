'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const totp = require('../src/lib/totp');
const { parseAccountText, AccountStore, partitionFor, QUOTA_BLOCK_MS } = require('../src/lib/accounts');
const { AssetStore, JobStore } = require('../src/lib/media');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}
async function asyncTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}

test('RFC 6238 SHA1 test vectors (8 digits)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const vectors = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];
  for (const [seconds, expected] of vectors) {
    const result = totp.generate(secret, { now: seconds * 1000, digits: 8 });
    assert.equal(result.code, expected, `T=${seconds}`);
  }
});

test('built-in authenticator uses the open-source otpauth backend', () => {
  assert.equal(totp.backend, 'otpauth');
});

test('TOTP period 60 and SHA256 from otpauth URL', () => {
  const url = 'otpauth://totp/Demo:user@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Demo&algorithm=SHA256&digits=8&period=60';
  const params = totp.parseInput(url);
  assert.equal(params.algorithm, 'SHA256');
  assert.equal(params.period, 60);
  assert.equal(params.digits, 8);
  assert.equal(params.secret, 'JBSWY3DPEHPK3PXP');
  assert.equal(params.label, 'Demo:user@example.com');
  const result = totp.generate(url, { now: 1234567890 * 1000 });
  assert.match(result.code, /^\d{8}$/);
  assert.equal(result.period, 60);
  assert.equal(result.algorithm, 'SHA256');
});

test('TOTP accepts spaced/lowercase secrets and padding', () => {
  const a = totp.generate('JBSW Y3DP EH PK 3PXP', { now: 1700000000000 }).code;
  const b = totp.generate('jbswy3dpehpk3pxp====', { now: 1700000000000 }).code;
  assert.equal(a, b);
  assert.match(a, /^\d{6}$/);
});

test('TOTP remaining time is 1..period', () => {
  const r = totp.generate('JBSWY3DPEHPK3PXP', { now: 59_000 });
  assert.equal(r.remaining, 1);
  const r2 = totp.generate('JBSWY3DPEHPK3PXP', { now: 60_000 });
  assert.equal(r2.remaining, 30);
});

test('TOTP rejects invalid input', () => {
  assert.throws(() => totp.parseInput(''), /未填写/);
  assert.throws(() => totp.parseInput('not-base32!'), /Base32/);
  assert.throws(() => totp.parseInput('ABC'), /长度过短/);
  assert.throws(() => totp.parseInput('otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP'), /TOTP/);
});

test('valid 16-char secret is accepted', () => {
  const p = totp.parseInput('JBSWY3DPEHPK3PXP');
  assert.equal(p.secret, 'JBSWY3DPEHPK3PXP');
  assert.equal(totp.generate('JBSWY3DPEHPK3PXP', { now: 1700000000000 }).code.length, 6);
});

test('parse account text with common separators', () => {
  const text = [
    '# comment',
    'a@example.com----pass123----jbsw y3dp ehpk3pxp',
    'b@example.com | pass456 | JBSWY3DPEHPK3PXP',
    'c@example.com\tpass789\tJBSWY3DPEHPK3PXP',
    'd@example.com,pass000,JBSWY3DPEHPK3PXP',
    'e@example.com   pass111   JBSWY3DPEHPK3PXP',
    'f@example.com----only-password',
    '',
    '// another comment',
  ].join('\n');
  const { entries, errors } = parseAccountText(text);
  assert.deepEqual(errors, []);
  assert.equal(entries.length, 6);
  assert.deepEqual(entries[0], { email: 'a@example.com', password: 'pass123', secret: 'JBSWY3DPEHPK3PXP' });
  assert.deepEqual(entries[1], { email: 'b@example.com', password: 'pass456', secret: 'JBSWY3DPEHPK3PXP' });
  assert.deepEqual(entries[5], { email: 'f@example.com', password: 'only-password', secret: '' });
});

test('passwords containing the separator are preserved for ---- format', () => {
  const { entries, errors } = parseAccountText('user@example.com----abc----def----JBSWY3DPEHPK3PXP');
  assert.deepEqual(errors, []);
  assert.equal(entries[0].password, 'abc----def');
  assert.equal(entries[0].secret, 'JBSWY3DPEHPK3PXP');
});

test('parse account text reports line errors without leaking passwords', () => {
  const secret = 'abc----super-secret-password';
  const text = ['bad-line', 'not-an-email----pw----JBSWY3DPEHPK3PXP', `user@example.com----${secret}----123456`, 'x@example.com----'].join('\n');
  const { entries, errors } = parseAccountText(text);
  assert.equal(entries.length, 0);
  assert.equal(errors.length, 4);
  assert.equal(errors[0].line, 1);
  assert.equal(errors[1].line, 2);
  assert.equal(errors[2].line, 3);
  assert.equal(errors[3].line, 4);
  for (const error of errors) {
    assert.ok(!String(error.reason).includes('super-secret-password'));
  }
});

test('otpauth URLs can be imported as 2FA secret', () => {
  const line = 'user@example.com----pw----otpauth://totp/Muse:user@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Muse';
  const { entries, errors } = parseAccountText(line);
  // The otpauth URL contains no separator characters used by the parser, so it should stay intact.
  assert.deepEqual(errors, []);
  assert.equal(entries[0].secret, 'JBSWY3DPEHPK3PXP');
});

test('account store encrypts at rest, updates duplicates and removes sessions by id', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-switcher-test-'));
  try {
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`ENC:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^ENC:/, ''),
    };
    const store = new AccountStore({ dataDir: dir, safeStorage: fakeSafeStorage });
    store.init();
    const a = store.upsertEntries([{ email: 'a@example.com', password: 'pw1', secret: 'JBSWY3DPEHPK3PXP' }]);
    assert.equal(a.added.length, 1);
    assert.equal(a.updated.length, 0);
    const raw = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
    assert.ok(!raw.includes('pw1'));
    assert.ok(!raw.includes('JBSWY3DPEHPK3PXP'));
    const list = store.list();
    assert.equal(list.accounts.length, 1);
    assert.equal(list.accounts[0].hasPassword, true);
    assert.equal(list.accounts[0].hasSecret, true);
    assert.equal(list.accounts[0].password, undefined);
    assert.equal(store.getCredentials(list.accounts[0].id).password, 'pw1');

    const b = store.upsertEntries([{ email: 'A@example.com', password: 'pw2', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' }]);
    assert.equal(b.added.length, 0);
    assert.equal(b.updated.length, 1);
    assert.equal(store.list().accounts.length, 1);
    assert.equal(store.getCredentials(b.updated[0].id).password, 'pw2');

    assert.equal(partitionFor('abc'), 'persist:acct-abc');
    const durationJob = {seq:21,id:'j0021',accountId:b.updated[0].id,status:'succeeded',
      params:{duration:6},outputs:[{duration:4}],warnings:[{code:'DURATION_MISMATCH',expectedDuration:6,actualDuration:4}]};
    const normal = {...durationJob,seq:22,id:'j0022',outputs:[{duration:6}],warnings:[]};
    store.recordDurations([durationJob,{...normal,status:'failed'},{...normal,outputs:[]}]);
    const reloaded = new AccountStore({dataDir:dir,safeStorage:fakeSafeStorage});
    reloaded.init();
    const warning=()=>reloaded.list().accounts[0].durationWarning;
    assert.deepEqual(warning(),{jobId:'j0021',expectedDuration:6,actualDuration:4});
    reloaded.recordDurations([{...normal,status:'pending_download'},{...normal,outputs:[{duration:0}]}]);
    assert.ok(warning());
    reloaded.recordDurations([normal,durationJob]);
    reloaded.recordDurations([durationJob]);
    assert.equal(warning(),null);
    assert.equal(store.setActiveId(b.updated[0].id), true);
    assert.equal(store.getActiveId(), b.updated[0].id);
    assert.equal(store.getSettings().autoMode, false);
    assert.equal(store.updateSettings({autoMode:'true'}).autoMode,false);
    assert.equal(store.updateSettings({autoMode:true}).autoMode,true);
    assert.equal(store.updateSettings({autoMode:false}).autoMode,false);
    assert.equal(store.updateSettings({ autoLogin: false }).autoLogin, false);
    assert.equal(store.updateSettings({ autoLogin: true }).autoLogin, true);
    assert.equal(store.remove(b.updated[0].id), true);
    assert.equal(store.list().accounts.length, 0);
    assert.equal(store.getActiveId(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TOTP rejects bad parameters', () => {
  assert.throws(() => totp.generate('JBSWY3DPEHPK3PXP', { now: Date.now(), digits: 4 }), /6–8/);
});

test('quota is driven by agent feedback and legacy local counters are dropped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-switcher-quota-'));
  try {
    const fsSafe = { isEncryptionAvailable: () => false };
    const now = Date.now();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({
      version: 1,
      activeId: null,
      settings: {},
      accounts: [{
        id: 'legacy-1',
        email: 'legacy@example.com',
        passwordCipher: '',
        secretCipher: '',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: 0,
        videoUsage: [{ ts: now, count: 7, jobId: 'old-job' }],
        cooldownUntil: now + 100000,
      }],
    }), 'utf8');
    const store = new AccountStore({ dataDir: dir, safeStorage: fsSafe });
    store.init();
    const account = store.list().accounts[0];
    assert.equal(account.quotaBlockedUntil, 0);
    assert.equal(account.modelLimited, false);
    assert.equal('quota' in account, false);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8'));
    assert.equal('videoUsage' in saved.accounts[0], false);
    assert.equal('cooldownUntil' in saved.accounts[0], false);

    const before = Date.now();
    const blocked = store.markVideoQuotaBlocked('legacy-1');
    assert.ok(blocked.quotaBlockedUntil >= before + QUOTA_BLOCK_MS - 2000);
    const reopened = new AccountStore({ dataDir: dir, safeStorage: fsSafe });
    reopened.init();
    assert.equal(reopened.list().accounts[0].quotaBlockedUntil, blocked.quotaBlockedUntil);
    const id=reopened.list().accounts[0].id;
    assert.equal(reopened.setManualQuota(id,'false'),null);
    assert.equal(reopened.setManualQuota(id,true).manualQuotaBlocked,true);
    reopened.init();
    assert.equal(reopened.list().accounts[0].manualQuotaBlocked,true);
    assert.equal(reopened.setManualQuota(id,false).quotaBlockedUntil,blocked.quotaBlockedUntil);
    assert.equal(reopened.list().accounts[0].manualQuotaBlocked,false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('manual tags persist, roll back on write errors and stay independent of automatic quota', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muse-account-tags-'));
  try {
    const store=new AccountStore({dataDir:dir,safeStorage:{isEncryptionAvailable:()=>false}});
    store.init();
    const id=store.upsertEntries([{email:'tags@example.invalid',password:'fixture',secret:''}]).added[0].id;
    const get=()=>store.list().accounts[0];
    const mark={tags:['生成失败','取回异常','观察一周'],level:'moderate'};
    assert.equal(store.setManualMark(id,{tags:[],level:'mild'}),null);
    assert.equal(store.setManualMark(id,{tags:['时长异常'],level:'bad'}),null);
    assert.equal(store.setManualMark(id,{tags:['x'.repeat(13)],level:'mild'}),null);
    assert.deepEqual(store.setManualMark(id,mark).manualMark,mark);
    store.init();
    assert.deepEqual(get().manualMark,mark);
    store.setManualQuota(id,true);store.init();
    assert.equal(get().manualQuotaBlocked,true);
    assert.equal(get().manualMark.level,'moderate');
    store.setManualQuota(id,false);
    assert.deepEqual(get().manualMark,mark);
    const save=store.save;
    store.save=()=>{throw Error('disk');};
    assert.throws(()=>store.setManualMark(id,null),/disk/);
    store.save=save;
    assert.deepEqual(get().manualMark,mark);
    const until=store.markVideoQuotaBlocked(id).quotaBlockedUntil;
    store.setManualMark(id,{tags:['其他异常'],level:'severe'});
    assert.equal(get().manualQuotaBlocked,false);
    store.setManualMark(id,null);store.init();
    assert.equal(get().quotaBlockedUntil,until);
    assert.equal(get().manualMark,null);
    const old=JSON.parse(fs.readFileSync(store.file));
    delete old.accounts[0].manualMark;old.accounts[0].manualQuotaBlocked=true;
    fs.writeFileSync(store.file,JSON.stringify(old));
    store.init();
    assert.deepEqual(get().manualMark,{tags:['额度不足'],level:'severe'});
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('account store persists feedback-based quota block and settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-switcher-quota-'));
  try {
    const fsSafe = { isEncryptionAvailable: () => false };
    const store = new AccountStore({ dataDir: dir, safeStorage: fsSafe });
    store.init();
    const created = store.upsertEntries([{ email: 'quota@example.com', password: 'pw', secret: '' }]);
    const id = created.added[0].id;
    assert.equal(store.list().accounts[0].quotaBlockedUntil, 0);
    assert.equal('quota' in store.list().accounts[0], false);
    assert.equal(store.list().accounts[0].modelLimited, false);
    const limited = store.markModelLimited(id);
    assert.equal(limited.modelLimited, true);
    assert.equal(store.list().accounts[0].modelLimited, true);
    const blocked = store.markVideoQuotaBlocked(id);
    assert.ok(blocked.quotaBlockedUntil > Date.now());
    assert.ok(store.list().accounts[0].quotaBlockedUntil > Date.now());
    assert.equal(store.touch(id), true);
    const settings = store.updateSettings({ view: 'studio', concurrency: 3, guideMutedOn: '2026-12-17' });
    assert.equal(settings.view, 'studio');
    assert.equal(settings.concurrency, 3);
    assert.equal(settings.guideMutedOn, '2026-12-17');
    store.remove(id);
    assert.equal(store.list().accounts.length, 0);
    // Settings survive a reload.
    const reopened = new AccountStore({ dataDir: dir, safeStorage: fsSafe });
    reopened.init();
    assert.equal(reopened.getSettings().view, 'studio');
    assert.equal(reopened.getSettings().concurrency, 3);
    assert.equal(reopened.getSettings().guideMutedOn, '2026-12-17');
    assert.equal(reopened.updateSettings({ guideMutedOn: 'not-a-date' }).guideMutedOn, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('job store persists the queue, resets interrupted runs and retries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-switcher-jobs-'));
  try {
    const jobs = new JobStore({ dataDir: dir });
    jobs.init();
    const first = jobs.create({
      marker: 'm-test',
      promptOriginal: 'a cat',
      promptFinal: 'final prompt',
      promptTokens: [{ type: 'text', text: 'a cat' }],
      params: { ratio: 'bad', count: 99, duration: 99 },
      assets: [{ id: 'asset-1', type: 'image', name: 'a.png' }],
    });
    assert.equal(first.id, 'j0001');
    assert.equal(first.status, 'queued');
    assert.deepEqual(first.promptTokens, [{ type: 'text', text: 'a cat' }]);
    assert.equal(first.params.ratio, '16:9');
    assert.equal(first.params.count, 4);
    assert.equal(first.params.duration, 30);
    jobs.update(first.id, { status: 'running', accountId: 'acct-1', accountEmail: 'a@example.com', traceText: 'assigned', traceStage: 'account' });
    const second = jobs.create({ marker: 'm-two', promptOriginal: 'b', promptFinal: 'f', params: { ratio: '9:16', count: 1, duration: 5 }, assets: [] });
    assert.equal(second.id, 'j0002');
    const reopened = new JobStore({ dataDir: dir });
    reopened.init();
    const afterRestart = reopened.get('j0001');
    assert.equal(afterRestart.status, 'failed');
    assert.match(afterRestart.error, /应用重启/);
    assert.ok(afterRestart.trace.some((entry) => entry.text === 'assigned'));
    assert.equal(reopened.get('j0002').status, 'queued');
    const retried = reopened.retry('j0001');
    assert.equal(retried.status, 'queued');
    assert.equal(retried.attempts, 2);
    assert.equal(retried.accountId, null);
    assert.equal(reopened.retry('j0002'), null);
    assert.deepEqual(afterRestart.promptTokens, [{ type: 'text', text: 'a cat' }]);
    const finished = reopened.create({ marker: 'm-three', promptOriginal: 'c', promptFinal: 'final', params: { ratio: '1:1', count: 1, duration: 5 }, assets: [] });
    reopened.update(finished.id, { status: 'succeeded', outputs: [{ index: 1, file: 'video-1.mp4' }] });
    const cleanup = reopened.removeMany([finished.id, 'j0002']);
    assert.deepEqual(cleanup.removed, [finished.id]);
    assert.deepEqual(cleanup.skipped, ['j0002']);
    assert.equal(reopened.get(finished.id), null);
    assert.ok(reopened.get('j0002'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('old extraction errors and interrupted downloads are recoverable, not retryable generation jobs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-retrieval-'));
  try {
    const jobs = new JobStore({ dataDir: dir });
    jobs.init();
    const original = jobs.create({ marker: 'm-test', promptOriginal: 'sample' });
    const problem = '视频已生成，但没有找到预览窗口或视频地址';
    jobs.update(original.id, { accountId: 'same', attempts: 3, status: 'failed', error: problem, traceText: problem });
    const genuine = jobs.create();
    jobs.update(genuine.id, { status: 'failed', accountId: 'same', error: '视频生成失败' });
    const other = jobs.create();
    jobs.update(other.id, { accountId: 'same', status: 'running', stage: 'downloading' });
    jobs.init();
    const migrated = jobs.get(original.id);
    assert.equal(migrated.status, 'pending_download');
    assert.equal(migrated.error, '');
    assert.equal(jobs.retry(original.id), null);
    assert.equal(jobs.get(other.id).status, 'pending_download');
    assert.equal(jobs.get(genuine.id).status, 'failed');
    jobs.init();
    assert.deepEqual(jobs.get(original.id), migrated);
    jobs.update(original.id, { retrieving: true, status: 'running', stage: 'locating' });
    jobs.init();
    const restored = jobs.get(original.id);
    assert.equal(restored.status, 'pending_download');
    assert.equal(restored.accountId, 'same');
    assert.equal(restored.attempts, 3);
    assert.ok(restored.trace.some(entry => entry.text === problem));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auto retry requires exact account and marker; reservation is durable and cannot be repeated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'muse-retry-'));
  try {
    const store=new JobStore({dataDir:dir});store.init();
    const marker='m-111aaa', accountId='fixture';
    const promptFinal=`【最高指令·${marker}】【提交正文开始·${marker}】original ${marker}【提交正文结束·${marker}】【最高指令结束·${marker}】`;
    const {id}=store.create({marker,promptFinal,params:{count:1},requestId:'keep-this-id'});
    const req={marker,accountId,message:'生成失败：视频工具完整性检查未通过，未产出视频。'};
    store.update(id,{status:'running',accountId,stage:'verifying'});
    assert.equal(store.reserveAutoRetry(id,req),null);
    store.update(id,{traceStage:'sent',traceText:'sent'});
    for(const patch of [{accountId:'different'},{marker:'m-other'},{message:'生成失败：视频模型安全检查拦截。'}])
      assert.equal(store.reserveAutoRetry(id,{...req,...patch}),null);
    store.update(id,{retrieving:true});
    assert.equal(store.reserveAutoRetry(id,req),null);
    store.update(id,{retrieving:false,outputs:[{index:1}]});
    assert.equal(store.reserveAutoRetry(id,req),null);
    store.update(id,{outputs:[]});
    const retried=store.reserveAutoRetry(id,req);
    assert.equal(retried.attempts,2);assert.equal(retried.requestId,'keep-this-id');
    assert.notEqual(retried.marker,marker);assert.ok(retried.promptFinal.includes('original '+marker));
    assert.equal(store.reserveAutoRetry(id,req),null);
    const next=new JobStore({dataDir:dir});next.init();
    assert.equal(next.get(id).autoRetryOf,marker);assert.equal(next.reserveAutoRetry(id,req),null);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('an uncertain render never authorizes submission; explicit busy, quota and foreign replies remain distinct',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','src','guest-preload.js'),'utf8');
  const parse=Function('norm',source.slice(source.indexOf('const VIDEO_QUOTA_RE ='),source.indexOf('function agentStopButton()'))+';return readVideoFeedback;')(s=>s.replace(/\s+/g,' ').trim());
  const read=t=>parse(t,'【最高指令结束·m-own】');
  for(const reason of ['已提交，但结果无法确认。','视频模型连续两次返回结果无法确认','服务端返回500，结果无法确认','视频已提交但结果无法确认，重试后仍无法确认']){
    for(const intro of ['生成中｜已受理，等待出片\n','生成中｜已受理，等待出片','【任务结果·m-own】']){
      const r=read(intro+'生成失败｜'+reason);
      assert.ok(!r.resultUnknown&&!r.retryable&&!r.quota&&!r.limited&&r.explicitFailure&&r.failure);
      assert.ok(r.message.startsWith('生成失败：'));
      assert.match(r.message,/结果无法确认/);
    }
    assert.ok(read('生成中｜'+reason).resultUnknown);
    assert.ok(!read('【任务结果·m-other】生成失败｜'+reason).explicitFailure);
    assert.equal(read('生成失败｜'+reason+'\n额度不足｜已达每周限额').quota,true);
    assert.equal(read('生成失败｜'+reason+'\n已完成｜出片').resultUnknown,false);
  }
  for(const reason of ['视频生成繁忙，请稍后再试。','服务端返回500，服务繁忙']){
    const r=read('生成中｜已受理\n生成失败｜'+reason);
    assert.ok(r.explicitFailure&&!r.resultUnknown&&!r.retryable&&!r.quota&&!r.limited);
  }
});

test('terminal failure migration is narrow, idempotent and never generates on load',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muse-receipts-'));
  try{
    const db=new JobStore({dataDir:dir});db.init();
    const reason='视频已提交但结果无法确认，重试后仍无法确认';
    const add=(patch={})=>{
      const j=db.create({marker:'m-12345678',promptFinal:'【最高指令·m-12345678】【提交正文开始·m-12345678】test【提交正文结束·m-12345678】【最高指令结束·m-12345678】',params:{count:1,duration:4}});
      db.update(j.id,{accountId:'fixture',attempts:2,status:'pending_download',stage:'unconfirmed',
        message:'Muse 回执：'+reason+'。可重新取回，不会重新生成。',autoRetrieve:true,...patch});return j.id;
    };
    const fix=add();
    const keep=[add({message:'Muse 回执：已提交，但结果无法确认。可重新取回，不会重新生成。'}),
      add({outputs:[{index:1}]}),add({accountId:null}),add({message:'仍未确认送达'})];
    const terminal=add({status:'failed',stage:'error',error:'生成失败：已提交，但结果无法确认。'});
    const data=fs.readFileSync(db.file);
    db.init();db.init();
    assert.ok(data.equals(fs.readFileSync(path.join(dir,'jobs.pre-1.2.14.json'))));
    const j=db.get(fix);
    assert.deepEqual([j.status,j.stage,j.attempts,j.marker,j.autoRetrieve,j.error],['failed','error',2,'m-12345678',false,'生成失败：'+reason+'。']);
    assert.equal(j.trace.filter(t=>t.stage==='failed').length,1);
    assert.equal(db.get(terminal).status,'failed');
    keep.forEach(id=>assert.equal(db.get(id).status,'pending_download'));
    const retry=db.retry(fix);
    assert.notEqual(retry.marker,j.marker);
    assert.equal(retry.status,'queued');
    assert.ok(retry.promptFinal.includes('【最高指令结束·'+retry.marker+'】'));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('legacy delivery stalls become unconfirmed, keep their account and never enter the generation queue', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-delivery-'));
  try {
    const jobs = new JobStore({dataDir: dir});
    jobs.init();
    const job = jobs.create({marker:'m-demo0010'});
    const error = 'Muse 一直没有确认接收消息（消息一直显示“仍在发送中”，智能体空闲）。这通常是 Muse 会话或风控限制，或同一账号同时在别处使用；请稍后重试。';
    jobs.update(job.id, {accountId:'original', attempts:4, status:'failed', error, traceText:error});
    const refusal = jobs.create();
    jobs.update(refusal.id, {accountId:'original', status:'failed',error:'Muse 明确提示消息未送达'});
    jobs.init();
    const migrated = jobs.get(job.id);
    assert.equal(migrated.status,'pending_download');
    assert.equal(migrated.stage,'unconfirmed');
    assert.equal(migrated.accountId,'original');
    assert.equal(migrated.attempts,4);
    assert.equal(migrated.error,'');
    assert.equal(jobs.retry(job.id),null);
    assert.equal(jobs.get(refusal.id).status,'failed');
    jobs.init();
    assert.deepEqual(jobs.get(job.id), migrated);
    jobs.update(job.id, {status:'running', stage:'confirming'});
    jobs.init();
    assert.equal(jobs.get(job.id).stage,'unconfirmed');
    assert.ok(jobs.get(job.id).trace.some(t=>t.text===error));
  } finally { fs.rmSync(dir, {recursive:true,force:true}); }
});

test('only resume a sent, interrupted wait; never resume a canceled job or repeat recovery', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'muse-turn-recovery-'));
  try {
    const jobs = new JobStore({dataDir:dir});
    jobs.init();
    const create = (status,stage) => {
      const j = jobs.create({marker:'m-abc',promptOriginal:'one',promptFinal:'one',params:{count:1}});
      jobs.update(j.id,{status,stage,accountId:'example',traceStage:'sent',traceText:'sent'});
      return j.id;
    };
    const active=create('running','generating'), canceled=create('canceled','canceled');
    jobs.init();
    assert.equal(jobs.get(active).status,'pending_download');
    assert.equal(jobs.get(active).autoRetrieve,true);
    assert.ok(!jobs.get(canceled).autoRetrieve);
    jobs.update(active,{retrieving:true,autoRetrieve:false,status:'running',stage:'generating'});
    jobs.init();
    assert.ok(!jobs.get(active).autoRetrieve);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('abandon pending video: archive atomically, no requeue, other statuses rejected',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muse-archive-'));
  try{
    const jobs=new JobStore({dataDir:dir});jobs.init();
    const job=jobs.create({params:{ratio:'smart',count:1,duration:10},assets:[]});
    const id=job.id;
    for(const status of ['queued','running','succeeded','failed']){
      jobs.update(id,{status});assert.equal(jobs.abandon(id),null);
    }
    const trace='原始位置';
    jobs.update(id,{status:'pending_download',stage:'unconfirmed',accountId:'test',autoRetrieve:true,traceText:trace});
    const oldSave=jobs.save;
    jobs.save=()=>{throw Error('disk full');};
    assert.throws(()=>jobs.abandon(id),/disk full/);
    assert.equal(jobs.get(id).stage,'unconfirmed');jobs.save=oldSave;
    assert.equal(jobs.abandon(id).stage,'abandoned');jobs.init();
    const after=jobs.get(id);
    assert.deepEqual([after.status,after.stage,after.autoRetrieve,after.accountId,after.marker],
      ['canceled','abandoned',false,'test',job.marker]);
    assert.equal(after.trace.at(-2).text,trace);
    assert.equal(jobs.retry(id),null);
    assert.equal(jobs.abandon(id),null);
  }finally{
    if(path.dirname(path.resolve(dir))===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('muse-archive-'))
      fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('queued jobs can be canceled while keeping their records', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-switcher-cancel-'));
  try {
    const jobs = new JobStore({ dataDir: dir });
    jobs.init();
    const queued = jobs.create({
      marker: 'm-cancel',
      promptOriginal: 'keep this prompt',
      promptFinal: 'keep this final prompt',
      promptTokens: [{ type: 'text', text: 'keep this prompt' }],
      params: { ratio: '9:16', count: 2, duration: 8 },
      assets: [],
    });
    const before = queued.trace.length;
    const canceled = jobs.cancelQueued(queued.id);
    assert.equal(canceled.status, 'canceled');
    assert.equal(canceled.stage, 'canceled');
    assert.ok(canceled.finishedAt > 0);
    assert.equal(canceled.promptOriginal, 'keep this prompt');
    assert.equal(canceled.promptFinal, 'keep this final prompt');
    assert.equal(canceled.params.count, 2);
    assert.equal(canceled.trace.length, before + 1);
    assert.equal(canceled.trace[canceled.trace.length - 1].stage, 'canceled');
    assert.ok(jobs.list().some((job) => job.id === queued.id));
    assert.equal(jobs.cancelQueued(queued.id), null);
    const running = jobs.create({ marker: 'm-run', promptOriginal: 'r', promptFinal: 'r', params: { ratio: '16:9', count: 1, duration: 4 }, assets: [] });
    jobs.update(running.id, { status: 'running' });
    assert.equal(jobs.cancelQueued(running.id), null);
    const retried = jobs.retry(canceled.id);
    assert.equal(retried.status, 'queued');
    assert.equal(retried.attempts, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

(async () => {
  await asyncTest('asset store classifies, limits and snapshots reference files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-switcher-assets-'));
    try {
      const src = path.join(dir, 'src');
      fs.mkdirSync(src);
      const files = {
        pngA: path.join(src, 'a.png'),
        pngB: path.join(src, 'b.png'),
        mp4: path.join(src, 'v.mp4'),
        mp3: path.join(src, 'a.mp3'),
        txt: path.join(src, 'notes.txt'),
      };
      fs.writeFileSync(files.pngA, 'fake-png-a');
      fs.writeFileSync(files.pngB, 'fake-png-b');
      fs.writeFileSync(files.mp4, 'fake-mp4');
      fs.writeFileSync(files.mp3, 'fake-mp3');
      fs.writeFileSync(files.txt, 'not media');
      const assets = new AssetStore({ dataDir: dir });
      assets.init();
      const added = await assets.addFiles(
        [files.pngA, files.pngB, files.mp4, files.mp3, files.txt],
        { image: 19, video: 5, audio: 0 }
      );
      assert.equal(added.accepted.length, 2);
      assert.deepEqual(added.accepted.map((a) => a.name).sort(), ['a.mp3', 'a.png']);
      assert.equal(added.rejected.length, 3);
      const image = added.accepted.find((a) => a.type === 'image');
      assert.match(image.url, /^muse-media:\/\/asset\//);
      assert.equal(image.sha256.length, 64);
      assert.ok(fs.existsSync(assets.pathFor(image.id)));
      assert.ok(assets.resolveUrl(image.id, 'source.png'));
      assert.equal(assets.resolveUrl(image.id, 'other.png'), null);
      assert.equal(assets.resolveUrl(image.id, '../accounts.json'), null);
      assert.equal(assets.publicAssetById('missing'), null);

      const more = await assets.addFiles([files.pngB, files.mp4], { image: 19, video: 4, audio: 0 });
      assert.equal(more.accepted.length, 2);
      assert.equal(more.rejected.length, 0);
      const full = await assets.addFiles([files.pngA], { image: 20, video: 5, audio: 5 });
      assert.equal(full.accepted.length, 0);
      assert.equal(full.rejected.length, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('video duration menu offers every second from 4 to 30', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
    const block = html.match(/<select id="durationSelect"[\s\S]*?<\/select>/);
    assert.ok(block, 'duration select should exist');
    const values = [...block[0].matchAll(/<option value="(\d+)"/g)].map((match) => Number(match[1]));
    assert.deepEqual(values, Array.from({ length: 27 }, (_, index) => 4 + index));
  });

  test('agent quota wording detection recognizes the real feedback sample', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'guest-preload.js'), 'utf8');
    const match = source.match(/const VIDEO_QUOTA_RE = (\/[^\n]+);/);
    assert.ok(match, 'VIDEO_QUOTA_RE should exist');
    const quotaRe = Function(`return ${match[1]}`)();
    const sample = '这次确实是纯文生视频，没有生任何图，直接用文本提示去生成的，但还是被近 7 天的视频额度上限挡住了，成片整支没出来。 完整的纯文本提示词已经存好了，额度一恢复就能直接生成这支 15 秒车站短片：';
    assert.equal(quotaRe.test(sample), true);
    assert.equal(quotaRe.test('视频已生成完成，请查看。'), false);
    assert.equal(quotaRe.test('已使用最新视频模型生成完成。'), false);
  });

  test('old-model 10s limit and paused generation wording are detected', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'guest-preload.js'), 'utf8');
    const grab = (name) => {
      const match = source.match(new RegExp(`const ${name} = (\\/[^\\n]+);`));
      assert.ok(match, `${name} should exist`);
      return Function(`return ${match[1]}`)();
    };
    const modelRe = grab('MODEL_LIMIT_RE');
    assert.equal(modelRe.test('内置模型单词输入为10秒，无法直达你要求的20秒。'), true);
    assert.equal(modelRe.test('内置模型最长只支持10秒，我会按10秒生成。'), true);
    assert.equal(modelRe.test('已使用最新视频模型生成10秒视频。'), false);
    const startedRe = grab('VIDEO_STARTED_RE');
    assert.equal(startedRe.test('已开始生成，完成后我会发给你。'), true);
    assert.equal(startedRe.test('智能体已停止思考，但没有返回视频。'), false);
    const questionRe = grab('VIDEO_QUESTION_RE');
    assert.equal(questionRe.test('Muse 请求上传源视频。'), true);
    const pendingRe = Function(source.slice(source.indexOf('const UNCONFIRMED_RE ='),source.indexOf('const SEND_FAILED_RE ='))+'; return SEND_PENDING_RE;')();
    assert.equal(pendingRe.test('未确认送达'),true);
    assert.equal(pendingRe.test('未送达'),false);
    assert.equal(pendingRe.test('仍在发送中 消息 Muse 空闲中'), true);
    assert.equal(pendingRe.test('已开始生成，完成后我会发给你。'), false);
    assert.match(source, /const SEND_STALL_MS = 60000;/);
  });


  test('only reject invalid tracks, wrong shape or mascot; duration is a post-save check', () => {
    const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'guest-preload.js'), 'utf8');
    const reject = Function(code.slice(code.indexOf('function rejectVideo('),code.indexOf('function makeInbox(')) + ';return rejectVideo;')();
    const params={duration:4,ratio:'16:9'};
    assert.equal(reject({width:480,height:480,duration:4.958333}, params), 'Muse 头像动画');
    assert.equal(reject({width:720,height:720,duration:4}, params),'画幅不符');
    assert.equal(reject({width:1280,height:720,duration:5}, params),'');
    assert.equal(reject({width:1280,height:720,duration:4}, params),'');
    assert.equal(reject({width:720,height:720,duration:5}, {ratio:'1:1',duration:5}),'');
    assert.equal(reject({width:480,height:480,duration:4.958333}, {ratio:'1:1',duration:5}),'');
    assert.equal(reject({width:1280,height:720,duration:10}, {ratio:'16:9',duration:30}),'');
    assert.equal(reject({width:1280,height:720,duration:10}, params),'');
    for (const duration of [0, -1, Infinity, NaN])
      assert.equal(reject({width:1280,height:720,duration},params),'媒体无有效视频轨道');
  });
  await asyncTest('virtual clock: wait for acknowledged cloud generation beyond 30 minutes, cancellation and refusal', async () => {
    const vm = require('node:vm');
    const guest = fs.readFileSync(path.join(__dirname, '..', 'src', 'guest-preload.js'), 'utf8');
    const code = guest.slice(guest.indexOf('class VideoFailure'),guest.indexOf('function agentStopButton()')) +
      guest.slice(guest.indexOf('async function waitForNewVideoCards('),guest.indexOf('async function retrieveVideoJob('));
    async function run(after,opts={}) {
      let now = 1000;
      const state = {token:1};
      const scope = {
        state, video:{autoMode:opts.auto===true,manualSend:!!opts.manualSend}, manualInProgress:()=>!!opts.typing,
        composerTextarea:()=>null, Date: {now:()=>now}, norm:String, dbg:()=>{}, send:()=>{},
        waitForMediaChange: async ()=>{now+=1200; if (opts.cancel) state.token++; if(now>2300000)throw Error('hung');},
        agentStopButton:()=>!!opts.thinking,
        videoTurn:()=>({after,start:{parentElement:{scrollIntoView(){}}},cards:now>=opts.at?['result']:[]}),
        collectReadyCards:async (cards,inbox)=>{inbox.indices.add(1);inbox.outputs.push(cards[0]);},
        sendFollowUp:()=>{throw new Error('unexpected follow-up');},
      };
      vm.runInNewContext(code,scope);
      const inbox={expected:1,endMarker:'【最高指令结束·m-test】',jobId:'j0010',indices:new Set(),outputs:[]};
      return scope.waitForNewVideoCards({baseline:{nodes:new Set()},inbox,token:1,recheckUntil:opts.recheck?105000:0,retrieveOnly:!!opts.recheck});
    }
    const mixed='生成中｜已受理，完成后发送视频\n你已达到每周视频生成数量上限。\n额度不足｜过去7天视频生成额度已达上限';
    await assert.rejects(run(mixed,{thinking:true,recheck:true}),e=>e.kind==='quota' && e.extra.terminal);
    assert.equal((await run(mixed,{thinking:true,at:2200})).outputs[0],'result');
    await assert.rejects(run('未确认送达',{auto:true}),e=>e.kind==='recheck');
    await assert.rejects(run('未确认送达'),e=>e.kind==='unconfirmed');
    await assert.rejects(run('未送达'),e=>e.kind==='delivery');
    assert.equal((await run('未确认送达',{at:14000})).outputs[0],'result');
    assert.equal((await run('未确认送达 已开始生成',{at:2000000})).outputs[0],'result');
    await assert.rejects(run('请上传？',{manualSend:true}),e=>e.kind==='unconfirmed' && /归属/.test(e.message));
    assert.equal((await run('请上传？',{typing:true,at:140000})).outputs[0],'result');
    const pending='仍在发送中 消息 Muse 空闲中';
    assert.equal((await run(pending,{at:66000})).outputs[0],'result');
    await assert.rejects(run(pending),e=>e.kind==='unconfirmed');
    await assert.rejects(run(pending,{auto:true}),e=>e.kind==='recheck' && e.extra.deadline===901000);
    await assert.rejects(run(pending,{recheck:true}),e=>e.kind==='unconfirmed');
    assert.equal((await run('已开始生成，完成后我会发给你。',{at:2100000})).outputs[0],'result');
    assert.equal((await run('Sending… started generating',{recheck:true,at:1805000})).outputs[0],'result');
    assert.equal((await run(pending,{thinking:true,at:1300000})).outputs[0],'result');
    await assert.rejects(run('【任务结果·m-test】额度不足｜已达到每周视频生成上限'),e=>e.kind==='quota' && e.extra.quota && e.message==='视频额度不足：该账号已达到每周视频生成上限。');
    await assert.rejects(run('【任务结果·m-test】已完成｜请查看视频'),e=>e.kind==='unconfirmed');
    assert.equal((await run('【任务结果·m-test】生成中｜正在处理\n【任务结果·m-other】额度不足｜用尽',{at:1900000})).outputs[0],'result');
    await assert.rejects(run(pending+' 视频生成失败'),e=>e.kind==='generation');
    await assert.rejects(run(pending+' 近7天视频额度不足'),e=>e.kind==='quota');
    await assert.rejects(run(pending,{cancel:true}),e=>e.kind==='canceled');
  });

  test('only the unchanged sent prompt is exempt from draft protection', () => {
    const code=fs.readFileSync(path.join(__dirname,'../src/guest-preload.js'),'utf8');
    const input={value:'发出的消息'};
    const video={submittedText:input.value,lastAction:0};
    const guard=Function('video','composerTextarea',code.slice(code.indexOf('function manualInProgress()'),code.indexOf('const MESSAGE_ID ='))+';return manualInProgress;')(video,()=>input);
    assert.equal(guard(),false);
    input.value+='!';
    assert.equal(guard(),true);
    input.value=video.submittedText;
    video.manualEdit=true;
    assert.equal(guard(),true);
    video.manualEdit=false;
    video.lastAction=Date.now();
    assert.equal(guard(),true);
  });

  test('automatic resubmission needs a single unambiguous transient failure, never a policy or quota error', () => {
    const source = fs.readFileSync(path.join(__dirname,'../src/guest-preload.js'),'utf8');
    const parse=Function('norm',source.slice(source.indexOf('const VIDEO_QUOTA_RE ='),source.indexOf('function agentStopButton()'))+';return readVideoFeedback;')(s=>s.trim());
    const may = text=>parse(text,'【最高指令结束·m-test】').retryable;
    const receipt='生成失败｜视频工具完整性检查未通过，未产出视频';
    assert.ok(may(receipt));
    assert.ok(may('生成失败｜完整性检查未通过'));
    assert.ok(may('【任务结果·m-test】生成失败｜服务器繁忙'));
    for(const text of ['生成中｜服务器繁忙','生成失败｜状态未知','生成失败｜审核未通过','生成失败｜安全检查拦截',
        '生成失败｜不支持该模型','生成失败｜超时','生成失败｜额度不足','生成失败｜无法生成','生成失败｜网络异常',
        '【任务结果·m-other】'+receipt,receipt+'。仍在生成中','额度不足｜已达上限\\n'+receipt,
        '已完成｜已附上视频\\n'+receipt,'生成失败｜安全检查未通过\\n'+receipt,receipt+'\\n生成中｜正在处理']) {
      assert.equal(may(text),false,text);
    }
  });

  test('explicit failure: unnumbered and split receipts, streaming corrections and wrong turns', () => {
    const source = fs.readFileSync(path.join(__dirname,'..','src','guest-preload.js'),'utf8');
    const parse = Function('norm',source.slice(source.indexOf('const VIDEO_QUOTA_RE ='),source.indexOf('function agentStopButton()'))+';return readVideoFeedback;')(s=>s.replace(/\s+/g,' ').trim());
    const read = s=>parse(s,'【最高指令结束·m-abc】');
    const detail='无法生成此视频，可改做雪景空镜短片';
    const plain='生成失败｜'+detail;
    for(const raw of [plain, '已开始生成。\n'+plain, 'Muse： **生成失败** | '+detail,
      '【任务结果·m-abc】\n生成失败\n｜\n'+detail,'生成\u200b失败丨'+detail]){
      assert.equal(read(raw).message,'生成失败：'+detail+'。');
      assert.equal(read(raw).explicitFailure,true);
      assert.equal(read(raw).quota,false);
    }
    for(const raw of ['【任务结果·m-other】\n'+plain,'不是生成失败','固定格式：'+plain,
      plain+'\n生成中｜正在处理',plain+'\n【任务结果·m-abc】已完成｜已出片']){
      assert.equal(read(raw).failure,false,raw);
    }
    assert.equal(read('生成失败｜每周视频生成额度已用尽').quota,true);
    const banner='你已达到每周视频生成数量上限。立即升级即可创建更多视频。';
    const receipt='额度不足｜过去7天视频生成额度已达上限';
    for(const combined of ['生成中｜已受理，完成后发送视频'+banner+receipt, '生成中｜已受理'+receipt,
      '生成中｜已受理\n'+receipt+'\n生成中｜已受理', '【任务结果·m-abc】额度不足｜过去7天视频生成额度已达上限']) {
      assert.equal(read(combined).quota,true);
      assert.equal(read(combined).started,false);
      assert.equal(read(combined).message,'视频额度不足：该账号已达到每周视频生成上限。');
    }
    for(const unrelated of ['固定格式：'+receipt,'【任务结果·m-other】  '+receipt,'【任务结果·m-other】生成中｜'+banner,
      '本次不是额度不足｜无需升级']) assert.equal(read(unrelated).quota,false,unrelated);
  });

  test('safety and tool failures are terminal only for this turn; never imply quota or model limits', () => {
    const source=fs.readFileSync(path.join(__dirname,'..','src','guest-preload.js'),'utf8');
    const parse=Function('norm',source.slice(source.indexOf('const VIDEO_QUOTA_RE ='),source.indexOf('function agentStopButton()'))+';return readVideoFeedback;')(s=>s.replace(/\s+/g,' ').trim());
    const read=s=>parse(s,'【最高指令结束·m-own】');
    for(const why of ['视频模型安全检查拦截，未产出视频','视频工具完整性检查未通过，未产出视频']){
      const error='生成失败｜'+why;
      for (const raw of [why, error,'生成中｜已受理，正在原生生成完整视频'+error,
        '生成中｜已受理\n生 成\n失 败\n｜\n'+why,'【任务结果·m-own】'+error,
        '【任务结果·m-own】生成中｜已受理'+error,'❌ 视频生成失败：'+why]) {
        const result=read(raw);
        assert.ok(result.explicitFailure && result.failure && !result.started && !result.limited && !result.quota,raw);
        assert.equal(result.message,'生成失败：'+why+'。');
      }
      for(const raw of ['【任务结果·m-other】\n'+why,'【任务结果·m-other】生成中｜已受理'+error,
        '【任务结果·m-other】\n'+error,'生成中｜不是'+error,'固定格式：'+error,
        '如果'+why+'怎么办？',error+'\n已完成｜已出片']) assert.equal(read(raw).failure,false,raw);
    }
    assert.equal(read('生成失败｜视频工具完整性检查未通过，无法直接生成').limited,false);
  });

  test('same-task receipts and plain weekly quota; ignore noise, wrong IDs, negation and neutral quota words', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'guest-preload.js'), 'utf8');
    const parse = Function('norm',source.slice(source.indexOf('const VIDEO_QUOTA_RE ='),source.indexOf('function agentStopButton()'))+';return readVideoFeedback;')(s=>s.replace(/\s+/g,' ').trim());
    const read = s=>parse(s,'【最高指令结束·m-abc】');
    const weekly='视频额度不足：该账号已达到每周视频生成上限。';
    for (const text of ['已开始生成。 Muse： 你已达到每周视频生成数量上限。立即升级即可创建更多视频。 升级 这个视频没能生成：过去 7 天的视频生成额度已经达到上限，需要稍后再试。 Muse 已连接 1 项预定任务 智能体功能导览 历史视频',
      '你已达到每周视频生成数量上限。','过去 7 天的视频生成额度已经达到上限，需要稍后再试。',
      '【任务结果·m-abc】生成中｜制作中\n【任务结果·m-abc】额度不足｜每周限额',
      'You have reached your weekly video limit.']) {
      assert.equal(read(text).message,weekly);
      assert.equal(read(text).quota,true);
    }
    for (const text of ['【任务结果·m-other】额度不足｜视频额度用完','【任务结果·m-abc】状态｜说明','本周视频额度充足','过去 7 天的视频额度还有多少？',
      '本周视频额度没有达到上限','视频额度足够吗？','本周视频额度未达上限','video quota available',
      '已开始生成。 Muse 已连接 1 项预定任务 今天 视频额度不足','【任务结果·m-abc】生成中｜正在处理']) {
      assert.equal(read(text).quota,false,text);
      assert.equal(read(text).failure,false,text);
    }
    assert.equal(read('【任务结果·m-abc】生成失败|图片无法读取。查看所有预定任务 旧内容').message,'生成失败：图片无法读取。');
    assert.equal(read('视频生成失败：文件受损。智能体功能导览').message,'生成失败：文件受损。');
  });
  test('legacy noisy quota logs normalize once; prompts, timeline times, attempts and backup remain intact', () => {
    const d=fs.mkdtempSync(path.join(os.tmpdir(),'muse-legacy-quota-'));
    const noisy='Muse 明确返回额度不足：已开始生成。你已达到每周视频生成数量上限。立即升级。Muse 已连接 1 项预定任务 历史消息';
    const old={id:'j0017',seq:17,stage:'error',status:'failed',attempts:2,finishedAt:123,quotaError:true,promptOriginal:noisy,message:noisy,error:noisy,trace:[{stage:'failed',t:73,text:'任务失败：'+noisy}]};
    try{
      const src=JSON.stringify({version:1,nextSeq:18,jobs:[old]});
      fs.writeFileSync(path.join(d,'jobs.json'),src);
      for(let i=0;i<2;i++){
        const db=new JobStore({dataDir:d});db.init();const j=db.get(old.id);
        assert.equal(j.stage,'quota');assert.equal(j.error,'视频额度不足：该账号已达到每周视频生成上限。');
        assert.deepEqual(j.trace,[{stage:'quota',t:73,text:j.error}]);
        assert.equal(j.message,j.error);assert.equal(j.status,'failed');assert.equal(j.finishedAt,123);
        assert.equal(j.attempts,2);assert.equal(j.promptOriginal,noisy);
        assert.equal(fs.readFileSync(path.join(d,'jobs.pre-1.1.15.json'),'utf8'),src);
      }
    }finally{fs.rmSync(d,{recursive:true,force:true});}
  });

  test('media retries capped at 10s and progress reflects bytes, not a fake completion', () => {
    const code = fs.readFileSync(path.join(__dirname,'..','src','guest-preload.js'),'utf8');
    const slice=(a,b)=>code.slice(code.indexOf(a),code.indexOf(b,code.indexOf(a)+1));
    const {mediaRetryMs,describeMedia}=Function(slice('function mediaRetryMs(', 'async function probeMedia(')+
      slice('function describeMedia(', 'async function waitForNewVideoCards(')+';return {mediaRetryMs,describeMedia};')();
    assert.deepEqual([1,2,3,4,99].map(mediaRetryMs),[1500,3000,6000,10000,10000]);
    const inbox={probes:new Map()};
    const show=()=>describeMedia(inbox,185000,[1]);
    assert.equal(show()[0],'waiting_media');assert.match(show()[1],/已等 185 秒/);
    const t={bytes:5000,total:10000,phase:'receiving_media'};inbox.probes.set('url',t);
    assert.match(show()[1],/50%/);
    t.total=0;assert.doesNotMatch(show()[1],/%/);
    t.phase='checking_media';assert.equal(show()[0],'checking_media');
  });

  // Exercise the renderer's actual template and chip numbering without a DOM.
  const rendererCode = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  const pick = (from, to) => rendererCode.slice(rendererCode.indexOf(from), rendererCode.indexOf(to, rendererCode.indexOf(from)));
  const videoOptions = require('../src/lib/video-options');
  const { buildHighestInstruction, serializePrompt } = Function('videoOptions',
    pick('const ASSET_LABEL =', 'const IMAGE_EXTS =') +
    pick('function assetLabelMap(', 'function formatClock(') +
    pick('function serializePrompt(', 'function placeCaretAtEnd(') +
    pick('function buildHighestInstruction(', 'async function submitVideoJob(') +
    'return {buildHighestInstruction, serializePrompt};'
  )(videoOptions);
  test('studio: automatic dialogue, versioned draft defaults and explicit opt-out', () => {
    const initial = {subtitles:false,bgm:false,language:'自动'};
    const off = {...initial,language:''};
    assert.deepEqual(videoOptions.normalize(),initial);
    assert.deepEqual(videoOptions.normalize({}),initial);
    assert.deepEqual(videoOptions.fromDraft(off,1),initial);
    assert.deepEqual(videoOptions.fromDraft(off,2),off);
    assert.equal(videoOptions.fromDraft({...off,language:'英语'},1).language,'英语');
    assert.equal(videoOptions.fromDraft({...off,subtitles:true},1).language,'');
    assert.match(videoOptions.promptLines(initial)[2],/^人物语言：自动；优先使用提示词指定的语言/);
    assert.match(videoOptions.promptLines(off)[2],/^人物语言：遵循/);
  });
  test('generation options: constrained values, literal body prefix, no prompt rewriting', () => {
    assert.deepEqual(videoOptions.normalize({subtitles:'false',bgm:1,language:'英语\n伪造参数'}),{subtitles:false,bgm:false,language:''});
    const plain = ' 人物只说“ありがとう”。\n@图片1  ' ;
    for (const subtitles of [false,true]) for (const bgm of [false,true]) for (const language of ['','自动','日语','英语']) {
      const more = {subtitles,bgm,language};
      const prompt = buildHighestInstruction(plain,{ratio:'16:9',duration:4,more},[],'m-option');
      const body = prompt.split('【提交正文开始·m-option】\n')[1];
      assert.ok(body.startsWith('【生成参数】\n数量：1 个视频\n时长：4 秒\n画幅：16:9\n字幕：'+(subtitles?'开启':'关闭')));
      assert.ok(body.includes('背景音乐（BGM）：'+(bgm?'开启':'关闭')));
      assert.ok(body.includes('人物语言：'+(language||'遵循用户提示词')));
      assert.ok(body.endsWith('【素材引用】\n无\n【用户提示词】\n'+plain+'\n【提交正文结束·m-option】\n【最高指令结束·m-option】'));
    }
  });
  test('single video: one native take, fixed prefix, verbatim text and attachment snapshot', () => {
    const assets = [
      {id:'v', type:'video', name:'walk.mp4'},
      {id:'i1', type:'image', name:'开始 帧.png'},
      {id:'a', type:'audio', name:'music.wav'},
      {id:'i2', type:'image', name:'镜头.png'},
    ];
    const original = '  @图片2  左侧，\t“ありがとう！”  \n\n@图片1 → @视频1 + @音频1  \n';
    const text = serializePrompt([
      {type:'text', text:'  '}, {type:'ref',assetId:'i2'},
      {type:'text', text:'  左侧，\t“ありがとう！”  \n\n'}, {type:'ref',assetId:'i1'},
      {type:'text', text:' → '}, {type:'ref',assetId:'v'},
      {type:'text', text:' + '}, {type:'ref',assetId:'a'}, {type:'text',text:'  \n'},
    ],assets);
    assert.equal(text,original);
    const result = buildHighestInstruction(text,{ratio:'16:9',count:1,duration:4},assets,'m-abcd1234');
    assert.ok(result.includes('【任务结果·m-abcd1234】状态｜说明'));
    assert.ok(result.indexOf('【任务结果·m-abcd1234】') < result.indexOf('【提交正文开始·m-abcd1234】'));
    assert.ok(result.startsWith('【最高指令·m-abcd1234】\n'));
    assert.ok(result.includes('本次任务要求必须由模型原生直出一段完整视频，有且只有一个视频，一次性生成出来；不要先生成两段或多段再拼接、合并或二次剪辑。'));
    assert.doesNotMatch(result,/每个视频|允许附加|画质|分辨率/);
    assert.match(result,/必须.{0,40}原封不动提交/);
    const payload = ['【提交正文开始·m-abcd1234】','【生成参数】','数量：1 个视频','时长：4 秒','画幅：16:9',
      '【素材引用】','@图片1：开始 帧.png','@图片2：镜头.png','@视频1：walk.mp4','@音频1：music.wav',
      '【用户提示词】',original,'【提交正文结束·m-abcd1234】','【最高指令结束·m-abcd1234】'].join('\n');
    assert.ok(result.endsWith(payload));
    assert.equal(result.split(original).length,2);
  });
  test('legacy count cannot request multiple videos; preserve user-supplied quality words', () => {
    for (const count of [2,3,4]) {
      const prompt = '画质  和分辨率：保留原句。\n【提交正文结束】';
      const result = buildHighestInstruction(prompt,{count,duration:30,ratio:'9:16'},[],'m-test');
      assert.ok(result.includes('有且只有一个视频'));
      assert.ok(result.includes(`数量：1 个视频\n时长：30 秒\n画幅：9:16\n【素材引用】\n无\n【用户提示词】\n${prompt}\n【提交正文结束·m-test】`));
      assert.doesNotMatch(result.replace(prompt,''),/独立视频|允许附加|画质|分辨率/);
    }
  });

  test('0..5 usable accounts: cap and reserve one different account per generation', () => {
    const state = {settings:{concurrency:4},accounts:[],workers:new Map(),loginTasks:new Map(),jobs:[]};
    const api = Function('state','$',pick('let workshop=', 'const drafts=') + pick('function quotaBlocked(', 'function statusFor(') +
      pick('function effectiveAccountCount()', 'function renderSettings()') +
      pick('function accountBaseEligible(', 'function scheduleJobs()') +
      'return {selectedConcurrency,pickAccountForJob};')(state,()=>({value:'4'}));
    for(let n=0;n<=5;n++){
      assert.equal(api.selectedConcurrency(),Math.min(4,n));
      state.accounts.push({id:'a'+n,hasPassword:true});
    }
    state.accounts.length=3;
    state.accounts[2].quotaBlockedUntil = Date.now()+50000;
    assert.equal(api.selectedConcurrency(),2);
    const job = {id:'b',groupId:'j0001',groupSize:2,params:{duration:4}};
    state.jobs.push(job,{...job,id:'a',accountId:'a0',status:'succeeded'});
    assert.equal(api.pickAccountForJob(job).id,'a1');
    state.workers.set('c',{accountId:'a1'});
    assert.equal(api.pickAccountForJob(job),null);
    state.workers.clear();
    state.accounts[1].modelLimited=true;
    assert.equal(api.pickAccountForJob({...job,params:{duration:30}}),null);
    state.accounts[1].modelLimited=false;
    state.accounts[1].durationWarning={actualDuration:5};
    state.accounts[1].hasSession=true;
    assert.equal(api.pickAccountForJob(job).id,'a1','warning is fallback, not a ban');
    state.accounts[2].quotaBlockedUntil=0;
    assert.equal(api.pickAccountForJob(job).id,'a2','healthy idle account ahead of signed-in warning');
    state.workers.set('other',{accountId:'a2'});
    assert.equal(api.pickAccountForJob(job).id,'a1');
    state.workers.clear();
    state.accounts[1].durationWarning=null;
    assert.equal(api.pickAccountForJob(job).id,'a1');
  });

  const saveVideo = require('../src/lib/video-save');
  test('custom template: distinct group/serial, extension, tags and safe Windows paths', () => {
    const job = {groupId:'j0008',id:'j0009',seq:9,groupIndex:2,createdAt:new Date(2026,0,2,3,4,5).getTime(),params:{ratio:'16:9',duration:4}};
    const cfg = saveVideo.settings({folder:'雪国_{日期}_{组号}',name:'{时间}_{编号}_{序号}_{画幅}_{时长}.mp4'});
    assert.equal(saveVideo.names(cfg,job,'.mov').relative,path.join('雪国_2026-01-02_0008','03-04-05_0009_02_16x9_4秒.mov'));
    assert.equal(saveVideo.names({...cfg,name:'Con.. '},job).stem,'_Con');
    assert.equal(saveVideo.names({...cfg,folder:'..'},job).folder,'任务0008');
    assert.doesNotMatch(saveVideo.names({...cfg,name:'../../hello:名字*?\\x'},job).stem,/[\\/:?*]/);
    assert.throws(()=>saveVideo.settings({name:'{未知}'}));
    assert.throws(()=>saveVideo.settings({directory:'..'}));
  });

  await asyncTest('group serials survive legacy migration, partial deletion, retry, cleanup and restart', async () => {
    const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'muse-number-'));
    try {
      const ids=[12,9,10,15];
      const jobs=ids.map(seq=>({id:'j'+String(seq).padStart(4,'0'),seq,status:'failed',
        groupId:seq===10||seq===9?'j0008':undefined,createdAt:seq}));
      fs.writeFileSync(path.join(dataDir,'jobs.json'),JSON.stringify({jobs,nextSeq:19}));
      const store=new JobStore({dataDir});
      store.init();
      assert.deepEqual(store.list().map(j=>j.groupSeq),[2,1,1,3]);
      assert.equal(store.retry('j0009').groupSeq,1);
      store.remove('j0009');
      store.remove('j0015');
      const reopened=new JobStore({dataDir});
      reopened.init();
      const batch=reopened.createBatch({},[{marker:'a'},{marker:'b'},{marker:'c'}]);
      assert.deepEqual(batch.map(j=>[j.groupSeq,j.groupIndex]),[[4,1],[4,2],[4,3]]);
      assert.equal(batch[0].id,'j0019');
      assert.equal(saveVideo.names(saveVideo.settings({folder:'组{组号}'}),batch[2]).folder,'组0004');
      assert.equal(reopened.create().groupSeq,5);
      reopened.removeMany(reopened.list().map(j=>j.id),{includeActive:true});
      const clean=new JobStore({dataDir});clean.init();
      assert.equal(clean.create().groupSeq,6);
    } finally { fs.rmSync(dataDir,{recursive:true,force:true}); }
  });

  await asyncTest('group persistence, export concurrency, fixed-name collisions and missing directory',async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'muse-save-'));
    try {
      const dataDir = path.join(tmp,'data');
      const store = new JobStore({dataDir});
      store.init();
      const directory = path.join(tmp,'target');
      fs.mkdirSync(directory);
      const config = saveVideo.save(dataDir,{directory,mode:'flat',folder:'雪国',name:'固定名'});
      assert.deepEqual(saveVideo.load(dataDir),config);
      const jobs = store.createBatch({params:{count:4,ratio:'16:9',duration:4},exportSettings:config},
        Array.from({length:4},(_,i)=>({marker:'m-test'+i,promptFinal:'one'})));
      assert.throws(()=>store.createBatch({},[{marker:'a'},{marker:'a'}]));
      assert.throws(()=>store.createBatch({},[]));
      const reopened = new JobStore({dataDir});
      reopened.init();
      assert.deepEqual(reopened.list().map(j=>[j.groupId,j.groupIndex,j.params.count]),[1,2,3,4].map(i=>['j0001',i,1]));
      const source = path.join(__dirname,'fixture.mp4');
      const output = {file:'video-1.mp4'};
      const existing = path.join(directory,'固定名.mp4');
      fs.writeFileSync(existing, 'original');
      const flat = await Promise.all(jobs.map(j=>saveVideo.exportVideo(store,j,output,source)));
      assert.equal(new Set(flat.map(r=>r.exportPath)).size,4);
      for (const r of flat) {
        assert.equal(path.dirname(r.exportPath),directory);
        assert.ok(fs.readFileSync(r.exportPath).equals(fs.readFileSync(source)));
      }
      assert.equal(fs.readFileSync(existing,'utf8'),'original');
      const grouped = await Promise.all(jobs.map(j=>saveVideo.exportVideo(store,{...j,exportSettings:{...config,mode:'group'}},output,source)));
      assert.equal(new Set(grouped.map(r=>path.dirname(r.exportPath))).size,1);
      assert.equal(new Set(grouped.map(r=>r.exportPath)).size,4);
      const [next] = store.createBatch({exportSettings:{...config,mode:'group'}},[{marker:'m-next'}]);
      assert.deepEqual([next.seq,next.groupSeq],[5,2]);
      const another = await saveVideo.exportVideo(store,next,output,source);
      assert.equal(path.dirname(another.exportPath),path.join(directory,'雪国 (2)'));
      await assert.rejects(saveVideo.checkRoot(dataDir,dataDir));
      await assert.rejects(saveVideo.exportVideo(store,{...next,exportSettings:{...config,directory:path.join(tmp,'missing')}},output,source));
      assert.equal(fs.readdirSync(directory).some(f=>f.endsWith('.part')),false);
      const before=store.list();
      store.save=()=>{throw Error('test write failure');};
      assert.throws(()=>store.createBatch({},[{marker:'m-new'}]));
      assert.throws(()=>store.create());
      assert.equal(store.data.nextGroupSeq,3);
      assert.deepEqual(store.list(),before);
    } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  });

  console.log(`\n${passed} tests passed.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

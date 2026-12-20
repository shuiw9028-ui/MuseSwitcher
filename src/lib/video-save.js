'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const defaults = { directory:'', mode:'group', folder:'{日期}_任务{组号}', name:'视频_{编号}' };
const tags = ['组号','编号','序号','日期','时间','画幅','时长'];
const pad = (n, digits = 2) => String(n).padStart(digits, '0');

function settings(raw = {}) {
  const {directory, mode, folder, name} = {...defaults, ...raw};
  if (typeof directory !== 'string' || (directory && !path.isAbsolute(directory)) ||
      !['flat','group'].includes(mode)) throw Error('请选择有效的保存位置');
  for (const value of [folder, name]) {
    if (typeof value !== 'string' || value.length > 100 || !value.trim()) throw Error('名称需填写 1–100 个字符');
    if (/[{}]/.test(value.replace(/\{([^{}]+)\}/g, (all,key) => tags.includes(key) ? '' : all))) {
      throw Error('标签不完整，请点击下方标签重新插入');
    }
  }
  return {directory, mode, folder, name};
}

function clean(value, fallback) {
  const safe = Array.from(value.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim())
    .slice(0,96).join('').replace(/[. ]+$/,'') || fallback;
  return /^(?:con|nul|prn|aux|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(safe) ? '_' + safe : safe;
}

function names(config, job, ext = job.params?.kind==='image'?'.png':'.mp4') {
  const date = new Date(job.createdAt);
  const fields = {
    组号: pad(job.groupSeq || Number((job.groupId || job.id).slice(1)),4),
    编号: pad(job.seq,4), 序号: pad(job.groupIndex || 1),
    日期: `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`,
    时间: [date.getHours(),date.getMinutes(),date.getSeconds()].map(n=>pad(n)).join('-'),
    画幅: ({smart:'智能',reference:'指定',auto:'智能'})[job.params.ratio] || job.params.ratio.replace(':','x'), 时长: job.params.kind==='image'?'静态':job.params.duration + '秒',
  };
  const fill = text => text.replace(/\{([^{}]+)\}/g, (_,key)=>fields[key]);
  const stem = clean(fill(config.name).replace(/\.(mp4|webm|mov|png)$/i,''), '视频_'+fields.编号);
  const folder = config.mode === 'flat' ? '' : clean(fill(config.folder), '任务'+fields.组号);
  return {folder, stem, ext, relative:path.join(folder,stem+ext)};
}

function defaultsFor(kind){
  return kind==='image'?{...defaults,folder:'{日期}_图片组{组号}',name:'图片_{编号}'}:defaults;
}
function load(dataDir,kind) {
  const file = path.join(dataDir,kind==='image'?'image-save.json':'video-save.json');
  if (!fs.existsSync(file)) return {...defaultsFor(kind)};
  return settings(JSON.parse(fs.readFileSync(file,'utf8')));
}

function save(dataDir, raw, kind) {
  const config = settings(raw);
  const file = path.join(dataDir,kind==='image'?'image-save.json':'video-save.json');
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(config,null,2), {flag:'wx'});
    fs.renameSync(tmp,file);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
  return config;
}

async function checkRoot(dataDir, directory) {
  const root = await fs.promises.realpath(directory);
  const rel = path.relative(await fs.promises.realpath(dataDir),root);
  if (!(rel === '..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel))) {
    throw Error('请选择工坊数据目录以外的位置');
  }
  if (!(await fs.promises.stat(root)).isDirectory()) throw Error('请选择文件夹');
  await fs.promises.access(root,fs.constants.W_OK);
  return root;
}

const suffix = n => n === 1 ? '' : ' ('+n+')';
// Reserve one new subdirectory per Send, even if the template is all
// fixed text. Simultaneous completions share the same pending allocation.
const reservations = new Map();
async function reserve(root, folder) {
  for (let n = 1; n <= 10000; n++) {
    const dest = path.join(root,folder+suffix(n));
    try { await fs.promises.mkdir(dest); return dest; }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  throw Error('文件夹重名过多，请在模板中添加组号');
}

async function exportVideo(store, job, output, source) {
  if (!job.exportSettings?.directory) return {};
  const config = settings(job.exportSettings);
  const ext = path.extname(output.file).toLowerCase();
  if (!['.mp4','.webm','.mov','.png'].includes(ext)) throw Error('文件格式不正确');
  const {folder,stem} = names(config,job,ext);
  const root = await checkRoot(store.dataDir,config.directory);
  let dir = root;
  if (folder) {
    const key = JSON.stringify([store.dataDir,root,job.groupId || job.id,job.createdAt]);
    let pending = reservations.get(key);
    if (!pending) {
      const used = store.data.jobs.find(j => j.groupId === job.groupId && j.createdAt === job.createdAt && j.exportFolder);
      pending = used ? Promise.resolve(path.join(root,path.basename(used.exportFolder))) : reserve(root,folder);
      reservations.set(key,pending);
    }
    try {
      dir = await pending;
      if (path.dirname(dir) !== root || (await fs.promises.lstat(dir)).isSymbolicLink() ||
          (await fs.promises.realpath(dir)) !== dir) throw Error('保存子目录已被替换');
      if (!store.get(job.id)?.exportFolder) store.recordExportFolder(job,path.basename(dir));
    } finally {
      if (reservations.get(key) === pending) reservations.delete(key);
    }
  }
  // Copy independently from the playback cache. A file on another disk
  // must not affect the cache or overwrite a prior export.
  const tmp = path.join(dir,'.muse-'+crypto.randomUUID()+'.part');
  try {
    await fs.promises.copyFile(source,tmp,fs.constants.COPYFILE_EXCL);
    for (let n = 1; n <= 10000; n++) {
      const dest = path.join(dir,stem+suffix(n)+ext);
      try {
        try { await fs.promises.link(tmp,dest); }
        catch (e) {
          if (!['EPERM','ENOTSUP','ENOSYS','EACCES','EINVAL','EXDEV'].includes(e.code)) throw e;
          await fs.promises.copyFile(tmp,dest,fs.constants.COPYFILE_EXCL);
        }
        return {exportPath:dest};
      } catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
    throw Error('文件重名过多，请在模板中添加编号');
  } finally { await fs.promises.unlink(tmp).catch(()=>{}); }
}

module.exports = { defaultsFor, defaults, tags, settings, names, load, save, checkRoot, exportVideo };

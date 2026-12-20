'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const fsp = fs.promises;

// The recorded digest is of the same bytes whose track was measured at ingest.
async function digest(file) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of fs.createReadStream(file)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return {size,sha256:hash.digest('hex')};
}

// Repeated agents can collect the same result. Never overwrite other content.
async function publish(target, source, sha256) {
  const tmp = path.join(path.dirname(target),'.muse-'+crypto.randomUUID()+'.part');
  try {
    if (Buffer.isBuffer(source)) await fsp.writeFile(tmp,source,{flag:'wx'});
    else await fsp.copyFile(source,tmp,fs.constants.COPYFILE_EXCL);
    if ((await digest(tmp)).sha256 !== sha256) throw Error('无法验证导出文件');
    try {
      try { await fsp.link(tmp,target); }
      catch (err) {
        if (!['EPERM','ENOTSUP','ENOSYS','EACCES','EINVAL','EXDEV'].includes(err.code)) throw err;
        await fsp.copyFile(tmp,target,fs.constants.COPYFILE_EXCL);
      }
    } catch (err) {
      if (err.code !== 'EEXIST' || !(await fsp.lstat(target)).isFile() ||
          (await digest(target)).sha256 !== sha256) throw err;
    }
    return target;
  } finally { await fsp.unlink(tmp).catch(()=>{}); }
}

async function verifyOutputs(data,{directory,preview,call,closed,fault}) {
  for (const job of data.jobs) for (const output of job.outputs) {
    if (closed()) throw fault('CLIENT_CLOSED','客户端已关闭',3);
    const source = output.path || output.exportPath;
    const measured = await digest(source).catch(()=>null);
    output.verified = false;
    if (!measured?.size || (output.size && output.size !== measured.size) ||
        (output.sha256 && output.sha256 !== measured.sha256)) {
      throw fault('INTEGRITY_ERROR',job.id+' 文件已丢失或与取回时不一致，未导出。',6,data);
    }
    output.verified = !!output.sha256;
    output.resultPath = source;
    if (!output.verified) {
      const warning = {code:'NO_RECORDED_HASH',index:output.index,message:'历史视频未记录指纹，无法核实原片。'};
      job.warnings.push(warning);
      job.qualityStatus='warning';
      data.warnings.push({jobId:job.id,...warning});
    }
    if (!directory) continue;
    const name = job.id+(job.kind==='image'?'-image-':'-video-')+output.index;
    try {
      const file = path.join(directory,name+path.extname(source));
      output.resultPath = await publish(file,source,measured.sha256);
      if (preview && job.kind==='image') output.previewPath=output.resultPath;
      else if (preview) {
        if (!output.path) throw Error('原片缓存不存在');
        const frame = await call('jobs preview-frame',{id:job.id,index:output.index});
        const jpeg = Buffer.from(frame.jpeg,'base64');
        if (jpeg.length<4 || jpeg.readUInt16BE()!==0xffd8 || jpeg.length>1024*1024) throw Error('预览帧无效');
        output.previewPath = await publish(path.join(directory,name+'.jpg'),jpeg,
          crypto.createHash('sha256').update(jpeg).digest('hex'));
        output.previewSeconds = frame.seconds;
      }
    } catch (err) {
      if (err.code==='EEXIST') throw fault('ALREADY_EXISTS','目标已有不同内容的同名文件，未覆盖。',4,data);
      const failedPreview = preview && output.resultPath!==source;
      const reason = err.code==='DESKTOP_REJECTED' ? err.message : '生成预览帧失败';
      throw fault(failedPreview?'PREVIEW_FAILED':'COPY_FAILED',failedPreview?
        '原片已返回，'+reason+'。':'导出失败，原片路径见 data.jobs[].outputs。',4,data);
    }
  }
  return data;
}
module.exports = {verifyOutputs};

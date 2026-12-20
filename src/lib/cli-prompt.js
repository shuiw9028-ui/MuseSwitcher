'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { version } = require('../../package.json');

const formats = ['txt','md','json','yaml','html','xml'];
const title = 'Muse 切号台 · CLI 激活提示词';

function createPrompt(executable) {
  const cmd = "$m = '" + executable.replace(/'/g, "''") + "'";
  const prompt = [
    '请在本机启用 Muse 切号台 CLI（Windows PowerShell）。只通过 muse.exe 操作和检查任务，不使用 Computer Use、浏览器、截图或点击界面。',
    '',
    '先执行以下只读检查，不提交任务、不消耗生成额度：',
    cmd,
    '& $m version',
    '& $m schema',
    '& $m status',
    '',
    '请报告 CLI 版本、服务连接情况、可用账号数和进行中的任务数。到此停止，等待我的明确任务。status 会在需要时启动并最小化客户端；短命令执行后断开是正常现象。若路径无效或连接失败，请返回具体错误，不操作桌面。',
    '',
    '收到明确生成请求后：',
    '1. 以 schema 为准，保留我的提示词原文、素材顺序和参数。使用 submit --dry-run 预检，检查通过后再正式提交。图片用 submit --kind image，仅支持 0–10 张图片参考，不传视频参数。视频为默认类型。并发上限各自独立且只读。先查对应的 status --kind image 或 status --kind video 的 freeSlots；--count 只控制生成数量。预检 canQueue=false 时说明 reason 并停止。收到 CONCURRENCY_LIMIT 代表整组未提交、未排队，向用户说明原因，不拆单、不自动重发。为每次新提交指定唯一 --request-id；断连先用 jobs list --kind image 或 --kind video 配合 --request-id KEY 核对，不自动重试或重复提交。',
    '2. 记录 data.id 和 data.ids；用 & $m jobs result ID --group --timeout 1800 查收原任务（将 ID 替换成实际任务号）。需要导出时加 --directory 指定已有目录；需要预览时再加 --preview。超时不等于失败，继续查询原任务。',
    '3. 检查 data.jobs、outputs、verified 及 data.warnings。返回实际文件路径。遇到 DURATION_MISMATCH 仍交付原片，标明“时长异常”、要求秒数和实测秒数，不重新生成。失败用 jobs trace ID 查明原因。不要输出账号凭据。'
  ].join('\n');
  return {version, executable, prompt, formats};
}

function serialize(data, format) {
  const {prompt, version, executable} = data;
  const escaped = prompt.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  switch (format) {
    case 'txt': return prompt;
    case 'md': return '# ' + title + '\n\n' + prompt.replace(/^\$m = [^\n]+(?:\n& \$m [^\n]+)+/m,
      s => '\x60\x60\x60powershell\n' + s + '\n\x60\x60\x60') + '\n';
    case 'json': return JSON.stringify({version, executable, prompt},null,2) + '\n';
    case 'yaml': return 'version: ' + JSON.stringify(version) + '\nexecutable: ' + JSON.stringify(executable) +
      '\nprompt: |-\n' + prompt.split('\n').map(s=>'  '+s).join('\n') + '\n';
    case 'html': return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>' + title +
      '</title><body style="margin:5vw auto;padding:0 6vw;max-width:820px;color:#31334b;font:16px/1.8 system-ui"><h2>' +
      title + '</h2><pre style="white-space:pre-wrap;overflow-wrap:anywhere;font:inherit">' + escaped + '</pre></body></html>';
    case 'xml': return '<?xml version="1.0" encoding="UTF-8"?>\n<muse version="'+version+'"><prompt>'+escaped+'</prompt></muse>\n';
    default: throw new Error('不支持的提示词格式');
  }
}

async function savePrompt(file, data, format) {
  if (!formats.includes(format)) throw new Error('不支持的提示词格式');
  if (!path.extname(file)) file += '.' + format;
  if (path.extname(file).toLowerCase() !== '.' + format) throw new Error('请使用 .' + format + ' 扩展名');
  const tmp = path.join(path.dirname(file),'.muse-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(tmp,serialize(data, format),{flag:'wx',encoding:'utf8'});
    await fs.rename(tmp,file);
    return file;
  } finally {
    await fs.rm(tmp,{force:true}).catch(()=>{});
  }
}

module.exports = {formats,createPrompt,serialize,savePrompt};

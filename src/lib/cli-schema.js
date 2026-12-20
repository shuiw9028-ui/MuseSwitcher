'use strict';
const version = require('../../package.json').version;
const {ASSET_LIMITS,MAX_ASSET_SIZE,RATIOS} = require('./media');
const {fields} = require('./video-options');
const {tags} = require('./video-save');
const commands = {};
const add = (name,description,options='',positional='',mutation=false) => {
  const list=options.split(' ').filter(Boolean);
  if(['status','submit','jobs list','settings get'].includes(name)||/^(draft|history|save) /.test(name))list.push('kind');
  commands[name]={description,positional,options:list,mutation};
};
const creation='prompt prompt-file asset asset-id ratio duration subtitles bgm language';
add('agents list','当前连接与近 15 分钟已断开的调用；本次查询不计入连接');
add('agents connect','保持本地连接，默认 3600 秒，Ctrl+C 断开','timeout');
add('status','按工坊查看独立的并发上限、活动任务、空余槽位和队列统计');
add('open','打开桌面页面：studio / images / accounts / library / monitor / guide','', 'view?',true);
add('accounts list','账号、会话、额度限制和忙闲状态（不含登录凭据）');
add('accounts mark-quota','手动标记额度不足，暂停新任务','yes','account',true);
add('accounts clear-quota','只解除手动额度标记，不清除自动限制','yes','account',true);
add('accounts import','使用原导入器导入本地账号文本','file yes','',true);
for(const [action,label] of Object.entries({switch:'切换账号或显示生成中的画面',login:'打开账号登录页',relogin:'重新登录',logout:'退出登录',delete:'删除账号'})){
  add('accounts '+action,label,['logout','delete','relogin'].includes(action)?'yes':'','account',true);
}
add('library files','列出资产库文件及当前上传目标');
add('library list','查看文件中的素材，按名称、时长、大小或自定义顺序排序','collection type sort order limit offset');
add('library create','新建逻辑文件，默认名称为未命名文件','name','',true);
add('library rename','重命名逻辑文件','collection name','',true);
add('library select','设置自动上传目标文件','collection','',true);
add('library link','将已有素材链接到另一文件','collection asset-id','',true);
add('library unlink','从文件移除链接，保留历史记录','collection asset-id yes','',true);
add('library order','用指定 ID 顺序调整自定义顺序','collection asset-id','',true);
add('library save','把指定成片单独保存到资产库','collection index','id',true);
add('library copy','复制指定素材到系统剪贴板','asset-id','',true);
add('assets list','列出素材 ID、类型、原文件名等','limit offset type');
add('assets add','导入一个或多个本地素材文件','asset','',true);
add('draft get','读取当前工作台草稿');
add('draft set','替换草稿，不发送',creation+' yes','',true);
add('draft clear','清空当前草稿','yes','',true);
add('submit','创建一组任务，默认 1 条；超出剩余并发整组拒绝，不排队；--dry-run 只预览',creation+' count draft dry-run request-id wait timeout','',true);
add('history files','查看本工坊记录文件，含当前文件和任务组数');
add('history create','新建并切换生成记录文件','name','',true);
add('history select','切换生成记录文件','collection','',true);
add('history rename','重命名生成记录文件','collection name','',true);
add('history move','移动整组生成记录，不移动成品文件','collection','id',true);
add('history remove','删除空记录文件','collection yes','',true);
add('jobs list','按创建顺序倒序列出任务','limit offset status request-id collection');
add('jobs show','任务详情、提示词和文件路径','group','id');
add('jobs trace','查询溯源事件','limit','id');
add('jobs wait','等待终态；超时不取消','timeout group','id');
add('jobs result','等待并查收原片、校验文件，可导出原片及中间帧。仅自动模式下对待取回任务再查收一次，不重新生成','timeout group directory preview','id',true);
add('jobs cancel','取消排队或本地运行任务','','id',true);
add('jobs retry','重新提交失败或取消的任务，可能消耗额度','yes wait timeout','id',true);
add('jobs retrieve','仅查收原任务，不重新生成','wait timeout','id',true);
add('jobs delete','清理单条已结束的任务及工作台内部成品','yes','id',true);
add('jobs export','复制已保存的成品到指定目录，不覆盖现有文件','directory index','id',true);
for(const [key,label] of Object.entries({play:'预览图片或播放视频',monitor:'查看实时画面',locate:'打开对应会话并定位',recall:'回填到编辑器'})){
  add('jobs '+key,label,key==='play'?'index':key==='recall'?'yes':'','id',true);
}
add('settings get','读取并发、自动模式、自动登录等设置');
add('settings set','仅可设置自动登录；并发上限只读','auto-login','',true);
add('save get','读取保存位置和命名模板');
add('save preview','预览保存相对路径，不修改设置','directory mode folder name ratio duration');
add('save set','修改保存目录、模式或命名模板','directory mode folder name reset','',true);
const aliases={agents:'agents list',list:'jobs list',show:'jobs show',wait:'jobs wait',trace:'jobs trace',cancel:'jobs cancel',
  result:'jobs result',retry:'jobs retry',retrieve:'jobs retrieve',export:'jobs export',generate:'submit',accounts:'accounts list',
  jobs:'jobs list',assets:'assets list',settings:'settings get',save:'save get',draft:'draft get'};
const flags=['yes','group','wait','dry-run','draft','reset','preview'];
const schema={version,protocol:1,globalOptions:['agent','agent-id'],commands,aliases,flags,repeatable:['asset','asset-id'],
  input:'muse <command> [--input file.json | --stdin] | muse run --stdin. JSON keys use kebab-case; asset and asset-id are arrays.',
  agent:{mode:'cli-only',identity:'可设置 MUSE_AGENT_NAME / MUSE_AGENT_ID 或 --agent / --agent-id。Codex 自动按会话识别。名称由调用方声明。',workflow:['submit --request-id KEY','jobs result ID --timeout 1800','jobs trace ID'],
    instructions:'只用 CLI 的 JSON 和文件路径。禁止使用 Computer Use、截图、控制桌面或打开页面核验。断线按 request-id 查原任务，不重新提交。',
    manualOnly:['open','jobs play','jobs locate','jobs monitor'],
    result:'jobs result ID [--group] [--directory DIR [--preview]]。读取 data.jobs[].outputs[].resultPath、verified、previewPath 和 data.warnings。预览帧来自本地原片。',
    warnings:{DURATION_MISMATCH:'仅时长偏差：返回原片，exit=0，status=succeeded，qualityStatus=warning。提示要求和实际时长，不重试。'}},
  required:{'accounts import':['file','yes'],'assets add':['asset'],'jobs export':['directory'],
    submit:'prompt, prompt-file or draft; count defaults to 1; --request-id recommended'},
  constraints:{kind:['video','image'],defaultKind:'video',image:{referenceType:'image',maxReferences:10,format:'png',defaultRatio:'1:1'},ratio:[...RATIOS,'smart'],duration:[4,30],count:[1,4],timeout:[1,86400],
    language:[...fields.find(f=>f.key==='language').choices,'auto','off'],subtitles:['on','off'],bgm:['on','off'],
    mode:['group','flat'],tags,assetCounts:ASSET_LIMITS,assetBytes:MAX_ASSET_SIZE},
  concurrencyPolicy:{readOnly:true,source:'status.freeSlots',overflow:'CONCURRENCY_LIMIT',queuedOnOverflow:false,
    description:'两个工坊独立计数，CLI 使用对应工坊名额。提交、重试、取回超限返回 exit 4。预检读取 canQueue、reason、reasonCode。'},
  exitCodes:{0:'ok',2:'invalid input',3:'connection error',4:'action rejected',5:'wait timeout',6:'task not completed'},
  examples:[{command:'submit',kind:'image',prompt:'山间云海',ratio:'1:1','dry-run':true},{command:'submit',prompt:'海面上的日出',duration:4,ratio:'16:9','request-id':'shot-001','dry-run':true},
    {command:'jobs result',id:'j0001',group:true,timeout:1800}]};
const help=['MuseSwitcher '+version+' · 本地 CLI','muse <命令> [参数] [--stdin | --input 文件.json] [--no-start]',
  'muse schema 获取机器可读命令表 · 结果默认输出 UTF-8 JSON · 破坏性操作须 --yes',
  'muse agents list · muse agents connect --agent Codex --agent-id editor-1 --timeout 3600',
  '图片和视频各自限流；--kind image 只接受图片参考，最多 10 张。省略 --kind 默认为视频。',
  'muse status --kind image',
  'muse submit --kind image --prompt "雨后森林" --asset ref.png --ratio 1:1 --dry-run',
  'muse submit --prompt "海面上的日出" --duration 4 --dry-run',
  'muse submit --prompt "海面上的日出" --duration 4 --request-id shot-001',
  'muse jobs result j0001 --group --timeout 1800 --directory . --preview',
  'Agent 仅使用 CLI，不操作桌面。时长异常返回原片和 DURATION_MISMATCH 警告，不重试。','',
  ...Object.entries(commands).map(([cmd,c])=>'  '+cmd+(c.positional?' <'+c.positional+'>':'')+'   '+c.description+
    (c.options.length?'\n    '+c.options.map(k=>'--'+k).join(' '):''))].join('\n');
module.exports={schema,help};

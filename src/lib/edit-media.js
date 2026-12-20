'use strict';
// Only IDs from AssetStore may be edited. No caller-supplied paths or filter text.
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const crypto=require('node:crypto');
const run=promisify(execFile);
const hash='2ce797a0f88d7f067180338fb227f7b1928ea727bd9a4d7a1d022f7c52af71a3';
function compiler() {
  if(__dirname.includes('app.asar'))return path.resolve(__dirname,'../../..','tools','ffmpeg.exe');
  return process.env.MUSE_FFMPEG||path.join(os.homedir(),'miniconda3','Lib','site-packages','imageio_ffmpeg','binaries','ffmpeg-win-x86_64-v7.1.exe');
}
async function verifyTool(exe) {
  const h=crypto.createHash('sha256');
  for await(const buf of fs.createReadStream(exe))h.update(buf);
  if(h.digest('hex')!==hash) throw Error('本地裁剪组件版本不匹配，请检查安装目录');
}
function plan(type,o) {
  const video=type==='video',audio=type==='audio';
  if(!video&&!audio&&type!=='image') throw Error('暂不支持这种素材');
  const args=['-hide_banner','-nostdin','-loglevel','error','-n','-protocol_whitelist','file,pipe',
    '-format_whitelist','mov,matroska,webm,avi,mp3,wav,flac,aac,ogg,image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,gif,apng','-threads','3'];
  const output=['-map_metadata','-1','-map_chapters','-1','-sn','-dn'];
  if(video||audio) {
    const {start,end}=o;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end-start<0.039||end>86400)throw Error('时间范围无效，请调整起点或终点');
    args.push('-ss',start.toFixed(4));
    output.push('-t',(end-start).toFixed(4));
  }
  if(!audio) {
    const {x,y,w,h,width,height}=o.crop||{};
    if(![x,y,w,h,width,height].every(Number.isSafeInteger)||x<0||y<0||w<2||h<2||
      x+w>width||y+h>height||width>16384||height>16384||width*height>68000000) throw Error('裁剪尺寸无效或超出范围');
    if(video&&(w%2||h%2))throw Error('视频裁剪尺寸必须是偶数');
    // Match the browser's oriented display coordinates, including non-square pixels.
    output.push('-map','0:v:0','-vf',`scale=${width}:${height},setsar=1,crop=${w}:${h}:${x}:${y}:exact=1`);
    if(video)output.push('-map','0:a:0?','-c:v','libx264','-crf','18','-preset','veryfast','-threads','4','-pix_fmt','yuv420p');
    else output.push('-frames:v','1','-c:v','png','-threads','2');
  }else output.push('-map','0:a:0','-vn');
  if(video||audio)output.push('-c:a','aac','-b:a','160k','-movflags','+faststart');
  return {args,output,ext:video?'.mp4':audio?'.m4a':'.png'};
}
// Persist numbers only. Crop coordinates always refer to the immutable original.
function cleanCut(type,data) {
  plan(type,data);
  const cut={};
  if(type!=='audio'){
    const {x,y,w,h,width,height}=data.crop;
    cut.crop={x,y,w,h,width,height};
    cut.preset=['原比例','16:9','9:16','1:1','4:3','3:4','21:9'].includes(data.preset)?data.preset:'自由';
  }
  if(type!=='image'){cut.start=data.start;cut.end=data.end;}
  return cut;
}
let working=false;
async function edit(assets,item,input,o,collection) {
  if(working)throw Error('已有素材正在裁剪，请稍后再试');
  const cut=cleanCut(item.type,o);
  const {args,output,ext}=plan(item.type,cut);
  const sourceEdit={id:item.id,cut};
  // Reusing a submission snapshot must not add a duplicate to the library.
  const key=JSON.stringify(cut);
  for(const a of Object.values(assets.data.assets)){
    if(a.sourceEdit?.id!==item.id||JSON.stringify(a.sourceEdit.cut)!==key)continue;
    try{
      const stat=fs.statSync(assets.pathFor(a.id));
      if(stat.isFile()&&stat.size===a.size)return assets.publicAsset(a);
    }catch{} // The cached snapshot was removed. Rebuild from the original.
  }
  const exe=compiler();
  if(!fs.existsSync(exe))throw Error('未找到本地裁剪组件，请检查安装目录');
  working=true;
  let tmp;
  try {
    await verifyTool(exe);
    tmp=await fs.promises.mkdtemp(path.join(os.tmpdir(),'MuseCut-'));
    const file=path.join(tmp,'clip'+ext);
    try{
      await run(exe,[...args,'-i',input,...output,file],{windowsHide:true,timeout:600000,maxBuffer:128*1024});
    }catch(e){
      if(e.killed)throw Error('裁剪超时，请缩短片段后重试');
      if(/no space left/i.test(e.stderr))throw Error('临时磁盘空间不足');
      throw Error('素材解码或导出失败，请检查格式和裁剪范围');
    }
    const name=path.parse(item.name).name.slice(0,74)+'-裁剪'+ext;
    const result=await assets.addFiles([file],{}, {collection,libraryOnly:true,name,sourceEdit});
    if(!result.accepted.length)throw Error(result.rejected[0]?.reason||'裁剪副本保存失败');
    return result.accepted[0];
  }finally{
    working=false;
    if(tmp)await fs.promises.rm(tmp,{recursive:true,force:true}).catch(()=>{});
  }
}
module.exports={edit,plan,compiler,verifyTool,cleanCut};

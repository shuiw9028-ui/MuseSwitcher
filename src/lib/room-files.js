'use strict';
// Room attachments are stored once, never in the transcript database. Only a
// random transfer id and an opaque content key cross the guest/host boundary.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const types={
  mp4:'video',webm:'video',mov:'video',png:'img',jpg:'img',gif:'img',webp:'img',avif:'img',
  mp3:'audio',m4a:'audio',ogg:'audio',wav:'audio',flac:'audio',aac:'audio',
  pdf:'file',zip:'file',docx:'file',pptx:'file',xlsx:'file',txt:'file',md:'file',csv:'file',json:'file',srt:'file'
};
const max=512*1024*1024;
function roomPath(dir,key){
  if(typeof key!=='string'||!/^[a-f0-9]{64}\.[a-z0-9]{2,5}$/.test(key)||!Object.hasOwn(types,key.split('.')[1]))return null;
  return path.join(dir,'room-files',key);
}
function validHead(bytes,ext){
  const start=bytes.subarray(0,64).toString('latin1');
  if(/^(?:mp4|mov|m4a|avif)$/.test(ext))return /^(ftyp|moov|wide|mdat|free)/.test(start.slice(4));
  if(ext==='webm')return start.startsWith('\x1aE\xdf\xa3');
  if(ext==='png')return start.startsWith('\x89PNG\r\n\x1a\n');
  if(ext==='jpg')return start.startsWith('\xff\xd8\xff');
  if(ext==='gif')return /^GIF8[79]a/.test(start);
  if(ext==='webp'||ext==='wav')return start.startsWith('RIFF')&&start.slice(8,12)===(ext==='wav'?'WAVE':'WEBP');
  if(ext==='pdf')return start.startsWith('%PDF-');
  if(/^(zip|docx|xlsx|pptx)$/.test(ext))return start.startsWith('PK');
  if(ext==='ogg')return start.startsWith('OggS');
  if(ext==='flac')return start.startsWith('fLaC');
  if(ext==='mp3'||ext==='aac')return /^ID3/.test(start)||bytes[0]===255&&bytes[1]>=224;
  return !/^\s*(?:<!doctype|<html|<script|<\?xml)/i.test(start)&&!start.includes('\0');
}
function install({ipcMain,dialog,window,dir}){
  const pending=new Map(),root=path.join(dir,'room-files');
  function discard(item){
    pending.delete(item.key);
    clearTimeout(item.timer);
    item.owner.off('destroyed',item.cleanup);
    if(item.fd!==null)try{fs.closeSync(item.fd);}catch{}
    try{fs.unlinkSync(item.tmp);}catch{}
  }
  ipcMain.handle('room:chunk',(event,op,p={})=>{
    const owner=event.sender;
    if(!window()||owner.hostWebContents!==window().webContents||event.senderFrame!==owner.mainFrame||
       !/^https:\/\/(?:www\.)?muse\.ai\//i.test(owner.getURL()))return null;
    if(op==='exists'){
      const file=roomPath(dir,p.file);
      return !!file&&fs.statSync(file,{throwIfNoEntry:false})?.size===p.size;
    }
    if(op==='begin'){
      if(typeof p.ext!=='string'||!Object.hasOwn(types,p.ext)||pending.size>=20||
        !Number.isSafeInteger(p.size)||p.size<0||p.size>max)return null;
      fs.mkdirSync(root,{recursive:true});
      const key=crypto.randomUUID(),tmp=path.join(root,key+'.part');
      const item={owner,key,tmp,fd:fs.openSync(tmp,'wx'),ext:p.ext,expected:p.size,size:0,hash:crypto.createHash('sha256')};
      item.cleanup=()=>discard(item);
      item.timer=setTimeout(item.cleanup,90000);item.timer.unref();
      owner.once('destroyed',item.cleanup);pending.set(key,item);
      return key;
    }
    const item=pending.get(p.key);
    if(!item||item.owner!==owner)return null;
    try{
      if(op==='append'){
        const len=p.block?.byteLength;
        if(!len||len>1048576||p.offset!==item.size||item.size+len>max)throw Error();
        const b=Buffer.from(p.block);
        if(b.length!==len||(!item.size&&!validHead(b,item.ext)))throw Error();
        if(fs.writeSync(item.fd,b)!==len)throw Error();
        item.hash.update(b);item.size+=len;item.timer.refresh();return item.size;
      }
      if(op==='finish'&&item.size&&(!item.expected||item.expected===item.size)){
        fs.closeSync(item.fd);item.fd=null;
        const file=item.hash.digest('hex')+'.'+item.ext,dest=roomPath(dir,file);
        if(!fs.existsSync(dest)||fs.statSync(dest).size!==item.size)fs.renameSync(item.tmp,dest);
        discard(item);
        return {file,size:item.size,kind:types[item.ext]};
      }
    }catch{}
    discard(item);return null;
  });
  ipcMain.handle('room:save',async(event,file)=>{
    const win=window(),src=roomPath(dir,file);
    if(!win||event.sender!==win.webContents||event.senderFrame!==event.sender.mainFrame||!src||!fs.existsSync(src))return {ok:false};
    const dest=await dialog.showSaveDialog(win,{title:'另存对话附件',defaultPath:'Muse-'+file.slice(0,10)+path.extname(file)});
    if(dest.canceled||!dest.filePath)return {canceled:true};
    try{await fs.promises.copyFile(src,dest.filePath);return {ok:true};}catch{return {ok:false};}
  });
}
module.exports={install,roomPath};

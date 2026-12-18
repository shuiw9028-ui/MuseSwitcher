'use strict';
// One local pipe per desktop instance. The rendezvous file is private to this
// user's profile. No TCP listener, shell commands, URL routing or renderer eval.
const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {createRouter, fault} = require('./cli-router');

function installBridge(ctx) {
  const {dir,ipcMain,window}=ctx;
  const pending=new Map(), clients=new Set();
  const info={pipe:'MuseSwitcher-'+crypto.randomBytes(16).toString('hex'),
    token:crypto.randomBytes(32).toString('hex'),pid:process.pid,protocol:1};
  const file=path.join(dir,'muse-cli.json');
  let ready=false, listening=false, stopping=false;
  const trusted = e => window() && e.sender===window().webContents && e.senderFrame===e.sender.mainFrame;
  function call(command,params={}) {
    return new Promise((resolve,reject)=>{
      if(!ready || !window() || window().isDestroyed()) throw fault('NOT_READY','桌面端尚未就绪。',3);
      const id=crypto.randomUUID();
      const timer=setTimeout(()=>{
        pending.delete(id);
        reject(fault('UI_TIMEOUT','桌面端没有及时应答。请先查询任务，不要直接重发。',3));
      },45000);
      pending.set(id,{resolve,reject,timer});
      try {window().webContents.send('agent:request',{id,command,params});}
      catch(err){clearTimeout(timer);pending.delete(id);reject(err);}
    });
  }
  ipcMain.on('agent:response',(e,{id,result,error}={})=>{
    if(!trusted(e) || !pending.has(id)) return;
    const rpc=pending.get(id);
    pending.delete(id);clearTimeout(rpc.timer);
    if(error) rpc.reject(fault('DESKTOP_REJECTED',String(error).slice(0,300),4));
    else rpc.resolve(result);
  });
  function offline(){
    ready=false;
    for(const p of pending.values()){clearTimeout(p.timer);p.reject(fault('DESKTOP_CLOSED','桌面已关闭，请先查询任务状态。',3));}
    pending.clear();
  }
  const agents=new (require('./agent-registry').AgentRegistry)(snapshot=>{
    const main=window();
    if(ready && main && !main.isDestroyed() && !main.webContents.isDestroyed())
      main.webContents.send('agent:connections',snapshot);
  });
  ipcMain.handle('agent:list',e=>trusted(e) ? agents.snapshot() : null);
  const route=createRouter({...ctx,call,agents});
  const server=net.createServer(socket=>{
    clients.add(socket);
    let buffer='',started=false;
    socket.setEncoding('utf8');
    socket.setTimeout(6000,()=>socket.destroy());
    socket.on('error',()=>socket.destroy());
    socket.on('close',()=>clients.delete(socket));
    socket.on('data',async chunk=>{
      if(started) return;
      buffer+=chunk;
      if(Buffer.byteLength(buffer)>1048576) return socket.destroy();
      const newline=buffer.indexOf('\n');
      if(newline<0) return;
      started=true;
      let packet;
      try {packet=JSON.parse(buffer.slice(0,newline));} catch {return socket.destroy();}
      buffer='';
      if(packet?.token!==info.token || packet.protocol!==1) return socket.destroy();
      socket.setTimeout(0);
      const keep=setInterval(()=>{if(!socket.destroyed) socket.write('\n');},12000);
      let response;
      try {
        const data=await route(packet,()=>socket.destroyed || stopping,(agent,cmd,jobId)=>{
          if(socket.destroyed || stopping) return;
          const release=agents.open(agent,cmd,jobId);
          socket.once('close',release);
        });
        response={ok:true,exit:0,data};
      } catch(err) {
        response={ok:false,exit:err.exit||4,error:{code:err.exit?err.code:'OPERATION_FAILED',
          message:err.exit?err.message:'操作失败，请检查本地文件、目录和桌面状态。'}};
        if(err.data) response.data=err.data;
      } finally {clearInterval(keep);}
      if(!socket.destroyed) {
        const line=JSON.stringify(response);
        socket.end((Buffer.byteLength(line)>8*1024*1024 ? JSON.stringify({ok:false,exit:4,error:{
          code:'REPLY_TOO_LARGE',message:'结果过大，请缩小查询范围。'}}) : line)+'\n');
      }
    });
  });
  server.maxConnections=64;
  server.on('error',err=>console.error('Local CLI:',err.code));
  ipcMain.on('agent:ready',e=>{
    if(!trusted(e) || stopping) return;
    ready=true;
    e.sender.once('render-process-gone',offline);
    if(listening) return;
    listening=true;
    server.listen('\\\\.\\pipe\\'+info.pipe,()=>{
      if(stopping) return;
      const tmp=file+'.'+info.pid+'.tmp';
      try {
        fs.writeFileSync(tmp,JSON.stringify(info),{mode:0o600});
        fs.renameSync(tmp,file);
      } catch(err){console.error('Local CLI endpoint:',err.code);}
    });
  });
  return ()=>{
    stopping=true;offline();
    for(const socket of clients) socket.destroy();
    if(listening) server.close();
    try {if(JSON.parse(fs.readFileSync(file,'utf8')).token===info.token) fs.unlinkSync(file);} catch {}
  };
}
module.exports={installBridge};

'use strict';
const crypto = require('node:crypto');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const label = s => typeof s==='string' && /^[\p{L}\p{N}_.() ·-]{1,36}$/u.test(s) && s.trim();
const TTL = 15*60*1000;

// Metadata is descriptive, not authentication. Never retain packets, raw IDs,
// arguments, paths, email addresses or prompts in the connection history.
function identify(caller, name, id) {
  const display = label(name) || label(caller?.name) || '本地 CLI';
  const key = id ? hash(id) : typeof caller?.key==='string' && /^[a-f0-9]{64}$/.test(caller.key) ? caller.key :
    name ? hash(name) : crypto.randomUUID();
  return {name:display, tag:hash(display+'\0'+key).slice(0,10)};
}

class AgentRegistry {
  constructor(notify=()=>{},now=Date.now) {
    this.notify=notify;
    this.now=now;
    this.active=new Map();
    this.recent=new Map();
  }
  open(agent,command,jobId) {
    const since=this.now();
    const entry={...agent,command,since,...(jobId?{jobId}:{})};
    const key=Symbol();
    this.active.set(key,entry);
    this.recent.delete(agent.tag);
    this.notify(this.snapshot());
    return () => {
      if(!this.active.delete(key)) return;
      if(![...this.active.values()].some(a=>a.tag===agent.tag)){
        this.recent.set(agent.tag,{...entry,endedAt:this.now()});
        while(this.recent.size>12) this.recent.delete(this.recent.keys().next().value);
      }
      this.notify(this.snapshot());
    };
  }
  snapshot() {
    const now=this.now(), grouped=new Map();
    for(const {name,tag,since,command,jobId} of this.active.values()) {
      if(!grouped.has(tag)) grouped.set(tag,{name,tag,since,requests:[]});
      grouped.get(tag).requests.push({command,jobId,since});
    }
    for(const [tag,a] of this.recent) if(now-a.endedAt>=TTL) this.recent.delete(tag);
    return {enabled:true,active:[...grouped.values()],connections:this.active.size,
      recent:[...this.recent.values()].reverse()};
  }
}
module.exports={AgentRegistry,identify,label};

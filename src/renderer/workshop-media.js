'use strict';
window.workshopMedia=(()=>{
  const $=id=>document.getElementById(id);
  function node(tag,cls,text){
    const el=document.createElement(tag);el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  }
  function button(cls,text,click){
    const b=node('button',cls,text);b.type='button';b.onclick=click;return b;
  }
  function modal(id,title){
    const el=node('dialog','wm-modal');el.id=id;
    el.setAttribute('aria-label',title);document.body.append(el);
    el.addEventListener('close',()=>el.remove(),{once:true});
    el.onclick=e=>{if(e.target===el){
      const r=el.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)el.requestClose();
    }};
    return el;
  }
  const xButton=fn=>{
    const btn=button('wm-x','×',fn);btn.setAttribute('aria-label','关闭');return btn;
  };
  const symbols={
    paste:'M8 5H4V21H20V5H16M8 3H16V7H8Z M8 12H16M8 16H14',
    save:'M12 3V15M7 10L12 15L17 10M4 15V21H20V15',
    rename:'M5 15 16 4Q18 2 20 4T20 8L9 19 4 20ZM14 6 18 10M13 20H21',
    coordinates:'M12 1V7M12 17V23M1 12H7M17 12H23 M20 12A8 8 0 1 1 4 12A8 8 0 1 1 20 12ZM11 12H13',
    snapshot:'M4 6H8L10 3H14L16 6H20Q22 6 22 8V18Q22 20 20 20H4Q2 20 2 18V8Q2 6 4 6 M16 13A4 4 0 1 1 8 13A4 4 0 1 1 16 13Z',
    view:'M2 12Q12 -2 22 12Q12 26 2 12Z M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12',
    cut:'M6 2V16Q6 18 8 18H22M2 6H16Q18 6 18 8V22',
    copy:'M9 9H21V21H9Z M15 6V3H3V15H6',
    add:'M4 12H20M12 4V20',
    link:'M10 14L14 10M7 12L4 15A4 4 0 0 0 10 21L14 17M17 12L20 9A4 4 0 0 0 14 3L10 7',
    remove:'M4 6H20M9 6V3H15V6M6 6L7 21H17L18 6M10 10V17M14 10V17',
    replace:'M3 8H20L15 3M21 16H4L9 21'
  };
  function menu(e,items){
    e.preventDefault();e.stopPropagation();
    const old=$('assetOptions');if(old){old.hidePopover();old.remove();}
    const pop=node('div','wm-menu');pop.id='assetOptions';pop.popover='auto';pop.setAttribute('role','menu');
    for(const [key,title,fn,checked] of items){
      const b=button('wm-action '+key,title,()=>{pop.hidePopover();fn();});
      b.setAttribute('role',typeof checked==='boolean'?'menuitemcheckbox':'menuitem');
      if(typeof checked==='boolean')b.setAttribute('aria-checked',String(checked));
      b.insertAdjacentHTML('afterbegin',`<svg viewBox="0 0 24 24"><path d="${symbols[key]}"/></svg>`);
      pop.append(b);
    }
    const host=e.target.closest('dialog[open]')||document.body;
    host.append(pop);
    pop.ontoggle=()=>{if(!pop.matches(':popover-open'))pop.remove();};
    pop.showPopover();
    const box=e.currentTarget.getBoundingClientRect();
    pop.style.left=Math.max(6,Math.min(e.clientX||box.left,innerWidth-pop.offsetWidth-8))+'px';
    pop.style.top=Math.max(6,Math.min(e.clientY||box.bottom,innerHeight-pop.offsetHeight-8))+'px';
    pop.firstChild.focus({preventScroll:true});
    pop.onkeydown=ev=>{
      ev.stopPropagation();
      if(ev.key==='Escape'){ev.preventDefault();pop.hidePopover();}
      if(!['ArrowUp','ArrowDown'].includes(ev.key))return;
      ev.preventDefault();
      const buttons=[...pop.children];
      buttons[(buttons.indexOf(document.activeElement)+(ev.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus();
    };
    return pop;
  }
  function ratioOf(w,h){
    let a=w,b=h;while(b){const n=a%b;a=b;b=n;}
    return w/a===7&&h/a===3?'21:9':w/a+':'+h/a;
  }
  const cache=new Map();
  function dimensions(a){
    if(a.cut?.crop){
      const {w,h}=a.cut.crop;
      return Promise.resolve({w,h,ratio:ratioOf(w,h)});
    }
    if(cache.has(a.id))return cache.get(a.id);
    const promise=new Promise((resolve,reject)=>{
      const img=a.type==='image', el=document.createElement(img?'img':'video');
      let finished=false;
      const finish=()=>{
        if(finished)return;
        finished=true;clearTimeout(timer);
        const w=img?el.naturalWidth:el.videoWidth,h=img?el.naturalHeight:el.videoHeight;
        el.onload=el.onerror=el.onloadedmetadata=null;
        el.removeAttribute('src');if(!img)el.load();
        if(w&&h)resolve({w,h,ratio:ratioOf(w,h)});
        else reject(Error('无法读取「'+a.name+'」的画幅，请检查素材或改用固定比例'));
      };
      const timer=setTimeout(finish,10000);
      if(!img){el.muted=true;el.preload='metadata';el.onloadedmetadata=finish;}
      else el.onload=finish;
      el.onerror=finish;el.src=a.url;
    }).catch(err=>{cache.delete(a.id);throw err;});
    if(cache.size>=150)cache.delete(cache.keys().next().value);
    cache.set(a.id,promise);return promise;
  }
  // Open directly from the aspect menu. Thumbnails and dimensions are hints;
  // a slow or unreadable file must not block choosing a different asset.
  function pickReference(rows,names,selected){
    const el=modal('ratioReference','选择画幅参考');
    const header=node('header','wm-head'),title=node('div','');
    title.append(node('h2','','选择画幅参考'),node('p','','点击图片或视频，提交时跟随它的画幅。'));
    header.append(title,xButton(()=>el.close()));
    const grid=node('div','wm-grid');
    const pending=[];
    let active;
    for(const asset of rows){
      const b=button('wm-ref','',()=>el.close(asset.id));
      b.dataset.id=asset.id;
      b.setAttribute('aria-pressed',String(asset.id===selected));
      if(asset.id===selected)active=b;
      const art=node('span','wm-art'),badge=node('span','wm-ratio','…');
      if(asset.type==='image'){
        const img=new Image();img.src=asset.url;img.alt='';art.append(img);
      }else window.videoCovers.bind(art,asset);
      b.title=asset.name;
      b.append(art,node('strong','',names.get(asset.id)),badge,node('small','',asset.name));
      grid.append(b);
      pending.push({asset,b,badge});
    }
    async function measure(){
      while(el.open&&pending.length){
        const {asset,b,badge}=pending.shift();
        try{
          const {w,h,ratio}=await dimensions(asset);
          badge.textContent=ratio;b.title=asset.name+' · '+w+' × '+h;
        }catch{
          badge.textContent='不可用';b.disabled=true;
        }
      }
    }
    el.append(header,grid);
    return new Promise(resolve=>{
      el.onclose=()=>resolve(el.returnValue||null);
      el.showModal();
      (active||grid.firstElementChild)?.focus();
      for(let i=0;i<3;i++)measure();
    });
  }

  function createFraming({assets,labels,toast}){
    const native=$('ratioSelect'),trigger=$('ratioTrigger');
    const visuals=()=>assets().filter(a=>a.type==='image'||a.type==='video');
    const selected=()=>visuals().find(a=>a.id===ref);
    let ref='',info='',revision=0,picking=null;
    function restore(p){
      revision++;info='';
      const mode=p.ratioChoice||p.ratio;
      // 1.2.14 initially stored smart and reference choices under "auto".
      ref=mode==='reference'?p.ratioAssetId||'':'';
      if(mode==='reference')return 'reference';
      if(mode==='auto'||mode==='smart')return 'smart';
      return [...native.options].some(o=>o.value===p.ratio)?p.ratio:'16:9';
    }
    function fields(){
      if(native.value==='reference')return {ratioChoice:'reference',...(ref?{ratioAssetId:ref}:{})};
      return native.value==='smart'?{ratioChoice:'smart'}:{};
    }
    function paint(){
      if(native.value!=='reference'){
        trigger.title=native.value==='smart'?'不附加画幅，由模型判断':'选择画幅比例';
        return;
      }
      trigger.querySelector('[data-ui-select-label]').textContent=info?'指定 · '+info:'指定';
      trigger.title=ref?'跟随 '+(labels().get(ref)||'所选素材')+'，点击「指定」可更换':'请选择参考图片或视频';
    }
    function refresh(){
      const rev=++revision;
      if(native.value!=='reference'){ref=info='';paint();return;}
      const asset=selected();
      if(!asset){ref=info='';paint();return;}
      paint();
      dimensions(asset).then(size=>{
        if(rev===revision){info=size.ratio;paint();}
      }).catch(()=>{if(rev===revision){info='不可用';paint();}});
    }
    function choose(){
      if(!picking)picking=chooseOnce().finally(()=>{picking=null;});
      return picking;
    }
    async function chooseOnce(){
      const rows=visuals();
      if(!rows.length){
        toast('请先添加图片或视频，再指定画幅','info');
        return false;
      }
      try{
        const id=await pickReference(rows,labels(),ref);
        if(!id)return false;
        const asset=visuals().find(a=>a.id===id);
        if(!asset)return false;
        const rev=revision;
        const {ratio}=await dimensions(asset);
        if(rev!==revision)return false;
        // Commit only after selection; Esc keeps the previous framing and draft.
        ref=id;info=ratio;
        native.value='reference';
        native.dispatchEvent(new Event('change',{bubbles:true}));
        return true;
      }catch(e){toast(e.message,'error');return false;}
    }
    async function resolve(interactive=true){
      if(picking&&(!interactive||!await picking))return null;
      if(native.value!=='reference')return {ratio:native.value};
      if(!selected()&&(!interactive||!await choose()))return null;
      const asset=selected();
      if(!asset)return null;
      const rev=revision;
      try{
        const {ratio}=await dimensions(asset);
        return rev===revision?{ratio,...fields()}:null;
      }catch(e){toast(e.message,'error');return null;}
    }
    function replace(id,next){if(ref===id){ref=next;info='';}}
    return {resolve,choose,fields,paint,restore,refresh,replace};
  }

  // A frame is taken directly from the decoded video, not from a screenshot.
  // The crop belongs to the draft, whereas pan and zoom are viewing aids only.
  async function captureFrame(video,crop){
    const still=video.tagName==='IMG';
    if(still?(!video.complete||!video.naturalWidth):(video.seeking||video.readyState<2||!video.videoWidth))
      throw Error('请等画面加载完成');
    const {x,y,w,h}=crop||{x:0,y:0,w:video.naturalWidth||video.videoWidth,h:video.naturalHeight||video.videoHeight};
    if(w*h>40000000)throw Error('画面尺寸过大');
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    try{
      const time=still?0:video.currentTime;
      canvas.getContext('2d').drawImage(video,x,y,w,h,0,0,w,h);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob)throw Error('无法导出当前帧');
      return {bytes:new Uint8Array(await blob.arrayBuffer()),time,w,h};
    }finally{canvas.width=canvas.height=0;}
  }

  async function copyPicture(img,crop,notify){
    try{
      // Read the decoded source, never a screenshot of the scaled viewport.
      const shot=await captureFrame(img,crop);
      const result=await window.museApp.saveFrame(shot.bytes,0,'copy');
      if(!result.ok)throw Error(result.error);
      notify(`已复制图片 · ${shot.w} × ${shot.h}`);
    }catch(err){notify(err.message||'复制图片失败');}
  }
  let coordinatesEnabled=false;
  function bindDetailTools(host,media,cut,on,position){
    const video=media.tagName==='VIDEO';
    let pop,timeout,point,disposed=false;
    const tip=node('div','wm-coordinates'),note=node('div','wm-feedback');
    note.setAttribute('role','status');
    tip.hidden=note.hidden=true;
    host.append(tip,note);
    function notify(text){
      if(disposed||!text)return;
      clearTimeout(timeout);note.hidden=false;note.textContent=text;
      timeout=setTimeout(()=>note.hidden=true,2800);
    }
    function paint(){
      const p=coordinatesEnabled&&point&&!pop?.matches(':popover-open')&&position(point);
      tip.hidden=!p;
      if(!p)return;
      tip.textContent=`X ${(p.u*100).toFixed(1)}%   Y ${(p.v*100).toFixed(1)}%`;
      const r=host.getBoundingClientRect(),dx=point.clientX-r.left,dy=point.clientY-r.top;
      const x=dx+tip.offsetWidth+18<r.width ? dx+14 : dx-tip.offsetWidth-14;
      const y=dy+tip.offsetHeight+20<r.height ? dy+16 : dy-tip.offsetHeight-12;
      tip.style.left=Math.max(4,x)+'px';
      tip.style.top=Math.max(4,y)+'px';
    }
    on(host,'pointermove',e=>{point=e.target===media||e.target===host?e:null;paint();});
    on(host,'pointerleave',()=>{point=null;paint();});
    on(host,'contextmenu',e=>{
      if(!position(e) || ![host,media].includes(e.target))return;
      const playing=video&&!media.paused&&!media.ended;
      if(playing)media.pause();
      tip.hidden=true;point=null;
      const options=[['coordinates','查看坐标',()=>{coordinatesEnabled=!coordinatesEnabled;paint();},coordinatesEnabled]];
      function show(event,actions){
        const current=pop=menu(event,actions);
        current.addEventListener('toggle',()=>{
          if(current.matches(':popover-open')||disposed||pop!==current)return;
          pop=null;
          if(playing&&media.isConnected&&media.paused)media.play().catch(()=>{});
        });
      }
      if(media.tagName==='IMG')options.push(['copy','复制图片',()=>copyPicture(media,cut?.crop,notify)]);
      if(video)options.push(['snapshot','截取当前帧',()=>{
        // Freeze before choosing a destination, even if playback resumes later.
        const frame=captureFrame(media,cut?.crop).catch(err=>{notify(err.message);return null;});
        const send=to=>async()=>{
          const shot=await frame;if(!shot||disposed)return;
          try{
            const result=await window.museApp.saveFrame(shot.bytes,shot.time,to);
            if(result.canceled)return;
            if(!result.ok)throw Error(result.error);
            if(result.folder)window.dispatchEvent(new CustomEvent('library-added',{detail:result.folder.id}));
            const status=to==='copy'?'已复制截帧':result.folder?'已存入「'+result.folder.name+'」':'已保存截帧';
            notify(`${status} · ${shot.w} × ${shot.h} PNG`);
          }catch(err){notify(err.message||'截帧失败');}
        };
        show({target:host,currentTarget:host,clientX:e.clientX,clientY:e.clientY,preventDefault(){},stopPropagation(){}},[
          ['copy','复制',send('copy')],['add','保存到资产库',send('library')],['save','保存到本地',send('local')]
        ]);
      }]);
      show(e,options);
    });
    return {paint,dispose(){
      disposed=true;clearTimeout(timeout);tip.remove();note.remove();
      if(pop?.matches(':popover-open'))pop.hidePopover();
      pop?.remove();
    }};
  }

  // Fit images against the fixed viewport, not against their rendered bounds.
  // Only video needs a moving object-view-box to keep native controls in place.
  function zoomView(host,media,cut,editor){
    const limit=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
    let z=1,x=0,y=0,w=0,h=0,pan=null;
    const reset=button('wm-zoom','100%',()=>{z=1;x=y=0;draw();});
    reset.title='滚轮缩放 · '+(editor?'Alt + 拖动平移':'拖动平移')+' · 点击还原';
    reset.setAttribute('aria-label','还原预览缩放');
    (editor?.toolbar||host).append(reset);
    const dims=()=>editor?editor.size():[media.naturalWidth||media.videoWidth,media.naturalHeight||media.videoHeight];
    const image=!editor && media.tagName==='IMG';
    const surface=editor||image?host:media;
    // Coordinates are percentages of the full visible source (the draft crop,
    // if present), with top left at (0,0). Ignore the letterbox and controls.
    function position(e){
      if(!w||!h||!media.isConnected)return null;
      const r=media.getBoundingClientRect(),b=host.getBoundingClientRect();
      if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)return null;
      let u,v;
      if(image){
        u=(e.clientX-r.left)/r.width;v=(e.clientY-r.top)/r.height;
      }else{
        const dx=(e.clientX-r.left-r.width/2)*media.clientWidth/r.width;
        const dy=(e.clientY-r.top-r.height/2)*media.clientHeight/r.height;
        if(Math.abs(dx)>w/2||Math.abs(dy)>h/2)return null;
        u=.5+(dx-x)/(w*z);v=.5+(dy-y)/(h*z);
      }
      return u>=0&&u<=1&&v>=0&&v<=1?{u,v}:null;
    }
    function draw(){
      const [sw,sh]=dims();
      if(!sw||!sh)return;
      const c=cut?.crop||{x:0,y:0,w:sw,h:sh};
      const scale=Math.min(surface.clientWidth/c.w,surface.clientHeight/c.h);
      w=c.w*scale;h=c.h*scale;
      if(!w||!h)return;
      const maxX=image?Math.max(0,(w*z-surface.clientWidth)/2):w*(z-1)/2;
      const maxY=image?Math.max(0,(h*z-surface.clientHeight)/2):h*(z-1)/2;
      x=limit(x,-maxX,maxX);y=limit(y,-maxY,maxY);
      if(editor){
        Object.assign(editor.frame.style,{width:w*z+'px',height:h*z+'px',transform:'translate('+x+'px,'+y+'px)'});
      }else if(image){
        // A draft crop stays fixed in source coordinates, independent of zoom.
        if(cut?.crop){
          const inset=[c.y/sh,(sw-c.x-c.w)/sw,(sh-c.y-c.h)/sh,c.x/sw];
          media.style.objectViewBox='inset('+inset.map(p=>limit(p,0,1)*100+'%').join(' ')+')';
        }
        Object.assign(media.style,{
          width:w*z+'px',height:h*z+'px',
          transform:`translate(-50%,-50%) translate(${x}px,${y}px)`,
          cursor:pan?'grabbing':z>1?'grab':'zoom-in'
        });
      }else{
        const l=c.x+(c.w-c.w/z)/2-x/(scale*z),t=c.y+(c.h-c.h/z)/2-y/(scale*z);
        const inset=[t/sh,(sw-l-c.w/z)/sw,(sh-t-c.h/z)/sh,l/sw].map(p=>limit(p,0,1)*100+'%');
        media.style.objectViewBox=z===1&&!cut?.crop?'':'inset('+inset.join(' ')+')';
        media.style.cursor=z>1?'grab':'';
      }
      reset.hidden=!editor&&z===1;
      reset.textContent=Math.round(z*100)+'%';
      details?.paint();
    }
    reset.hidden=!editor;
    const events=new AbortController();
    const on=(target,name,fn,opts={})=>target.addEventListener(name,fn,{signal:events.signal,...opts});
    function zoomAt(e,next){
      const r=surface.getBoundingClientRect();
      const halfW=(image?w*z:w)/2,halfH=(image?h*z:h)/2;
      const dx=limit(e.clientX-r.left-r.width/2,-halfW,halfW);
      const dy=limit(e.clientY-r.top-r.height/2,-halfH,halfH);
      x=dx-(dx-x)*next/z;y=dy-(dy-y)*next/z;z=next;
      draw();
    }
    on(host,'wheel',e=>{
      if(!e.deltaY||!w||pan||editor?.dragging())return;
      e.preventDefault();e.stopPropagation();
      const f=Math.exp(-limit(e.deltaY*(e.deltaMode?30:1),-200,200)*.002);
      zoomAt(e,limit(z*f,1,8));
    },{passive:false});
    if(image)on(media,'click',e=>{if(z===1&&w)zoomAt(e,2);});
    on(host,'pointerdown',e=>{
      if(z<=1||e.target===reset||e.button>1||editor?.dragging())return;
      if(editor&&e.button===0&&!e.altKey)return;
      if(!editor&&media.tagName==='VIDEO'&&e.clientY>media.getBoundingClientRect().bottom-54)return;
      e.preventDefault();e.stopPropagation();
      pan={id:e.pointerId,x:e.clientX-x,y:e.clientY-y};
      host.setPointerCapture(e.pointerId);
    },{capture:true});
    on(host,'pointermove',e=>{
      if(pan?.id!==e.pointerId)return;
      x=e.clientX-pan.x;y=e.clientY-pan.y;draw();
    });
    on(host,'lostpointercapture',e=>{
      if(pan?.id===e.pointerId){pan=null;if(image)draw();}
    });
    const details=editor?null:bindDetailTools(host,media,cut,on,position);
    const resize=new ResizeObserver(draw);
    resize.observe(surface);
    on(media,'load',draw);on(media,'loadedmetadata',draw);
    draw();
    return {reset:()=>reset.click(),draw,dispose:()=>{
      resize.disconnect();events.abort();details?.dispose();reset.remove();media.style.objectViewBox='';media.style.cursor='';
      if(image)media.style.width=media.style.height=media.style.transform='';
    }};
  }

  function preview(host,media,cut){
    const zoom=media.tagName==='AUDIO'?null:zoomView(host,media,cut);
    if(cut&&media.tagName!=='IMG'){
      media.onloadedmetadata=()=>{media.currentTime=cut.start;};
      media.onplay=()=>{
        if(media.currentTime<cut.start||media.currentTime>=cut.end-.01)media.currentTime=cut.start;
      };
      media.onseeked=()=>{
        if(media.currentTime<cut.start-.01)media.currentTime=cut.start;
        if(media.currentTime>cut.end+.01)media.currentTime=cut.end;
      };
      media.ontimeupdate=()=>{
        if(!media.paused&&media.currentTime>=cut.end){media.pause();media.currentTime=cut.end;}
      };
    }
    return ()=>{
      zoom?.dispose();
      if(cut)media.onloadedmetadata=media.onplay=media.ontimeupdate=media.onseeked=null;
    };
  }

  function edit(asset,collection,apply){
    if($('mediaEditor'))return;
    const image=asset.type==='image', audio=asset.type==='audio', video=asset.type==='video';
    const d=modal('mediaEditor','裁剪素材');
    d.classList.toggle('wm-audio',audio);
    const header=node('header','wm-head'), title=node('div','wm-title');
    title.append(node('h2','',image?'画面裁剪':audio?'时长裁剪':'裁剪视频'),node('p','',asset.name));
    const close=xButton(()=>d.requestClose());
    header.append(title,close);
    if(image&&/\.gif$/i.test(asset.name))title.querySelector('p').textContent+=' · 动图将保存静态首帧';
    const work=node('div','wm-body'),foot=node('footer','wm-foot'),status=node('span','wm-status','正在读取素材…');
    const save=button('wm-save',collection?'保存设置':'应用到素材池',submit);
    const reset=button('wm-reset','重置',resetAll);
    save.disabled=reset.disabled=true;
    foot.append(status,reset,save);d.append(header,work,foot);
    const stage=node('div','wm-stage'),player=node(image?'img':asset.type,'wm-player');
    player.draggable=false;
    if(!image){player.preload='auto';player.controls=false;}
    let width,height,total,start=0,end,box,drag=null,busy=false,locked=0;
    const frame=node('div','wm-frame'), region=node('div','wm-region'),size=node('strong','wm-size');
    if(!audio){
      frame.append(player,region);stage.append(frame);
      for(const side of ['nw','ne','sw','se']){
        const grip=node('span','wm-grip '+side);grip.dataset.side=side;region.append(grip);
      }
    }else stage.append(player,node('span','wm-note','♫'),node('strong','',asset.name));
    work.append(stage);
    const toolbar=node('div','wm-presets'),presets=node('div','wm-strip');
    let zoom;
    let preset='自由';
    function choosePreset(name){
      preset=name;
      presets.querySelectorAll('button').forEach(el=>el.setAttribute('aria-pressed',String(el.textContent===name)));
      const [a,b]=name.split(':').map(Number);
      locked=name==='原比例'?width/height:(a/b||0);
    }
    if(!audio){
      for(const name of ['自由','原比例','16:9','9:16','1:1','4:3','3:4','21:9']){
        const b=button('wm-preset',name,()=>{
          if(!width||busy)return;
          choosePreset(name);
          if(locked){
            const w=Math.min(width,height*locked),h=w/locked;
            box={x:(width-w)/2,y:(height-h)/2,w,h};
          }
          paint();
        });
        presets.append(b);
      }
      toolbar.append(presets,size);work.append(toolbar);
      zoom=zoomView(stage,player,null,{frame,toolbar,size:()=>[width,height],dragging:()=>!!drag});
    }
    const play=button('wm-play','▶',togglePlay);
    play.setAttribute('aria-label','播放或暂停选区');
    const clock=node('span','wm-clock'), track=node('div','wm-track'),cursor=node('i','wm-cursor');
    const seek=node('input','wm-seek'), left=node('input','wm-left'), right=node('input','wm-right');
    const from=node('input','wm-number'), to=node('input','wm-number');
    const length=node('strong','wm-length');
    let tickId;
    if(!image){
      for(const [el,name] of [[seek,'播放位置'],[left,'裁剪起点'],[right,'裁剪终点'],[from,'开始秒数'],[to,'结束秒数']]){
        el.type=el===from||el===to?'number':'range';el.min=0;el.step='0.01';el.disabled=true;el.setAttribute('aria-label',name);
      }
      const row=node('div','wm-time'), trim=node('div','wm-trim');
      track.append(cursor,seek,left,right);
      row.append(play,clock,track);
      trim.append(node('span','','从'),from,node('span','','至'),to,node('span','','秒'),length);
      work.append(row,trim);
      play.disabled=true;
      seek.oninput=()=>{player.pause();player.currentTime=+seek.value;updateTime();};
      from.onchange=left.oninput=e=>changeTime(+e.target.value,true);
      to.onchange=right.oninput=e=>changeTime(+e.target.value,false);
      player.ontimeupdate=updateTime;
      player.onpause=()=>{play.textContent='▶';};
      player.onplay=()=>{play.textContent='Ⅱ';tick();};
      track.onpointermove=e=>{
        const r=track.getBoundingClientRect(),x=(e.clientX-r.left)/r.width*total;
        left.style.zIndex=Math.abs(x-start)<Math.abs(x-end)?'3':'1';
      };
    }
    function updateTime(){
      if(!total)return;
      const t=player.currentTime;
      clock.textContent=t.toFixed(2)+' s';
      seek.value=t;cursor.style.left=100*t/total+'%';
    }
    function tick(){
      cancelAnimationFrame(tickId);
      if(player.paused||!d.open)return;
      if(player.currentTime>=end){player.pause();player.currentTime=end;updateTime();}
      else {updateTime();tickId=requestAnimationFrame(tick);}
    }
    async function togglePlay(){
      if(busy||!total)return;
      if(!player.paused)return player.pause();
      if(player.currentTime<start||player.currentTime>=end-.02)player.currentTime=start;
      try{await player.play();}catch{status.textContent='无法播放此素材';}
    }
    const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
    function changeTime(t,first){
      player.pause();
      if(first)start=clamp(t,0,end-.04);else end=clamp(t,start+.04,total);
      player.currentTime=first?start:Math.max(start,end-.01);paint();
    }
    function crop(){
      const snap=v=>video?Math.max(2,Math.round(v/2)*2):Math.max(2,Math.round(v));
      const w=Math.min(snap(box.w),width-(video?width%2:0)),h=Math.min(snap(box.h),height-(video?height%2:0));
      return {x:clamp(Math.round(box.x),0,width-w),y:clamp(Math.round(box.y),0,height-h),w,h,width,height};
    }
    function paint(){
      if(!audio){
        const {x,y,w,h}=crop();
        Object.assign(region.style,{left:100*x/width+'%',top:100*y/height+'%',width:100*w/width+'%',height:100*h/height+'%'});
        size.textContent=w+' × '+h;
      }
      if(!image){
        left.value=start;from.value=start.toFixed(2);
        right.value=end;to.value=end.toFixed(2);
        length.textContent='保留 '+(end-start).toFixed(2)+' 秒';
        track.style.setProperty('--from',100*start/total+'%');
        track.style.setProperty('--to',100*end/total+'%');
        updateTime();
      }
    }
    function resetAll(){
      if(busy)return;
      save.disabled=false;
      if(!image){player.pause();player.currentTime=0;start=0;end=total;}
      if(!audio){
        box={x:0,y:0,w:width,h:height};choosePreset('自由');
        zoom.reset();
      }
      paint();
      status.textContent=collection?'只保存设置，添加到工坊后随任务提交':'保留原件，可反复调整。提交时才裁剪。';
    }
    function point(e){
      const rect=frame.getBoundingClientRect();
      return {x:(e.clientX-rect.left)/rect.width*width,y:(e.clientY-rect.top)/rect.height*height};
    }
    frame.onpointerdown=e=>{
      if(busy||!width||e.button!==0)return;
      e.preventDefault();
      const p=point(e);
      const previous=box;let side=e.target.dataset.side;
      if(!region.contains(e.target)){
        side='se';box={...p,w:0,h:0};
      }
      drag={...p,side,previous,origin:{...box}};
      frame.setPointerCapture(e.pointerId);
    };
    frame.onlostpointercapture=()=>{if(drag&&(!box.w||!box.h)){box=drag.previous;paint();}drag=null;};
    frame.onpointermove=e=>{
      if(!drag||busy)return;
      const {x,y}=point(e),{origin:b,side}=drag;
      if(!side){
        box.x=clamp(b.x+x-drag.x,0,width-b.w);box.y=clamp(b.y+y-drag.y,0,height-b.h);
      }else{
        const ax=side.endsWith('e')?b.x:b.x+b.w,ay=side.startsWith('s')?b.y:b.y+b.h;
        const dx=x<ax?-1:1,dy=y<ay?-1:1;
        const mx=dx<0?ax:width-ax,my=dy<0?ay:height-ay;
        let w=clamp(Math.abs(x-ax),2,mx),h=clamp(Math.abs(y-ay),2,my);
        if(locked){w=Math.min(mx,my*locked,Math.max(w,h*locked));h=w/locked;}
        if(w<2||h<2)return;
        box={x:dx<0?ax-w:ax,y:dy<0?ay-h:ay,w,h};
      }
      paint();
    };
    frame.onpointerup=()=>{if(box&&(!box.w||!box.h)){box=drag?.previous||{x:0,y:0,w:width,h:height};paint();}drag=null;};
    function ready(){
      if(!d.open)return;
      if(!audio){
        width=image?player.naturalWidth:player.videoWidth;height=image?player.naturalHeight:player.videoHeight;
        if(!(width>=2&&height>=2))return player.onerror();
        zoom.draw();
      }
      if(!image){
        total=player.duration;
        if(!Number.isFinite(total)||total<.04)return player.onerror();
        for(const el of [seek,left,right,from,to]){el.disabled=false;el.max=total;}
        play.disabled=false;
      }
      save.disabled=reset.disabled=false;resetAll();
      if(asset.cut){
        if(!audio){
          const c=asset.cut.crop;
          if(c.width!==width||c.height!==height){save.disabled=true;status.textContent='原素材尺寸已变化，请重置裁剪';return;}
          box={x:c.x,y:c.y,w:c.w,h:c.h};choosePreset(asset.cut.preset||'自由');
        }
        if(!image){
          start=clamp(asset.cut.start,0,total-.04);end=clamp(asset.cut.end,start+.04,total);
          player.currentTime=start;
        }
        paint();
      }
      if(!audio)frame.title='拖动四角裁剪 · 滚轮缩放 · Alt + 拖动平移';
    }
    async function submit(){
      if(busy)return;
      const cut={};
      let changed=false;
      if(!audio){
        cut.crop=crop();cut.preset=preset;
        const {x,y,w,h}=box;
        changed=!!x||!!y||Math.round(w)!==width||Math.round(h)!==height;
      }
      if(!image){
        player.pause();Object.assign(cut,{start,end});
        changed=changed||start>0||end<total-.0001;
      }
      const next={...asset};
      if(changed)next.cut=cut;else delete next.cut;
      busy=true;work.inert=true;save.disabled=reset.disabled=close.disabled=true;
      status.textContent='正在保存设置…';
      try{
        if(collection){
          const r=await window.museApp.library('setCut',{id:asset.id,collection,cut:next.cut||null});
          if(!r.ok)throw Error(r.error);
        }
        await apply(asset,next);d.close();
      }catch(err){status.textContent=err.message||'保存设置失败';}
      finally{busy=false;work.inert=false;save.disabled=reset.disabled=close.disabled=false;}
    }
    d.oncancel=e=>{if(busy)e.preventDefault();};
    d.onkeydown=e=>{e.stopPropagation();if(!image&&e.key===' '&&!e.target.matches('input,button')){e.preventDefault();togglePlay();}};
    d.onclose=()=>{
      cancelAnimationFrame(tickId);zoom?.dispose();player.onerror=player.onload=player.onloadedmetadata=null;
      if(!image)player.pause();player.removeAttribute('src');if(!image)player.load();
    };
    player.onerror=()=>{save.disabled=true;status.textContent='无法读取素材，请检查文件或格式';};
    if(image)player.onload=ready;else player.onloadedmetadata=ready;
    d.showModal();player.src=asset.url;
  }

  return {createFraming,menu,ratioOf,dimensions,edit,preview,copyPicture};
})();

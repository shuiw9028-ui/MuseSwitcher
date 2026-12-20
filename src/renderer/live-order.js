'use strict';
// Keep the source node attached for Chromium's native drag. Hit-test original
// slots, not animated rectangles (otherwise tiles oscillate under the pointer).
window.bindLiveOrder=function(root,selector,key,{start,finish,commit}){
  let drag;
  const children=()=>[...root.children].filter(el=>el.matches(selector));
  const reset=()=>{
    if(!drag)return;
    for(const el of drag.items){
      el.classList.remove('reorder-origin','reorder-peer','dragging');
      el.style.removeProperty('--shift-x');el.style.removeProperty('--shift-y');
      delete el.dataset.insert;
    }
    root.classList.remove('reorder-active');drag=null;
    finish?.();
  };
  root.addEventListener('dragstart',e=>{
    const src=e.target.closest(selector);
    if(!src||src.parentElement!==root||!e.target.closest('[draggable=true]'))return;
    reset();
    const items=children(),from=items.indexOf(src);
    if(from<0||start?.(e,src)===false)return;
    drag={items,from,src,rects:items.map(el=>el.getBoundingClientRect()),left:root.scrollLeft,top:root.scrollTop,
          box:root.getBoundingClientRect(),at:from};
    const current=drag;
    root.classList.add('reorder-active');
    items.forEach(el=>el.classList.add('reorder-peer'));
    requestAnimationFrame(()=>{if(current===drag)src.classList.add('reorder-origin','dragging');});
  });
  function preview(e){
    if(!drag)return;
    e.preventDefault();e.stopPropagation();
    if(e.dataTransfer)e.dataTransfer.dropEffect='move';
    const {items,from,rects,box}=drag;
    const r=root.getBoundingClientRect();
    const x=e.clientX+root.scrollLeft-drag.left+box.left-r.left;
    const y=e.clientY+root.scrollTop-drag.top+box.top-r.top;
    let nearest=0,score=Infinity;
    for(const [i,b] of rects.entries()){
      const dx=Math.max(b.left-x,x-b.right,0),dy=Math.max(b.top-y,y-b.bottom,0);
      const d=dx*dx+dy*dy;
      if(d<score){nearest=i;score=d;}
    }
    const b=rects[nearest],right=x>=b.left+b.width/2;
    const at=nearest===from?from:nearest+Number(right)-Number(nearest>from);
    if(at===drag.at)return;
    drag.at=at;drag.target=nearest;drag.after=right;
    const order=items.slice();order.splice(from,1);order.splice(at,0,drag.src);
    const singleRow=rects.every(t=>Math.abs(t.top-rects[0].top)<3);
    let left=rects[0].left;
    for(const [slot,el] of order.entries()){
      const old=rects[items.indexOf(el)],next=rects[slot];
      const dx=(singleRow?left:next.left)-old.left;
      const dy=next.top-old.top;
      el.style.setProperty('--shift-x',dx+'px');
      el.style.setProperty('--shift-y',dy+'px');
      if(slot+1<items.length)left+=old.width+rects[slot+1].left-next.right;
    }
  }
  root.addEventListener('dragover',preview,true);
  root.addEventListener('drop',e=>{
    if(!drag)return;
    preview(e);
    const {items,from,at,src,target,after}=drag;
    const now=children(), valid=items.length===now.length&&items.every((el,i)=>now[i]===el);
    reset();
    if(valid&&from!==at)commit(src.dataset[key],items[target].dataset[key],after);
  },true);
  root.addEventListener('dragend',reset,true);
  window.addEventListener('keydown',e=>{if(e.key==='Escape'&&drag)reset();},true);
  window.addEventListener('blur',reset);
  new MutationObserver(()=>{if(drag&&drag.src.parentElement!==root)reset();}).observe(root,{childList:true});
};

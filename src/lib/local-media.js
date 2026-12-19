'use strict';
const fs = require('node:fs');
const { Readable } = require('node:stream');

// file is already resolved by AssetStore / resolveGenerationFile. Never use
// a path from the request itself. Each seek gets its own bounded file stream.
async function mediaResponse(file, request, mime) {
  const info = await fs.promises.stat(file);
  if (!info.isFile()) return new Response(null, {status:404});
  const size = info.size;
  const headers = new Headers({
    'Accept-Ranges':'bytes', 'Content-Type':mime,
    'Access-Control-Allow-Origin':'*', 'Cache-Control':'private, no-store'
  });
  let start = 0, end = size - 1, status = 200;
  const range = request.headers.get('range');
  if (range && request.method !== 'HEAD') {
    const pair = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    if (pair) {
      if (pair[1]) {
        start = Number(pair[1]);
        if (pair[2]) end = Math.min(end,Number(pair[2]));
      } else start = Math.max(0,size-Number(pair[2]));
    }
    if (!pair || !size || start > end || start >= size) {
      headers.set('Content-Range','bytes */'+size);
      headers.set('Content-Length','0');
      return new Response(null,{status:416,headers});
    }
    status = 206;
    headers.set('Content-Range','bytes '+start+'-'+end+'/'+size);
  }
  headers.set('Content-Length',String(end-start+1));
  if (!size || request.method === 'HEAD') return new Response(null,{status,headers});
  const stream = fs.createReadStream(file,{start,end,highWaterMark:128*1024});
  const body = Readable.toWeb(stream,{strategy:{highWaterMark:2,size:()=>1}});
  return new Response(body,{status,headers});
}

module.exports = {mediaResponse};

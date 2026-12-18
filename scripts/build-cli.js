'use strict';
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {schema,help}=require('../src/lib/cli-schema');
function buildCli(out){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'muse-cli-'));
  try {
    const resources={schema:JSON.stringify({ok:true,exit:0,data:schema}),help,
      version:JSON.stringify({ok:true,exit:0,data:{version:schema.version,protocol:1}})};
    const args=['/nologo','/optimize+','/target:exe','/platform:x64','/codepage:65001','/r:System.Web.Extensions.dll','/r:System.Drawing.dll','/r:System.Windows.Forms.dll',
      '/out:'+path.join(tmp,'muse.exe')];
    for(const [key,text] of Object.entries(resources)){
      const file=path.join(tmp,key+'.txt');
      fs.writeFileSync(file,text,'utf8');
      args.push('/resource:'+file+','+key);
    }
    const attributes=path.join(tmp,'version.cs');
    fs.writeFileSync(attributes,'using System.Reflection; [assembly:AssemblyTitle("MuseSwitcher CLI")] [assembly:AssemblyVersion("'+schema.version+'.0")] [assembly:AssemblyFileVersion("'+schema.version+'.0")]');
    const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
    execFileSync(csc,[...args,attributes,path.join(__dirname,'muse.cs')],{stdio:'inherit',windowsHide:true});
    fs.mkdirSync(out,{recursive:true});
    fs.copyFileSync(path.join(tmp,'muse.exe'),path.join(out,'muse.exe'));
    fs.copyFileSync(path.join(__dirname,'..','CLI.md'),path.join(out,'CLI.md'));
    fs.writeFileSync(path.join(out,'muse.schema.json'),JSON.stringify(schema,null,2)+'\n');
    console.log('CLI:',path.join(out,'muse.exe'));
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
}
if(require.main===module) buildCli(path.resolve(process.argv[2] || 'dist/cli'));
module.exports=buildCli;

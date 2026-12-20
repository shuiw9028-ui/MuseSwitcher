"""Create offline packages from a staged build, only the four original ZIPs."""
import contextlib, hashlib, os, struct, sys, zipfile, shutil
from pathlib import Path
work=Path(__file__).resolve().parent
staged,zip4,zip14,zip26,zip213,logo=map(Path,sys.argv[1:])
def write(file,content):
    tmp=file.with_suffix(file.suffix+'.next')
    tmp.write_bytes(content)
    os.replace(tmp,file)
def digest(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def sha(data):return hashlib.sha256(data).hexdigest()
expected=[
    (zip4,'be3d6c733f1b6fb9d713c7c72ed681e117ee912867a13c2bbb06c7eb856360fe'),
    (zip14,'916347248ca5332816c587d04f9eac1ba948b580c9e7ee8c80e70f893a006d89'),
    (zip26,'e160ab85dad03319b256be98c50b75e05ecadffaf7aded06b2588471972c2e7f'),
    (zip213,'0c5b28ee8a9917e8a8b6aff363efc498c5a1805e07824d92e809acdc131453ba'),
]
prefix='MuseSwitcher-Portable/app/'
for name in ['icon.ico','icon-256.png']:write(work/name,(logo/name).read_bytes())
keys=sorted(p.relative_to(staged).as_posix() for p in staged.rglob('*') if p.is_file())
assert len(keys)==81 and all('..' not in k and ':' not in k and '|' not in k for k in keys)
assert set(['muse.exe','MuseSwitcher.exe','muse.schema.json','CLI.md','resources/app.asar','resources/tools/ffmpeg.exe','MuseSwitcher.ico'])<=set(keys)
assert all(k.startswith('locales/') and k.endswith('.pak') or k in {'resources/app.asar','resources/tools/ffmpeg.exe'} or
           k in {'muse.exe','MuseSwitcher.exe','muse.schema.json','MuseSwitcher.ico','CLI.md','使用说明.txt','README.md',
           'chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','dxcompiler.dll','dxil.dll','ffmpeg.dll',
           'icudtl.dat','libEGL.dll','libGLESv2.dll','LICENSE','LICENSES.chromium.html','resources.pak','snapshot_blob.bin',
           'THIRD_PARTY_NOTICES.md','v8_context_snapshot.bin','version','vk_swiftshader_icd.json','vk_swiftshader.dll','vulkan-1.dll'} for k in keys)
origins=[]
with contextlib.ExitStack() as stack:
    for p,h in expected:
        assert digest(p)==h
        z=stack.enter_context(zipfile.ZipFile(p))
        entries={i.filename.replace('\\','/'):i for i in z.infolist()}
        root={zip26:'MuseSwitcher-1.2.6-win32-x64/',zip213:'MuseSwitcher-1.2.13-win32-x64/'}.get(p,prefix)
        origins.append(lambda name,z=z,entries=entries,prefix=root:z.open(entries[prefix+name]) if prefix+name in entries else None)
    delta=stack.enter_context(zipfile.ZipFile(work/'delta.next','w',zipfile.ZIP_DEFLATED,compresslevel=6))
    full=stack.enter_context(zipfile.ZipFile(work/'full.next','w',zipfile.ZIP_DEFLATED,compresslevel=6))
    lines=[]
    for key in keys:
        file=staged/key
        length=file.stat().st_size
        h=digest(file)
        kind='copy'
        old=[]
        full.write(file,prefix+key)
        if key=='MuseSwitcher.exe':
            block=16384
            offsets=set()
            for init in origins:
                shaOld=hashlib.sha256()
                with init(key) as f,file.open('rb') as newer:
                    for offset in range(0,length,block):
                        n=newer.read(block)
                        b=f.read(block)
                        assert len(n)==len(b)
                        shaOld.update(b)
                        if b!=n:offsets.add(offset)
                    assert not f.read(1)
                old.append(shaOld.hexdigest())
            assert len(old)==4 and len(set(old))==4 and 0<len(offsets)<=60
            data=bytearray(struct.pack('<i',len(offsets)))
            with file.open('rb') as f:
                for offset in sorted(offsets):
                    f.seek(offset);b=f.read(block)
                    data.extend(struct.pack('<ii',offset,len(b)));data.extend(b)
            delta.writestr('blocks',data)
            print('Verified',len(old),'sources. Changed blocks:',len(offsets),flush=True)
            kind='blocks'
        else:
            for init in origins:
                stream=init(key)
                if stream:
                    with stream: orig=hashlib.file_digest(stream,'sha256').hexdigest()
                else: orig=None
                if orig!=h:
                    kind='new'
                    delta.write(file,prefix+key)
                    break
        lines.append('|'.join([key,str(length),h,','.join(old),kind]))
    write(work/'files.tsv',('\n'.join(lines)+'\n').encode())
for stem in ('delta','full'):
    p=work/(stem+'.zip')
    os.replace(work/(stem+'.next'),p)
    with zipfile.ZipFile(p) as z:assert z.testzip() is None
    print(stem,p.stat().st_size,digest(p))

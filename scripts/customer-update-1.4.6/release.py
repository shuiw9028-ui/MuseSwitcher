import sys,zipfile,shutil,os,uuid,hashlib
from pathlib import Path
base=Path(__file__).resolve().parent
out=Path(sys.argv[1]).resolve()
assert not out.exists()
stage=out.with_name('.delivery-146-'+uuid.uuid4().hex)
stage.mkdir()
def sha(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
for mode in ('negative','zip4','zip14','zip26','zip213','full','folder4','folder14','folder26','folder213','unsupported'):
    text=(base/('check-'+mode+'.log')).read_text(encoding='utf-8-sig')
    assert 'PASS' in text and ('COMPLETE '+('folder' if mode.startswith('folder') else mode) in text if mode!='negative' else 'no left-over stage' in text)
note=stage/'MuseSwitcher-1.4.6-Notes.txt'
note.write_bytes((base/'notice.txt').read_text('utf8').replace('\n','\r\n').encode('utf-8-sig'))
poster=stage/'MuseSwitcher-1.4.6-Announcement.png'
shutil.copyfile(base/'Bulletin.png',poster)
for mode in ('Delta','Full'):
    stem='MuseSwitcher-Update-1.4.6-'+mode
    exe=stage/(stem+'.exe')
    shutil.copyfile(base/exe.name,exe)
    assert sha(exe)==sha(base/exe.name)
    zpath=stage/(stem+'.zip')
    with zipfile.ZipFile(zpath,'w',zipfile.ZIP_DEFLATED,compresslevel=2) as z:
        z.write(exe,exe.name)
        z.write(note,'使用说明与更新内容.txt')
        z.write(poster,'更新公告.png')
    with zipfile.ZipFile(zpath) as z:
        assert len(z.namelist())==3 and z.testzip() is None
        with z.open(exe.name) as f:assert hashlib.file_digest(f,'sha256').hexdigest()==sha(exe)
        assert z.read('更新公告.png')==poster.read_bytes()
    print(mode,zpath.stat().st_size,sha(zpath))
sums=''.join(sha(f)+'  '+f.name+'\r\n' for f in sorted(stage.iterdir()))
(stage/'SHA256SUMS.txt').write_text(sums,'ascii',newline='')
os.replace(stage,out)

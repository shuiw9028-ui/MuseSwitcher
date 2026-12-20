using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Reflection;
using System.Diagnostics;
using System.Threading;
using System.Text;
using System.Security.Cryptography;
using System.Windows.Forms;

[assembly:AssemblyTitle("Muse 切号台 · 版本更新")]
[assembly:AssemblyDescription("Windows x64 · Muse 切号台 1.1.4 / 1.1.14 / 1.2.6 / 1.2.13 → 1.4.6")]
[assembly:AssemblyProduct("Muse 切号台")]
[assembly:AssemblyVersion("1.4.6.0")]
[assembly:AssemblyFileVersion("1.4.6.0")]

namespace MuseUpdate {
internal sealed class Install {
    public const string FileName="MuseSwitcher.exe", Display="Muse 切号台";
    const string Prefix="MuseSwitcher-Portable/app/", OldZip="MuseSwitcher-1.1.4-win32-x64-portable.zip";
#if FULL
    public static readonly bool Full=true;
#else
    public static readonly bool Full=false;
#endif
    public static Stream Asset(string key) {
        var s=typeof(Install).Assembly.GetManifestResourceStream(key);
        if(s==null)throw new InvalidDataException("更新包缺少文件，请重新获取更新程序。");
        return s;
    }
    sealed class Entry {
        public readonly string PathName,Hash,Old,Kind;
        public readonly long Len;
        public Entry(string line) {
            var p=line.Split('|');PathName=p[0].Replace('/','\\');Len=long.Parse(p[1]);Hash=p[2];Old=p[3];Kind=p[4];
            if(Path.IsPathRooted(PathName)||PathName.Contains("..")||PathName.Contains(':')||Len<0)throw new InvalidDataException();
        }
    }
    static Entry[] LoadManifest() {
        using(var r=new StreamReader(Asset("files"),Encoding.UTF8)){
            var list=r.ReadToEnd().Split(new[]{'\r','\n'},StringSplitOptions.RemoveEmptyEntries).Select(s=>new Entry(s)).ToArray();
            if(list.Length!=81||list.Select(v=>v.PathName).Distinct(StringComparer.OrdinalIgnoreCase).Count()!=81)throw new InvalidDataException();
            return list;
        }
    }
    static readonly Entry[] Files=LoadManifest();
    static readonly Entry Executable=Files.Single(v=>v.PathName==FileName);
    readonly string root, desktop, downloads, home;
    readonly Func<bool> isRunning;
    public string Shortcut {get;private set;}
    public string Location {get;private set;}
    public Action<int,string> Progress=delegate{};
    public string Target {get{return Path.Combine(Location,FileName);}}
    public Install(string rootDir,string desktopDir,string downloadsDir,string entryDir,Func<bool> running) {
        root=Path.GetFullPath(rootDir);desktop=desktopDir;downloads=downloadsDir;home=entryDir;isRunning=running;
    }
    [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath(ref Guid id,uint flags,IntPtr user,out IntPtr path);
    [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern void SHChangeNotify(int evt, uint flags,string file,IntPtr zero);
    static string Downloads(){
        Guid id=new Guid("374DE290-123F-4565-9164-39C4925E467B");IntPtr ptr;
        if(SHGetKnownFolderPath(ref id,0,IntPtr.Zero,out ptr)!=0)return null;
        try{return Marshal.PtrToStringUni(ptr);}finally{Marshal.FreeCoTaskMem(ptr);}
    }
    public static bool Running() {
        int sid=Process.GetCurrentProcess().SessionId;
        foreach(var p in Process.GetProcessesByName("MuseSwitcher")){
            using(p){try{if(!p.HasExited && p.SessionId==sid)return true;}catch(InvalidOperationException){}}
        }
        return false;
    }
    public static Install Current(){
        return new Install(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","MuseSwitcher"),
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),Downloads(),AppDomain.CurrentDomain.BaseDirectory,Running);
    }
    static bool FileMatch(string p,string expected){
        if(!File.Exists(p))return false;
        using(var h=SHA256.Create())using(var s=new FileStream(p,FileMode.Open,FileAccess.Read,FileShare.Read,131072,FileOptions.SequentialScan)){
            string actual=BitConverter.ToString(h.ComputeHash(s)).Replace("-","");
            return expected.Split(',').Contains(actual,StringComparer.OrdinalIgnoreCase);
        }
    }
    static bool ProfileOK(string dir){
        string exe=Path.Combine(dir,FileName);
        if(!File.Exists(exe)||!File.Exists(Path.Combine(dir,"resources","app.asar")))return false;
        var v=FileVersionInfo.GetVersionInfo(exe).ProductVersion;
        var asar=Path.Combine(dir,"resources","app.asar");
        return (v=="1.2.13" && FileMatch(asar,Asar213)) || (v=="1.1.4" && FileMatch(asar,Asar4)) || (v=="1.1.14" && FileMatch(asar,Asar14)) || (v=="1.2.6" && FileMatch(asar,Asar26));
    }
    const string Asar4="4e9b9558a14b926187665892346008574d4e5a217cfc06d212e5d3243a5d12ff";
    const string Asar14="a1c4ec966ca1e3367b107f8a38a38ccf42b47926657b17ae33eea1fb934a7a3d";
    const string Asar26="01d1fe6ad3300f5b1a769981ceab492b825e34802b1a253c5ff9344fd0c537da";
    const string Asar213="b505b95d86c041f84412dc2854a04aa5531d621d95164161cc20b5020b3d4f6f";
    const string Prefix213="MuseSwitcher-1.2.13-win32-x64/";
    const string Prefix26="MuseSwitcher-1.2.6-win32-x64/";
    static readonly string[] OldArchives={Prefix213.TrimEnd('/')+".zip",Prefix26.TrimEnd('/')+".zip",OldZip,OldZip.Replace("1.1.4","1.1.14")};
    // 1.1.4 was archived with Windows separators; later portable releases use ZIP separators.
    static ZipArchiveEntry Lookup(ZipArchive zip,string key){
        return zip.GetEntry(key)??zip.GetEntry(key.Replace('/','\\'));
    }
    static string SourcePrefix(ZipArchive z) {
        if(Lookup(z,Prefix213+FileName)!=null)return Prefix213;
        return Lookup(z,Prefix26+FileName)!=null?Prefix26:Prefix;
    }
    static bool ZipOK(string f){
        if(!File.Exists(f))return false;
        try{using(var z=ZipFile.OpenRead(f)){
            var prefix=SourcePrefix(z);
            var e=Lookup(z,prefix+FileName);
            var a=Lookup(z,prefix+"resources/app.asar");
            if(e==null || e.Length!=Executable.Len || a==null || a.Length>(prefix==Prefix213?4938204:prefix==Prefix26?4837935:3*1024*1024))return false;
            using(var s=a.Open())using(var hash=SHA256.Create()){
                var digest=BitConverter.ToString(hash.ComputeHash(s)).Replace("-","").ToLowerInvariant();
                return prefix==Prefix213 ? digest==Asar213 : prefix==Prefix26 ? digest==Asar26 : (digest==Asar4||digest==Asar14);
            }
        }}catch(IOException){return false;}catch(InvalidDataException){return false;}
    }
    public static string FromSelection(string f) {
        if(string.IsNullOrEmpty(f))return null;
        if(f.EndsWith(".zip",StringComparison.OrdinalIgnoreCase))return ZipOK(f)?f:null;
        string d=Directory.Exists(f)?f:Path.GetDirectoryName(f);
        if(string.IsNullOrEmpty(d))return null;
        foreach(var path in new[]{d,Path.Combine(d,"app"),Path.Combine(d,"MuseSwitcher-Portable","app")})
            if(ProfileOK(path))return path;
        return null;
    }
    public string FindSource() {
        if(Full)return null;
        var desktopLink=Path.Combine(desktop,Display+".lnk");
        if(File.Exists(desktopLink)){
            try{
                var prior=LinkTarget(desktopLink);
                if(IsOurs(prior)&&File.Exists(prior)){
                    var path=FromSelection(prior);
                    if(path!=null)return path;
                }
            }catch(IOException){}catch(UnauthorizedAccessException){}
        }
        var dirs=new[]{home,Path.Combine(root,"1.2.13"),Path.Combine(root,"1.2.6"),Path.Combine(root,"1.1.14"),Path.Combine(root,"1.1.4"),Path.Combine(root,"v114"),desktop,downloads,Path.Combine(Path.GetPathRoot(root),"MuseSwitcher")};
        foreach(string dir in dirs.Where(x=>!string.IsNullOrWhiteSpace(x)).Distinct(StringComparer.OrdinalIgnoreCase)){
            try{
                if(!Directory.Exists(dir))continue;
                string f=FromSelection(dir);
                if(f!=null)return f;
                foreach(var legacy in OldArchives) {
                    f=FromSelection(Path.Combine(dir,Path.GetFileNameWithoutExtension(legacy)));
                    if(f!=null)return f;
                }
                foreach(var key in OldArchives){
                    string zip=Path.Combine(dir,key);if(ZipOK(zip))return zip;
                }
            }catch(IOException){}catch(UnauthorizedAccessException){}
        }
        return null;
    }
    void Guard() {
        if(isRunning())throw new InvalidOperationException("Muse 切号台正在运行。请等任务结束并完全退出软件，再点击重试。");
    }
    static Stream ZipStream(ZipArchive z,string name,long max){
        var entry=Lookup(z,name);
        if(entry==null||entry.Length>max)throw new InvalidDataException("文件不完整："+name+"。请改用完整更新包。");
        return entry.Open();
    }
    static void CopyExact(Stream from,string to,long len) {
        using(from)using(var dest=new FileStream(to,FileMode.CreateNew,FileAccess.Write,FileShare.None,131072)){
            byte[] buf=new byte[131072];long written=0;int n;
            while((n=from.Read(buf,0,buf.Length))!=0){
                written+=n;if(written>len)throw new InvalidDataException("源文件大小异常。");dest.Write(buf,0,n);
            }
            if(written!=len)throw new InvalidDataException("文件不完整，请使用完整更新包。");
        }
    }
    static void ApplyBlocks(ZipArchive pack,string output) {
        if(!FileMatch(output,Executable.Old))throw new InvalidDataException("所选文件不是原版 1.1.4、1.1.14、1.2.6 或 1.2.13，请选择原始压缩包或使用完整更新包。");
        using(var data=new BinaryReader(ZipStream(pack,"blocks",1048576)))
        using(var s=new FileStream(output,FileMode.Open,FileAccess.Write,FileShare.None)){
            int total=data.ReadInt32();
            if(total<1 || total>60)throw new InvalidDataException();
            for(int i=0;i<total;i++){
                int offset=data.ReadInt32(),count=data.ReadInt32();
                if(offset<0||offset%16384!=0||count<1||count>16384||(long)offset+count>s.Length)throw new InvalidDataException();
                var block=data.ReadBytes(count);if(block.Length!=count)throw new EndOfStreamException();
                s.Position=offset;s.Write(block,0,count);
            }
        }
    }
    void Assemble(string folder,string source) {
        using(var pack=new ZipArchive(Asset("payload"),ZipArchiveMode.Read))
        using(var old=(!Full&&File.Exists(source))?ZipFile.OpenRead(source):null){
            string oldPrefix=old==null?null:SourcePrefix(old);
            long total=Files.Sum(v=>v.Len),done=0;
            foreach(var entry in Files.OrderBy(v=>v.PathName==FileName?0:1)){
                string key=Prefix+entry.PathName.Replace('\\','/');
                string path=Path.Combine(folder,entry.PathName);
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                Stream s;
                if(Full||entry.Kind=="new")s=ZipStream(pack,key,entry.Len);
                else if(old!=null)s=ZipStream(old,oldPrefix+entry.PathName.Replace('\\','/'),entry.Len);
                else s=File.OpenRead(Path.Combine(source,entry.PathName));
                CopyExact(s,path,entry.Len);
                if(!Full&&entry.Kind=="blocks")ApplyBlocks(pack,path);
                done+=entry.Len;
                Progress(8+(int)(54*done/total),"正在准备新版文件…");
            }
        }
    }
    bool Valid(string folder,bool allowIcon) {
        if(!Directory.Exists(folder))return false;
        var expected=new HashSet<string>(Files.Select(e=>e.PathName),StringComparer.OrdinalIgnoreCase);
        if(allowIcon)expected.Add("MuseSwitcher.ico");
        var dirs=new Stack<string>();dirs.Push(folder);
        while(dirs.Count>0){
            string d=dirs.Pop();
            if((File.GetAttributes(d)&FileAttributes.ReparsePoint)!=0)return false;
            foreach(string sub in Directory.GetDirectories(d))dirs.Push(sub);
            foreach(string f in Directory.GetFiles(d)){
                if((File.GetAttributes(f)&FileAttributes.ReparsePoint)!=0||!expected.Contains(f.Substring(folder.Length+1)))return false;
            }
        }
        int count=0;
        foreach(var e in Files){
            string f=Path.Combine(folder,e.PathName);
            if(!File.Exists(f)||new FileInfo(f).Length!=e.Len||!FileMatch(f,e.Hash))return false;
            Progress(64+25*(++count)/Files.Length,"正在校验新版文件   "+count+" / "+Files.Length);
        }
        return true;
    }
    static void DeleteStage(string d){
        if(!Directory.Exists(d)||(File.GetAttributes(d)&FileAttributes.ReparsePoint)!=0)return;
        foreach(string f in Directory.GetFiles(d))File.Delete(f);
        foreach(string sub in Directory.GetDirectories(d))DeleteStage(sub);
        Directory.Delete(d,false);
    }
    public void Apply(string source) {
        Guard();
        if(!Environment.Is64BitOperatingSystem)throw new PlatformNotSupportedException("仅支持 Windows x64。");
        if(string.IsNullOrWhiteSpace(desktop)||!Directory.Exists(desktop))throw new IOException("无法找到当前用户的桌面。");
        Directory.CreateDirectory(root);
        if(!Full && !string.IsNullOrEmpty(source) && FromSelection(source)==null)
            throw new InvalidDataException("所选文件不是原版 1.1.4、1.1.14、1.2.6 或 1.2.13，请改用原始文件或完整包。");
        Progress(3,"检查当前版本与安装目录…");
        var release=typeof(Install).Assembly.GetName().Version;
        string final=Path.Combine(root,release.ToString(3));
        if(File.Exists(Path.Combine(desktop,Display+".lnk"))){
            string dest=LinkTarget(Path.Combine(desktop,Display+".lnk"));
            if(IsOurs(dest)&&File.Exists(dest)){
                var info=FileVersionInfo.GetVersionInfo(dest);
                if(new Version(info.FileMajorPart,info.FileMinorPart,info.FileBuildPart)>new Version(release.Major,release.Minor,release.Build))
                    throw new InvalidOperationException("桌面已指向更高版本，本次不会降级。");
            }
        }
        if(!Valid(final,true)){
            if(!Full&&string.IsNullOrEmpty(source))throw new InvalidOperationException("请选择1.1.4、1.1.14、1.2.6 或 1.2.13 文件或改用完整更新包。");
            if(new DriveInfo(Path.GetPathRoot(root)).AvailableFreeSpace<620L*1024*1024)
                throw new IOException("本地磁盘空间不足，请至少留出 620 MB。");
            string id=Guid.NewGuid().ToString("N");
            if(Directory.Exists(final)||File.Exists(final))final+="-"+id.Substring(0,8);
            string stage=Path.Combine(root,".updating-"+id);
            Directory.CreateDirectory(stage);
            try{
                Assemble(stage,source);
                if(!Valid(stage,false))throw new InvalidDataException("文件校验未通过，未切换版本。请重新获取完整更新包。");
                Guard();Directory.Move(stage,final);
            }finally{try{if(Directory.Exists(stage))DeleteStage(stage);}catch(IOException){}catch(UnauthorizedAccessException){}}
        }
        Location=final;
        Guard();
        Progress(92,"正在设置桌面快捷方式…");
        Shortcut=SaveLink();
        Progress(100,"更新完成");
    }
    static string LinkTarget(string link) {
        object shell=null,obj=null;
        try{
            shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));obj=((dynamic)shell).CreateShortcut(link);
            return (string)((dynamic)obj).TargetPath;
        }catch(COMException){return "";}
        finally{if(obj!=null)Marshal.FinalReleaseComObject(obj);if(shell!=null)Marshal.FinalReleaseComObject(shell);}
    }
    static bool IsOurs(string path) {
        return !string.IsNullOrWhiteSpace(path)&&string.Equals(Path.GetFileName(path),FileName,StringComparison.OrdinalIgnoreCase);
    }
    string IconPath() {
        string f=Path.Combine(Location,"MuseSwitcher.ico");
        if(!File.Exists(f)){
            string t=f+"."+Guid.NewGuid().ToString("N")+".tmp";
            try{
                using(var s=Asset("ico"))using(var d=new FileStream(t,FileMode.CreateNew,FileAccess.Write,FileShare.None))s.CopyTo(d);
                File.Move(t,f);
            }finally{if(File.Exists(t))File.Delete(t);}
        }
        using(var s=Asset("ico"))using(var h=SHA256.Create()){
            return FileMatch(f,BitConverter.ToString(h.ComputeHash(s)).Replace("-",""))?f:Target;
        }
    }
    string SaveLink() {
        string name=Display;
        string link=Path.Combine(desktop,name+".lnk");
        for(int i=1;File.Exists(link)&&!IsOurs(LinkTarget(link));i++){
            name=Display+" 1.4.6"+(i==1?"":" ("+i+")"); link=Path.Combine(desktop,name+".lnk");
        }
        string tmp=Path.Combine(desktop,"Muse-"+Guid.NewGuid().ToString("N")+".lnk");
        object shell=null,obj=null;
        try{
            shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            obj=((dynamic)shell).CreateShortcut(tmp);
            dynamic l=obj;l.TargetPath=Target;l.WorkingDirectory=Location;l.WindowStyle=1;
            l.IconLocation=IconPath()+",0";l.Description="Muse 切号台 · 创作工坊 1.4.6";l.Save();
            if(!string.Equals(LinkTarget(tmp),Target,StringComparison.OrdinalIgnoreCase))throw new IOException("快捷方式校验失败。");
            if(File.Exists(link)){
                if(!IsOurs(LinkTarget(link)))throw new IOException("桌面快捷方式已变化，请重试。");
                string back=Path.Combine(root,"Previous shortcuts");Directory.CreateDirectory(back);
                File.Copy(link,Path.Combine(back,Guid.NewGuid().ToString("N")+".lnk"),false);
                if(!MoveFileEx(tmp,link,9))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }else File.Move(tmp,link);
            SHChangeNotify(0x2000,0x1005,link,IntPtr.Zero);
            return link;
        }finally{
            if(obj!=null)Marshal.FinalReleaseComObject(obj);if(shell!=null)Marshal.FinalReleaseComObject(shell);
            if(File.Exists(tmp))File.Delete(tmp);
        }
    }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool MoveFileEx(string from,string to,int flags);
    public bool OpenApp() {
        Guard();
        if(!FileMatch(Target,Executable.Hash))throw new IOException("主程序已变化，请重新运行更新程序。");
        var cmd=new ProcessStartInfo(Target){WorkingDirectory=Location,UseShellExecute=false,WindowStyle=ProcessWindowStyle.Normal};
        cmd.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
        using(var p=Process.Start(cmd)){
            for(int n=0;n<80;n++){
                if(p.WaitForExit(200))return false;
                p.Refresh();
                if(p.MainWindowHandle!=IntPtr.Zero&&p.MainWindowTitle.Contains("1.4.6"))return true;
            }
        }
        return false;
    }
}
}

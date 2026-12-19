using System;
using System.IO;
using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Linq;
using System.Text;
using System.Windows.Forms;
using System.Runtime.InteropServices;

// Only temporary desktop/program directories are supplied to the installer.
class Check {
    static string work, mode, area, source, desktop, root;
    static Type install;
    static void Require(bool value,string text) {
        if(!value)throw new Exception("FAIL: "+text);
        Console.WriteLine("PASS "+text);
    }
    static string Hash(string file) {
        using(var sha=SHA256.Create())using(var f=File.OpenRead(file))
            return BitConverter.ToString(sha.ComputeHash(f)).Replace("-","").ToLowerInvariant();
    }
    static object Engine(bool busy) {
        return Activator.CreateInstance(install,new object[]{root,desktop,
            mode.StartsWith("zip")?Path.GetDirectoryName(source):area,area,(Func<bool>)(()=>busy)});
    }
    static void Apply(object engine,string file) {
        install.GetMethod("Apply").Invoke(engine,new object[]{file});
    }
    static void Reject(object engine,string file,string expected) {
        try {Apply(engine,file);}
        catch(TargetInvocationException e) {Require(e.InnerException.Message.Contains(expected),expected);return;}
        throw new Exception("Should not install");
    }
    static string Get(object engine,string field) {
        return (string)install.GetProperty(field).GetValue(engine,null);
    }
    static string Snapshot(string dir) {
        return string.Join(",",Directory.GetFiles(dir,"*",SearchOption.AllDirectories).OrderBy(x=>x).Select(p=>Hash(p)));
    }
    [STAThread] static int Main(string[] args) {
        try {
            work=AppDomain.CurrentDomain.BaseDirectory;
            mode=args[0];source=Path.GetFullPath(args[1]);
            area=Path.Combine(work,"case-"+mode+"-"+args[2]);
            if(Directory.Exists(area))throw new IOException("Fresh test directory required");
            desktop=Path.Combine(area,"Desktop");
            root=Path.Combine(area,"Programs","MuseSwitcher");
            var fixture=Path.Combine(area,"MockData");
            Directory.CreateDirectory(desktop);
            Directory.CreateDirectory(fixture);
            var jdir=Path.Combine(fixture,"generations","j0001");
            Directory.CreateDirectory(jdir);
            File.Copy(args[3],Path.Combine(jdir,"video-1.mp4"));
            File.WriteAllText(Path.Combine(fixture,"accounts.json"),"{\"version\":1,\"accounts\":[],\"settings\":{\"autoLogin\":false,\"view\":\"studio\"}}");
            File.WriteAllText(Path.Combine(fixture,"jobs.json"),"{\"version\":1,\"nextSeq\":2,\"jobs\":[{\"id\":\"j0001\",\"seq\":1,\"status\":\"succeeded\",\"stage\":\"done\",\"promptOriginal\":\"legacy\",\"params\":{\"duration\":4,\"ratio\":\"16:9\",\"count\":1},\"outputs\":[{\"index\":1,\"file\":\"video-1.mp4\",\"duration\":4,\"width\":640,\"height\":360}],\"assets\":[],\"trace\":[]}]}");
            File.WriteAllText(Path.Combine(fixture,"studio-draft.json"),"{\"version\":1,\"promptTokens\":[{\"type\":\"text\",\"text\":\"legacy draft\"}],\"assets\":[]}");
            string profileBefore=Snapshot(fixture);
            bool full=mode=="full";
            var assembly=Assembly.LoadFrom(Path.Combine(work,"MuseSwitcher-Update-1.2.13-"+(full?"Full":"Delta")+".exe"));
            install=assembly.GetType("MuseUpdate.Install");
            var engine=Engine(false);
            string link=Path.Combine(desktop,"Muse 切号台.lnk");
            dynamic ws=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic old=ws.CreateShortcut(link);
            old.TargetPath=full?Path.Combine(Environment.SystemDirectory,"notepad.exe"):
                Path.Combine(mode=="folder"?source:area,"MuseSwitcher.exe");
            old.Save();
            Marshal.FinalReleaseComObject(old);
            string linkBefore=Hash(link);
            if(mode=="unsupported"){
                Require(install.GetMethod("FromSelection").Invoke(null,new object[]{source})==null,"unsupported folder excluded");
                Reject(engine,source,"不是原版");
                Require(Hash(link)==linkBefore&&Snapshot(fixture)==profileBefore,"unsupported update leaves shortcut and data unchanged");
                Require(!Directory.GetDirectories(root).Any(),"no left-over stage");
                Console.WriteLine("COMPLETE unsupported");
                return 0;
            }
            if(mode=="negative"){
                Reject(Engine(true),source,"正在运行");
                string bad=Path.Combine(area,"corrupt");Directory.CreateDirectory(bad);
                using(var f=File.Create(Path.Combine(bad,"MuseSwitcher.exe")))f.SetLength(246319616);
                Reject(engine,bad,"不是原版");
                Require(Hash(link)==linkBefore&&Snapshot(fixture)==profileBefore,"failed update leaves shortcut and data unchanged");
                Require(!Directory.GetDirectories(root).Any(),"no left-over stage");
                return 0;
            }
            var src=(string)install.GetMethod("FindSource").Invoke(engine,null);
            Require(full ? src==null : string.Equals(source,src,StringComparison.OrdinalIgnoreCase),"automatic source "+mode);
            if(!full) {
                string selected=mode=="folder"?Path.Combine(source,"MuseSwitcher.exe"):source;
                Require((string)install.GetMethod("FromSelection").Invoke(null,new object[]{selected})==source,"manual selection");
            }
            var sourceFile=mode=="folder"?Path.Combine(source,"MuseSwitcher.exe"):source;
            var prior=full?"":Hash(sourceFile);
            Apply(engine,src);
            string dest=Get(engine,"Location");
            string target=Get(engine,"Target");
            var files=File.ReadAllLines(Path.Combine(work,"files.tsv"));
            Require(files.Single(x=>x.StartsWith("MuseSwitcher.exe|")).Split('|')[3].Split(',').Distinct().Count()==3,"three distinct source digests");
            foreach(string row in files){
                var parts=row.Split('|');
                if(Hash(Path.Combine(dest,parts[0]))!=parts[2])throw new IOException("Wrong file "+parts[0]);
            }
            Require(files.Length==80 && Directory.GetFiles(dest,"*",SearchOption.AllDirectories).Length==80,"all 80 files match the complete release");
            Require(FileVersionInfo.GetVersionInfo(target).ProductVersion=="1.2.13","GUI 1.2.13");
            Require(FileVersionInfo.GetVersionInfo(Path.Combine(dest,"muse.exe")).FileVersion=="1.2.13.0","CLI 1.2.13");
            dynamic newer=ws.CreateShortcut(Get(engine,"Shortcut"));
            Require((string)newer.TargetPath==target && File.Exists(((string)newer.IconLocation).Split(',')[0]),"desktop link and icon");
            Marshal.FinalReleaseComObject(newer);Marshal.FinalReleaseComObject(ws);
            Require(Snapshot(fixture)==profileBefore,"mock data unchanged");
            if(full)Require(linkBefore==Hash(link) && Get(engine,"Shortcut")!=link,"unrelated link untouched");
            else {
                Require(Hash(sourceFile)==prior,"original source unmodified");
                Require(linkBefore==Hash(Directory.GetFiles(Path.Combine(root,"Previous shortcuts")).Single()),"original link backup matches");
                Apply(engine,src);
                Require(Get(engine,"Location")==dest,"repeat install is idempotent");
            }
            Console.WriteLine("COMPLETE "+mode);
            return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}
    }
}

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

// Small Windows console front end. No Node installation or listening network port.
internal static class MuseCli {
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16777216 };
    static readonly string Dir = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string Profile = Environment.GetEnvironmentVariable("MUSE_SWITCHER_DATA_DIR") ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MuseSwitcher");
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);
    static string Resource(string name) {
        using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using (var reader = new StreamReader(stream, Utf8)) return reader.ReadToEnd();
    }
    static int Fail(int exit, string code, string message) {
        Console.WriteLine(Json.Serialize(new {ok=false, exit, error=new {code, message}}));
        return exit;
    }
    static NamedPipeClientStream Connect(out string token) {
        token = null;
        NamedPipeClientStream pipe = null;
        try {
            string file = Path.Combine(Profile, "muse-cli.json");
            if (!File.Exists(file)) return null;
            var info = Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(file, Utf8));
            string name = (string)info["pipe"];
            if (!Regex.IsMatch(name, @"^MuseSwitcher-[0-9a-f]{32}$")) return null;
            pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Identification);
            pipe.Connect(450);
            uint server;
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out server) || server != Convert.ToUInt32(info["pid"])) throw new IOException();
            token = (string)info["token"];
            return pipe;
        } catch {
            if (pipe != null) pipe.Dispose();
            return null;
        }
    }
    // Only a display label and pseudonymous, stable session key leave the client.
    static object Caller() {
        var thread=Environment.GetEnvironmentVariable("CODEX_THREAD_ID");
        var name=Environment.GetEnvironmentVariable("MUSE_AGENT_NAME");
        string identity=Environment.GetEnvironmentVariable("MUSE_AGENT_ID");
        if(String.IsNullOrWhiteSpace(name)) name=String.IsNullOrEmpty(thread)?"本地 CLI":"Codex";
        if(String.IsNullOrEmpty(identity)) identity=thread;
        if(String.IsNullOrEmpty(identity)) identity=name=="本地 CLI"?"":name;
        if(identity.Length==0) return new {name,key=""};
        using(var h=System.Security.Cryptography.SHA256.Create()) {
            var key=BitConverter.ToString(h.ComputeHash(Utf8.GetBytes(identity))).Replace("-","").ToLowerInvariant();
            return new {name,key};
        }
    }
    // The app passes a managed asset, never a filename from the prompt text.
    // Keep FileDrop even for images: Explorer gets the original bytes, editors
    // which only accept bitmaps can paste a decoded copy of supported images.
    internal static System.Windows.Forms.DataObject AssetData(string file) {
        var p=Path.GetFullPath(file);
        if(!File.Exists(p) || !Regex.IsMatch(Path.GetFileName(p),
          @"^source\.(png|jpe?g|bmp|gif|webp|avif|mp4|mov|m4v|webm|mp3|wav|m4a|aac|ogg|flac|opus)$",RegexOptions.IgnoreCase))
            throw new IOException("素材不存在或类型不支持");
        var obj = new System.Windows.Forms.DataObject();
        obj.SetFileDropList(new System.Collections.Specialized.StringCollection{p});
        if(Regex.IsMatch(p,@"\.(png|jpe?g|bmp|gif|webp|avif)$",RegexOptions.IgnoreCase)) {
            try {
                using(var picture=System.Drawing.Image.FromFile(p)) {
                    if((long)picture.Width*picture.Height<=32000000)
                        obj.SetImage(new System.Drawing.Bitmap(picture));
                }
            } catch(ArgumentException) {} catch(OutOfMemoryException) {}
        }
        return obj;
    }
    [STAThread]
    static int Main(string[] argv) {
        if(argv.Length==2 && argv[0]=="--internal-copy-asset"){
            try {
                System.Windows.Forms.Clipboard.SetDataObject(AssetData(argv[1]),true,8,80);
                return 0;
            } catch { return 4; }
        }
        // Never depend on the active console's codepage (including services with redirected handles).
        if (Console.IsOutputRedirected) Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) {AutoFlush=true});
        else Console.OutputEncoding = new UTF8Encoding(false);
        try {
            var args = new List<string>(argv);
            bool noStart = args.Remove("--no-start");
            bool json = args.Remove("--json");
            if (args.Count == 0 || args[0]=="help" || args.Contains("--help") || args.Contains("-h")) {
                Console.WriteLine(Resource(json?"schema":"help")); return 0;
            }
            if (args[0]=="schema") { Console.WriteLine(Resource("schema")); return 0; }
            if (args[0]=="--version" || args[0]=="version") { Console.WriteLine(Resource("version")); return 0; }
            string input = null;
            if (args.Remove("--stdin")) {
                if (!Console.IsInputRedirected) return Fail(2,"INPUT","--stdin 需要管道输入 UTF-8 JSON。");
                using (var reader=new StreamReader(Console.OpenStandardInput(),Utf8,true)) {
                    var contents=new char[524289];
                    int count=reader.ReadBlock(contents,0,contents.Length);
                    if(count==contents.Length) return Fail(2,"TOO_LARGE","JSON 上限 512 KiB。");
                    input=new string(contents,0,count);
                }
            }
            int pos=args.IndexOf("--input");
            if (pos!=-1) {
                if (input!=null || pos+1>=args.Count) return Fail(2,"INPUT","指定一个 --input JSON 文件或 --stdin。");
                string source=args[pos+1];
                if (new FileInfo(source).Length > 512*1024) return Fail(2,"TOO_LARGE","JSON 上限 512 KiB。");
                input=File.ReadAllText(source,Utf8);
                args.RemoveRange(pos,2);
            }
            if (input!=null && Utf8.GetByteCount(input)>524288) return Fail(2,"TOO_LARGE","JSON 上限 512 KiB。");
            string token;
            var pipe=Connect(out token);
            if (pipe==null && Environment.GetEnvironmentVariable("MUSE_CLI_DISABLED")=="1")
                return Fail(3,"DISABLED","当前环境已禁用本地接口。");
            if (pipe==null && !noStart) {
                string exe=Path.Combine(Dir, "MuseSwitcher.exe");
                if (!File.Exists(exe)) return Fail(3,"NOT_INSTALLED","请将 muse.exe 与 MuseSwitcher.exe 放在同一目录。");
                var start = new ProcessStartInfo(exe, "--muse-cli") {WorkingDirectory=Dir,UseShellExecute=true,WindowStyle=ProcessWindowStyle.Hidden};
                using (var app=Process.Start(start)) {
                    var timer=Stopwatch.StartNew();
                    do { Thread.Sleep(160); pipe=Connect(out token); } while (pipe==null && timer.ElapsedMilliseconds<25000);
                }
            }
            if (pipe==null) return Fail(3,"NOT_RUNNING","无法连接 1.2 服务。请退出旧版，打开新版再试。");
            using (pipe) {
                byte[] packet=Utf8.GetBytes(Json.Serialize(new {protocol=1,token,args,input,cwd=Environment.CurrentDirectory,caller=Caller()})+"\n");
                if (packet.Length>1048576) return Fail(2,"TOO_LARGE","请求上限 1 MiB。");
                pipe.Write(packet,0,packet.Length);
                using (var reader=new StreamReader(pipe,Utf8)) {
                    while (true) {
                        var task=reader.ReadLineAsync();
                        if (!task.Wait(50000) || task.Result==null) return Fail(3,"DISCONNECTED","连接中断；请查询任务或使用同一 request-id 核对结果。");
                        if (task.Result.Length==0) continue;
                        var reply=Json.Deserialize<Dictionary<string,object>>(task.Result);
                        Console.WriteLine(task.Result);
                        return Convert.ToInt32(reply["exit"]);
                    }
                }
            }
        } catch (FileNotFoundException) { return Fail(2,"FILE_NOT_FOUND","找不到输入文件。"); }
          catch (DecoderFallbackException) { return Fail(2,"ENCODING","请使用 UTF-8 输入。"); }
          catch (Exception ex) { return Fail(3,"CLIENT_ERROR","本地 CLI 错误："+ex.GetType().Name+"。请先查询任务状态，不要直接重复提交。"); }
    }
}

using System;
using System.IO;
using System.Windows.Forms;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Threading;
using System.Diagnostics;
using System.Reflection;

namespace MuseUpdate {
internal sealed class Primary : Button {
    public Primary() {FlatStyle=FlatStyle.Flat;FlatAppearance.BorderSize=0;Cursor=Cursors.Hand;DoubleBuffered=true;}
    protected override void OnPaint(PaintEventArgs e){
        var g=e.Graphics;Art.Prep(g);g.Clear(Color.White);
        bool over=Enabled&&ClientRectangle.Contains(PointToClient(Cursor.Position));
        Art.Fade(g,0,0,Width-1,Height-1,Height*.23f,Enabled?(over?"#4B32C9":"#593ED9"):"#B5ACDB",Enabled?"#8066F1":"#CCC6ED",6);
        using(var f=new Font("Microsoft YaHei UI",Height*.333f,FontStyle.Bold,GraphicsUnit.Pixel))
        using(var fmt=new StringFormat{Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center})g.DrawString(Text,f,Brushes.White,ClientRectangle,fmt);
        if(Focused&&ShowFocusCues)ControlPaint.DrawFocusRectangle(g,new Rectangle(5,5,Width-10,Height-10),Color.White,Color.Transparent);
    }
}
internal sealed class Window : Form {
    readonly Install engine;
    readonly Bitmap logo;
    readonly float scale;
    readonly Primary update=new Primary();
    readonly LinkLabel browse=new LinkLabel(),notes=new LinkLabel();
    string source,details="";
    int progress;
    bool busy,completed,opened;
    int Unit(float v){return (int)Math.Round(scale*v);}
    void AddLink(LinkLabel l,string text,int x,int y,int w,Action click){
        l.Text=text;l.LinkColor=Art.C(Art.Purple);l.ActiveLinkColor=Art.C("#4027AA");l.LinkBehavior=LinkBehavior.HoverUnderline;
        l.BackColor=Color.Transparent;l.AutoSize=false;l.TextAlign=ContentAlignment.MiddleCenter;
        l.Font=new Font("Microsoft YaHei UI",14*scale,FontStyle.Bold,GraphicsUnit.Pixel);
        l.SetBounds(Unit(x),Unit(y),Unit(w),Unit(32));l.Click+=delegate{click();};Controls.Add(l);
    }
    public Window(Install e) {
        engine=e;
        AutoScaleMode=AutoScaleMode.None;BackColor=Color.White;
        MaximizeBox=false;MinimizeBox=true;StartPosition=FormStartPosition.CenterScreen;FormBorderStyle=FormBorderStyle.FixedSingle;
        Text="Muse 切号台   ·   "+(Install.Full?"完整更新":"增量更新")+"    1.4.6";
        Icon=Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
        using(var s=Install.Asset("logo"))using(var image=Image.FromStream(s))logo=new Bitmap(image);
        using(var g=CreateGraphics()){
            var a=Screen.FromPoint(Cursor.Position).WorkingArea;
            scale=Math.Min(g.DpiX/96f,Math.Min((a.Width-30)/700f,(a.Height-75)/538f));
        }
        ClientSize=new Size(Unit(700),Unit(538));DoubleBuffered=true;
        AddLink(notes,"查看更新公告",535,231,125,ShowNotes);
        AddLink(browse,"选择旧版文件",531,376,128,SelectSource);
        browse.Visible=!Install.Full;
        update.SetBounds(Unit(463),Unit(449),Unit(193),Unit(55));update.Text="一键更新";
        Controls.Add(update);AcceptButton=update;
        update.Click+=delegate{RunUpdate();};
        FormClosing+=delegate(object unused,FormClosingEventArgs a){if(busy && a.CloseReason==CloseReason.UserClosing)a.Cancel=true;};
        if(!Install.Full)source=e.FindSource();
        engine.Progress=delegate(int pct,string label){
            Post(delegate{progress=pct;details=label;Invalidate();});
        };
    }
    void Post(Action a){if(!IsDisposed&&IsHandleCreated)try{BeginInvoke(a);}catch(InvalidOperationException){}}
    protected override void Dispose(bool disposing){if(disposing&&logo!=null)logo.Dispose();base.Dispose(disposing);}
    void ShowNotes(){
        using(var dlg=new Form())
        using(var image=Art.Bulletin(logo))
        using(var scroll=new Panel())
        using(var pic=new PictureBox()){
            dlg.Text="Muse 切号台  ·  1.4.6 更新公告";dlg.Icon=Icon;dlg.StartPosition=FormStartPosition.CenterParent;
            var a=Screen.FromControl(this).WorkingArea;
            dlg.ClientSize=new Size(Math.Min(Unit(740),a.Width-80),Math.Min(Unit(870),a.Height-90));
            dlg.MaximizeBox=false;dlg.FormBorderStyle=FormBorderStyle.FixedDialog;
            scroll.AutoScroll=true;scroll.Dock=DockStyle.Fill;scroll.BackColor=Color.White;
            int w=dlg.ClientSize.Width-SystemInformation.VerticalScrollBarWidth;
            pic.Size=new Size(w,(int)(w*1689f/1080));pic.Image=image;pic.SizeMode=PictureBoxSizeMode.Zoom;
            scroll.Controls.Add(pic);dlg.Controls.Add(scroll);dlg.ShowDialog(this);
        }
    }
    void SelectSource() {
        using(var d=new OpenFileDialog()){
            d.Title="选择原版 1.1.4、1.1.14、1.2.6 或 1.2.13 的 ZIP、Start-MuseSwitcher.vbs 或 MuseSwitcher.exe";
            d.Filter="Muse 便携包或程序|*.zip;*.vbs;*.exe;*.ps1|所有文件|*.*";
            d.CheckFileExists=true;d.RestoreDirectory=true;
            if(d.ShowDialog(this)!=DialogResult.OK)return;
            try{source=Install.FromSelection(d.FileName);}catch(Exception){source=null;}
            if(source==null)MessageBox.Show(this,"没有找到 1.1.4、1.1.14、1.2.6 或 1.2.13。请选择原版 ZIP，或原目录下的 Start-MuseSwitcher.vbs。\n没有旧版文件时请使用完整更新包。","请选择原版文件",MessageBoxButtons.OK,MessageBoxIcon.Information);
            Invalidate();
        }
    }
    internal void RunUpdate(){
        if(busy)return;
        if(completed){Close();return;}
        if(!Install.Full && source==null){SelectSource();if(source==null)return;}
        busy=true;update.Enabled=false;update.Text="正在更新";browse.Visible=false;progress=0;details="检查运行状态…";Invalidate();
        var thread=new Thread((ThreadStart)delegate{
            string failure=null;bool installed=false,started=false;
            try{
                engine.Apply(source);installed=true;
                Post(delegate{details="正在打开 Muse 切号台…";update.Text="正在打开";Invalidate();});
                started=engine.OpenApp();
            }catch(Exception exc){failure=exc.Message;}
            Post(delegate{
                busy=false;completed=installed;opened=started;update.Enabled=true;update.Text=installed?"完成":"重试更新";
                browse.Visible=!installed&&!Install.Full;
                if(!installed){
                    details="";Invalidate();
                    string help=Install.Full?"":"\n\n旧文件缺失或版本不符时，请改用完整更新包。";
                    MessageBox.Show(this,failure+help,"更新未完成",MessageBoxButtons.OK,MessageBoxIcon.Information);
                }else{
                    details=opened?"主窗口已打开":"已生成新版快捷方式";
                    Invalidate();
                    if(!opened)MessageBox.Show(this,"已更新至 1.4.6，尚未检测到新版主窗口。请检查应用是否在运行，再从桌面启动「"+Path.GetFileNameWithoutExtension(engine.Shortcut)+"」。\n"+(failure??""),"请检查启动状态",MessageBoxButtons.OK,MessageBoxIcon.Information);
                }
            });
        });
        thread.SetApartmentState(ApartmentState.STA);thread.Start();
    }
    protected override void OnPaint(PaintEventArgs e){
        base.OnPaint(e);
        var g=e.Graphics;Art.Prep(g);g.ScaleTransform(scale,scale);
        Art.Fade(g,-3,-4,706,213,3,"#F9F9FF","#EBE7FF",12);
        g.DrawImage(logo,40,28,40,40);
        Art.Text(g,"Muse 切号台",91,35,19,Art.Ink,true);
        Art.Box(g,222,34,98,28,14,"#E8E2FE");
        Art.Text(g,Install.Full?"完整更新包":"增量更新包",236,39,14,Art.Purple,true);
        Art.Text(g,completed?"已更新至 1.4.6":"更新至 1.4.6",39,82,40,Art.Ink,true);
        Art.Text(g,completed?"请使用新版桌面快捷方式启动。":(Install.Full?"Windows x64  ·  无需旧版文件":"Windows x64  ·  适用 1.1.4 / 1.1.14 / 1.2.6 / 1.2.13"),43,152,17,Art.Body);
        Art.Scene(g,435,13,.55f);
        Art.Text(g,"本次更新",43,231,21,Art.Ink,true);
        string[] points={"视频、图像和 Agent 对话，在一个创作工坊切换。","预览时切换同组成品，右键复制图片或截取视频帧。","对话仅点击发送；核对回复不重发，也不自动结束。"};
        for(int i=0;i<3;i++){Art.Dot(g,49,286+29*i,3.7f,i==1?"#15B095":Art.Purple);Art.Text(g,points[i],65,274+i*29,16,Art.Body);}
        Art.Bar(g,42,366,657);
        if(busy){
            Art.Text(g,details,43,380,15,Art.Ink,true);
            Art.Box(g,43,410,613,7,3.5f,"#EDEAF8");
            if(progress>1)Art.Box(g,43,410,Math.Max(10,613*progress/100f),7,3.5f,Art.Purple);
        }else if(completed){
            Art.Dot(g,50,394,6,"#12B58B");
            Art.Text(g,details+"   ·   桌面「"+Path.GetFileNameWithoutExtension(engine.Shortcut)+"」",69,381,16,"#167562",true,580);
        }else{
            string info=Install.Full?"已包含全部新版文件，不需要查找旧目录。":source==null?"请选择旧版 ZIP 或程序文件。":File.Exists(source)?"已找到原版 ZIP  ·  "+Path.GetFileName(source):"已识别旧版  ·  "+source;
            Art.Text(g,info,43,382,15,Art.Body,false,Install.Full?615:483);
        }
        Art.Text(g,completed?"原版文件仍保留，原有数据继续使用。":busy?"请保持更新窗口开启。":"请先等任务结束，完全退出旧版。",43,450,16,Art.Ink,true);
        Art.Text(g,completed?"以后不必再打开旧版启动脚本。":"保留原版文件，沿用本机账号、任务和素材。",43,480,15,Art.Muted);
    }
}
internal static class Program {
    [STAThread] public static void Main(){
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        bool first;
        using(var mutex=new Mutex(true,@"Local\MuseSwitcher.CustomerUpdate.1.4.6",out first)){
            if(!first){MessageBox.Show("更新程序已打开，请在任务栏中查看。","Muse 切号台");return;}
            try{Application.Run(new Window(Install.Current()));}
            catch(Exception ex){MessageBox.Show("无法启动更新程序："+ex.Message,"Muse 切号台",MessageBoxButtons.OK,MessageBoxIcon.Error);}
        }
    }
}
}

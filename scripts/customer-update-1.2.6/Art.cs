using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;

namespace MuseUpdate {
internal static class Art {
 public const string Ink="#171535", Purple="#6549E7", Body="#4E526E", Muted="#686C88", Line="#E7E6F4";
 public static Color C(string hex){return ColorTranslator.FromHtml(hex);}
 public static void Prep(Graphics g){
   g.SmoothingMode=SmoothingMode.AntiAlias;g.PixelOffsetMode=PixelOffsetMode.HighQuality;
   g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
 }
 public static GraphicsPath Rounded(float x,float y,float w,float h,float r){
   float z=r*2;var p=new GraphicsPath();p.AddArc(x,y,z,z,180,90);p.AddArc(x+w-z,y,z,z,270,90);
   p.AddArc(x+w-z,y+h-z,z,z,0,90);p.AddArc(x,y+h-z,z,z,90,90);p.CloseFigure();return p;
 }
 public static void Box(Graphics g,float x,float y,float w,float h,float r,string color){
   using(var b=new SolidBrush(C(color)))using(var p=Rounded(x,y,w,h,r))g.FillPath(b,p);
 }
 public static void Fade(Graphics g,float x,float y,float w,float h,float r,string a,string b,float angle){
   using(var p=Rounded(x,y,w,h,r))using(var grad=new LinearGradientBrush(new RectangleF(x-1,y-1,w+2,h+2),C(a),C(b),angle))g.FillPath(grad,p);
 }
 public static void Text(Graphics g,string s,float x,float y,float size,string color,bool bold=false,float width=0,bool latin=false){
   using(var f=new Font(latin?"Segoe UI":"Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel))
   using(var b=new SolidBrush(C(color)))using(var fmt=new StringFormat(StringFormat.GenericTypographic)){
     fmt.FormatFlags=StringFormatFlags.NoWrap;fmt.Trimming=StringTrimming.EllipsisCharacter;
     if(width>0)g.DrawString(s,f,b,new RectangleF(x,y,width,size*1.85f),fmt);
     else g.DrawString(s,f,b,new PointF(x,y),fmt);
   }
 }
 public static void Bar(Graphics g,float x,float y,float end,string col=Line){
   using(var p=new Pen(C(col),1.5f))g.DrawLine(p,x,y,end,y);
 }
 public static void Dot(Graphics g,float x,float y,float r,string col){
   using(var b=new SolidBrush(C(col)))g.FillEllipse(b,x-r,y-r,r*2,r*2);
 }
 public static void Scene(Graphics g,float x,float y,float scale){
   var t=g.Save();g.TranslateTransform(x,y);g.ScaleTransform(scale,scale);
   var turn=g.Save();g.TranslateTransform(205,138);g.RotateTransform(10);g.TranslateTransform(-205,-138);
   Fade(g,28,13,367,228,28,"#D3CAF9","#AB93FF",16);
   g.Restore(turn);
   turn=g.Save();g.TranslateTransform(195,156);g.RotateTransform(-5);g.TranslateTransform(-195,-156);
   for(int j=19;j>0;j--){
     using(var b=new SolidBrush(Color.FromArgb(3,60,30,150)))using(var p=Rounded(6-j*0.55f,50-j*0.4f,378+j*1.1f,238+j,29))g.FillPath(b,p);
   }
   Box(g,6,35,378,238,28,"#FFFFFF");
   using(var cut=Rounded(17,46,356,216,19)){
     var clip=g.Save();g.SetClip(cut);
     Fade(g,14,43,362,222,10,"#4D3AD9","#AF81ED",68);
     using(var sun=new LinearGradientBrush(new Rectangle(222,69,100,100),C("#FFF2D9"),C("#FFC99E"),90))g.FillEllipse(sun,227,72,93,93);
     using(var b=new SolidBrush(C("#BFB7FF")))g.FillPolygon(b,new Point[]{new Point(0,190),new Point(80,132),new Point(132,169),new Point(209,124),new Point(259,162),new Point(320,114),new Point(390,155),new Point(390,280),new Point(0,280)});
     using(var b=new SolidBrush(C("#9182FC")))g.FillPolygon(b,new Point[]{new Point(0,206),new Point(69,177),new Point(130,193),new Point(231,153),new Point(282,187),new Point(381,148),new Point(400,277),new Point(0,275)});
     using(var b=new SolidBrush(C("#4836BB")))g.FillPolygon(b,new Point[]{new Point(0,155),new Point(98,177),new Point(206,217),new Point(288,192),new Point(388,161),new Point(395,275),new Point(0,275)});
     using(var b=new SolidBrush(C("#2A218C")))g.FillPolygon(b,new Point[]{new Point(0,199),new Point(66,183),new Point(191,227),new Point(320,181),new Point(400,170),new Point(395,280),new Point(0,280)});
     using(var p=new Pen(Color.FromArgb(110,255,255,255),3))g.DrawLine(p,45,235,344,235);
     using(var p=new Pen(Color.White,3))g.DrawLine(p,45,235,231,235);
     Dot(g,231,235,5,"#FFFFFF"); Dot(g,195,150,35,"#FFFFFF");
     using(var b=new SolidBrush(C("#6746E9")))g.FillPolygon(b,new Point[]{new Point(186,134),new Point(210,150),new Point(186,166)});
     Box(g,37,63,79,29,8,"#322678");Text(g,"00:30",50,66,17,"#FFFFFF",true,0,true);
     g.Restore(clip);
   }
   g.Restore(turn);
   for(int j=13;j>0;j--)using(var b=new SolidBrush(Color.FromArgb(4,40,25,112)))using(var p=Rounded(200-j,239-j*0.4f,208+j*2,70+j,33))g.FillPath(b,p);
   Box(g,200,229,208,70,35,"#FFFFFF");Dot(g,239,264,20,"#12B892");
   using(var p=new Pen(Color.White,4.5f)){p.StartCap=p.EndCap=LineCap.Round;p.LineJoin=LineJoin.Round;g.DrawLines(p,new Point[]{new Point(230,264),new Point(237,271),new Point(249,257)});}
   Text(g,"已保存",272,245,27,"#234540",true);
   g.Restore(t);
 }
 public static void Symbol(Graphics g,int i,float x,float y,float sc){
   var t=g.Save();g.TranslateTransform(x,y);g.ScaleTransform(sc,sc);
   string[] colors={"#6D50EB","#097F71","#2A72D4","#C16117"};
   string[] fills={"#EFEBFF","#DCF7EE","#E6F0FE","#FFF0DB"};
   Box(g,0,0,82,82,24,fills[i]);
   using(var p=new Pen(C(colors[i]),4)){
    p.LineJoin=LineJoin.Round;p.StartCap=p.EndCap=LineCap.Round;
    if(i==0){g.DrawLine(p,41,19,41,48);g.DrawLines(p,new Point[]{new Point(30,38),new Point(41,49),new Point(52,38)});
      g.DrawLines(p,new Point[]{new Point(21,48),new Point(21,60),new Point(61,60),new Point(61,48)});}
    if(i==1){g.DrawEllipse(p,19,19,35,35);g.DrawLine(p,49,49,63,63);g.DrawLines(p,new Point[]{new Point(29,36),new Point(35,42),new Point(45,31)});}
    if(i==2){g.DrawEllipse(p,21,24,40,40);g.DrawLine(p,36,16,46,16);g.DrawLine(p,41,16,41,23);g.DrawLine(p,41,44,50,34);Dot(g,41,44,3,colors[i]);}
    if(i==3){g.DrawLine(p,21,24,61,24);g.DrawLine(p,21,40,45,40);g.DrawLine(p,21,56,36,56);g.DrawLines(p,new Point[]{new Point(46,54),new Point(52,60),new Point(65,43)});}
   }
   g.Restore(t);
 }
 public static Bitmap Bulletin(Image logo) {
   var bmp=new Bitmap(1080,1689,PixelFormat.Format24bppRgb);
   using(var g=Graphics.FromImage(bmp)){
     Prep(g);g.Clear(Color.White);
     using(var b=new LinearGradientBrush(new Rectangle(0,0,1080,580),C("#FAF9FF"),C("#EDEAFF"),22))g.FillRectangle(b,0,0,1080,562);
     g.DrawImage(logo,64,51,70,70);
     Text(g,"Muse 切号台",154,60,38,Ink,true);
     Text(g,"版本更新公告",792,66,31,Body,true);
     Bar(g,68,151,1012,"#D9D5F3");
     Box(g,68,199,267,49,24,"#E3DCFF");
     Text(g,"v1.2.6   /   NEW",93,205,27,"#5437C6",true,0,true);
     Text(g,"选材更快，",62,272,70,Ink,true);
     Text(g,"替换更准。",62,373,70,Purple,true);
     Text(g,"增量包仅支持 1.1.4 和 1.1.14",69,483,24,Body);
     Scene(g,611,184,0.97f);
     string[] titles={"左栏打开资产库","拖入新素材，原位替换","一眼认出每段视频","每次提交，单独编号","工坊和本地 Agent 共用任务"};
     string[,] desc={
      {"按项目建文件，按名称搜索，按类型、时长或大小整理。","上传素材自动入库，生成的视频由你选择是否保存到库中。"},
      {"单击卡片预览；拖入一个新文件替换，引用同步更新。","拖动已有素材时，渐变亮边提示插到左侧还是右侧。"},
      {"上传区、资产库和成片列表自动从视频中随机选帧。","同一视频沿用同一张封面，切换页面也能快速找到。"},
      {"一组生成多个视频也只占一个组号，单条编号保留。","时长不符仍会返回视频，并单独标记「时长异常」。"},
      {"在「Agent 连接」复制 CLI 激活提示词，交给本地助手。","支持提交、查询进度、取回视频和使用资产库素材。"}};
     for(int i=0;i<5;i++){
       int y=606+i*169;
       Symbol(g,new int[]{1,3,0,2,1}[i],68,y+9,1.02f);Text(g,titles[i],181,y,35,Ink,true);
       Text(g,desc[i,0],183,y+57,26,Body);Text(g,desc[i,1],183,y+96,26,Body);
       if(i<4)Bar(g,181,y+148,1012);
     }
     Fade(g,56,1454,968,177,27,"#382586","#6749DC",10);
     Text(g,"如何更新",90,1479,32,"#FFFFFF",true);
     Text(g,"Windows x64",804,1484,24,"#E5DEFF",true,0,true);
     Text(g,"等任务完成并退出旧版，双击更新程序，点击「一键更新」。",91,1533,27,"#FFFFFF");
     Text(g,"原账号、任务和视频沿用。以后请从桌面「Muse 切号台」启动。",91,1578,25,"#EAE6FF");
   }
   return bmp;
 }
}
#if POSTER
class Export {
 static void Main(){
  using(var icon=Image.FromFile("icon-256.png"))using(var b=Art.Bulletin(icon)){
    b.Save("Bulletin.png",ImageFormat.Png);
    using(var t=new Bitmap(b,704,1101))t.Save("preview.png",ImageFormat.Png);
  }
 }
}
#endif
}

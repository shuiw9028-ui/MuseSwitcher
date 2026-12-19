$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$flags=@('/nologo','/codepage:65001','/target:winexe','/platform:x64','/optimize+','/r:System.Drawing.dll','/r:System.Windows.Forms.dll','/r:System.Core.dll','/r:System.IO.Compression.dll','/r:System.IO.Compression.FileSystem.dll','/r:Microsoft.CSharp.dll','/win32icon:icon.ico','/win32manifest:updater.manifest','/resource:files.tsv,files','/resource:icon-256.png,logo','/resource:icon.ico,ico')
foreach ($mode in 'Delta','Full'){
 $payload=if($mode -eq 'Full'){'full.zip'}else{'delta.zip'}
 $name='MuseSwitcher-Update-1.2.13-'+$mode+'.exe'
 & $csc @flags "/define:$($mode.ToUpperInvariant())" "/resource:$payload,payload" "/out:$name" Update.cs Form.cs Art.cs
 if($LASTEXITCODE){throw "$mode build failed"}
 Get-Item $name|select Name,Length
}
& $csc /nologo /codepage:65001 /target:exe /define:POSTER /r:System.Drawing.dll /out:Export.exe Art.cs
if($LASTEXITCODE){throw 'Poster build failed'}
& .\Export.exe
if($LASTEXITCODE){throw 'Poster export failed'}

& $csc /nologo /codepage:65001 /target:exe /platform:x64 /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:Microsoft.CSharp.dll /out:Check.exe Check.cs
if($LASTEXITCODE){throw 'Check build failed'}

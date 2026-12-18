# MuseSwitcher 1.2.6 客户更新包

仅使用 1.1.4、1.1.14 原始便携 ZIP 作为增量来源，不读取用户资料。$pkg 是 1.2.6 的完整打包目录，$work 是独立空的本机目录。
$folder4 和 $folder14 分别为这两个原始便携包解压后的 app 目录；$rejected 指向不支持的客户端程序目录，仅用于反向测试。

    New-Item -Type Directory -Path $work
    Copy-Item scripts\customer-update-1.2.6\* $work
    python "$work\make_payload.py" $pkg $zip4 $zip14 "$PWD\src\assets"
    & "$work\build.ps1"
    $modes=[ordered]@{negative=$zip4;unsupported=$rejected;zip4=$zip4;zip14=$zip14;folder4=$folder4;folder14=$folder14;full=$zip4}
    foreach($key in $modes.Keys) {
      $mode=if($key -like 'folder*'){'folder'}else{$key}
      & "$work\Check.exe" $mode $modes[$key] $key "$PWD\tests\fixture.mp4" *> "$work\check-$key.log"
      if($LASTEXITCODE){throw $key}
    }
    python "$work\release.py" "$PWD\dist\MuseSwitcher-1.2.6-Customer"

发行前核验每个目标文件的 SHA-256、桌面快捷方式、测试用户数据、重复更新、损坏输入和不支持的旧版本。完整包不依赖原始程序目录。

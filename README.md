<p align="center"><img src="src/assets/icon-128.png" alt="Muse 切号台" width="76"></p>
<h1 align="center">Muse 切号台</h1>
<p align="center">Windows 桌面视频工坊 · 本地资产库 · Agent CLI</p>

在一个窗口里整理素材、提交视频任务、查看进度和保存成片。视频由 Muse 在线生成，工坊在本机管理队列、历史记录和文件。项目不包含账号和视频额度。

## 下载与更新

打开 [**v1.2.13 发布页**](https://github.com/shuiw9028-ui/MuseSwitcher/releases/tag/v1.2.13)，按使用场景下载一个 ZIP。系统要求：Windows 10 / 11 x64。

| 使用场景 | 下载文件 | 如何使用 |
| --- | --- | --- |
| 第一次使用，或旧版本不在下列范围内 | [`MuseSwitcher-Update-1.2.13-Full.zip`](https://github.com/shuiw9028-ui/MuseSwitcher/releases/download/v1.2.13/MuseSwitcher-Update-1.2.13-Full.zip) | 解压，运行完整更新程序 |
| 持有原版 1.1.4、1.1.14 或 1.2.6 | [`MuseSwitcher-Update-1.2.13-Delta.zip`](https://github.com/shuiw9028-ui/MuseSwitcher/releases/download/v1.2.13/MuseSwitcher-Update-1.2.13-Delta.zip) | 解压，运行增量更新程序 |
| 想直接从文件夹运行 | [`MuseSwitcher-1.2.13-win32-x64.zip`](https://github.com/shuiw9028-ui/MuseSwitcher/releases/download/v1.2.13/MuseSwitcher-1.2.13-win32-x64.zip) | 完整解压后打开 `MuseSwitcher.exe` |

等正在生成的任务结束，完全退出旧版后再更新。增量包找不到旧版时，可选择原版程序 ZIP（非旧更新包） 或原目录里的 `MuseSwitcher.exe`。更新程序会保留旧目录，完成后从桌面快捷方式启动新版。直接运行版也使用当前 Windows 用户的数据目录。

发布文件未做代码签名。用 PowerShell 计算下载文件的 SHA-256，与同一版本的 `SHA256SUMS.txt` 核对：

```powershell
Get-FileHash .\MuseSwitcher-Update-1.2.13-Full.zip -Algorithm SHA256
```

**1.2.13 更新**：并发上限与生成数量分开设置。工坊和 CLI 共用并发上限，Agent 只读，超限时整组拒绝。支持在展开的编辑器中管理素材，按原任务查收视频。自动模式默认关闭，结果不明时不自动重提。详见[更新记录](CHANGELOG.md)。

## 从素材到成片

1. **整理素材**：在左栏打开资产库，按项目新建文件。选材窗支持分类、多选和自定义排序。
2. **编辑引用**：在工坊单击素材预览，拖入一个本地文件即可原位替换。拖动已有卡片时，亮边提示将插到目标的哪一侧。
3. **提交任务**：设置画幅、时长、字幕、音乐和人物语言。同一次提交归入同一个任务组，每个账号同时只执行一个视频任务。
4. **取回视频**：在任务组内播放、另存或查看执行记录。时长异常仍保留视频。需要复用时，点击「入库」。

## 本地命令行

在软件目录打开 PowerShell。下列命令用于查看版本、运行状态与资产库文件，不提交生成任务。

```powershell
.\muse.exe version
.\muse.exe status --no-start
.\muse.exe library files
```

客户端「Agent 连接」可导出 CLI 操作说明。命令参数、JSON 输入、任务查询、错误码和保存路径见 [CLI.md](CLI.md)。桌面端与 CLI 使用同一份本机数据。

## 开发

Windows x64，Node.js 22.12.0 或更高版本，npm 和 .NET Framework 4.x 的 64 位 C# 编译器。项目锁定 Electron 44.7.0。建议在普通本地目录下构建。

```powershell
npm ci
npm test
npm run test:cli
npm start
```

| 命令 | 输出 |
| --- | --- |
| `npm run build:cli` | 本地 CLI、命令清单和使用文档 |
| `npm run pack:local` | Windows x64 程序目录 |
| `npm run pack` | 程序目录和可直接解压的 ZIP |

[更新程序构建说明](scripts/customer-update-1.2.13/BUILD.md) 仅用于维护发行版，普通构建不需要旧版压缩包。

## 数据与许可

- 当前用户数据保存在 `%APPDATA%\MuseSwitcher`，不要把该目录、账号导入文件、个人素材或任务日志提交到仓库。
- 使用在线生成功能时，所选提示词和素材会提交给 Muse。账号和服务可用性由服务端决定。
- [更新记录](CHANGELOG.md) · [使用说明](使用说明.txt) · [第三方组件](THIRD_PARTY_NOTICES.md)
- 应用代码采用 [MIT](LICENSE)；内置字体等第三方资源遵循各自的许可。

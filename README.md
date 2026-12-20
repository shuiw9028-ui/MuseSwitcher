<p align="center"><img src="src/assets/icon-128.png" alt="Muse 切号台" width="76"></p>
<h1 align="center">Muse 切号台</h1>
<p align="center">创作工坊 · 资产库 · Agent 对话 · 本地 CLI</p>

在一个窗口里整理素材、制作图片和视频，或与 Muse 对话。内容由 Muse 在线生成，程序在本机管理任务、历史记录和文件，不包含账号或生成额度。

## 下载与更新

[**Muse 切号台 v1.4.6**](https://github.com/shuiw9028-ui/MuseSwitcher/releases/tag/v1.4.6) · Windows 10 / 11 x64。下列三个包任选其一。

| 适用情况 | 下载 |
| --- | --- |
| 持有原版 **1.1.4、1.1.14、1.2.6、1.2.13**，无需逐级升级 | [增量更新包 · 34.8 MB](https://github.com/shuiw9028-ui/MuseSwitcher/releases/download/v1.4.6/MuseSwitcher-Update-1.4.6-Delta.zip) |
| 其他版本、找不到原文件、旧文件损坏或首次使用 | [完整更新包 · 192.7 MB](https://github.com/shuiw9028-ui/MuseSwitcher/releases/download/v1.4.6/MuseSwitcher-Update-1.4.6-Full.zip) |
| 希望直接从目录运行，完整解压后打开 `MuseSwitcher.exe` | [免安装版 · 192.7 MB](https://github.com/shuiw9028-ui/MuseSwitcher/releases/download/v1.4.6/MuseSwitcher-1.4.6-win32-x64.zip) |

关闭旧版前请先等任务结束，保存草稿和附件，备份重要成品。更新程序至少需要 620 MB 可用空间。解压后运行更新程序，选择「一键更新」。未自动找到旧版时，可选择旧版原始程序 ZIP 或原目录中的 `MuseSwitcher.exe`，不要选择旧更新包。更新程序保留旧版目录，沿用本机数据，更新后从桌面快捷方式启动。

发布文件未做代码签名。下载后可用 PowerShell 计算 SHA-256，与 [SHA256SUMS.txt](https://github.com/shuiw9028-ui/MuseSwitcher/releases/download/v1.4.6/SHA256SUMS.txt) 中的同名文件核对：

```powershell
Get-FileHash .\MuseSwitcher-Update-1.4.6-Delta.zip -Algorithm SHA256
```

## 从素材到成品

- **创作工坊**：在视频、图像和 Agent 对话之间切换。图像支持最多 10 张参考图。图像和视频分别设置并发上限，本地 CLI 遵循对应上限。
- **素材和预览**：资产库支持拖放和粘贴。图片和视频可裁画面，音视频可裁时长，保留原件。可在同组内切换成品，右键复制图片或截取视频帧。
- **Agent 对话**：新建和续聊都用发送按钮提交，Enter 换行。对话支持附件、文件夹和原界面定位。重新核对不重发，收到本组结束回执后才释放账号。
- **取回状态**：区分本地预览和原图。无法确认原消息时保留待核对状态，不把其他任务的回复当作结果。待确认任务可放弃取回。

## 本地命令行

在软件目录打开 PowerShell。下列命令用于查看版本、运行状态与资产库文件，不提交生成任务。

```powershell
.\muse.exe version
.\muse.exe status --no-start
.\muse.exe status --kind image --no-start
.\muse.exe library files
```

客户端「Agent 连接」可导出 CLI 操作说明。命令参数、JSON 输入、任务查询、错误码和保存路径见 [CLI.md](CLI.md)。桌面端与 CLI 使用同一份本机数据。

桌面 Agent 模式是与 Muse 的对话，不是 CLI 连接。进行中的对话会独占该账号。CLI 可通过 `accounts list` 返回的 `roomSync` 查看同步阶段；`missing` 代表当前页面未找到匹配消息，不表示对话结束。

## 开发

Windows x64，Node.js 22.12.0 或更高版本，npm 和 .NET Framework 4.x 的 64 位 C# 编译器。项目锁定 Electron 44.7.0。建议在普通本地目录下构建。

```powershell
npm ci
npm test
npm run test:cli
npm start
```

本地裁剪和打包需要 Windows x64 版 FFmpeg 7.1。将环境变量 `MUSE_FFMPEG` 设为该可执行文件的绝对路径，可用本版免安装包内的 `resources\tools\ffmpeg.exe`。构建时会核对 [edit-media.js](src/lib/edit-media.js) 中指定的 SHA-256。Electron 从本地缓存或 `node_modules/electron/dist` 打包。

| 命令 | 输出 |
| --- | --- |
| `npm run build:cli` | 本地 CLI、命令清单和使用文档 |
| `npm run pack:local` | Windows x64 程序目录 |
| `npm run pack` | 程序目录和可直接解压的 ZIP |

[更新程序构建说明](scripts/customer-update-1.4.6/BUILD.md) 仅用于维护发行版，普通构建不需要旧版压缩包。

## 数据与许可

- 当前用户数据保存在 `%APPDATA%\MuseSwitcher`，不要把该目录、账号导入文件、个人素材或任务日志提交到仓库。
- 使用在线生成功能时，所选提示词和素材会提交给 Muse。账号和服务可用性由服务端决定。
- [更新记录](CHANGELOG.md) · [使用说明](使用说明.txt) · [第三方组件](THIRD_PARTY_NOTICES.md)
- 应用代码采用 [MIT](LICENSE)；内置字体等第三方资源遵循各自的许可。

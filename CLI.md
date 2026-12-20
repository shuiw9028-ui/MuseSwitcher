# MuseSwitcher 1.4.6 · 本地 Agent 接口

`accounts list` 的 `roomSync` 为当前 Agent 任务组状态；没有进行中的对话时为 `null`。它只包含组序号 `group`、最近一轮已保存回复数 `replies` 和阶段 `phase`。`missing` 表示本页未找到原消息或结束请求，并不代表已结束；`no-request` 表示看到原消息但未见结束请求；`receipt` 表示已经定位结束请求，仍在核对回执。该查询不会发送消息或释放账号。

桌面对话在收到本次结束回执并保存前仍独占账号。桌面「放弃取回」记为 status=canceled、stage=abandoned，不再自动取回，也不可直接重试。图像任务的本地预览不计入 outputs，取回原图前不应当作已完成。

桌面 agent模式是独立的 Muse 会话，不等同于本地 CLI 连接。`accounts list` 中 `inConversation: true` 表示正在占用；图像及视频提交均排除这些账号。

### 图片工坊

省略 `--kind` 时仍然操作视频工坊。用 `--kind image` 操作图片工坊，支持 `status`、`settings get`、`submit`、`draft`、`history`、`jobs list`、`save`。`open images` 显示图片工坊。两个工坊的任务 ID 全局唯一，按 ID 操作（`jobs show/result/trace/recall/retry/retrieve/export/play`、`library save` 等）无需再次传类型。

```powershell
$m = ".\muse.exe"
& $m status --kind image
& $m submit --kind image --prompt "雨后的山林，薄雾" --ratio 1:1 --dry-run
# 确认 canQueue=true 后才正式提交。每个新请求使用不同的 request-id。
$job = & $m submit --kind image --prompt "雨后的山林，薄雾" --ratio 1:1 --request-id ([guid]::NewGuid().ToString()) | ConvertFrom-Json
if ($job.ok) { & $m jobs result $job.data.id --group --timeout 1800 }
& $m jobs list --kind image
```

- 支持纯文字，或使用 `--asset .\ref.png`、`--asset-id ID`，合计最多 10 张图片。不要传视频、音频、时长、字幕、BGM 或人物语言。默认画幅 1:1；智能画幅用 `--ratio smart`，指定参考图画幅可在工坊设置后用 `--draft`。
- 每条任务返回一张 PNG；`--count 1..4` 指本次生成数量，不是参考图上限。`jobs result` 校验原图；指定 `--directory DIR --preview` 时图片的 previewPath 与 resultPath 相同。
- 并发位和自动模式按工坊隔离；`status.workshops.image` 与 `status.workshops.video` 给出两边的在途任务和剩余名额。空闲账号仍是共同资源，不能在同一账号上同时执行两个任务。超限时返回 `CONCURRENCY_LIMIT`，不拆单、不排队。

### 手动标记视频额度

`accounts list` 返回手动标记 manualQuotaBlocked、自动暂停截止时间 quotaBlockedUntil 和综合暂停状态 quotaBlocked。手动标记持续到主动解除，只影响新任务，不中断生成或阻止原任务取回。解除只清除手动标记。

```powershell
.\muse.exe accounts list
.\muse.exe accounts mark-quota <账号ID或邮箱> --yes
.\muse.exe accounts clear-quota <账号ID或邮箱> --yes
```

### 生成记录文件

每次提交归入当前记录文件。文件是逻辑分组，不改变磁盘路径、任务号、排队或取回。未指定筛选时 jobs list 仍返回所有文件的任务。

```powershell
$m = '.\muse.exe'
& $m history files
& $m history create --name "第一场"
& $m history rename --collection default --name "旧记录"
& $m history select --collection default
& $m jobs list --collection default
& $m history move j0046 --collection default
# 空文件且至少保留一个文件时可删除：history remove --collection 文件ID --yes
```

history move 移动指定任务所在的整组记录。history files 返回 activeId、files[].id / name / groups。jobs show 与 jobs list 返回 historyId。

### 资产库

文件是逻辑集合，不是系统路径。首次升级把原有上传素材列入「未命名文件」；`library files` 返回当前上传目标 activeId。使用以下命令时替换示例 ID，勿直接使用尖括号占位符。

```powershell
$m = '.\muse.exe'
& $m library files
$f = (& $m library create --name '项目一' | ConvertFrom-Json).data.id
& $m library select --collection $f
& $m library list --collection $f --type image --sort name --order asc
& $m library link --collection $f --asset-id 素材ID
& $m library order --collection $f --asset-id 素材ID甲 --asset-id 素材ID乙
& $m library save j0001 --index 1 --collection $f
& $m library copy --asset-id 素材ID
```

分类 image/audio/video，不指定时显示全部；排序 custom/name/duration/size，方向 asc/desc；无时长的素材排在有时长的后面。
`library rename --collection ID --name 新名称` 仅改显示名，`library unlink --collection ID --asset-id 素材ID --yes` 只移除链接。
上传文件自动进入最近选择的集合，`submit --asset-id 素材ID` 直接复用。成片仅在明确执行 save 后保存独立副本。
copy 会替换 Windows 剪贴板，仅在明确要求时执行。

查询任务素材：`jobs show ID` 的 `data.assets` 按提交时的顺序列出引用编号、文件名、类型和文件指纹。与工坊每组提示词右侧的素材一致，无需打开客户端预览。

「Agent 连接 → CLI 激活提示词」显示当前程序目录的 PowerShell 命令。复制始终取纯文本；选择 TXT、MD、JSON、YAML、HTML、XML 可另存提示词。路径随安装目录变化，跨设备时应在目标机器重新导出。激活只查询版本、命令说明和状态，不会提交任务。

`accounts list` 中，`lowPriority: true` 表示因时长异常降级；`durationWarning` 提供 jobId、expectedDuration 和 actualDuration。优先使用时长正常的合格空闲账号，其他账号不可用时，异常账号仍能工作。不改变原任务取回账号。以任务序号最新的已成功且时长可测的结果更新标记，失败、待取回、迟到的旧任务不会覆盖新结果。

`open library` 打开右侧资产管理页。任务的 `groupSeq` 是按提交次数分配的组号，对应界面与保存模板的「组号」；`groupId` 仍是原任务组的查找键，单条任务 `id` 不变。

使用当前 Windows 用户的桌面会话，在软件目录运行 `muse.exe`。客户端是控制台程序，免装 Node.js、Python 和 npm；生成工作仍由同一台电脑上的 Muse 切号台执行。首条业务命令会在需要时启动并最小化桌面端，`--no-start` 禁止启动。`open studio` 展开窗口，关闭应用会中断正在执行的任务。桌面界面和命令行共享账号、素材、额度、任务队列和保存设置。运行旧版时先退出旧版。

## 连接与任务组

客户端右上角「Agent 连接」显示当前在线的调用方及其连接数、命令和任务号。短命令退出即断开，不代表后台任务结束。「最近调用」仅在内存中保留 15 分钟、最多 12 个已断开的会话。列表查询不把自己算作连接。离线的 `version`、`help`、`schema` 不访问服务。只显示调用方声明的标签，不作为身份验证。

```powershell
# 同一个 Agent 的进程可以共享这两个环境变量
$env:MUSE_AGENT_NAME = "剪辑助手"
$env:MUSE_AGENT_ID = "editor-01"
.\muse.exe agents list
# 可选：保持连接 1 小时，在独立终端运行，提前结束按 Ctrl+C
.\muse.exe agents connect --timeout 3600
# 也可以逐条命令标记来源
.\muse.exe jobs show j0032 --agent "剪辑助手" --agent-id editor-01
```

使用相同的名称和 ID 合并同一会话的连接。设置了 `CODEX_THREAD_ID` 时自动标为 Codex 并按会话区分。未识别的匿名命令显示为「本地 CLI」。同名 Agent 建议显式提供不同 ID。不要在名称中填写账号或密钥。原始会话 ID 不会写入任务，任务只记录显示名称与短标识。传入 `--agent` / `--agent-id` 不改变 `request-id` 的去重行为。

一次提交对应一组。单视频也有 `groupId`、`groupIndex:1`、`groupSize:1`。组内每个视频有独立的状态、异常和文件。并发设置只控制调度，不改变任务组版式。

## Agent 约定：仅调用 CLI

Agent 只使用 `muse.exe` 的 JSON 和返回文件。不要使用 Computer Use、窗口自动化、截屏、调试端口或网页读取来检查任务。人工交互命令 `open`、`jobs locate`、`jobs play`、`jobs monitor` 不是查收步骤。断连或超时按原请求号查询，不重新提交、不以重试替代查收。

已有任务直接执行（不创建新任务，输出目录须存在）：

```powershell
.\muse.exe jobs result j0032 --directory . --preview --timeout 1800
```

- `settings get` 返回 `autoMode`（默认 `false`）。开关在客户端右上角「更多设置」的对应工坊中，由用户控制；它也适用于 CLI 的生成任务。开启后，仅明确失败且符合临时故障条件的原任务可由客户端补提一次，可能消耗额度。Agent 不应重复提交。关闭时需手动查收可显式调用 `jobs retrieve ID`。
- `jobs result` 会等待原任务，默认不触发重新取回。仅桌面端开启自动模式后，才对待取回任务在原账号只读复查一次。可加 `--group` 处理同组任务。已保存则直接校验，不打开播放器。未成功时读取 `data.jobs`、`error.code`、`jobs trace ID`，不要改用桌面操作。
- `data.jobs[].outputs[]` 包含 `resultPath`、`verified`、`sha256`、`width`、`height`、`duration`（实测秒数）。校验比对保存时记录的大小和 SHA-256；内容变更报 `INTEGRITY_ERROR`。历史视频无原始摘要时 `verified:false`，不能宣称已验证。文件校验不能判断画面语义。
- 可选 `--directory DIR` 导出到指定目录，`--preview` 需与之同用，直接从原片中点解码 JPEG，路径为 `previewPath`。已存在相同内容时复用，不同内容报 `ALREADY_EXISTS`，不覆盖。预览失败仍保留视频，检查返回的 `data.jobs[].outputs`。
- **时长异常不是生成失败。** 仅在原任务标记、视频轨道、画幅和去重校验通过时接收原片。偏差超过 0.5 秒与要求时长的 3.5% 二者中的较大值，保留 `status:"succeeded"`，同时标记 `stage:"duration_mismatch"`、`qualityStatus:"warning"`。等待/查收成功退出码仍为 0。读取 `data.warnings[]` 和各任务的 `warnings[]`；`DURATION_MISMATCH` 包含 `index`、`expectedDuration`、`actualDuration`、`message`。必须随视频一同告知异常，不自动重试或裁切。用 `jobs list --status warning` 筛选。
  
## Agent 最短路径

```powershell
# 在新版软件目录中运行；也可将 $m 替换为 muse.exe 绝对路径
$m = (Resolve-Path '.\muse.exe').Path
& $m version
& $m schema
& $m status
& $m submit --prompt '海上日出，固定镜头' --duration 4 --dry-run
```

`--dry-run` 不排队、不导入新素材、不生成视频。`canQueue` 表示当前能否整组接收，不预留名额。为 false 时请读取 `reason`，超限时 `reasonCode` 为 `CONCURRENCY_LIMIT`。正式提交会再次检查。真实提交示例（会消耗生成额度）：

```powershell
$r = & $m submit --prompt '海上日出，固定镜头' --duration 4 --ratio 16:9 --request-id project-01-shot-001 | ConvertFrom-Json
if (!$r.ok) { throw $r.error.message }
$result = & $m jobs result $r.data.id --group --timeout 1800 --directory . --preview | ConvertFrom-Json
if ($result.ok) {
    $result.data.jobs.outputs | Select-Object resultPath,previewPath,verified,duration
    $result.data.warnings | ForEach-Object { Write-Warning $_.message }
} else { $result | ConvertTo-Json -Depth 10 }
```

优先用 JSON 传入多行提示词和带空格路径，避免命令行转义。将以下示例保存为 UTF-8 `task.json`，通过 `muse run --input task.json` 调用；或将同一 JSON 写入 `muse run --stdin` 的标准输入后关闭 stdin。`muse submit --input file.json` 模式下 JSON 不含 `command`。示例为预览，替换素材路径，实际提交前移除 `dry-run`。

```json
{
  "command": "submit",
  "prompt": "@图片1 为首帧，雪国清晨。人物用日语说：“感谢大家光临。”",
  "asset": ["D:\\素材\\首帧.png"],
  "ratio": "16:9", "duration": 4, "count": 1,
  "subtitles": false, "bgm": false, "language": "自动",
  "request-id": "snow-01-take-1", "dry-run": true
}
```

```python
# Agent 调用示例：不拼接 shell 命令。只预览，不生成。
import json, subprocess
def muse(exe, request):
    p = subprocess.run([exe, "run", "--stdin"], shell=False,
                       input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    result = json.loads(p.stdout.decode("utf-8"))
    if p.returncode != result["exit"]:
        raise RuntimeError("CLI exit mismatch")
    return result
# muse(exe, {"command":"submit","prompt":"海上日出","dry-run":True})
```

## 返回约定

- `help` 为人读帮助，`schema` 或 `help --json` 返回机器可读命令表；目录中另有 `muse.schema.json`。业务命令 stdout 为一行 UTF-8 JSON。Windows PowerShell 5.1 管道传中文前请设 `$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`。JSON 输入上限 512 KiB，字段用连字符，文件路径相对于调用者工作目录解析。
- 成功 `{"ok":true,"exit":0,"data":...}`；失败 `{"ok":false,"exit":...,"error":{"code":"...","message":"..."},"data":...}`。退出码：0 命令成功；2 输入错误或缺确认；3 连接不可用；4 状态不允许；5 等待超时；6 任务未完整成功。超时/未成功时读取 `data.jobs`。任务有失败也可能成功查询，不能把查询的退出码当成生成成功。
- `submit` 默认立即返回 `data.id`、`data.ids`、`data.jobs`；加 `--wait --timeout 1800` 等整组完成。`jobs wait` 默认单条，`--group` 等整组；默认等待 1200 秒，可选 1–86400 秒。停止等待不等于取消。状态 `queued/running/succeeded/failed/canceled/pending_download`。成片看 `jobs[].outputs[].path`（内部文件）和 `exportPath`（自定义目录副本）。未保存时不以文字“已完成”判断成片。
- 每次有意新生成用新的 `request-id`（1–96 个英文字母、数字、点、下划线、冒号、短横线）。请求断连先 `jobs list --request-id KEY`，同参数重发返回 `reused:true`，不会二次扣额；改参数沿用旧编号会报冲突。键按提交参数与路径匹配，不追踪路径内文件或草稿后续变化。在原任务记录保留期间有效；清空历史后不要重用。不要因超时自动调用 retry。
- 只对原任务执行 `jobs retrieve`，不重新发消息。`jobs retry --yes` 是重新生成。`jobs cancel` 只停止本地任务，不保证撤回云端已接收的请求。

## 常用操作

命令均以 `muse` 开头。`jobs show 28` 和 `jobs show j0028` 等价。`--yes` 必须由调用者明确提供。

| 功能 | 命令示例 |
|---|---|
| 检查环境 | `status`、`accounts list`、`settings get`、`open studio`、`open library`、`open accounts`、`open monitor`、`open guide` |
| 账号 | `accounts import --file accounts.txt --yes`（沿用桌面格式）、`accounts switch ID`、`accounts login ID`、`accounts relogin ID --yes`、`accounts logout ID --yes`、`accounts delete ID --yes` |
| 素材 | `assets add --asset A.png --asset B.mp4`、`assets list --type image --limit 20 --offset 0`；生成时可用 `--asset-id ID` 复用 |
| 草稿 | `draft get`、`draft set --prompt "海上日出" --duration 4 --yes`、`submit --draft --dry-run`、`draft clear --yes` |
| 设置 | `settings get`（含只读并发上限）、`settings set --auto-login off` |
| 任务 | `jobs result j0001 --directory . --preview`、`jobs list --status running`、`jobs show j0001 --group`、`jobs trace j0001`、`jobs monitor j0001`、`jobs locate j0001` |
| 状态控制 | `jobs cancel j0001`、`jobs retrieve j0001 --wait`、`jobs retry j0001 --yes`、`jobs recall j0001 --yes` |
| 文件 | `jobs play j0001`、`jobs export j0001 --directory D:\输出 --index 1`、`jobs delete j0001 --yes`（清理历史和内部视频，不删除已导出的副本） |
| 保存设置 | `save get`、`save preview --folder "项目_{组号}" --name "镜头_{序号}"`、`save set --directory D:\输出 --mode group --folder "项目_{组号}" --name "镜头_{序号}"`、`save set --mode flat`、`save set --reset` |

- 默认 16:9、30 秒、单条；字幕及 BGM 关，人物语言自动。`--duration` 4–30 秒，`--ratio` 可取 21:9、16:9、4:3、1:1、3:4、9:16。`--subtitles on/off`、`--bgm on/off`，`--language 自动`、`--language 日语` 或 `--language off`。`--prompt-file` 保留 UTF-8 文本换行；上限 16000 字符。
- 图片和视频各有独立的并发名额，同工坊内的桌面和 CLI 请求共用。上限仅能在客户端右上角「更多设置」的对应工坊中修改；CLI 和 JSON 写入均返回 `READ_ONLY_SETTING`（退出码 2）。设置改变不取消在途任务。
- 若 `--count` 超出剩余名额，CLI 整组拒绝，`exit=4`，不会创建任务、排队或拆单。重试及重新取回各需一个名额。已成功受理的相同 `request-id` 和相同参数仍会返回原任务，不消耗额外名额。以 `error.code` 为准，无需解析中文。例：上限 2，工坊已占 1，CLI 再提交 2 条：

```json
{"ok":false,"exit":4,"error":{"code":"CONCURRENCY_LIMIT","message":"超出并发上限：当前上限 2，运行中 1，剩余 1，本次需要 2 个名额。未提交、未排队。"},"data":{"concurrency":2,"configuredConcurrency":2,"activeJobs":["j0001"],"freeSlots":1,"activeCount":1,"requested":2,"reason":"超出并发上限：当前上限 2，运行中 1，剩余 1，本次需要 2 个名额。未提交、未排队。"}}
```

- `settings get`、`settings set` 和 `status` 返回 `configuredConcurrency`（保存的上限）和 `concurrency`（当前队列上限）。`status` 与 `submit --dry-run` 还返回 `activeJobs`（所选工坊的在途任务 ID）和 `freeSlots`（剩余并发位，不保证有符合条件的空闲账号）。预览的 `durationConcurrency` 还受指定时长适用的账号数限制。没有可生成账号时，仍保留取回旧任务的并发位。
- 每条任务生成一个视频或一张图片。`--count 1..4` 是同组独立任务数，不修改调度并发上限。并发不超过账号可用数，同一账号一次只运行一个任务。账号页手动占用需要的账号时，待原账号空闲后再处理，不要用桌面自动化改变用户当前页面。视频模式下 `status.available` 为可接 30 秒的账号数，`availableShort` 包含只支持短视频的账号数。
- 每类素材分别编号 `@图片1`、`@视频1`、`@音频1`，已有素材 ID 先于新文件。同类按传入顺序；上限 20 张图片、5 个视频、5 个音频。普通提交不覆盖草稿。草稿替换、回填会覆盖编辑器内容。预览的任务编号仅占位。
- 目录请使用工坊数据目录以外已存在的本地可写目录。`group` 每次提交单独建文件夹，`flat` 平铺。命名标签：{日期}、{时间}、{组号}、{编号}、{序号}、{画幅}、{时长}。自定义保存设置只影响新的任务。
- 仅允许受信任的同一 Windows 用户本地进程调用。使用本机命名管道，未提供 HTTP 端口。账号操作不输出密码、登录令牌或验证码；账号列表及业务数据仍可能包含邮箱和提示词，勿公开记录。请勿分享用户数据目录。设置进程环境变量 `MUSE_CLI_DISABLED=1` 后重新启动桌面端可禁用接口。CLI 关闭后桌面端继续工作。

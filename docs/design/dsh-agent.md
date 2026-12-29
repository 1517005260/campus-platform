# DSH 校园资源插件（EXT-01）

负责人为 `haotian-ying`。[插件源码](../../plugins/dsh-campus)对应[阶段 3 的附加项](../process.md)，独立于主线发布。项目固定使用 DeepSeek Harness `0.3.0-rc.4`，支持 [Linux/WSL 项目内安装](#4-本地开发与其他单用户配置) 和 Windows 桌面版。

**已安装的电脑**上，先从系统托盘退出正在运行的 DSH，再双击桌面的 **Campus - DeepSeek Harness**。看到“校园测试网关连接成功”后保留终端窗口，在 DSH 中开始对话。使用原快捷方式仍可打开原来的 DSH，校园演示账号只由专用入口登录。

### 两句话演示

1. “我要预约一间教室。” 预期先问日期、起止时间、区域或教室、用途和人数。此时没有申请记录产生。可以取消追问。
2. “请用 `campus_rooms` 查一下系统里共有多少间教室，只查询，不提交申请。” 预期调用 `GET /api/v1/seat/rooms`，按返回的 `total` 回答。本地联调时为 11，实际数量随测试数据变化。

## 1. 能做什么

用户可以用自然语言查询和办理座位预约、整教室申请及报修。DSH 负责理解对话和选择工具，插件负责核对输入、请求确认、调用网关并返回业务状态。每个工具只对应一条固定路由。下表路径都带 `/api/v1` 前缀，★ 表示每次都要本人确认。

| 模块 | 工具 | 用途 | 网关接口（省略前缀） |
|---|---|---|---|
| common | `campus_me` | 核对当前用户的 ID 和姓名 | `GET /auth/me` |
| M1 | `campus_rooms` | 按楼宇、类型、是否可整借等查找教室 | `GET /seat/rooms` |
| M1 | `campus_room` | 查看具体教室和座位编号 | `GET /seat/rooms/{room_id}` |
| M1 | `campus_search_seats` | 按日期、时段和地点查可用座位 | `GET /seat/seats/search` |
| M1 | `campus_reserve_seat` ★ | 预约选定的座位 | `POST /seat/reservations` |
| M1 | `campus_my_reservations` | 查询本人预约历史 | `GET /seat/reservations/mine` |
| M1 | `campus_cancel_reservation` ★ | 用预约记录 ID 取消 | `POST /seat/reservations/{reservation_id}/cancel` |
| M2 | `campus_apply_room` ★ | 提交整教室申请，等待审批 | `POST /room/applications` |
| M2 | `campus_my_applications` | 查看申请状态、审批层级和截止时间 | `GET /room/applications/mine` |
| M2 | `campus_withdraw_application` ★ | 撤回申请，或取消已获批的使用安排 | `POST /room/applications/{application_id}/withdraw` |
| M3 | `campus_repair_categories` | 读取当前可用报修分类 | `GET /repair/settings` |
| M3 | `campus_report_repair` ★ | 按教室或具体座位上报故障 | `POST /repair/orders` |
| M3 | `campus_my_repairs` | 查看本人上报的工单 | `GET /repair/orders/mine` |
| M3 | `campus_cancel_repair` ★ | 提供原因，取消尚未派单的工单 | `POST /repair/orders/{order_id}/cancel` |

## 2. 一次申请如何执行

```mermaid
flowchart TD
    A[用户提出需求] --> B[DSH 选择校园工具]
    B --> C{参数明确且有效吗}
    C -->|否| D[追问并结束本次调用]
    D -->|用户补充后重新选择| B
    C -->|是| E[读取网关地址和本次用户 JWT]
    E --> F{是否写入}
    F -->|是| G{DSH 确认本次操作}
    G -->|拒绝、跳过或无法确认| H[结束，不发请求]
    G -->|确认提交| I[网关 /api/v1/...]
    F -->|否| I
    I --> J[对应服务鉴权并执行业务]
    J --> K[插件筛选结果，DSH 回复用户]
```

例如用户说“我要预约一间教室”。

1. 先问哪一天、起止时间、希望的楼宇或区域、用途和人数。当前调用到此结束。用户在补充信息中说“同意”也不能授权提交。
2. 用户补充“3 月 5 日下午两点到四点，第三教学楼，20 人读书会”。如果年份不明确，继续确认。用 `campus_rooms` 查找可整借的候选教室，请用户选择具体教室。列表只说明教室属性，能否申请以 M2 回执为准。
3. DSH 调用 `campus_apply_room`。插件展示网关、教室 ID、起止时间、用途和人数。只有本次确认框明确批准才提交。选择取消、跳过、界面不可用或调用中止时不会发出写请求。
4. 收到 `pending` 时告诉用户“已提交，待审批”，附上申请 ID。之后用 `campus_my_applications` 查进度。撤回也需要单独确认。

### 参数与失败处理

- **地点与时间**。同名教室或多条匹配记录需要请用户选择。M1 查座位要求明确楼宇或教室，预约使用 `seat.id`，座位编号 `code` 仅供辨认。按北京时间处理整点，`9–11` 表示从 9 点到 11 点前。M2 使用带时区的日期时间，例如 `2032-03-05T14:30:00+08:00`。
- **报修**。先查系统分类，说明具体故障。教室整体问题可省略 `seat_id`。本版不上传照片。取消需提供 2–200 字原因。
- **追问**。缺参或时段无效时通过 `userQuestions.ask` 追问。`clarified` 只代表已收到补充信息。没有交互界面时返回 `needs_input` 供模型转述。模型负责判断自然语言是否有歧义，插件无法从一个格式正确的数字推断用户是否真的选中了这条记录。
- **业务拒绝**。保留 HTTP 状态和业务错误码。401 时在本地更新登录凭证，403 时核对权限或申请条件，409 时重新查询资源或记录。插件不绕过权限、不重做服务端审批和冲突判断。
- **提交结果未知**。请求发出后若超时、网关异常或回执无效，返回 `unknown`。先查本人的预约、申请或工单，核实后再决定是否重提。插件不会自动重试，也不提供跨调用去重。

## 3. Windows 桌面版部署

如果要维护测试机上已运行的单用户 Web 实例，请看[云端 DSH 运维](../public-demo.md#云端-dsh)。下文适用于 Windows 桌面入口，两者的模型密钥和工作区各自独立。

在测试网关和演示账号可用后，由有部署权限的运维人员在本人电脑上执行。插件运行在 DSH 里，服务器不需要常驻 DSH 进程，也不需要额外开放端口。当前为手动步骤，未接入 GitHub Actions。

### 首次安装与更新

1. 已安装 Node.js 22 或以上版本、npm、Windows OpenSSH 和 DSH `0.3.0-rc.4`。先打开过一次桌面版以初始化 `desktop` 配置，再从托盘退出。对话演示沿用原有模型配置。
2. 按 [ADR-011](../adr/011-部署与运维基线.md) 独立核对测试机指纹。准备对应的 ED25519 主机公钥记录和可免交互登录 `deploy` 的专用密钥。该用户需要能读取测试机 `/opt/campus/test/.env` 中的测试配置和 `DEMO_PASSWORD`，并允许转发到测试网关的回环端口。不要把部署私钥分发给普通用户。
3. 在仓库根目录打开 PowerShell，替换下方示例路径和地址。主机公钥文件默认使用私钥路径加 `.known_hosts`，也可用 `-KnownHostsFile` 指定。

```powershell
$harness = 'D:\software\deepseekHarness'
$server = 'test.example.edu'
$key = Join-Path $HOME '.ssh\campus-test'
.\plugins\dsh-campus\desktop\install.ps1 -HarnessDir $harness -Server $server -IdentityFile $key
```

[安装脚本](../../plugins/dsh-campus/desktop/install.ps1)检查桌面版版本和主机记录，将本地插件打包到 `$HOME\.campus\dsh-campus\packages`。变更插件清单前会在同级 `before-时间戳` 目录备份清单、锁文件和工作区配置。随后用 DSH 自带 CLI 安装，核对原组件和新文件，自检通过后创建专用快捷方式。原插件使用远程包地址时，包管理器可能检查该地址，本次使用本地缓存完成安装。

更新源码后重复执行同一命令。包内容未变时跳过重新安装，仍更新启动配置并执行自检。已安装的插件不依赖当前仓库分支。

### 连接与退出

[启动器](../../plugins/dsh-campus/desktop/launch.mjs)用固定主机记录校验 SSH，在本机回环地址随机分配端口。启动器读取测试机 `/opt/campus/test/.env` 的 `GATEWAY_PORT`（通常为 8000，单机双环境为 18000）。配置必须声明 `DEPLOY_ENV=test`。发送密码前会再次校验端口并请求 `/ops/common/version`，隧道建立后再由客户端复核。任一处未返回 `env=test` 即停止。测试机通过本机网关 `POST /api/v1/auth/login` 登录 `student`，只把用户 JWT 经 SSH 返回启动器。密码留在测试机，`launch.json` 仅保存地址和路径。

启动器将隧道地址和随机命名管道路径传给 DSH。每次工具调用从管道读取 JWT，启动器不写明文令牌文件。**同一进程中的会话和插件共享演示身份**，只在本人控制的电脑上加载可信插件。关闭聊天窗口可能仍驻留托盘，完全退出 DSH 后启动器才关闭管道和隧道。已签发的令牌到期时间由服务端决定，默认 480 分钟。

### 自检、故障和卸载

无需启动模型，以下命令会检查当前身份、缺参拦截和教室查询。它只创建临时登录会话，不办理预约、申请或报修。

```powershell
node "$HOME\.campus\dsh-campus\launch.mjs" --check
```

| 现象 | 处理方法 |
|---|---|
| 提示 DSH 已运行，或普通入口报告凭证配置缺失 | 从托盘完全退出，再用专用入口启动 |
| SSH 拒绝或指纹不匹配 | 核对测试机、已验证的主机记录、密钥和转发权限。不要关闭指纹校验 |
| 隧道断开或返回 401 | 退出 DSH 并重新启动专用入口，重新取得凭证。中断时有写操作的，先查本人记录 |
| 插件未出现 | 核对 DSH 版本与 `desktop` 配置，退出后重新运行安装脚本。检查 `before-时间戳` 中的备份，保留其他插件 |

卸载时先退出桌面版，在 PowerShell 设置前文的 `$harness` 后执行以下命令，再移除桌面的校园快捷方式。不要删除整个 DSH 配置目录。需要保留回退能力时保留本地安装包和备份。

```powershell
& (Join-Path $harness 'resources\runtime\cli\bin\dsh.cmd') plugin --profile desktop remove dsh-campus
```

## 4. 本地开发与其他单用户配置

### 项目内安装与运行

在 Linux/WSL 下准备 Bash、Node.js/npm。脚本将 Node.js 24.22.3、pnpm 10.28.2 和 DSH 安装在 `dsh/`，配置与会话放在 `dsh/home/`，对话工作目录为 `dsh/workspace/`。整个目录不进 Git 和 Docker 构建上下文。版本来自 [package.json](../../plugins/dsh-campus/package.json) 的 `engines.dsh`，安装和运行时均检查精确版本。升级前应在测试环境重新验证插件和桌面入口。

1. 如无根目录 `.env`，复制 `.env.example` 为 `.env` 并限制为本人读写。设置 `DEEPSEEK_API_KEY`，保留 `DEEPSEEK_BASE_URL=https://api.deepseek.com/anthropic`。此版宿主使用 Messages API，默认模型是 `deepseek-flash`。命令行环境变量优先。
2. 通过校园网关登录，把响应中的 access_token 单独保存到仓库外的私有文件。校园用户令牌与模型密钥用途不同。网关地址请使用本机实际测试端口。
3. 从项目根目录执行下列命令。默认 headless 适合查询；执行写操作时请使用 Web 的确认卡。

```bash
scripts/dsh.sh install
scripts/dsh.sh --version
export CAMPUS_GATEWAY_URL=http://127.0.0.1:8000
export CAMPUS_JWT_FILE="$HOME/.campus/access.jwt"
scripts/dsh.sh smoke
scripts/dsh.sh '请用 campus_rooms 查教室总数，只读。'

DSH_PROFILE=web scripts/dsh.sh install
DSH_PROFILE=web scripts/dsh.sh --host 127.0.0.1 --no-open
```

打开终端打印的本机链接。关闭时在终端按 Ctrl+C。不要分享带访问凭证的启动链接。切换仓库分支前先退出宿主，本地安装引用仓库中的插件目录。

### 无服务器验证

在仓库根目录使用 Node.js 22 或更高版本和 Python 3。测试使用标准库和仓库中的 [OpenAPI 快照](../../contracts/openapi)，无需安装业务依赖、启动数据库或提供真实 JWT。

```powershell
npm --prefix plugins/dsh-campus test
```

[契约测试](../../plugins/dsh-campus/test/contracts.test.js)用本机随机端口接收 14 个工具的请求，核对方法、路径、参数、请求体和 Bearer 凭证。[行为测试](../../plugins/dsh-campus/test/behavior.test.js)覆盖追问、拒绝、确认后参数一致性、调用中止、凭证更新和异常回执。

### 将插件装入隔离配置

按本机验证过的 `0.3.0-rc.4` 锁定宿主版本。使用 [DSH 官方组合包安装方式](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/user/develop/basic/publish.zh.md)。以下命令使用 PowerShell，`dsh` 需在 PATH 中。也可以把 `$cli` 改成安装目录下 `resources\runtime\cli\bin\dsh.cmd` 的绝对路径。

```powershell
$cli = 'dsh'
$plugin = (Resolve-Path .\plugins\dsh-campus).Path
& $cli --version
& $cli plugin --profile campus-smoke add $plugin --offline --ignore-scripts
& $cli --profile campus-smoke --dump-config | Select-String 'dsh-campus'
```

`campus-smoke` 是验证用的独立配置。看到 `dsh-campus` 说明组合包进入配置，实际注册还需启动宿主。需要对话时可将同一插件装入自己的单用户交互配置，例如下方的 `web`。安装目录方式依赖本地源码路径。卸载使用 `& $cli plugin --profile web remove dsh-campus`，将 `web` 替换为实际配置名。

### 网关与用户凭证

| 环境变量 | 含义 |
|---|---|
| `CAMPUS_GATEWAY_URL` | 网关根地址，不能附加 `/api/v1`、查询参数或账号信息。远程使用 HTTPS，HTTP 仅允许本机回环地址 |
| `CAMPUS_JWT_FILE` | 当前用户 JWT 文件或 Windows 命名管道的绝对路径。内容仅为登录响应的 `access_token`，不含 `Bearer ` 前缀 |

凭证文件放在仓库外，限制为仅本人可读。不要将 JWT 发给模型、写进脚本或提交到版本库。插件不收集密码，不读取浏览器登录态，也不用服务端签名密钥。每次调用重新读取文件，确认和提交共用同一份凭证。过期后需重新登录并更新文件。

**每个 DSH 进程只配置一个用户**。同一个宿主下的所有会话共用该账号，切换账号前先结束原有会话。只在本人控制的可信环境使用，避免其他用户、工具或不可信插件接触凭证文件。对话中仍会出现所选记录、业务描述等信息。多人共享前需先实现按会话隔离凭证。测试机若只有公网 HTTP，先通过 SSH 隧道把网关转发到本机回环端口，再配置本地地址。

```powershell
$env:CAMPUS_GATEWAY_URL = 'http://127.0.0.1:8000'
$env:CAMPUS_JWT_FILE = Join-Path $HOME '.campus\access.jwt'
npm --prefix plugins/dsh-campus run smoke
```

准备好上述文件和网关后再运行 `smoke`。它查询当前身份和教室列表并检查缺参追问，不需要模型密钥，不提交业务数据，控制台不输出身份或令牌。成功后从同一个终端启动已配置模型的 DSH，确保它继承环境变量。

```powershell
& $cli plugin --profile web add $plugin --offline --ignore-scripts
& $cli --profile web
```

## 5. 代码位置与联调记录

- [index.js](../../plugins/dsh-campus/index.js) 的 `apply` 注册工具，`check` 和 `clarify` 处理输入，`approved` 核对原生确认结果。工具参数不接受 URL、JWT 或 `confirmed`。
- [operations.js](../../plugins/dsh-campus/operations.js) 中的 `operations` 维护工具、字段、参数说明和响应字段。新增操作时同步补正反例测试。
- [gateway.js](../../plugins/dsh-campus/gateway.js) 的 `connection` 读取本地配置，`request` 只访问网关公开路由，禁止跟随重定向，单次请求超时 10 秒。没有 `/internal`、数据库或服务直连入口。

目前 10 个主业务操作都有 `summary`。按 OpenAPI 的路径参数、查询参数和请求体必填字段逐项统计，19 处必填输入中只有 3 处显式提供 `description`。建议 M1 补充日期、座位与预约 ID 的区别，M2 补充教室 ID 来源、时间格式和撤回语义，M3 补充动态分类来源与取消原因。插件先在工具参数中说明这些规则。

| 验收项 | 验证方法与结果 |
|---|---|
| 现有桌面配置 | 桌面加载器识别原有组件和 `dsh-campus`，没有跳过组件。重复安装后插件清单、锁文件和原有配置校验值保持一致 |
| 启动与回退 | 用临时子进程验证可访问测试网关，进程退出后隧道和命名管道均已关闭。已运行的桌面进程会阻止重复启动，缺少已核验的主机记录会阻止登录。单独在临时桌面配置中验证了卸载 |
| 缺参追问 | 隔离 DSH 宿主加载桌面已安装的插件，注册 14 个工具。空参数调用 `campus_apply_room` 触发原生追问，用模拟回答者返回补充信息后结束，无业务提交 |
| 真实查询 | 通过 SSH 隧道和 `student` JWT 调用表中全部 8 个 GET 工具，身份、教室、座位、预约历史、申请、分类和工单查询均成功 |
| 提交与撤销 | 在本地隔离网关通过 DSH Web 和真实 Flash 模型逐次确认 6 个写工具，见下方复核记录。误操作处理见 [E-08](../ethics-log.md) |

### 2026-12-24 本地复核

使用项目内 DSH 0.3.0-rc.4 的 Web 配置和 `deepseek-flash`，由 Playwright 操作对话与确认卡。模糊的教室预约会先追问，拒绝确认未提交申请。查询覆盖 8 个只读工具，写入均通过本地 Docker 网关，随后独立登录校园平台并只读查询 PostgreSQL。下列编号仅用于本次演示数据。

| 记录 | 确认后数据库和界面 | 再次确认撤销后 |
|---|---|---|
| 座位预约 #1030，H3106 A-02，12 月 31 日 09–11 点 | `booked`，已预约，可取消 | `cancelled`，本人取消，可一键复订 |
| 整室申请 #1014，跨年研讨，16 人 | `pending`，审批中 1/2，可撤回 | `withdrawn`，已撤回，仅可查看详情 |
| 工单 #1015，前排插座接触不良 | `submitted`，待派单，可取消 | `cancelled`，已取消，仅可查看详情 |

桌面启动器的端口与环境保护使用本机临时网关测试。临时改为固定 8000、分别跳过登录前或隧道后的环境检查，对应测试均失败，恢复后通过。尚未在 Windows 桌面实机复测新版启动器。自动部署中的插件安装、配置和调用仍待接入。

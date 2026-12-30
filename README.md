# ai-coding-qa-pipeline

omp(Oh My Pi)六-agent 开发流水线的**完整插件**:agent 定义 + 门禁 CLI + extension 工具。
设计文档:仓库内 `omp-profile-agents-design.md`(§3、§5、§6、§7)。

## 组成

```
agents/*.md            6 个流水线 agent(spec-definer/coder/cleaner/architect/reinforcer/qa-runner)
bin/ai-coding-qa-pipeline.ts    门禁 CLI 薄壳(bun 运行,@cucumber/gherkin 官方解析器)
extensions/index.ts    omp extension:注册 4 个门禁工具(qa_spec_check/qa_crap_check/qa_doctor/qa_pipeline_state)
src/gates.ts           门禁核心逻辑(纯函数,CLI 与 extension 工具共用,行为一致)
skills/                pipeline-setup(初始化)+ orchestrator-playbook(主会话编排)+ coder/cleaner/reinforcer/qa-runner 四份 playbook
dsh/                   DSH 组合包:同一门禁核心 + 7 个 Agent Preset + 6 个同名子代理工具(见 dsh/README.md)
```

agent 正文只引用项目级 `.omp/quality.yml`(不写死路径);门禁由插件提供(工具优先,CLI 等价),项目内零脚本。
四个执行 agent 经 frontmatter `autoload-skills` 挂各自 playbook,派发前自动加载;主会话(编排者)按 `orchestrator-playbook` 描述触发加载,承担编排、门禁执行与编排状态读写。

## 安装(每台 omp 实例一次,一步到位)

```bash
omp plugin install github:crazythinking/ai-coding-qa-pipeline   # GitHub 源:agents/skills/tools 全部就位,免 bun link
# 本地 tarball / 目录: omp plugin install /path/to/ai-coding-qa-pipeline-0.1.0.tgz
```

安装即得:6 个 agent 全局可用、4 个门禁工具注册(主会话直接调用,无需 CLI 进 PATH)、skills 可被技能发现。
不需要再单独 `bun link` —— 旧的两段式(link + bun link)已由单步 `omp plugin install` 取代。

## DSH 组合包(dsh/)

同一套流水线另有一份 DSH(DeepSeek Harness)发行,规范见 [`dsh/README.md`](dsh/README.md):

```bash
# 从 GitHub 安装(包在仓库的 dsh/ 子目录,用 pnpm 的 #path: 语法;URL 含 # 必须加引号;注意 path 值不能以 / 开头,否则 pnpm 会把它误当 commit spec 装成仓库根包)
dsh plugin --profile web add 'github:crazythinking/ai-coding-qa-pipeline#path:dsh'

# 本地开发:link 安装,改完重启 web 即生效
dsh plugin --profile web add /path/to/ai-coding-qa-pipeline/dsh

# 或打 tarball 安装(注意 pnpm 11 供应链校验,后续 pnpm add 可能报本地版本 404)
cd dsh && bun pm pack
dsh plugin --profile web add ./dsh-ai-coding-qa-pipeline-0.1.6.tgz
```

- 门禁:Host 工具 `qa_spec_check` / `qa_crap_check` / `qa_doctor` / `qa_pipeline_state`(与 omp 同名同行为)
- 技能:包内 `skills/`,由 `dsh-skill-filesystem` 的 `bundledSkillDir` 直接挂载,不落 `$DSH_HOME`
- 角色:7 个 Agent Preset(1 编排 + 6 角色)+ 6 个同名子代理工具,`spawn` 后端按 preset 装配
- 单一事实源:`dsh/lib/gates.js` 与 `dsh/skills/` 均由 `bun run build:dsh` 从 `src/gates.ts`、`skills/` 生成

## 初始化质量配置(setup)

项目首次接入,或在已有项目上新增语言依赖,在 **omp 会话 TUI** 里对主会话说"初始化质量配置"(或"加个语言门禁")。
主会话匹配 `pipeline-setup` 技能,按设计 §5.1 协议执行:

1. 只读探测:构建文件 / 测试目录 / 已有工具配置,产出候选语言+候选命令草稿,不回填不落盘
2. 问答:确认语言与各门禁命令(默认值来自 `skills/pipeline-setup/references/lang-profiles.md` 建议表,标注"建议非断言")
3. 生成:渲染 `.omp/quality.yml` 全文,展示给用户过目确认后才写
4. 冒烟:`qa_doctor`(或 `ai-coding-qa-pipeline doctor`)逐条查工具在位性,全 OK 才落盘

已有 quality.yml 时走**增量更新**:只问新增/移除语言,未确认节原样保留。
命令行只承担确定性子步;向导本体是技能(主会话驱动,`/extensions` 可审计)。

## 门禁:工具与 CLI 等价

插件安装后注册 4 个门禁工具(主会话/agent 在会话内直接调用,无需 PATH);CLI 为等价薄壳,供独立场景或工具不可用时回退:

| 门禁 | extension 工具(推荐) | 等价 CLI |
|---|---|---|
| G0 规格 | `qa_spec_check` `spec_path`+`qa_flow_path`+`requirement_path`(可选,传则校验需求一致性) | `ai-coding-qa-pipeline spec-check [--requirement <requirement.md>] <spec.feature> <qa-flow.md>` |
| CRAP 复杂度 | `qa_crap_check` `threshold`(可选)+`paths`(可选) | `ai-coding-qa-pipeline crap-check [--threshold N] [paths...]` |
| 环境冒烟 | `qa_doctor` `quality_yml_path`(可选) | `ai-coding-qa-pipeline doctor [quality.yml路径]` |
| 编排状态 | `qa_pipeline_state` `op`+`state_path`(+`json`) | `ai-coding-qa-pipeline pipeline-state read\|update <state.json> [json]` |

两者共享同一套核心逻辑(`src/gates.ts`),行为一致。退出码语义:`details.exitCode` / CLI 退出码 ——
0=通过;1=不合格;2=参数/依赖错误(**环境问题**——主会话不应重试 agent,应装工具或把该门禁置 null 后重跑 doctor)。

## 依赖与缺失处理

三类依赖,归属不同:

| 依赖 | 归属 | 缺失处理 |
|---|---|---|
| 插件自身(@cucumber/gherkin、yaml、bun 运行时) | 随插件 `bun install`(GitHub 源安装时自动) | CLI/工具起不来=环境错误,重装插件依赖 |
| 机器级门禁工具(pytest/mutmut/radon/coverage/bats/shellcheck/mvn…) | **不随插件分发**,由各项目 quality.yml 声明 | `qa_doctor`(或 CLI doctor)逐条检查并给安装提示;运行期门禁 exit=2=环境问题 |
| 语言工具链差异 | quality.yml 声明式适配(java→mvn,shell→bats),插件零语言假设 | doctor 按声明检查,哪条缺失报哪条 |

新项目/新环境接入流水线第一步:在 omp TUI 里触发 `pipeline-setup` 技能生成 `.omp/quality.yml`,再 `qa_doctor` 冒烟;缺失项要么安装,要么把该语言该门禁声明为 null(设计 §5:某语言 mutation: null → reinforcer 跳过)。

## quality.yml 用法

完整案例见 `skills/pipeline-setup/SKILL.md`(第 2 步生成,分发自包含)。要点:

```yaml
spec:                                    # G0 规格门禁(主会话派发 spec-definer 后亲自跑)
  check: qa_spec_check spec_path={spec_path} qa_flow_path={qa_flow_path} requirement_path={requirement_path}
languages:
  python:
    test: pytest {diff_test_paths} -q
    complexity: qa_crap_check threshold=6 paths={diff_source_paths}
    mutation: mutmut run    # 全量变异;3.x 移除 --paths-to-mutate,diff 范围由主会话跑后核对
```

quality.yml 是协议事实源:插件自带门禁写工具名(`qa_spec_check`/`qa_crap_check`,参数 `name=value`),`doctor` 视为在位(不查 PATH);外部工具门禁写 shell 命令字符串,`doctor` 按首词查 PATH 在位性。主会话/角色按首词路由到同名工具或 CLI,占位符实参直接作为工具参数。CLI 仍可独立执行(见上表)。

占位符由主会话执行门禁时注入,quality.yml 对所有 feature 稳定、不写死具体文件路径:

- `{requirement_path}`/`{spec_path}`/`{qa_flow_path}` — 主会话从 spec-definer 的 output schema 代入
- `{diff_source_paths}`/`{diff_test_paths}` — 主会话执行前从 `git diff` 计算本次 feature 的源码/测试文件集代入

列表型占位符的**注入分隔符与根相对转换**按目标工具 CLI 语义决定:`{diff_source_paths}` 默认空格分隔
(crap-check/shellcheck/depcruise);stryker `--mutate` 为逗号分隔。命令含 `cd <项目根>` 时,该 gate
的 diff 集 = `git diff` 落在该项目根下的文件,注入值转项目根相对(剥掉 cd 前缀);cd 目标是仓库根时剥前缀为空操作。

`--requirement`(或工具参数 `requirement_path`)令 G0 追加**需求一致性校验**:spec-definer 产出的
`requirement.md`(`## 验收项` 小节 `- [Rn] …`,显式延后用 `- [Rn] 不做: <理由>`)与 spec.feature 场景的
`@R<n>` 标签双向闭环——孤儿验收项(需求被裁剪)与孤儿场景(无需求来源)均 exit=1。既有 quality.yml
不带该参数时行为不变(向后兼容)。

## 验证(官方通道,离线确定性)

`scripts/verify-plugin.test.ts`(`bun run verify`)基于 omp 官方插件实现指导的可靠通道:

1. **单元层**:直接断言 `src/gates.ts` 门禁纯函数(exitCode + 输出行),好/坏样例双向;
2. **集成层**:用官方 `loadExtensions()`(来自 `@oh-my-pi/pi-coding-agent/extensibility/extensions`)
   加载插件 extension,断言无加载错误 + 4 个门禁工具注册,然后直接调用每个工具的
   `ToolDefinition.execute()`(不经 LLM、离线、确定性),断言返回内容与 exitCode 与 CLI 语义一致;
3. **安装层(发布冒烟)**:GitHub 分发时 `omp plugin install github:crazythinking/ai-coding-qa-pipeline` —— omp 官方
   `validateInstalledExtensions` 在安装时即验证 extension 可解析/import/初始化,失败自动回滚;
   本地改动副本不重装,对副本跑集成层 loadExtensions 等效验证(见"开发"节)。

```bash
bun install                    # 首次:装依赖 + devDependencies(官方 SDK,仅测试用)
bun run verify                 # 单元层 + 集成层全绿才可发布
# 本地重装(开发循环):打包 tarball → 解包覆盖 ~/.omp/plugins/node_modules/ai-coding-qa-pipeline/
# 然后对副本跑 verify 集成层(loadExtensions)验证 extension 与 4 工具
```

## 开发

- 改 agent 正文 / extension / skill 后:重打 tarball 解包覆盖安装副本
  `~/.omp/plugins/node_modules/ai-coding-qa-pipeline/`(实测:omp 18.x `omp plugin install` 对
  本地路径走 link、tarball 参数会被当目录读而 ENOTDIR;仅外部源(GitHub/npm)分发支持干净重装),之后用
  `bun run verify` 的集成层对副本 loadExtensions 验证(load errors=0 + 4 工具注册);或重启
  会话使发现刷新。
- 门禁逻辑在 `src/gates.ts`(单一事实源),`bin/` 薄壳、`extensions/index.ts` 与 `dsh/lib/gates.js` 都复用它;改门禁只改 gates.ts。
- 改 `src/gates.ts` / `agents/*.md` / `skills/*` 后跑 `bun run build:dsh`,再 `bun run verify:dsh`;禁止手改 `dsh/` 生成物。
- 改 qa-flow 模板时,`src/gates.ts` 的 `REQUIRED_QA_HEADER` 与 spec-definer.md 正文模板**必须同步**。
- 四个执行 agent 经 `autoload-skills` 挂 `skills/*-playbook/SKILL.md`;改技能与 agent 正文时避免同一规则两处表述(双源漂移)。
- 门禁改动后必须实测合法/非法两路(教训:gherkin-lint 无配置 exit=0 零检查,已弃用)。
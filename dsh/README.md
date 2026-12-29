# dsh-ai-coding-qa-pipeline

`ai-coding-qa-pipeline` 的 **DSH(DeepSeek Harness)组合包**。与 omp 插件共享同一套门禁核心
(`src/gates.ts`),按 DSH 的插件规范交付:宿主工具 + 技能 provider + Agent Preset + 子代理工具。

## 组成

```
dsh/
├── package.json          dsh.bundle → cordis.patch.yml;exports ./tools
├── cordis.patch.yml      生成物:宿主行 + 1 编排 preset + 6 角色 preset
├── lib/tools.js          四门禁工具(零宿主 import)
├── lib/gates.js          由仓库 src/gates.ts 编译(单一事实源)
└── skills/               仓库 skills/ 的副本(构建时同步)
```

| omp 概念 | DSH 对应 |
|---|---|
| extension 工具 `qa_*` | Host 工具行 `dsh-ai-coding-qa-pipeline/tools`(同名四工具) |
| skills/*(autoload) | `@deepseek-ai/dsh-skill-filesystem` 的 `bundledSkillDir` 指向包内 `skills/` |
| agents/*.md | `@deepseek-ai/dsh-agent-preset` 七个 preset:1 编排 + 6 角色 |
| task 工具派发子代理 | 六个同名子代理工具(`spec-definer` / `coder` / `cleaner` / `architect` / `reinforcer` / `qa-runner`),固定绑定各自 preset |
| agent frontmatter `tools` | preset 内只挂载对应的工具包(`dsh-tool-fs` / `fs-search` / `bash` / `skill`) |
| agent frontmatter `output` | persona 末尾附 JSON Schema 输出契约 |

子代理使用 `spawn` 后端:每个角色是独立 preset(独立 persona + 工具集 + 技能目录),不继承主会话上下文。

## 要求

- DSH **0.4.x**(已验证 `0.4.0-rc.1`;Agent Preset 由 `@deepseek-ai/dsh-agent-preset` + registry 提供;编排者预设挂 `@deepseek-ai/dsh-tool-subagent-control`,需 DSH 提供该插件)
- profile 需包含 `agentPresets` 注册表(web / desktop 模板自带;TUI 没有 → 七个 preset 行保持 dormant,门禁工具与技能仍可用)

## 安装

### 从 GitHub 安装

包位于仓库 `dsh/` 子目录,用 pnpm 的 `#path:` 语法指定子目录(URL 含 `#`,shell 里必须加引号;注意 path 值不能以 `/` 开头,否则 pnpm 会把它误当 commit spec、静默装成仓库根包):

```bash
dsh plugin --profile web add 'github:crazythinking/ai-coding-qa-pipeline#path:dsh'
```

### 本地开发(link)

```bash
dsh plugin --profile web add /path/to/ai-coding-qa-pipeline/dsh
```

改动 `src/gates.ts` / `agents/*.md` / `skills/*` 后跑 `bun run build:dsh`,重启 profile 即生效。

### 从 tarball 安装

```bash
cd dsh && bun pm pack
dsh plugin --profile web add ./dsh-ai-coding-qa-pipeline-0.1.5.tgz
```

发布到 npm 后:

```bash
dsh plugin --profile web add dsh-ai-coding-qa-pipeline
```

> GitHub 安装解析到安装时的默认分支最新 commit;仓库更新后重跑 add 即可刷新。
> tarball 安装注意 pnpm 11 供应链校验会把本地 file 依赖当成未发布版本,
> 后续再 `pnpm add` 会报 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`(404);本地调试优先 link。
> 发布到 npm 后 `dsh plugin add dsh-ai-coding-qa-pipeline` 不受此限制。

安装后重启 profile。新建会话时选择 **流水线编排** preset;六个角色 preset 由子代理工具自动使用。

## 使用

主会话(流水线编排 preset):

1. 加载技能 `orchestrator-playbook`(模型会自动加载;也可手动 `skill`)。
2. 按技能执行六环:规格 → 编码 → 清理 →(架构)→ 强化 → QA。
3. 门禁直接调用工具,不需要 CLI 进 PATH:

| 工具 | 作用 |
|---|---|
| `qa_spec_check` | G0:Gherkin 语法/三类步骤 + qa-flow 模板 + 需求 `@R<n>` 双向闭环 |
| `qa_crap_check` | CRAP 组合器(radon cc + coverage json) |
| `qa_doctor` | 按 `.omp/quality.yml` 检查门禁工具在位性 |
| `qa_pipeline_state` | 读写 `.scratch/<feature>/pipeline-state.json`(环间恢复/审计) |

项目约定不变:门禁配置 `.omp/quality.yml`,状态 `.scratch/<feature>/pipeline-state.json`,
需求基线/规格/QA 流程由 `spec-definer` 生成。

## 开发

仓库根目录:

```bash
bun run build:dsh    # 重新生成 dsh/lib/gates.js、dsh/cordis.patch.yml、dsh/skills/
bun run verify:dsh   # 重新构建 + 结构/门禁行为/技能副本验证
```

只改 `src/gates.ts`、`agents/*.md`、`skills/*`:重跑 `build:dsh`,不要手改 `dsh/` 生成物。

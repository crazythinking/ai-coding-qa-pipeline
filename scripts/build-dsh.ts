/**
 * 生成 DSH 组合包的可发布产物:
 *   dsh/lib/gates.js       —— 由 src/gates.ts 编译(单一事实源,三端共用)
 *   dsh/cordis.patch.yml   —— 宿主工具行 + 技能根 + 七个 Agent Preset(1 编排 + 6 角色)
 *   dsh/skills/            —— 从仓库 skills/ 原样复制(技能与宿主无关)
 *
 * 用法: bun run build:dsh
 */
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

const ROOT = join(import.meta.dir, '..')
const DSH = join(ROOT, 'dsh')
const AGENTS = join(ROOT, 'agents')

const SKILL_DIR_PLACEHOLDER = '__SKILL_DIR_EXPR__'
const SKILL_DIR_EXPR =
  "process.getBuiltinModule('node:path').join(" +
  "process.getBuiltinModule('node:path').dirname(" +
  "process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('dsh-ai-coding-qa-pipeline/package.json')), " +
  "'skills')"
const DISABLED_WIN32 = '__DISABLED_WIN32__'
const DISABLED_POSIX = '__DISABLED_POSIX__'

/** 编译门禁核心,外层保留 yaml / gherkin 为运行时依赖。 */
async function buildGates() {
  const result = await Bun.build({
    entrypoints: [join(ROOT, 'src', 'gates.ts')],
    outdir: join(DSH, 'lib'),
    target: 'node',
    format: 'esm',
    external: ['yaml', '@cucumber/gherkin'],
    naming: 'gates.js',
  })
  if (!result.success) throw new AggregateError(result.logs, 'gates.ts 编译失败')
  const out = join(DSH, 'lib', 'gates.js')
  const body = await readFile(out, 'utf8')
  const banner = '// Generated from ../../src/gates.ts by scripts/build-dsh.ts. Do not edit.\n'
  await writeFile(out, banner + body)
}

interface AgentFile {
  name: string
  description: string
  tools: string[]
  playbook?: string
  body: string
  outputSchema?: Record<string, unknown>
}

/** 解析 agents/*.md 的 frontmatter 与正文。 */
async function readAgents(): Promise<AgentFile[]> {
  const files = (await readdir(AGENTS)).filter(f => f.endsWith('.md')).sort()
  return await Promise.all(files.map(async file => {
    const raw = await readFile(join(AGENTS, file), 'utf8')
    const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw)
    if (!match) throw new Error(`${file}: 缺少 frontmatter`)
    const meta = parseYaml(match[1]) as Record<string, unknown>
    const autoload = meta['autoload-skills']
    const playbook = Array.isArray(autoload) && autoload.length > 0 ? String(autoload[0]) : undefined
    return {
      name: String(meta.name),
      description: String(meta.description),
      tools: String(meta.tools ?? '').split(',').map(t => t.trim()).filter(Boolean),
      ...(playbook === undefined ? {} : { playbook }),
      body: match[2].trim(),
      ...(meta.output ? { outputSchema: meta.output as Record<string, unknown> } : {}),
    }
  }))
}

/** 角色人设 = agent 正文 + 技能加载指令 + 结构化输出契约。 */
function personaFor(agent: AgentFile): string {
  const parts: string[] = []
  if (agent.playbook) {
    parts.push(`开工前先调用 skill 工具加载技能 \`${agent.playbook}\`,按它执行。`)
  }
  parts.push(agent.body)
  if (agent.outputSchema) {
    parts.push(
      '## 完成输出\n' +
      '结束前在最终消息里给出一个 ```json 代码块,字段如下(JSON Schema):\n\n' +
      '```json\n' + JSON.stringify(agent.outputSchema, null, 2) + '\n```',
    )
  }
  return parts.join('\n\n')
}

/** 按 omp agent 声明的工具集映射到 DSH 工具插件行。 */
function toolRows(agent: AgentFile): Array<Record<string, unknown>> {
  const tools = new Set(agent.tools)
  const rows: Array<Record<string, unknown>> = []
  if (tools.has('read') || tools.has('write') || tools.has('edit')) {
    rows.push({ id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { applyPatch: false } })
  }
  if (tools.has('grep') || tools.has('glob')) {
    rows.push({ id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } })
  }
  if (tools.has('bash')) {
    rows.push({ id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: DISABLED_WIN32 })
    rows.push({ id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: DISABLED_POSIX })
  }
  if (agent.playbook) rows.push({ id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' })
  // cleaner 需要 CRAP 组合器;其余角色的门禁通过 quality.yml 命令经 bash 执行。
  if (agent.name === 'cleaner') rows.push({ id: 'qa-tools', name: 'dsh-ai-coding-qa-pipeline/tools' })
  return rows
}

const ORCHESTRATOR_PERSONA = `你是 ai-coding-qa-pipeline 的编排者(主会话)。
开工先调用 skill 工具加载 \`orchestrator-playbook\`,严格按它执行六环流水线。
职责:读 \`.omp/quality.yml\`;通过同名子代理工具(spec-definer / coder / cleaner / architect / reinforcer / qa-runner)派发;
亲自执行并验证门禁(qa_spec_check / qa_crap_check / qa_doctor / qa_pipeline_state);维护 \`.scratch/<feature>/pipeline-state.json\`。
证据先于完成声明;门禁命令一律从 quality.yml 读,不猜测、不替换。`

const GATE_TOOLS_ROW = { id: 'qa-tools', name: 'dsh-ai-coding-qa-pipeline/tools' }

/** 六个子代理工具行:每个工具固定选一个角色 preset,前台同步执行。 */
function delegationRow(agent: AgentFile): Record<string, unknown> {
  return {
    id: `delegate-${agent.name}`,
    name: '@deepseek-ai/dsh-tool-subagent',
    config: {
      provider: 'spawn',
      toolName: agent.name,
      agentPreset: `ai-qa-${agent.name}`,
    },
  }
}

function presetRow(agent: AgentFile, order: number): Record<string, unknown> {
  return {
    id: `preset-ai-qa-${agent.name}`,
    name: '@deepseek-ai/dsh-agent-preset',
    config: {
      id: `ai-qa-${agent.name}`,
      name: `流水线 ${agent.name}`,
      description: agent.description,
      order,
      plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: personaFor(agent) } },
        { id: 'agent-instructions', name: '@deepseek-ai/dsh-agent-instructions', config: { maxBytes: 65536 } },
        ...toolRows(agent),
      ],
    },
  }
}

function orchestratorRow(agents: AgentFile[]): Record<string, unknown> {
  return {
    id: 'preset-ai-qa-orchestrator',
    name: '@deepseek-ai/dsh-agent-preset',
    config: {
      id: 'ai-qa-orchestrator',
      name: '流水线编排',
      description: '主会话编排六环流水线:派发角色子代理、亲自执行门禁、维护编排状态。',
      order: 10,
      plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: ORCHESTRATOR_PERSONA } },
        { id: 'agent-instructions', name: '@deepseek-ai/dsh-agent-instructions', config: { maxBytes: 65536 } },
        { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
        { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { applyPatch: false } },
        { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
        { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: DISABLED_WIN32 },
        { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: DISABLED_POSIX },
        { id: 'tool-jobs', name: '@deepseek-ai/dsh-tool-jobs' },
        { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
        { id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: true } },
        { id: 'tool-ask-user', name: '@deepseek-ai/dsh-tool-ask-user' },
        // spawn 后端声明 continuable,委派工具描述会要求模型用 send_message 续接;
        // 必须配套挂控制工具组,否则工具目录与描述矛盾(UNKNOWN_TOOL)。
        // 只挂编排者:控制组的身份提示会引导子代理自行回报,与一次性角色契约冲突。
        { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control', config: { interrupt: false } },
        ...agents.map(delegationRow),
      ],
    },
  }
}

async function buildPatch(agents: AgentFile[]) {
  const rows: Array<Record<string, unknown>> = [
    // 技能根:直接挂包内 skills/,不落用户目录(安装/升级后自动跟随)。
    {
      id: 'ai-coding-qa-pipeline-skills',
      name: '@deepseek-ai/dsh-skill-filesystem',
      config: {
        providerName: 'ai-coding-qa-pipeline',
        includeDefaultRoots: false,
        bundledSkillDir: SKILL_DIR_PLACEHOLDER,
      },
    },
    // 门禁工具挂宿主层:任何 preset 的主会话都能直接调用。
    { ...GATE_TOOLS_ROW, id: 'ai-coding-qa-pipeline-tools' },
    orchestratorRow(agents),
    ...agents.map((agent, i) => presetRow(agent, 20 + i)),
  ]
  let text = stringifyYaml([{ insert: rows }], { blockQuote: 'literal', lineWidth: 0 })
  text = text.replaceAll(DISABLED_WIN32, "!!js process.platform === 'win32'")
  text = text.replaceAll(DISABLED_POSIX, "!!js process.platform !== 'win32'")
  text = text.replace(SKILL_DIR_PLACEHOLDER, `!!js ${SKILL_DIR_EXPR}`)
  const header =
    '# Generated by scripts/build-dsh.ts from agents/*.md and skills/. Do not edit.\n' +
    '# 宿主行:技能 provider + 四门禁工具;preset 行:1 编排 + 6 角色(需 agentPresets 服务)。\n'
  await writeFile(join(DSH, 'cordis.patch.yml'), header + text)
}

async function copySkills() {
  await rm(join(DSH, 'skills'), { recursive: true, force: true })
  await cp(join(ROOT, 'skills'), join(DSH, 'skills'), { recursive: true })
}

/** 版本号统一:根 package.json 是唯一版本源,DSH 包构建时跟随同步。 */
async function syncDshVersion() {
  const rootPkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as { version: string }
  const dshPkgPath = join(DSH, 'package.json')
  const dshPkg = JSON.parse(await readFile(dshPkgPath, 'utf8')) as Record<string, unknown>
  if (dshPkg.version === rootPkg.version) return
  dshPkg.version = rootPkg.version
  await writeFile(dshPkgPath, JSON.stringify(dshPkg, null, 2) + '\n')
}

await mkdir(join(DSH, 'lib'), { recursive: true })
await buildGates()
await copySkills()
await buildPatch(await readAgents())
await syncDshVersion()
console.log('dsh bundle generated: lib/gates.js, cordis.patch.yml, skills/')

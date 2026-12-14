/**
 * ai-coding-qa-pipeline — DSH 门禁工具插件。
 *
 * 把与 omp 扩展同名的四个门禁注册为 DSH 工具:
 *   qa_spec_check / qa_crap_check / qa_doctor / qa_pipeline_state
 *
 * 门禁核心逻辑复用编译产物 lib/gates.js(源:仓库 src/gates.ts),
 * CLI、omp 扩展、DSH 工具三端行为一致。本文件只做参数绑定与结果封装。
 *
 * 零宿主 import:直接构造 ToolDefinition(纯 JSON Schema + execute),
 * 不 import @deepseek-ai/dsh-tools,安装形态(link/tarball/npm)都能加载。
 *
 * 非门禁失败(exitCode≠0)属于领域结果而不是工具故障:返回规范值,
 * 由 render 把退出码写进模型可见文本。
 */
import { specCheck, crapCheck, doctor, pipelineState } from './gates.js'

export const name = 'ai-coding-qa-pipeline-tools'
export const inject = ['tools']

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string' },
    exitCode: { type: 'integer' },
    passed: { type: 'boolean' },
  },
  required: ['text', 'exitCode', 'passed'],
}

const OUTPUT = {
  schema: OUTPUT_SCHEMA,
  render: (_args, value) => [{ type: 'text', text: value.text }],
}

/** 门禁结果 → 工具规范值(text 同时供模型与 UI 使用)。 */
function toValue(result) {
  return {
    text: [...result.lines, `[exit=${result.exitCode}]`].join('\n'),
    exitCode: result.exitCode,
    passed: result.exitCode === 0,
  }
}

/** 构造一个原始 ToolDefinition(registry 直接接受该形状)。 */
function tool({ name, description, properties, required = [], execute }) {
  return {
    name,
    description,
    parameters: { type: 'object', additionalProperties: false, properties, required },
    output: OUTPUT,
    execute,
  }
}

/** 当前会话工作目录;缺 agent 上下文时退回进程 cwd。 */
function cwdOf(exec) {
  return exec.agent?.session?.header?.cwd ?? process.cwd()
}

export function apply(ctx) {
  ctx.tools.register(tool({
    name: 'qa_spec_check',
    description:
      '运行 G0 规格门禁:校验 spec.feature 的 Gherkin 语法(L1)与每场景三类步骤结构(L2),' +
      '并校验 qa-flow.md 符合固定模板。传 requirement_path(需求基线 requirement.md)时追加' +
      "需求一致性校验:requirement.md '## 验收项' 条目(- [Rn] … / - [Rn] 不做: 理由)↔" +
      'spec.feature 场景 @R<n> 标签双向闭环——无孤儿验收项(需求被裁剪)、无孤儿场景(无需求来源)。' +
      '退出码 0=通过 1=不合格 2=参数/文件错误。',
    properties: {
      spec_path: { type: 'string', description: 'spec.feature 路径' },
      qa_flow_path: { type: 'string', description: 'qa-flow.md 路径' },
      requirement_path: { type: 'string', description: 'requirement.md 路径;省略则跳过需求一致性校验' },
    },
    required: ['spec_path', 'qa_flow_path'],
    async execute(args, exec) {
      return toValue(specCheck(
        String(args.spec_path),
        String(args.qa_flow_path),
        cwdOf(exec),
        args.requirement_path ? String(args.requirement_path) : undefined,
      ))
    },
  }))

  ctx.tools.register(tool({
    name: 'qa_crap_check',
    description:
      '运行 CRAP 组合器:radon cc 复杂度 + coverage json 覆盖率 → CRAP 公式,超过阈值判不合格。' +
      '用于 G2 清理环与 G1 编码后的复杂度门禁。paths 为空时对 lib/scripts 兜底。',
    properties: {
      threshold: { type: 'number', description: 'CRAP 阈值,默认 6' },
      paths: { type: 'array', items: { type: 'string' }, description: '待分析路径;省略时兜底 lib/scripts' },
    },
    async execute(args, exec) {
      const threshold = typeof args.threshold === 'number' ? args.threshold : 6
      const paths = Array.isArray(args.paths) ? args.paths.map(String) : []
      return toValue(crapCheck(threshold, paths, undefined, cwdOf(exec)))
    },
  }))

  ctx.tools.register(tool({
    name: 'qa_doctor',
    description:
      '按 .omp/quality.yml 声明逐条检查门禁工具在位性(只查工具存在,不实跑门禁)。' +
      '缺失工具给出安装提示;exit 2=环境问题,不应重试 agent。',
    properties: {
      quality_yml_path: { type: 'string', description: 'quality.yml 路径,默认 .omp/quality.yml' },
    },
    async execute(args, exec) {
      const qPath = args.quality_yml_path ? String(args.quality_yml_path) : '.omp/quality.yml'
      return toValue(doctor(qPath, cwdOf(exec)))
    },
  }))

  ctx.tools.register(tool({
    name: 'qa_pipeline_state',
    description:
      '读/写 .scratch/<feature>/pipeline-state.json 编排状态(ADR-0001)。' +
      'op=read:输出当前状态 JSON;无状态文件输出 {}。op=update:<state_path>+<json> 带 schema 校验后写入。' +
      '供主会话环间恢复与审计,执行 agent 不应调用。字段含 human_review(string|null,G0 人工规格卡点审计,主会话写入)。',
    properties: {
      op: { type: 'string', description: 'read | update' },
      state_path: { type: 'string', description: 'pipeline-state.json 路径' },
      json: { type: 'string', description: 'op=update 时的状态 JSON 文本' },
    },
    required: ['op', 'state_path'],
    async execute(args, exec) {
      const op = String(args.op)
      const statePath = String(args.state_path)
      const rest = []
      if (op === 'update') {
        if (typeof args.json !== 'string') {
          return toValue({ lines: ['用法: qa_pipeline_state op=update state_path=<path> json=<json>'], exitCode: 2 })
        }
        rest.push(args.json)
      }
      return toValue(pipelineState(op, [statePath, ...rest], cwdOf(exec)))
    },
  }))
}

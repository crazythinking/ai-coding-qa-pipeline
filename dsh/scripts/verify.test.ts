/**
 * DSH 组合包验证(bun test):
 *  1. manifest 与生成物结构:宿主行 + 1 编排 preset + 6 角色 preset + 6 子代理工具;
 *  2. 编译后的门禁核心与 omp/CLI 同源行为:合法/非法两路;
 *  3. 技能副本覆盖所有 autoload-skills。
 */
import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { specCheck, pipelineState, doctor } from '../lib/gates.js'

const DSH = join(import.meta.dir, '..')
const ROOT = join(DSH, '..')

const GOOD_SPEC =
  '# language: zh-CN\n功能: 示例功能\n  场景: 校验输入\n    假如 存在输入数据\n    当 执行校验\n    那么 校验通过\n'
const BAD_SPEC = 'Feature: x\nScenario: s\n  Given a\n'
const GOOD_QA =
  '# QA 流程:示例功能\n## 前置条件\n- 系统已启动\n## 步骤\n| 步骤 | 操作 | 预期结果 |\n| 1 | 执行校验 | 校验通过 |\n'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-qa-'))
  writeFileSync(join(dir, 'spec.feature'), GOOD_SPEC)
  writeFileSync(join(dir, 'qa-flow.md'), GOOD_QA)
  return dir
}

describe('DSH bundle manifest', () => {
  test('package.json 声明 dsh.bundle 且导出工具入口', () => {
    const pkg = JSON.parse(readFileSync(join(DSH, 'package.json'), 'utf8'))
    expect(pkg.dsh.bundle.patch).toBe('./cordis.patch.yml')
    expect(pkg.exports['./tools']).toBe('./lib/tools.js')
    expect(existsSync(join(DSH, 'lib', 'gates.js'))).toBe(true)
  })

  test('版本号与根 package.json 一致(统一版本源)', () => {
    const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }
    const dshPkg = JSON.parse(readFileSync(join(DSH, 'package.json'), 'utf8')) as { version: string }
    expect(dshPkg.version).toBe(rootPkg.version)
  })

  test('patch 含宿主门禁工具、技能 provider、7 个 preset、编排者控制工具、6 个子代理工具', () => {
    const patch = readFileSync(join(DSH, 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain("id: ai-coding-qa-pipeline-tools")
    expect(patch).toContain("id: ai-coding-qa-pipeline-skills")
    expect(patch).toContain('bundledSkillDir: !!js')
    expect(patch).toContain("id: preset-ai-qa-orchestrator")
    expect(patch.match(/name: "@deepseek-ai\/dsh-agent-preset"/g)?.length).toBe(7)
    expect(patch.match(/toolName: (spec-definer|coder|cleaner|architect|reinforcer|qa-runner)/g)?.length).toBe(6)
    // tool-todo 的 Config.allowParallelInProgress 是必填布尔,缺配置会让整个 preset 挂载失败。
    expect(patch).toMatch(/id: tool-todo\n\s+name: "@deepseek-ai\/dsh-tool-todo"\n\s+config:\n\s+allowParallelInProgress: true/)
    // 宿主插件 Config 的其它必填项:persona.prefix / agent-instructions.maxBytes /
    // tool-fs-search.sampleOverCapGlobResults / tool-subagent.provider。
    expect(patch.match(/prefix: \|-\n/g)?.length).toBe(7)
    expect(patch.match(/maxBytes: 65536/g)?.length).toBe(7)
    expect(patch.match(/sampleOverCapGlobResults: false/g)?.length).toBe(6)
    expect(patch.match(/provider: spawn/g)?.length).toBe(6)
    // spawn 后端声明 continuable,委派工具描述会宣传 send_message;编排者必须挂控制工具组。
    // 只挂编排者一次,避免向六个执行角色注入协作身份提示。
    expect(patch.match(/name: "@deepseek-ai\/dsh-tool-subagent-control"/g)?.length).toBe(1)
    expect(patch).toMatch(/id: tool-subagent-control\n\s+name: "@deepseek-ai\/dsh-tool-subagent-control"\n\s+config:\n\s+interrupt: false/)
    // 0.2.x 的 tool-subagent 已无 enableRunInBackground 字段,不要写未知键。
    expect(patch).not.toContain('enableRunInBackground')
    // preset 行靠 dsh-agent-preset 的 inject 等待 agentPresets 服务:
    // 有服务(web/desktop)才挂载,无服务(TUI)保持 dormant,不产生加载错误。
    expect(patch).not.toContain("disabled: !!js \"!ctx.get('agentPresets')\"")
  })
})

describe('门禁核心(编译产物)', () => {
  test('合法规格通过,非法规格 exit=1', () => {
    const dir = fixture()
    expect(specCheck('spec.feature', 'qa-flow.md', dir).exitCode).toBe(0)
    writeFileSync(join(dir, 'spec.feature'), BAD_SPEC)
    expect(specCheck('spec.feature', 'qa-flow.md', dir).exitCode).toBe(1)
  })

  test('doctor 将插件自带工具名视为在位(不查 PATH)', () => {
    const dir = fixture()
    writeFileSync(
      join(dir, 'quality.yml'),
      'e2e: null\nspec:\n  check: qa_spec_check spec_path={spec_path} qa_flow_path={qa_flow_path}\n' +
        'languages:\n  python:\n    complexity: qa_crap_check threshold=6 paths={diff_source_paths}\n',
    )
    const r = doctor('quality.yml', dir)
    const joined = r.lines.join('\n')
    expect(r.exitCode).toBe(0)
    expect(joined).toContain('[OK]       spec.check')
    expect(joined).toContain('[OK]       python.complexity')
  })

  test('编排状态读写闭环,坏 JSON 拒绝写入', () => {
    const dir = fixture()
    const state = join(dir, '.scratch', 'demo', 'pipeline-state.json')
    expect(pipelineState('read', [state], dir).exitCode).toBe(0)
    const update = pipelineState('update', [state, JSON.stringify({ feature: 'demo', current_ring: 'G1', completed_rings: ['G0'] })], dir)
    expect(update.exitCode).toBe(0)
    const read = pipelineState('read', [state], dir)
    expect(read.lines.join('\n')).toContain('"current_ring": "G1"')
    expect(pipelineState('update', [state, '{bad'], dir).exitCode).toBe(2)
  })
})

describe('技能副本', () => {
  test('每个 agent 的 autoload-skills 都有对应 SKILL.md', async () => {
    const files = (await Array.fromAsync(new Bun.Glob('agents/*.md').scan(ROOT)))
    for (const file of files) {
      const raw = readFileSync(join(ROOT, file), 'utf8')
      const meta = parseYaml(/^---\n([\s\S]*?)\n---/.exec(raw)![1]) as Record<string, unknown>
      const skills = meta['autoload-skills']
      if (!Array.isArray(skills)) continue
      for (const skill of skills) {
        expect(existsSync(join(DSH, 'skills', String(skill), 'SKILL.md'))).toBe(true)
      }
    }
    for (const skill of ['orchestrator-playbook', 'pipeline-setup']) {
      expect(existsSync(join(DSH, 'skills', skill, 'SKILL.md'))).toBe(true)
    }
  })

  test('每个 SKILL.md 的 frontmatter 都有 name + description(DSH 发现硬要求)', async () => {
    const files = await Array.fromAsync(new Bun.Glob('dsh/skills/*/SKILL.md').scan(ROOT))
    expect(files.length).toBe(6)
    for (const file of files) {
      const raw = readFileSync(join(ROOT, file), 'utf8')
      const meta = parseYaml(/^---\n([\s\S]*?)\n---/.exec(raw)![1]) as Record<string, unknown>
      expect(typeof meta.name).toBe('string')
      expect(typeof meta.description).toBe('string')
      expect(String(meta.name).length).toBeGreaterThan(0)
    }
  })
})

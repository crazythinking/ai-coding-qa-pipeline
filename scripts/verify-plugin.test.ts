/**
 * ai-coding-qa-pipeline — 插件验证脚本(bun test)。
 *
 * 依据 omp 官方插件实现指导出的可靠验证通道:
 *   1. 单元层:直接断言 src/gates.ts 纯函数(exitCode + 输出行)
 *   2. 集成层(官方通道):loadExtensions() 加载插件 extension →
 *      断言无加载错误、4 个门禁工具全部注册 → 直接调用每个工具的
 *      ToolDefinition.execute()(不经 LLM、离线、确定性)断言返回内容与 exitCode
 *
 * 运行: bun test scripts/verify-plugin.test.ts
 * 发布冒烟(安装层): omp plugin install <tarball> —— 官方 validateInstalledExtensions
 *      在安装时即验证 extension 可解析/import/初始化,失败回滚安装。
 */

import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadExtensions } from "@oh-my-pi/pi-coding-agent/extensibility/extensions";
import {
  specCheck,
  crapCheck,
  doctor,
  pipelineState,
  type GateResult,
  type DoctorOutcome,
} from "../src/gates.ts";

const EXTENSION_PATH = join(import.meta.dir, "..", "extensions", "index.ts");
const EXPECTED_TOOLS = ["qa_spec_check", "qa_crap_check", "qa_doctor", "qa_pipeline_state"];

/** 临时目录环境:建造 spec/qa-flow 样例并自动清理。 */
function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "qa-pipeline-verify-"));
  const write = (name: string, content: string): string => {
    const p = join(dir, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content, "utf8");
    return p;
  };
  const cleanup = (): void => rmSync(dir, { recursive: true, force: true });
  return { dir, write, cleanup };
}

const GOOD_SPEC =
  '# language: zh-CN\n功能: 示例功能\n  场景: 校验输入\n    假如 存在输入数据\n    当 执行校验\n    那么 校验通过\n';
const BAD_SPEC = "Feature: x\nScenario: s\n  Given a\n";
const GOOD_QA =
  "# QA 流程:示例功能\n## 前置条件\n- 系统已启动\n## 步骤\n| 步骤 | 操作 | 预期结果 |\n| 1 | 执行校验 | 校验通过 |\n";
const BAD_QA = "无标题无小节";

const GOOD_REQ =
  "# 需求: 示例功能\n## 验收项\n- [R1] 校验输入数据\n- [R2] 校验通过后输出结果\n";
const GOOD_SPEC_TRACE =
  "# language: zh-CN\n功能: 示例功能\n  @R1\n  场景: 校验输入\n    假如 存在输入数据\n    当 执行校验\n    那么 校验通过\n  @R2\n  场景: 输出结果\n    假如 校验通过\n    当 读取结果\n    那么 输出结果\n";
const SPEC_R1_ONLY =
  "# language: zh-CN\n功能: 示例功能\n  @R1\n  场景: 校验输入\n    假如 存在输入数据\n    当 执行校验\n    那么 校验通过\n";
const SPEC_MULTI_R =
  "# language: zh-CN\n功能: 示例功能\n  @R1 @R2\n  场景: 校验输入\n    假如 存在输入数据\n    当 执行校验\n    那么 校验通过\n";
const REQ_DEFERRED =
  "# 需求: 示例功能\n## 验收项\n- [R1] 校验输入数据\n- [R2] 不做: 批量操作超出本阶段范围\n";
const REQ_BAD_DEFER =
  "# 需求: 示例功能\n## 验收项\n- [R1] 不做:\n- [R2] 校验输出\n";
const REQ_NO_SECTION = "# 需求: 示例功能\n没有验收项小节\n";

/* ============================== 单元层:gates.ts 纯函数 ============================== */

describe("src/gates.ts 单元层", () => {
  test("specCheck 好样例 exit=0 PASS", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("good.feature", GOOD_SPEC);
      const qa = fx.write("good-qa.md", GOOD_QA);
      const r = specCheck(spec, qa);
      expect(r.exitCode).toBe(0);
      expect(r.lines.some((l) => l.startsWith("PASS"))).toBe(true);
    } finally { fx.cleanup(); }
  });

  test("specCheck 坏样例 exit=1 且列出缺失步骤家族", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("bad.feature", BAD_SPEC);
      const qa = fx.write("bad-qa.md", BAD_QA);
      const r = specCheck(spec, qa);
      expect(r.exitCode).toBe(1);
      const joined = r.lines.join("\n");
      expect(joined).toContain("缺少操作步骤类步骤");
      expect(joined).toContain("缺少预期结果类步骤");
    } finally { fx.cleanup(); }
  });

  test("specCheck 文件缺失 exit=2(参数/环境错误)", () => {
    const r = specCheck("/nonexistent/spec.feature", "/nonexistent/qa.md");
    expect(r.exitCode).toBe(2);
  });

  test("specCheck 带 requirement 好样例(双向闭环)exit=0 且输出覆盖统计", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("good.feature", GOOD_SPEC_TRACE);
      const qa = fx.write("good-qa.md", GOOD_QA);
      const req = fx.write("requirement.md", GOOD_REQ);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(0, r.lines.join("\n"));
      expect(r.lines.some((l) => l.startsWith("PASS"))).toBe(true);
      expect(r.lines.some((l) => l.includes("coverage: 需求验收项 2 = 覆盖 2"))).toBe(true);
    } finally { fx.cleanup(); }
  });

  test("specCheck 孤儿验收项 exit=1(需求被裁剪)", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("spec.feature", SPEC_R1_ONLY);
      const qa = fx.write("qa.md", GOOD_QA);
      const req = fx.write("requirement.md", GOOD_REQ);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(1);
      const joined = r.lines.join("\n");
      expect(joined).toContain("验收项 R2 无对应场景(孤儿验收项");
    } finally { fx.cleanup(); }
  });

  test("specCheck 孤儿场景(场景无 @R 标签)exit=1", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("spec.feature", GOOD_SPEC); // 无任何 @R 标注
      const qa = fx.write("qa.md", GOOD_QA);
      const req = fx.write("requirement.md", GOOD_REQ);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(1);
      expect(r.lines.join("\n")).toContain("无 @R<n> 验收项标注(孤儿场景");
    } finally { fx.cleanup(); }
  });

  test("specCheck 场景引用不存在的验收项 exit=1", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("spec.feature", SPEC_R1_ONLY.replace("@R1", "@R9"));
      const qa = fx.write("qa.md", GOOD_QA);
      const req = fx.write("requirement.md", GOOD_REQ);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(1);
      expect(r.lines.join("\n")).toContain("引用了需求中不存在的验收项 R9");
    } finally { fx.cleanup(); }
  });

  test("specCheck 场景引用已不做的验收项 exit=1", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("spec.feature", SPEC_R1_ONLY.replace("@R1", "@R2"));
      const qa = fx.write("qa.md", GOOD_QA);
      const req = fx.write("requirement.md", REQ_DEFERRED);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(1);
      const joined = r.lines.join("\n");
      expect(joined).toContain("引用了已标注不做的验收项 R2");
      expect(joined).toContain("验收项 R1 无对应场景(孤儿验收项");
    } finally { fx.cleanup(); }
  });

  test("specCheck 不做无理由 exit=1", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("spec.feature", SPEC_R1_ONLY);
      const qa = fx.write("qa.md", GOOD_QA);
      const req = fx.write("requirement.md", REQ_BAD_DEFER);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(1);
      expect(r.lines.join("\n")).toContain("验收项 R1 标注不做但未给理由");
    } finally { fx.cleanup(); }
  });

  test("specCheck 缺验收项小节 exit=1", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("spec.feature", SPEC_R1_ONLY);
      const qa = fx.write("qa.md", GOOD_QA);
      const req = fx.write("requirement.md", REQ_NO_SECTION);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(1);
      expect(r.lines.join("\n")).toContain("缺少 '## 验收项' 小节");
    } finally { fx.cleanup(); }
  });

  test("specCheck requirement 文件缺失 exit=2", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("good.feature", GOOD_SPEC_TRACE);
      const qa = fx.write("good-qa.md", GOOD_QA);
      const r = specCheck(spec, qa, undefined, "/nonexistent/requirement.md");
      expect(r.exitCode).toBe(2);
      expect(r.lines.join("\n")).toContain("FAIL [requirement]");
    } finally { fx.cleanup(); }
  });

  test("specCheck 一场景对应多验收项 exit=0(多标签)", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("spec.feature", SPEC_MULTI_R);
      const qa = fx.write("qa.md", GOOD_QA);
      const req = fx.write("requirement.md", GOOD_REQ);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(0, r.lines.join("\n"));
    } finally { fx.cleanup(); }
  });

  test("specCheck 显式不做项豁免孤儿判定 exit=0(不做的验收项无需场景)", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("spec.feature", SPEC_R1_ONLY);
      const qa = fx.write("qa.md", GOOD_QA);
      const req = fx.write("requirement.md", REQ_DEFERRED);
      const r = specCheck(spec, qa, undefined, req);
      expect(r.exitCode).toBe(0, r.lines.join("\n"));
      expect(r.lines.some((l) => l.includes("显式不做 1"))).toBe(true);
    } finally { fx.cleanup(); }
  });

  test("specCheck 无 requirement 参数时旧行为不破坏(无标签 spec 照常通过)", () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("good.feature", GOOD_SPEC);
      const qa = fx.write("good-qa.md", GOOD_QA);
      const r = specCheck(spec, qa);
      expect(r.exitCode).toBe(0);
      expect(r.lines.some((l) => l.startsWith("PASS"))).toBe(true);
    } finally { fx.cleanup(); }
  });

  test("crapCheck 无效阈值 exit=2", () => {
    const r = crapCheck(Number.NaN, []);
    expect(r.exitCode).toBe(2);
  });

  test("crapCheck 无可分析路径 exit=2(radon/coverage 需环境,此路径确定性可测)", () => {
    const r = crapCheck(6, ["/nonexistent/path"]);
    expect(r.exitCode).toBe(2);
  });

  test("doctor 缺 quality.yml exit=2(未接入流水线引导)", () => {
    const r = doctor("/nonexistent/quality.yml");
    expect(r.exitCode).toBe(2);
    expect(r.lines.some((l) => l.includes("未找到质量配置"))).toBe(true);
  });

  test("doctor 剥离 cd && 前缀,首词取真实工具(修复内建 cd 误报)", () => {
    const fx = makeFixture();
    try {
      const q = fx.write("quality.yml", "e2e: null\nlanguages:\n  sh:\n    test: cd subdir && cat\n");
      const r = doctor(q);
      const joined = r.lines.join("\n");
      expect(r.exitCode).toBe(0, joined);
      expect(joined).toContain("[OK]       sh.test");
      expect(joined).not.toContain("[MISSING]  sh.test cd");
    } finally { fx.cleanup(); }
  });

  test("doctor 剥离 Windows cd /d 前缀,/d 不当作工具名", () => {
    const fx = makeFixture();
    try {
      const q = fx.write("quality.yml", "e2e: null\nlanguages:\n  sh:\n    test: cd /d subdir && cat\n");
      const r = doctor(q);
      const joined = r.lines.join("\n");
      expect(r.exitCode).toBe(0, joined);
      expect(joined).toContain("[OK]       sh.test");
      expect(joined).not.toContain("[MISSING]  sh.test /d");
    } finally { fx.cleanup(); }
  });

  test("doctor 深度前置:vitest --coverage 缺 @vitest/coverage-v8 报 MISSING-DEP exit=2(修复假绿)", () => {
    const fx = makeFixture();
    try {
      const q = fx.write(
        "quality.yml",
        "e2e: null\nlanguages:\n  typescript:\n    test: cat\n    coverage: npx vitest run --coverage\n",
      );
      const r = doctor(q);
      const joined = r.lines.join("\n");
      expect(r.exitCode).toBe(2, joined);
      expect(joined).toContain("[MISSING-DEP]");
      expect(joined).toContain("@vitest/coverage-v8");
    } finally { fx.cleanup(); }
  });

  test("doctor 深度前置:stryker 缺 @stryker-mutator/core 与 conf.js 双报 MISSING-DEP", () => {
    const fx = makeFixture();
    try {
      const q = fx.write("quality.yml", "e2e: null\nlanguages:\n  typescript:\n    test: cat\n    mutation: npx stryker run\n");
      const r = doctor(q);
      const joined = r.lines.join("\n");
      expect(r.exitCode).toBe(2, joined);
      expect(joined).toContain("@stryker-mutator/core");
      expect(joined).toContain("stryker.conf.js");
    } finally { fx.cleanup(); }
  });

  test("doctor 深度前置:依赖在 node_modules/配置在项目根时报 OK 不误报", () => {
    const fx = makeFixture();
    try {
      mkdirSync(join(fx.dir, "node_modules", "@vitest", "coverage-v8"), { recursive: true });
      writeFileSync(join(fx.dir, "node_modules", "@vitest", "coverage-v8", "package.json"), "{}");
      mkdirSync(join(fx.dir, "node_modules", "@stryker-mutator", "core"), { recursive: true });
      writeFileSync(join(fx.dir, "node_modules", "@stryker-mutator", "core", "package.json"), "{}");
      writeFileSync(join(fx.dir, "stryker.conf.js"), "export default {};\n");
      const q = fx.write(
        "quality.yml",
        "e2e: null\nlanguages:\n  typescript:\n    test: cat\n    coverage: npx vitest run --coverage\n    mutation: npx stryker run\n",
      );
      const r = doctor(q, fx.dir);
      const joined = r.lines.join("\n");
      expect(r.exitCode).toBe(0, joined);
      expect(joined).toContain("[OK]       typescript.coverage");
      expect(joined).toContain("[OK]       typescript.mutation");
    } finally { fx.cleanup(); }
  });

  test("根 package.json 与 dsh/package.json 版本号一致(统一版本源)", () => {
    const rootPkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string };
    const dshPkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "dsh", "package.json"), "utf8")) as { version: string };
    expect(dshPkg.version).toBe(rootPkg.version);
  });

  test("doctor 插件自带工具名(qa_spec_check/qa_crap_check)视为在位,不查 PATH", () => {
    const fx = makeFixture();
    try {
      const q = fx.write(
        "quality.yml",
        "e2e: null\nspec:\n  check: qa_spec_check spec_path={spec_path} qa_flow_path={qa_flow_path} requirement_path={requirement_path}\n" +
          "languages:\n  python:\n    test: cat\n    complexity: qa_crap_check threshold=6 paths={diff_source_paths}\n",
      );
      const r = doctor(q);
      const joined = r.lines.join("\n");
      expect(r.exitCode).toBe(0, joined);
      expect(joined).toContain("[OK]       spec.check");
      expect(joined).toContain("[OK]       python.complexity");
    } finally { fx.cleanup(); }
  });

  test("doctor e2e 多值:单值/数组/逗号分隔合法,非法取值 exit=2", () => {
    const fx = makeFixture();
    try {
      const body = "languages:\n  sh:\n    test: cat\n";
      expect(doctor(fx.write("q-single.yml", "e2e: cli\n" + body)).exitCode).toBe(0);
      expect(doctor(fx.write("q-null.yml", "e2e: null\n" + body)).exitCode).toBe(0);
      expect(doctor(fx.write("q-arr.yml", "e2e: [cli, playwright]\n" + body)).exitCode).toBe(0);
      expect(doctor(fx.write("q-csv.yml", 'e2e: "cli, playwright"\n' + body)).exitCode).toBe(0);
      const rb = doctor(fx.write("q-bad.yml", "e2e: foo\n" + body));
      expect(rb.exitCode).toBe(2);
      expect(rb.lines.join("\n")).toContain("[CONFIG]");
      expect(doctor(fx.write("q-badnull.yml", "e2e: [cli, null]\n" + body)).exitCode).toBe(2);
    } finally { fx.cleanup(); }
  });

  test("pipelineState read 无状态文件输出 {} exit=0", () => {
    const r = pipelineState("read", ["/nonexistent/state.json"]);
    expect(r.exitCode).toBe(0);
    expect(r.lines[0]).toBe("{}");
  });

  test("pipelineState update 非法 schema exit=2", () => {
    const r = pipelineState("update", ["/tmp/x.json", '{"bad":"shape"}']);
    expect(r.exitCode).toBe(2);
  });

  test("pipelineState update 合法写入后 read 回读一致", () => {
    const fx = makeFixture();
    try {
      const state = join(fx.dir, ".scratch", "demo", "pipeline-state.json");
      const valid = JSON.stringify({
        feature: "demo",
        feature_name: "演示",
        requirement: "演示需求",
        current_ring: "coder",
        completed_rings: ["spec"],
      });
      const w = pipelineState("update", [state, valid]);
      expect(w.exitCode).toBe(0);
      const r = pipelineState("read", [state]);
      expect(r.exitCode).toBe(0);
      const parsed = JSON.parse(r.lines.join("\n"));
      expect(parsed.feature).toBe("demo");
      expect(parsed.completed_rings).toEqual(["spec"]);
    } finally { fx.cleanup(); }
  });

  test("pipelineState update 合法 config_changes 写入后回读一致", () => {
    const fx = makeFixture();
    try {
      const state = join(fx.dir, ".scratch", "demo", "pipeline-state.json");
      const valid = JSON.stringify({
        feature: "demo",
        current_ring: "coder",
        completed_rings: ["spec"],
        config_changes: [
          "quality.yml: +languages.typescript.test=npm test",
          "user accepted: 前端验证缺口(未配置 e2e playwright)",
        ],
      });
      const w = pipelineState("update", [state, valid]);
      expect(w.exitCode).toBe(0);
      const r = pipelineState("read", [state]);
      expect(r.exitCode).toBe(0);
      const parsed = JSON.parse(r.lines.join("\n"));
      expect(parsed.config_changes).toEqual([
        "quality.yml: +languages.typescript.test=npm test",
        "user accepted: 前端验证缺口(未配置 e2e playwright)",
      ]);
    } finally { fx.cleanup(); }
  });

  test("pipelineState update config_changes 类型错误 exit=2", () => {
    const r = pipelineState("update", ["/tmp/x.json", '{"feature":"a","current_ring":"coder","completed_rings":[],"config_changes":"not-array"}']);
    expect(r.exitCode).toBe(2);
  });

  test("pipelineState update human_review 合法 string 写入后回读一致", () => {
    const fx = makeFixture();
    try {
      const state = join(fx.dir, ".scratch", "demo", "pipeline-state.json");
      const valid = JSON.stringify({
        feature: "demo",
        current_ring: "coder",
        completed_rings: ["spec"],
        human_review: "user approved: demo spec @2026-10-14",
      });
      const w = pipelineState("update", [state, valid]);
      expect(w.exitCode).toBe(0, w.lines.join("\n"));
      const r = pipelineState("read", [state]);
      expect(r.exitCode).toBe(0);
      const parsed = JSON.parse(r.lines.join("\n"));
      expect(parsed.human_review).toBe("user approved: demo spec @2026-10-14");
    } finally { fx.cleanup(); }
  });

  test("pipelineState update human_review null 合法(G0 卡点未过/未到)", () => {
    const fx = makeFixture();
    try {
      const state = join(fx.dir, ".scratch", "demo", "pipeline-state.json");
      const valid = JSON.stringify({
        feature: "demo",
        current_ring: "coder",
        completed_rings: ["spec"],
        human_review: null,
      });
      const w = pipelineState("update", [state, valid]);
      expect(w.exitCode).toBe(0, w.lines.join("\n"));
    } finally { fx.cleanup(); }
  });

  test("pipelineState update human_review 类型错误 exit=2", () => {
    const r = pipelineState("update", ["/tmp/x.json", '{"feature":"a","current_ring":"coder","completed_rings":[],"human_review":123}']);
    expect(r.exitCode).toBe(2);
    expect(r.lines.join("\n")).toContain("human_review");
  });
});

/* ============================== 集成层:官方 loadExtensions 通道 ============================== */

describe("extension 集成层(loadExtensions 官方加载器)", () => {
  test("插件 extension 无加载错误", async () => {
    const result = await loadExtensions([EXTENSION_PATH], process.cwd());
    expect(result.errors).toEqual([]);
  });

  test("4 个门禁工具全部注册", async () => {
    const result = await loadExtensions([EXTENSION_PATH], process.cwd());
    const tools = new Set<string>();
    for (const ext of result.extensions) {
      for (const name of ext.tools.keys()) tools.add(name);
    }
    for (const name of EXPECTED_TOOLS) {
      expect(tools.has(name), `缺少工具 ${name}`).toBe(true);
    }
  });

  /** 从加载结果取已注册工具的 execute,直接调用(免 LLM)。ctxCwd 控制注入的上下文工作目录。 */
  async function executeTool(
    name: string,
    params: Record<string, unknown>,
    ctxCwd = process.cwd(),
  ): Promise<{ text: string; exitCode: number }> {
    const result = await loadExtensions([EXTENSION_PATH], process.cwd());
    let tool;
    for (const ext of result.extensions) {
      const t = ext.tools.get(name);
      if (t) { tool = t; break; }
    }
    expect(tool, `工具 ${name} 未注册`).toBeDefined();
    const res = await tool!.definition.execute(
      "verify-test",
      params as never,
      undefined as never,
      undefined as never,
      { cwd: ctxCwd } as never,
    );
    const text = (res.content as Array<{ type: string; text?: string }>)
      .map((c) => c.text ?? "").join("\n");
    const exitCode = (res.details as Record<string, unknown>).exitCode as number;
    return { text, exitCode };
  }

  test("qa_spec_check 坏样例 exit=1(与 CLI 语义一致)", async () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("bad.feature", BAD_SPEC);
      const qa = fx.write("bad-qa.md", BAD_QA);
      const { text, exitCode } = await executeTool("qa_spec_check", { spec_path: spec, qa_flow_path: qa });
      expect(exitCode).toBe(1);
      expect(text).toContain("FAIL [spec]");
    } finally { fx.cleanup(); }
  });

  test("qa_spec_check 好样例 exit=0", async () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("good.feature", GOOD_SPEC);
      const qa = fx.write("good-qa.md", GOOD_QA);
      const { text, exitCode } = await executeTool("qa_spec_check", { spec_path: spec, qa_flow_path: qa });
      expect(exitCode).toBe(0);
      expect(text).toContain("PASS");
    } finally { fx.cleanup(); }
  });

  test("qa_spec_check 带 requirement_path 好样例(需求一致性闭环)exit=0", async () => {
    const fx = makeFixture();
    try {
      const req = fx.write("requirement.md", GOOD_REQ);
      const spec = fx.write("good.feature", GOOD_SPEC_TRACE);
      const qa = fx.write("good-qa.md", GOOD_QA);
      const { text, exitCode } = await executeTool("qa_spec_check", {
        spec_path: spec,
        qa_flow_path: qa,
        requirement_path: req,
      });
      expect(exitCode).toBe(0, text);
      expect(text).toContain("PASS");
      expect(text).toContain("coverage: 需求验收项 2");
    } finally { fx.cleanup(); }
  });

  test("qa_spec_check 带 requirement_path 坏样例(孤儿验收项)exit=1", async () => {
    const fx = makeFixture();
    try {
      const req = fx.write("requirement.md", GOOD_REQ);
      const spec = fx.write("spec.feature", SPEC_R1_ONLY); // R2 无场景 → 孤儿验收项
      const qa = fx.write("qa.md", GOOD_QA);
      const { text, exitCode } = await executeTool("qa_spec_check", {
        spec_path: spec,
        qa_flow_path: qa,
        requirement_path: req,
      });
      expect(exitCode).toBe(1, text);
      expect(text).toContain("验收项 R2 无对应场景");
    } finally { fx.cleanup(); }
  });

  test("qa_spec_check 不带 requirement_path 时旧行为不变(无标签 spec 通过)", async () => {
    const fx = makeFixture();
    try {
      const spec = fx.write("good.feature", GOOD_SPEC);
      const qa = fx.write("good-qa.md", GOOD_QA);
      const { text, exitCode } = await executeTool("qa_spec_check", { spec_path: spec, qa_flow_path: qa });
      expect(exitCode).toBe(0, text);
      expect(text).toContain("PASS");
      expect(text).not.toContain("coverage: 需求验收项");
    } finally { fx.cleanup(); }
  });

  test("qa_pipeline_state 无状态 read 返回 {} exit=0", async () => {
    const { text, exitCode } = await executeTool("qa_pipeline_state", {
      op: "read",
      state_path: "/nonexistent/state.json",
    });
    expect(exitCode).toBe(0);
    expect(text.trim()).toBe("{}");
  });

  test("qa_doctor 缺 quality.yml exit=2", async () => {
    const { text, exitCode } = await executeTool("qa_doctor", {
      quality_yml_path: "/nonexistent/quality.yml",
    });
    expect(exitCode).toBe(2);
    expect(text).toContain("未找到质量配置");
  });

  test("cwd 回归:相对路径参数基于 ctx.cwd 解析(非进程 cwd)", async () => {
    // 复现用户场景:omp 进程 cwd 与项目根不同,工具靠 ctx.cwd 定位项目文件。
    const fx = makeFixture();
    try {
      fx.write("spec/good.feature", GOOD_SPEC);
      fx.write("qa/good-qa.md", GOOD_QA);
      // 进程 cwd 在 /tmp(无关目录),ctx.cwd 指向 fixture 项目根;参数为相对路径。
      const { text, exitCode } = await executeTool(
        "qa_spec_check",
        { spec_path: "spec/good.feature", qa_flow_path: "qa/good-qa.md" },
        fx.dir,
      );
      expect(exitCode).toBe(0, `期望 exit=0,输出: ${text}`);
      expect(text).toContain("PASS");
    } finally { fx.cleanup(); }
  });

  test("cwd 回归:qa_pipeline_state 相对路径写读基于 ctx.cwd", async () => {
    const fx = makeFixture();
    try {
      const valid = JSON.stringify({
        feature: "demo",
        feature_name: "演示",
        requirement: "演示需求",
        current_ring: "coder",
        completed_rings: ["spec"],
      });
      const statePath = ".scratch/demo/pipeline-state.json";
      const w = await executeTool("qa_pipeline_state", { op: "update", state_path: statePath, json: valid }, fx.dir);
      expect(w.exitCode).toBe(0, `写入失败: ${w.text}`);
      const r = await executeTool("qa_pipeline_state", { op: "read", state_path: statePath }, fx.dir);
      expect(r.exitCode).toBe(0);
      const parsed = JSON.parse(r.text);
      expect(parsed.feature).toBe("demo");
    } finally { fx.cleanup(); }
  });
});
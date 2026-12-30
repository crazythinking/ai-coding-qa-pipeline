---
name: orchestrator-playbook
description: "Use when orchestrating the full ai-coding-qa-pipeline development flow (spec → code → clean → architect → reinforce → QA) for a feature in the current project. Trigger words: 开发 feature-x / 完整开发流程 / 走流水线 / 继续 feature-x (恢复). Loaded by the main session (orchestrator), not by any execution agent."
---

# Orchestrator Playbook — 主会话编排六环流水线

主会话(=用户直接对话的会话)是**编排者**:读 `.omp/quality.yml`,逐环派发同名子代理,
亲自执行并验证门禁,推进流水线。本 playbook 自包含,不依赖仓库外设计文档。

> 子代理派发方式按宿主决定:omp 用 task 工具指定 `agent` 名;DSH 用同名子代理工具
> (`spec-definer` / `coder` / `cleaner` / `architect` / `reinforcer` / `qa-runner`)。
> 门禁工具名两种宿主一致(`qa_spec_check` / `qa_crap_check` / `qa_doctor` / `qa_pipeline_state`)。

## 何时用 / 何时不用

- 用:用户发起**完整开发流程**(规格→编码→清理→(架构)→强化→QA),或"继续 feature-x"恢复中断的流水线。
- 不用:单点调试、一次性脚本、非 feature 的小改动——那些不进流水线。

## 恢复:先读编排状态(每 feature 一次)

派发前先查 `.scratch/<feature>/pipeline-state.json`:

```
qa_pipeline_state  op=read state_path=<state.json>
# 或等价的 CLI: ai-coding-qa-pipeline pipeline-state read <state.json>
```

- 输出 `{}`(无状态)= 新 feature,从头开始。
- 输出含 `current_ring` = 已中断,从 `current_ring` 续跑,不重来。向用户报告:"已到 <环>,从下一环继续"。
- 读失败(schema 非法/坏 JSON,exit 2)= 状态损坏,人工检查该文件,勿盲续。

## 主流程

1. **定位**:确认这是完整开发流程;读 `.omp/quality.yml`;无则先跑 `pipeline-setup` 初始化。
2. **G0 规格 + 人工审查(流水线唯一必经人工卡点)**:派 `spec-definer`(需求文档,须含本阶段落地清单)→
   主会话亲自跑 `spec.check`(代入 `{requirement_path}`/`{spec_path}`/`{qa_flow_path}`)→ 若 output.config_gaps
   非空,**主会话亲自读 `.omp/quality.yml` 复核**(不信 agent 自报)→ **陈列审查材料** → **暂停请用户决策(纯语义卡点)**:

   **陈列材料**(用户核对语义,不靠用户自己翻文件):
   - requirement.md 验收项逐条清单:`R1..Rn` 全文,含"不做"项及其理由
   - spec.feature 场景列表:每场景名 + 其 `@R` 映射(机器已确认闭环,呈现给人类做语义核对)
   - qa-flow.md 步骤摘要(用户视角操作序列,供确认 E2E 面)
   用户核对两问:① 验收项是否齐全(需求是否被裁剪) ② 每个场景的预期结果是否符合需求语义。

   **处置**(机器 FAIL 与人类驳回分开计数):
   - **缺口决策 A/B**(config_gaps):A 按 `skills/pipeline-setup/references/lang-profiles.md` 对应语言行生成
     quality.yml 缺失段(`languages.<lang>` 的 test/lint/complexity;mutation 无工具默认 null 并告知后果=G3
     跳过),跑 `doctor` 冒烟;缺 npm 包等环境依赖 → 给安装提示,用户装后重跑 doctor;B 用户确认该部分
     本 feature 不做门禁验证 → 记入 `config_changes`(如 "user accepted: 前端无 e2e 验证");缺口
     `uncertain: true`(证据不足,语言栈未定)→ 先问用户该栈是什么语言,再按 A 补齐。
   - **机器门禁 FAIL**(孤儿验收项/孤儿场景/引用不存在的或已"不做"的验收项等):说明需求被裁剪或场景缺溯源
     → 要求 spec-definer 重写补齐(需求正文中出现的行为必须落验收项,不做项须有输入文档显式理由),重跑 G0;
     属机器门禁,计入"连续 3 次失败"预算,不得跳过门禁。
   - **人审不通过**(语义问题,机器测不出):携人类意见派 spec-definer 重写 → 重跑 G0(含需求一致性)→
     回到本卡点重审;**不占机器门禁重试预算**(主观审查不适用"3 次失败中止"),但主会话应限制往返,
     超 3 轮仍不一致 → 中止交回用户。
   - **人审通过** → 写 pipeline-state `human_review: "user approved: <feature> spec @<时间>"`
     (与 config_changes 同批 update;此字段即"人工审查已过"的审计证据,恢复时据此判定 G0 已结)。
3. **G1 编码**:用户确认后派 `coder` → 主会话亲自跑该语言 `test`(注入占位符)→ 失败让 coder 同环修(≤3 轮)。
4. **G2 清理**:派 `cleaner` → 跑 `complexity` + 复跑 `test`/`arch`。
5. **architect 信号检测**:新建文件数 ≥ 阈值、或 cleaner 上报 structural_changes 非空、或改了架构约束文件 → 派 `architect`(跑 `arch`+`test`);无信号则跳过(默认路径)。
6. **G3 强化**:派 `reinforcer` → 跑 `mutation`(diff 范围)+ `coverage`。
7. **G4 QA**:`e2e` 非 null 才派 `qa-runner`;null 则终点 G3。**e2e 面按 feature 实际交互面选**:quality.yml 的 `e2e` 声明项目当前可用的验证面集合(默认面;支持多值:数组或逗号分隔,如 `[cli, playwright]`);实际面由本 feature 的 qa-flow.md 决定(cli/http/playwright),超出声明集合 → 与用户确认后执行。
8. **每环门禁通过后**:写编排状态(见下)+ 阶段提交(git 项目,可选)。

任一环连续 3 次门禁失败 → 中止,输出失败环 + 证据 + 建议,交回用户。

## 门禁执行:主会话亲自跑,不信 agent 自报

- **编排者与执行者分离**:门禁一律主会话亲自执行验证,绝不采信执行 agent 的 `gate_results` 自报。
- **工具优先(推荐)**:本插件安装后注册 4 个门禁工具,主会话直接调用(无需 CLI 进 PATH):
  - `qa_spec_check` — G0 规格门禁(参数 `spec_path` + `qa_flow_path` + `requirement_path` 可选)
  - `qa_crap_check` — CRAP 组合器(参数 `threshold` 可选、`paths` 可选)
  - `qa_doctor` — 环境冒烟(参数 `quality_yml_path` 可选)
  - `qa_pipeline_state` — 编排状态读/写(参数 `op` + `state_path` + `json`)
  工具与 CLI 共享同一套核心逻辑(src/gates.ts),退出码语义一致。quality.yml 是协议事实源:
  插件自带门禁直接写工具名(`qa_spec_check` / `qa_crap_check`,参数 `name=value`),doctor 视为在位;
  外部工具门禁写 shell 命令字符串,按 PATH 检查。主会话执行时按首词路由到工具或 CLI。
- **占位符注入**:执行前从 `git diff` 计算本次 feature 的 diff 文件集,注入 `{diff_source_paths}`(源码,非测试)/ `{diff_test_paths}`(测试);`{requirement_path}`/`{spec_path}`/`{qa_flow_path}` 由 spec-definer output 代入。占位符集为空 → 整目录兜底或跳过,报告中说明。工具调用时把占位符实参直接作为工具参数。**列表占位符按目标工具 CLI 语义注入分隔符与根相对**:`{diff_source_paths}` 默认空格;stryker `--mutate` 逗号;命令含 `cd <项目根>` 时 diff 集=落在该项目根内的文件,注入值剥前缀转项目根相对(cd=仓库根为空操作)。
- **退出码语义**:0=通过;1=不合格(该环失败,同环重试/回传);2=环境问题(工具缺失,不重试 agent,装工具或置 null 后重跑)。工具返回的 `details.exitCode` 即该语义。

## 写编排状态(每环通过后,ADR-0001)

将状态写入 `.scratch/<feature>/pipeline-state.json`(主会话持有,agent 不写)。两种等价方式,推荐工具:

```
qa_pipeline_state  op=update state_path=.scratch/<feature>/pipeline-state.json json='{...}'
# 或等价的 CLI: ai-coding-qa-pipeline pipeline-state update <state.json> '<json>'
```

字段:feature / feature_name / requirement / current_ring(下一环)/ completed_rings /
skipped / gates(每环 cmd+exit+evidence;G4 的 evidence 须写明实际用的 e2e 面,机读审计可追溯"该 feature 用哪面验证的")/ paths / backprop_budget_left /
config_changes(quality.yml 变更或用户接受的验证缺口,G0 处置 config_gaps 后写入)/
human_review(G0 人工规格卡点审计:string=审查结论如 "user approved: <feature> spec @<时间>",null=未到/未过卡点;人审通过时与 config_changes 同批写入)。
写入由 CLI 做 schema 校验,防手写漂移。

- **粒度 = 环间续跑**:状态只记录"已完成到哪一环",不承诺环内恢复(环是 fresh 子代理,环内失败已靠失败报告交接)。
- 机读 JSON 亦人类可读 = 审计轨迹(补 git 阶段提交在非 git 项目下的空缺)。

## 下游回传(预算化)

G3/G4 失败且判定为功能缺陷(非测试盲区)→ 携失败证据派 coder 修复,复跑失败环及其后所有门禁。
回传预算整个 feature ≤ 2 次,超限中止交回用户。G3 失败若判定为测试盲区 → 仍由 reinforcer 同环重试,不回传。

## 纪律

- 门禁命令一律从 `quality.yml` 读,不猜测、不替换。
- 状态文件由主会话维护,执行 agent 不写(它们只产出代码与测试)。
- 每环交付必须有门禁证据(退出码 + 输出),证据先于"完成"声明。

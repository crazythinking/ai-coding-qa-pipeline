# Agent instructions

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context layout: one `CONTEXT.md` at the repo root, ADRs in `docs/adr/`. See `docs/agents/domain.md`.

## 版本号

每次修改后、提交前必须与用户确认是否升级版本号(根 `package.json` 与 `dsh/package.json` 分别确认),不要擅自升级或默认不升。
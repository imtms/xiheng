# 析衡 · 独立分析后台

这个项目与公开前端完全分离，不提供前端查询 API，也不使用数据库。它只负责：

1. 在本机后台页面管理标的。
2. 使用多次模型调用生成分析。
3. 写入纯前端仓库的 `public/data/targets/{SYMBOL}.json`。
4. 更新 `public/data/index.json`，标记为“待推送”。
5. 管理员积攒一批分析后，点击按钮一次性 Git commit 与 push，触发一次 Vercel 部署。

每次完整分析还会生成 `nextReviewAt` 与 `reviewReason`：模型优先锚定未来 120 天内的财报、监管披露、明确催化剂或关键 KPI 更新；日期无效时按 90 天季度周期兜底。后台会把已到期但尚未完成完整重析的标的置顶，并显示逾期天数。单独“重跑反方”只更新风险模块，不会顺延完整分析的重估日期。

所有分析调用固定使用 `gpt-6-sol`，推理强度固定为 `xhigh`。已生成分析的标的代码会链接到 `/preview/{SYMBOL}`，随后进入后台托管的真实前端构建。它与 Vercel 使用同一套 React、Tailwind、组件和深色模式，只把数据源指向服务器本地 JSON，因此可以在推送前看到真实发布效果；发现问题后回到管理页重新分析即可。

对于已有标的，可以点击“重跑反方”只调用一次风险反方提示词。它只替换 JSON 中的 `risk` 研究模块及其证据来源，不重新生成公司研究、估值、核心指标、行情或其他模块。

后台的“删除”按钮会先二次确认。未发布的误输代码会直接从列表和本地文件中移除；已发布的标的会记录为待推送删除，只在管理员下次点击“一次性推送”后才从 GitHub 和 Vercel 移除。

完整分析会按公司主要收入、资产暴露和核心业务生成标准化 `company.sector`，并持久化到前端 `public/data/index.json`。可选板块为 technology、healthcare、industrial、energy、consumer、financial、materials、funds 和 other；只有无法核验主业时才允许 other。旧数据可用 `npm run rebuild-sectors` 从已有分析文本重建板块索引，不会重跑模型或修改研究结论。

静态索引还包含每个标的的分析时价格 `price`、币种 `currency` 与概率加权期望价值 `expectedValue`，供首页展示估值和计算潜在空间。完整分析和反方模块保存时都会更新这三个摘要字段；旧分析可运行 `npm run rebuild-valuations` 补齐，只读取现有 JSON，不调用模型。

模型网关的 408、429 和 5xx 短时错误会有限次数地退避重试；参数或永久认证错误不会被静默忽略。

## 启动

```bash
npm ci
cp .env.example .env
# 填写模型配置和 FRONTEND_REPO_PATH
npm run dev
```

生产环境只监听 WireGuard 内网地址：http://100.0.0.1:18787

分析任务状态保存在本机 `data/tasks.json`，它不是数据库且不会提交 Git。运行分析只生成本地 JSON，不会自动推送。

升级前已有的历史分析不会为补日期而重跑模型；后台首次启动时会按原分析时间加 90 天生成明确标注的迁移兜底日期。新分析的重估日期会同时写入标的 JSON 与静态索引。

生产构建与启动：

```bash
npm run build
npm start
```

服务器上的前端仓库使用专用、可写 Deploy Key。点击批量推送后，后台只暂存所有待发布标的 JSON 与索引文件，合并成一次提交；随后基于 `origin/main` 做 rebase，再推送并触发 Vercel 自动部署。

`deploy/` 包含生产 systemd 服务和仓库专用 SSH 配置。服务使用无登录权限的 `xiheng` 用户运行，代码目录只读，仅允许写入任务状态和静态前端仓库。

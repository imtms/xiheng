# 析衡 · 独立分析后台

这个项目与公开前端完全分离，不提供前端查询 API，也不使用数据库。它只负责：

1. 在本机后台页面管理标的。
2. 使用多次模型调用生成分析。
3. 写入纯前端仓库的 `public/data/targets/{SYMBOL}.json`。
4. 更新 `public/data/index.json`，标记为“待推送”。
5. 管理员积攒一批分析后，点击按钮一次性 Git commit 与 push，触发一次 Vercel 部署。

每次完整分析还会生成 `nextReviewAt` 与 `reviewReason`：模型优先锚定未来 120 天内的财报、监管披露、明确催化剂或关键 KPI 更新；日期无效时按 90 天季度周期兜底。后台会把已到期但尚未完成完整重析的标的置顶，并显示逾期天数。单独“重跑反方”只更新风险模块，不会顺延完整分析的重估日期。

所有分析调用固定使用 `gpt-6.2-sol`，推理强度固定为 `xhigh`，并并行产出原有三情景估值与严格 10 年自下而上 FCFF DCF（由确定性引擎校验并计算）。已生成分析的标的代码会链接到 `/preview/{SYMBOL}`，随后进入后台托管的真实前端构建。它与 Vercel 使用同一套 React、Tailwind、组件和深色模式，只把数据源指向服务器本地 JSON，因此可以在推送前看到真实发布效果；发现问题后回到管理页重新分析即可。

对于已有标的，可以点击“重跑反方”只调用一次风险反方提示词。它只替换 JSON 中的 `risk` 研究模块及其证据来源，不重新生成公司研究、估值、核心指标、行情或其他模块。

后台的“删除”按钮会先二次确认。未发布的误输代码会直接从列表和本地文件中移除；已发布的标的会记录为待推送删除，只在管理员下次点击“一次性推送”后才从 GitHub 和 Vercel 移除。

完整分析会按公司主要收入、资产暴露和核心业务生成标准化 `company.sector`，并持久化到前端 `public/data/index.json`。可选板块为 technology、healthcare、industrial、energy、consumer、financial、materials、funds 和 other；只有无法核验主业时才允许 other。旧数据可用 `bun run rebuild-sectors` 从已有分析文本重建板块索引，不会重跑模型或修改研究结论。

静态索引还包含每个标的的分析时价格 `price`、币种 `currency` 与概率加权期望价值 `expectedValue`，供首页展示估值和计算潜在空间。完整分析和反方模块保存时都会更新这三个摘要字段；旧分析可运行 `bun run rebuild-valuations` 补齐，只读取现有 JSON，不调用模型。

模型网关的 408、429 和 5xx 短时错误会有限次数地退避重试；参数或永久认证错误不会被静默忽略。

每个模块的推理与正文共用 25,000 token 预算（不是要求生成这么长的正文）。如果接口明确报告达到输出上限，只对该模块提高到 50,000 token 重试一次；不降低模型或推理强度，不接受截断结果。拒答、内容过滤和结构校验失败会分别提示原因，不会无限重试。

## 运行方式

后台使用 Bun 1.3.2 打包并运行，依赖版本锁定在 `bun.lock`。`bun run build` 先做类型检查，再将服务和两个索引维护工具分别打包为 `dist/index.js`、`dist/scripts/rebuild-sectors.js`、`dist/scripts/rebuild-valuations.js`，运行产物不再依赖 Node.js、tsx 或服务器上的 `node_modules`。

生产环境只监听 WireGuard 内网地址：http://100.0.0.1:18787

分析任务状态保存在本机 `data/tasks.json`，它不是数据库且不会提交 Git。运行分析只生成本地 JSON，不会自动推送。

升级前已有的历史分析不会为补日期而重跑模型；后台首次启动时会按原分析时间加 90 天生成明确标注的迁移兜底日期。新分析的重估日期会同时写入标的 JSON 与静态索引。

生产启动（在服务器上执行）：

```bash
cd /opt/xiheng-analysis-admin
/opt/bun-v1.3.2/bin/bun /opt/xiheng-analysis-admin/dist/index.js
```

索引维护也可在服务器空闲时直接运行对应的 `dist/scripts/rebuild-sectors.js` 或 `dist/scripts/rebuild-valuations.js`，使用同一 Bun 路径，无需在生产机安装开发依赖。这些操作不会调用模型，执行后仍由管理员决定是否发布。

服务器保留原 `.env`，配置模型凭据、内网监听地址、`FRONTEND_REPO_PATH` 与 `TASKS_FILE`。`deploy/xiheng-analysis-admin.service` 使用无登录权限的 `xiheng` 用户启动 Bun，代码只读；只允许写任务状态与静态前端仓库。升级前确认没有正在执行的分析，备份服务文件、代码和状态；同步新产物后重启，检查 `/api/health` 与任务列表，失败时恢复旧服务和代码，不能用旧数据覆盖升级后新产生的分析。

服务器上的前端仓库使用专用、可写 Deploy Key。点击批量推送后，后台只暂存所有待发布标的 JSON 与索引文件，合并成一次提交；随后基于 `origin/main` 做 rebase，再推送并触发 Vercel 自动部署。

## 容器开发与测试

本机仅需 Git、SSH、Docker / Compose（context 为 Kiri）。依赖、打包产物和开发任务分别存放在 Docker 卷中，宿主机无需 Node 或 Bun。容器只挂载所需源码、配置和前端公开数据，不挂载生产 `.env`、SSH 私钥或 agent。

```sh
docker context show
docker --context kiri compose -f compose.dev.yaml run --rm dev bun install --frozen-lockfile
docker --context kiri compose -f compose.dev.yaml run --rm dev sh -c 'bun test && bun run build && bun run test:bundle'
docker --context kiri compose -f compose.dev.yaml up dev
# 停止服务，保留依赖卷
docker --context kiri compose -f compose.dev.yaml down
```

访问 `http://127.0.0.1:18787`。预览前先在相邻 `stock-analysis-web` 的容器中构建前端，后台只读共享其构建卷。开发容器默认没有模型凭据，需要调用模型时由操作者显式提供开发专用环境变量，不复制生产配置。`bun test` 使用模拟响应，不联网或消耗模型额度。更新依赖只在容器中进行并保留 `bun.lock`；不要混用 npm 锁文件。`down -v` 会删除开发状态，不能作为普通停止命令。生产部署和正式 Git/SSH 推送从宿主机执行，本地后台不配置生产发布认证。

`bun run test:bundle` 使用临时模拟数据启动实际产物，覆盖管理、预览、静态文件、任务失败与维护工具，并确认正常退出；不会操作真实分析。

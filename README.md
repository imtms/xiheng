# 析衡 · 研究后台

后台由 Bun 运行，服务端、估值引擎、CLI 和 React 界面使用 TypeScript。访问 <http://127.0.0.1:18787> 打开本机工作台。公开前端仍独立构建，不依赖后台 API。

## 私人选股与估值

1. 从「析衡标的库」打开原报告或带入严格 DCF。代码匹配已有研究时打开现有记录，保留人工假设。美股和 A 股还可通过「添加标的」拉取 SEC 或东方财富财报。港股仅支持已有模型及适配的报告。
2. 「市场扫描」按标普 500、纳斯达克 100、沪深 300、中证 A500 去重，可限制每个市场的抽样数。结果标明计划、有效财报和通过数量。自动初筛不会调用付费模型。
3. 在「候选研究」核对证据、校准参数、试算买入价。报告导入按原币种、单位、汇率、分情景股本和权益调整还原，原报告舍入可能有少量差异。十年恒定倍数的盈余与增长先用首年非负 FCFF 及十年营收增速估算，需人工复核。历史报告或扫描价格须刷新后才允许转入终审。刷新行情不会更新财报、KPI 或已保存的校准。中债利率沿用上次值或配置值。模拟价不落盘。
4. 终审支持 FCFF、金融超额收益、所有者盈余三种模型。永续 IRR 高于 10% 是列表筛选条件，两道门另有业务类型、AI 风险、安全边际和十年 IRR 约束。因子集中度采用示意权重。只有终审参与风险监控、A/H 比价和 Bark 通知。

### 估值模型控制台

点击「候选研究」或「终审阶梯」里的标的，进入「2 模型与参数」。原始假设沿用建档模型，行业菜单会根据公司、板块与因子提示建议项。切换模板后自动选择该行业的推荐模型，也可在「主估值模型」手动指定。商业模式独立影响两道门。模板数值是可改的示例，使用前应核对报表。

| 行业模板 | 推荐模型 | 复核重点 |
| --- | --- | --- |
| 科技、周期资源、公用事业 | 企业自由现金流 | 增量 ROIC、常态利润率、资本开支、净权益调整 |
| 银行、保险 | 超额收益 | 有形普通股净资产、分阶段 ROTE、留存增长 |
| 消费、REITs | 所有者盈余 | 维持性投入、再投资扣减、常态 AFFO |

- 「高级参数与终值」支持分模型调节。FCFF 终值再投资率与增量 ROIC 通过永续增长率联动。三情景权重合计须为 100%，仅影响加权价值。默认金额以交易币种十亿为单位，港股所有者盈余使用十亿人民币，股本为十亿股。
- 「参数来源与原值」显示首次启用时的输入以及当前值。新建财报模型保留部分财报指标供核对。旧记录缺少来源的字段标记为历史记录。模型手动参数优先于模板，点字段旁的恢复按钮可清除单项覆盖。REITs 单独填写 AFFO，不沿用其他公司的所有者盈余口径。
- 「模型对照」在同价、同日下列示三种结果，跨模型假设只供复核。缺少必要输入不会显示估值。保存时保留原始模型、三套人工输入及当前模板，只有主模型参与排名、监控及通知。旧记录在用户保存前保持原样。
- 「敏感性」展示 5×5 每股价值，折现率步长 0.5 个百分点，永续增速步长 0.25 个百分点，经营假设步长 1 个百分点。点选格子可查看安全边际及永续 IRR，不写入参数。仅改变折现率通常不会改变给定现金流和价格反推的 IRR。

私人 API 位于 `/api/screener`，沿用内网后台的访问边界，禁止对公网开放。配置和预置模型在 `src/screener/config`。自选、报价、缓存、扫描结果与通知去重状态放在 `TASKS_FILE` 同级的 `screener/`，开发环境对应 Docker 状态卷的 `/state/screener`。私人研究不会写入前端或进入发布队列。页面与 CLI 共用数据，写入时检查版本，冲突后重新打开标的。备份时请连同任务状态保留此目录。

### 从旧版迁移

在本仓库执行。仅挂载旧版 data 目录，默认拒绝覆盖已有数据。旧版监控快照应包含完整名单。先预检，再去掉最后的 `--dry-run` 导入。

```sh
docker context show
docker --context kiri compose -f compose.dev.yaml run --rm --no-deps \
  -v "$PWD/../buffett-screener/data:/legacy:ro" dev \
  bun src/scripts/import-screener.ts /legacy --dry-run
```

迁移是一次性复制。切换后停止旧服务，避免两边各自录入。旧版源码已归档至 stock 根仓库的 `bd529fb`，原目录仅保留本地导入快照。回查旧实现可在根仓库运行 `git show bd529fb:buffett-screener/README.md`。新版修改不会自动回写旧快照。

### 命令行

以下命令在 Kiri 的后台容器内执行。扫描会更新最近结果，巡检默认刷新行情，`--offline` 仅用当前快照。命令行报告保存在私有目录的 `runs/` 下，包含 JSON 和 Markdown。

```sh
bun run screener universe --market US
bun run screener monitor --offline --dry-run
bun run screener scan --market ALL --limit 5 --workers 4 --dry-run
bun run screener analyze AAPL
bun run screener notify-test --dry-run
```

`analyze --add` 会新增自选草稿。仅在需要真实推送时使用 `monitor --notify`、`scan --notify` 或去掉 `notify-test` 的 `--dry-run`。`monitor --force-notify` 忽略去重。页面不会自动发送通知。可在忽略提交的 `.env.development` 设置开发专用 `BARK_WEBHOOK_URL`、`SEC_USER_AGENT` 和小数利率 `US_RF_OVERRIDE`、`CN_RF_OVERRIDE`，生产凭据不得进入开发容器。

## 析衡分析与发布

「分析与发布」保留原有任务和发布流程。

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

后台使用 Bun 1.3.2 打包并运行，依赖版本锁定在 `bun.lock`。`bun run build` 先做类型检查，再生成服务 `dist/index.js`、界面 `dist/workbench/` 及索引维护、选股和迁移工具 `dist/scripts/`。需一并保留完整的 `dist/` 目录，运行产物不再依赖 Node.js、tsx 或服务器上的 `node_modules`。

生产环境只监听 WireGuard 内网地址：http://100.0.0.1:18787

分析任务状态保存在本机 `data/tasks.json`，它不是数据库且不会提交 Git。运行分析只生成本地 JSON，不会自动推送。

升级前已有的历史分析不会为补日期而重跑模型；后台首次启动时会按原分析时间加 90 天生成明确标注的迁移兜底日期。新分析的重估日期会同时写入标的 JSON 与静态索引。

生产启动（在服务器上执行）：

```bash
cd /opt/xiheng-analysis-admin
/opt/bun-v1.3.2/bin/bun /opt/xiheng-analysis-admin/dist/index.js
```

索引维护也可在服务器空闲时直接运行对应的 `dist/scripts/rebuild-sectors.js` 或 `dist/scripts/rebuild-valuations.js`，使用同一 Bun 路径，无需在生产机安装开发依赖。这些操作不会调用模型，执行后仍由管理员决定是否发布。

服务器保留原 `.env`，配置模型凭据、内网监听地址、`FRONTEND_REPO_PATH` 与 `TASKS_FILE`。`deploy/xiheng-analysis-admin.service` 使用无登录权限的 `xiheng` 用户启动 Bun，代码只读；只允许写任务与私人研究状态目录及静态前端仓库。升级前确认没有正在执行的分析，备份服务文件、代码和状态；同步新产物后重启，检查 `/api/health` 与任务列表，失败时恢复旧服务和代码，不能用旧数据覆盖升级后新产生的分析。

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

`bun run test:bundle` 使用临时模拟数据启动实际产物，覆盖管理、预览、静态文件、任务失败、维护工具和私人研究的输入校验、模拟价隔离、版本冲突、恢复预置与通知预览，并确认正常退出；不会操作真实分析。

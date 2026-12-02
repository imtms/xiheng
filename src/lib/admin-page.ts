export const adminPage = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>析衡 · 独立分析后台</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, -apple-system, "PingFang SC", sans-serif; background:#f8f7f3; color:#20252d; --review-due-bg:#f5e4dc; --review-due-ink:#8f4634; --review-due-row:#fffaf7; --review-future-bg:#e8eeec; --review-future-ink:#42645e; --review-unset-bg:#efeee9; --review-unset-ink:#6c7076; }
    * { box-sizing:border-box; }
    body { margin:0; min-width:320px; }
    header { border-bottom:1px solid rgba(32,37,45,.1); background:rgba(248,247,243,.92); position:sticky; top:0; backdrop-filter:blur(16px); }
    .bar, main { max-width:1320px; margin:0 auto; padding-left:24px; padding-right:24px; }
    .bar { height:64px; display:flex; align-items:center; gap:12px; }
    .mark { width:36px; height:36px; display:grid; place-items:center; border-radius:9px; background:#20252d; color:#f8f7f3; font-family:serif; font-size:19px; font-weight:700; }
    main { padding-top:56px; padding-bottom:80px; }
    .eyebrow { margin:0; color:#70757d; font-size:12px; font-weight:600; letter-spacing:.08em; text-transform:uppercase; }
    h1 { margin:8px 0 0; font-size:32px; line-height:1.2; letter-spacing:-.02em; }
    .lead { max-width:680px; margin:14px 0 0; color:#626872; font-size:14px; line-height:1.65; }
    .controls { display:flex; align-items:flex-end; justify-content:space-between; gap:24px; margin-top:28px; }
    form { display:flex; flex:1; gap:8px; max-width:440px; }
    input, button { font:inherit; }
    input { min-width:0; flex:1; height:40px; padding:0 13px; border:1px solid rgba(32,37,45,.14); border-radius:8px; background:#fff; font-family:ui-monospace, monospace; text-transform:uppercase; outline:none; }
    input:focus { border-color:#2b7a78; box-shadow:0 0 0 3px rgba(43,122,120,.13); }
    button { height:40px; padding:0 14px; border:0; border-radius:8px; background:#20252d; color:#fff; font-size:13px; font-weight:600; cursor:pointer; transition:opacity .15s, transform .15s; }
    button:hover { opacity:.88; } button:active { transform:translateY(1px); } button:disabled { opacity:.45; cursor:not-allowed; }
    .publish-box { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:12px; }
    .publish-count, .review-count { color:#70757d; font-size:12px; white-space:nowrap; }
    .review-count.has-due { color:var(--review-due-ink); font-weight:600; }
    .publish-action { background:#2b7a78; white-space:nowrap; }
    .notice { min-height:22px; margin-top:12px; color:#9a5a13; font-size:13px; }
    .card { margin-top:36px; overflow:hidden; border:1px solid rgba(32,37,45,.1); border-radius:16px; background:#fff; box-shadow:0 1px 2px rgba(25,30,36,.04); }
    .scroll { overflow-x:auto; }
    table { width:100%; min-width:1240px; border-collapse:collapse; text-align:left; }
    th:nth-child(1) { width:250px; } th:nth-child(2) { width:100px; } th:nth-child(3), th:nth-child(4) { width:140px; } th:nth-child(5) { width:270px; } th:nth-child(6) { width:140px; } th:nth-child(7) { width:240px; }
    th { padding:12px 18px; border-bottom:1px solid rgba(32,37,45,.1); background:#f2f1ed; color:#737880; font-size:11px; font-weight:600; letter-spacing:.06em; text-transform:uppercase; }
    td { padding:16px 18px; border-bottom:1px solid rgba(32,37,45,.08); font-size:13px; vertical-align:middle; }
    tbody tr { transition:background-color .15s ease-out; } tbody tr:hover { background:#faf9f6; } tbody tr.review-due-row { background:var(--review-due-row); } tbody tr:last-child td { border-bottom:0; }
    .symbol { display:block; font-family:ui-monospace, monospace; font-weight:700; }
    .symbol-link { width:max-content; color:inherit; text-decoration-color:rgba(43,122,120,.35); text-underline-offset:3px; transition:color .15s,text-decoration-color .15s; }
    .symbol-link:hover { color:#2b7a78; text-decoration-color:#2b7a78; }
    .company { display:block; margin-top:5px; color:#747982; font-size:12px; }
    .status { display:inline-flex; align-items:center; height:24px; padding:0 9px; border-radius:999px; font-size:12px; font-weight:600; white-space:nowrap; }
    .waiting { background:#f5e7c8; color:#87500d; } .analyzing { background:#dceceb; color:#286b69; } .pending-push { background:#e0e7f1; color:#395d84; } .ready { background:#dceee3; color:#267143; } .failed { background:#f3dfdc; color:#9b3e35; }
    .mono { font-family:ui-monospace, monospace; font-variant-numeric:tabular-nums; font-size:12px; }
    .error { max-width:260px; color:#7b5050; font-size:12px; line-height:1.4; }
    .review-cell { max-width:260px; }
    .review-badge { display:inline-flex; align-items:center; height:24px; padding:0 9px; border-radius:999px; font-size:12px; font-weight:600; white-space:nowrap; }
    .review-due { background:var(--review-due-bg); color:var(--review-due-ink); }
    .review-future { background:var(--review-future-bg); color:var(--review-future-ink); }
    .review-unset { background:var(--review-unset-bg); color:var(--review-unset-ink); }
    .review-date { margin-top:6px; color:#70757d; }
    .review-reason { display:-webkit-box; margin-top:5px; overflow:hidden; color:#747982; font-size:12px; line-height:1.5; -webkit-box-orient:vertical; -webkit-line-clamp:2; }
    .action-group { display:flex; flex-wrap:wrap; gap:8px; }
    .action { white-space:nowrap; }
    .secondary-action { border:1px solid rgba(32,37,45,.14); background:#fff; color:#20252d; }
    .delete-action { border:1px solid rgba(155,62,53,.22); background:#fff; color:#9b3e35; }
    .empty { padding:64px 24px; text-align:center; color:#747982; font-size:14px; }
    @media (max-width:640px) { .bar, main { padding-left:16px; padding-right:16px; } main { padding-top:40px; } h1 { font-size:28px; } .controls { align-items:stretch; flex-direction:column; gap:16px; } form { max-width:none; } .publish-box { justify-content:space-between; } }
  </style>
</head>
<body>
  <header><div class="bar"><span class="mark">析</span><strong>独立分析后台</strong></div></header>
  <main>
    <p class="eyebrow">GPT-6.2 Sol · xhigh · 情景估值 + 严格 FCFF DCF · 静态 JSON 发布</p>
    <h1>分析管理</h1>
    <p class="lead">模型分析完成后会安排下一次重估日期，并先生成本地 JSON、标记为待推送。积攒一批后，再手动合并成一次 GitHub 提交与 Vercel 部署。</p>
    <div class="controls">
      <form id="add-form">
        <input id="symbol" maxlength="24" placeholder="AAPL / 0700.HK / 600519.SH" aria-label="证券代码" required />
        <button type="submit">加入列表</button>
      </form>
      <div class="publish-box">
        <span id="review-count" class="review-count">正在计算重估状态</span>
        <span id="pending-count" class="publish-count">暂无待推送分析</span>
        <button id="publish-button" class="publish-action" type="button" disabled>一次性推送</button>
      </div>
    </div>
    <div id="notice" class="notice" role="status"></div>
    <section class="card">
      <div class="scroll">
        <table>
          <thead><tr><th>标的</th><th>状态</th><th>提交时间</th><th>分析时间</th><th>下次重估</th><th>最近错误</th><th>操作</th></tr></thead>
          <tbody id="tasks"></tbody>
        </table>
      </div>
      <div id="empty" class="empty" hidden>暂无标的，请先在上方输入证券代码。</div>
    </section>
  </main>
  <script>
    const labels = { waiting:'等待分析', analyzing:'分析中', ready:'已发布', failed:'失败' };
    const tbody = document.getElementById('tasks');
    const empty = document.getElementById('empty');
    const notice = document.getElementById('notice');
    const pendingCount = document.getElementById('pending-count');
    const reviewCount = document.getElementById('review-count');
    const publishButton = document.getElementById('publish-button');
    let currentTargets = [];
    let currentPendingDeletions = [];
    let publishing = false;
    const parseTime = value => { const parsed=value ? new Date(value) : null; return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null; };
    const formatTime = value => { const parsed=parseTime(value); return parsed ? new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(parsed) : '—'; };
    const formatDate = value => { const parsed=parseTime(value); return parsed ? new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'}).format(parsed) : '—'; };
    const reviewIsDue = target => target.hasAnalysis && parseTime(target.nextReviewAt)?.getTime() <= Date.now();
    const reviewDueLabel = value => { const parsed=parseTime(value); if(!parsed) return '待设置'; const days=Math.floor((Date.now()-parsed.getTime())/86400000); return days<=0 ? '今天到期' : '已逾期 '+days+' 天'; };
    const cell = (row, value, className) => { const td=document.createElement('td'); td.textContent=value; if(className) td.className=className; row.append(td); return td; };
    async function request(url, options) { const response=await fetch(url,options); const body=await response.json(); if(!response.ok) throw new Error(body.error || '请求失败'); return body; }
    function render(targets, pendingDeletions = []) {
      currentTargets=targets;
      currentPendingDeletions=pendingDeletions;
      tbody.replaceChildren(); empty.hidden=targets.length>0;
      const pending=targets.filter(target => target.pendingPush).length+pendingDeletions.length;
      const analyzing=targets.some(target => target.status==='analyzing');
      const due=targets.filter(target => reviewIsDue(target) && target.status!=='analyzing').length;
      reviewCount.textContent=due ? due+' 个标的待重估' : '暂无逾期重估';
      reviewCount.classList.toggle('has-due',due>0);
      pendingCount.textContent=pending ? pending+' 个变更待推送' : '暂无待推送变更';
      publishButton.disabled=publishing || analyzing || pending===0;
      publishButton.textContent=publishing ? '推送中' : pending ? '一次性推送 '+pending+' 个' : '一次性推送';
      targets.forEach(target => {
        const row=document.createElement('tr'); const reviewDue=reviewIsDue(target); if(reviewDue && target.status!=='analyzing') row.className='review-due-row';
        const identity=document.createElement('td');
        const symbol=document.createElement(target.hasAnalysis ? 'a' : 'span'); symbol.className='symbol'+(target.hasAnalysis ? ' symbol-link' : ''); symbol.textContent=target.symbol;
        if(target.hasAnalysis) { symbol.href='/preview/'+encodeURIComponent(target.symbol); symbol.target='_blank'; symbol.rel='noopener'; symbol.title='预览本地分析'; }
        const company=document.createElement('span'); company.className='company'; company.textContent=target.name || '尚未生成公司信息';
        identity.append(symbol,company); row.append(identity);
        const statusCell=document.createElement('td'); const status=document.createElement('span'); status.className='status '+(target.pendingPush ? 'pending-push' : target.status); status.textContent=target.pendingPush ? '待推送' : labels[target.status]; statusCell.append(status); row.append(statusCell);
        cell(row,formatTime(target.requestedAt),'mono'); cell(row,formatTime(target.lastAnalyzedAt),'mono');
        const reviewCell=document.createElement('td'); reviewCell.className='review-cell'; const reviewBadge=document.createElement('span'); reviewBadge.className='review-badge '+(!target.hasAnalysis || !parseTime(target.nextReviewAt) ? 'review-unset' : reviewDue ? 'review-due' : 'review-future'); reviewBadge.textContent=!target.hasAnalysis ? '完成分析后设置' : !parseTime(target.nextReviewAt) ? '待设置' : reviewDue && target.status==='analyzing' ? '重估中' : reviewDue ? reviewDueLabel(target.nextReviewAt) : formatDate(target.nextReviewAt); reviewCell.append(reviewBadge); if(target.hasAnalysis && parseTime(target.nextReviewAt)) { const reviewDate=document.createElement('div'); reviewDate.className='review-date mono'; reviewDate.textContent=(target.reviewSource==='ai' ? '模型安排' : '季度兜底')+(reviewDue ? ' · '+formatDate(target.nextReviewAt) : ''); reviewCell.append(reviewDate); } if(target.reviewReason) { const reason=document.createElement('div'); reason.className='review-reason'; reason.textContent=target.reviewReason; reason.title=target.reviewReason; reviewCell.append(reason); } row.append(reviewCell);
        cell(row,target.lastError || '—','error');
        const actionCell=document.createElement('td'); const actionGroup=document.createElement('div'); actionGroup.className='action-group'; const button=document.createElement('button'); button.className='action'; button.disabled=target.status==='analyzing'; button.textContent=target.status==='analyzing' ? '分析中' : target.hasAnalysis ? '最新数据重析' : '启动分析';
        button.addEventListener('click', async () => { button.disabled=true; try { await request('/api/admin/targets/'+encodeURIComponent(target.symbol)+'/analyze',{method:'POST'}); notice.textContent=target.symbol+' 已进入分析队列'; await load(); } catch(error) { notice.textContent=error.message; button.disabled=false; } });
        actionGroup.append(button);
        if(target.hasAnalysis) { const riskButton=document.createElement('button'); riskButton.className='action secondary-action'; riskButton.disabled=target.status==='analyzing'; riskButton.textContent='重跑反方'; riskButton.addEventListener('click', async () => { riskButton.disabled=true; try { await request('/api/admin/targets/'+encodeURIComponent(target.symbol)+'/analyze-risk',{method:'POST'}); notice.textContent=target.symbol+' 的反方模块已进入队列'; await load(); } catch(error) { notice.textContent=error.message; riskButton.disabled=false; } }); actionGroup.append(riskButton); }
        const deleteButton=document.createElement('button'); deleteButton.className='action delete-action'; deleteButton.disabled=target.status==='analyzing'; deleteButton.textContent='删除'; deleteButton.addEventListener('click', async () => { const published=Boolean(target.lastPublishedAt); const detail=published ? '本地分析会立即删除，线上内容将在下次“一次性推送”后移除。' : '该标的会从后台列表和本地待推送内容中移除。'; if(!window.confirm('确定删除 '+target.symbol+' ？\\n\\n'+detail)) return; deleteButton.disabled=true; try { const body=await request('/api/admin/targets/'+encodeURIComponent(target.symbol),{method:'DELETE'}); notice.textContent=body.result.pendingPush ? target.symbol+' 已从本地删除，将在下次一次性推送时从线上移除' : target.symbol+' 已删除'; await load(); } catch(error) { notice.textContent=error.message; deleteButton.disabled=false; } }); actionGroup.append(deleteButton);
        actionCell.append(actionGroup); row.append(actionCell); tbody.append(row);
      });
    }
    async function load() { try { const body=await request('/api/admin/targets'); render(body.targets,body.pendingDeletions || []); } catch(error) { notice.textContent=error.message; } }
    document.getElementById('add-form').addEventListener('submit', async event => { event.preventDefault(); const input=document.getElementById('symbol'); try { const body=await request('/api/admin/targets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol:input.value})}); notice.textContent=body.task.symbol+' 已加入列表'; input.value=''; await load(); } catch(error) { notice.textContent=error.message; } });
    publishButton.addEventListener('click', async () => {
      publishing=true; render(currentTargets,currentPendingDeletions); notice.textContent='正在合并并推送待发布变更…';
      try {
        const body=await request('/api/admin/publish',{method:'POST'});
        notice.textContent=body.result.count ? '已一次性推送 '+body.result.count+' 个标的，Vercel 将自动部署。' : '当前没有待推送分析。';
        await load();
      } catch(error) { notice.textContent=error.message; }
      finally { publishing=false; render(currentTargets,currentPendingDeletions); }
    });
    load(); setInterval(load,3000);
  </script>
</body>
</html>`

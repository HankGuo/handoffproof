import {
  toInTotoStatement,
  IN_TOTO_STATEMENT_TYPE,
  HANDOFFPROOF_PREDICATE_TYPE
} from "./engine.mjs";

export { toInTotoStatement, IN_TOTO_STATEMENT_TYPE, HANDOFFPROOF_PREDICATE_TYPE };

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function describeCheck({ type, observed: o }, lang = "en") {
  const zh = lang === "zh";
  const tr = (a, b) => (zh ? b : a);
  if (o.missingColumn) {
    if (Array.isArray(o.missingColumns) && o.missingColumns.length) {
      return tr("Missing column(s): ", "缺少栏位：") + o.missingColumns.join(", ");
    }
    return tr("Required input column missing", "缺少此检查所需的栏位");
  }
  if (type === "columns") {
    return o.missing.length
      ? tr("Missing columns: ", "缺少栏位：") + o.missing.join(", ")
      : tr("No missing columns", "栏位齐全");
  }
  if (type === "rows") return tr(`${o.count} rows`, `${o.count} 行`);
  if (type === "unique") {
    return tr(
      `${o.duplicates} duplicate(s), ${o.blank} blank(s)`,
      `${o.duplicates} 个重复，${o.blank} 个空值`
    );
  }
  if (type === "nonempty") return tr(`${o.blank} blank(s)`, `${o.blank} 个空值`);
  if (type === "range") {
    return tr(
      `${o.outOfRange} out of range (${o.belowMin} below min, ${o.aboveMax} above max) · ${o.invalid} invalid`,
      `${o.outOfRange} 个越界（低于下限 ${o.belowMin}，高于上限 ${o.aboveMax}）· ${o.invalid} 个无效值`
    );
  }
  if (type === "cross_column") {
    return tr(
      `${o.mismatches} row mismatch(es) · max diff ${o.maxDifference} · ${o.invalid} invalid`,
      `${o.mismatches} 行未平账 · 最大差额 ${o.maxDifference} · ${o.invalid} 个无效值`
    );
  }
  return tr(
    `Total ${o.total} · difference ${o.distance} · ${o.invalid} invalid`,
    `合计 ${o.total} · 差额 ${o.distance} · ${o.invalid} 个无效值`
  );
}

const DECISION_LABELS = {
  en: { unreviewed: "Unreviewed", accepted: "Accepted", rejected: "Rejected" },
  zh: { unreviewed: "未审阅", accepted: "接受", rejected: "拒绝" }
};

export function renderPrintableHtml(receipt, options = {}) {
  const stmt = toInTotoStatement(receipt, options);
  const lang = options.lang === "zh" ? "zh" : "en";
  const zh = lang === "zh";
  const tr = (a, b) => (zh ? b : a);
  const pred = stmt.predicate;
  const subject = stmt.subject[0];
  const passed = pred.result === "pass";
  const statusText = passed ? tr("PASSED", "通过") : tr("NEEDS REVIEW", "未通过");
  const titleText = tr("HandoffProof Acceptance Receipt", "HandoffProof 交付验收单");
  const contractName = pred.contract.name || tr("Unnamed v1 contract", "未命名 v1 规则");
  const decisionKey = pred.review?.decision || "unreviewed";
  const decisionLabel = DECISION_LABELS[lang][decisionKey] || decisionKey;
  const reviewerLabel = pred.review?.label || tr("—", "—");

  const rowsHtml = pred.checks.map(check => {
    const cls = check.pass ? "pass" : "fail";
    const badge = check.pass ? tr("PASS", "通过") : tr("FAIL", "失败");
    return `<tr>
      <td><span class="pill ${cls}">${escapeHtml(badge)}</span></td>
      <td>${escapeHtml(check.id)}</td>
      <td><code>${escapeHtml(check.type)}</code></td>
      <td>${escapeHtml(describeCheck(check, lang))}</td>
    </tr>`;
  }).join("\n");

  const compareRow = options.compareText
    ? `<tr><th>${escapeHtml(tr("Replay / Comparison", "复算 / 对比"))}</th><td>${escapeHtml(options.compareText)}</td></tr>`
    : "";

  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(titleText)} · ${escapeHtml(subject.name)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 28px;
    background: #f7f5ec;
    color: #182e29;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    line-height: 1.5;
  }
  .sheet {
    max-width: 820px;
    margin: 0 auto;
    background: #fffef8;
    border: 1px solid #c9d1c4;
    border-radius: 10px;
    padding: 28px 32px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    padding-bottom: 18px;
    border-bottom: 2px solid #182e29;
  }
  .kicker {
    margin: 0 0 4px;
    font: 600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    letter-spacing: 0.1em;
    color: #1b533e;
    text-transform: uppercase;
  }
  h1 {
    margin: 0;
    font: 600 26px/1.15 Georgia, serif;
    letter-spacing: -0.02em;
  }
  .status {
    padding: 6px 12px;
    border-radius: 4px;
    font: 700 13px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    letter-spacing: 0.08em;
    background: #e2f9a8;
    color: #182e29;
    border: 1px solid #9db2a4;
    white-space: nowrap;
  }
  .status.fail {
    background: #f8d9d0;
    color: #7a2119;
    border-color: #d9a093;
  }
  .summary-strip {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
    margin: 18px 0;
  }
  .stat {
    border: 1px solid #c9d1c4;
    border-radius: 6px;
    padding: 10px 12px;
    background: #f7f5ec;
  }
  .stat-label {
    font: 600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
    letter-spacing: 0.06em;
    color: #58635a;
    text-transform: uppercase;
  }
  .stat-val {
    font-size: 18px;
    font-weight: 700;
    margin-top: 2px;
  }
  h2 {
    margin: 22px 0 10px;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: #1b533e;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th, td {
    text-align: left;
    padding: 8px 10px;
    border-bottom: 1px solid #d9dfd5;
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  th {
    width: 28%;
    font-weight: 600;
    color: #425149;
    background: #f4f6ef;
  }
  thead th {
    width: auto;
    font: 600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    background: #f2f5eb;
    padding: 1px 4px;
    border-radius: 3px;
  }
  .pill {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 3px;
    font: 700 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    letter-spacing: 0.05em;
  }
  .pill.pass { background: #e2f9a8; color: #182e29; }
  .pill.fail { background: #f8d9d0; color: #7a2119; }
  .notice {
    margin-top: 22px;
    padding: 12px 14px;
    border: 1px solid #c9d1c4;
    border-left: 4px solid #1b533e;
    background: #f7f5ec;
    font-size: 12px;
    color: #425149;
  }
  .foot {
    margin-top: 16px;
    display: flex;
    justify-content: space-between;
    font: 500 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #58635a;
  }
  @media print {
    body { background: #ffffff; padding: 0; }
    .sheet { border: none; border-radius: 0; padding: 0; max-width: none; }
    tr { break-inside: avoid; }
    .notice { break-inside: avoid; }
  }
</style>
</head>
<body>
<article class="sheet">
  <header class="head">
    <div>
      <p class="kicker">◈ HANDOFFPROOF · IN-TOTO V1 ATTESTATION REPORT</p>
      <h1>${escapeHtml(titleText)}</h1>
    </div>
    <div class="status ${passed ? "pass" : "fail"}">${escapeHtml(statusText)}</div>
  </header>

  <section class="summary-strip" aria-label="Summary">
    <div class="stat">
      <div class="stat-label">${escapeHtml(tr("Rows Checked", "已检行数"))}</div>
      <div class="stat-val">${escapeHtml(pred.summary.rows)}</div>
    </div>
    <div class="stat">
      <div class="stat-label">${escapeHtml(tr("Checks Passed", "检查通过"))}</div>
      <div class="stat-val">${escapeHtml(pred.summary.passedChecks)} / ${escapeHtml(pred.summary.totalChecks)}</div>
    </div>
    <div class="stat">
      <div class="stat-label">${escapeHtml(tr("Review Decision", "审核决定"))}</div>
      <div class="stat-val">${escapeHtml(decisionLabel)}</div>
    </div>
  </section>

  <h2>${escapeHtml(tr("Artifact & Contract Identity", "文件与规则指纹"))}</h2>
  <table>
    <tbody>
      <tr><th>${escapeHtml(tr("Subject File", "验收文件"))}</th><td>${escapeHtml(subject.name)}</td></tr>
      <tr><th>${escapeHtml(tr("File SHA-256", "文件 SHA-256"))}</th><td><code>${escapeHtml(subject.digest.sha256)}</code></td></tr>
      <tr><th>${escapeHtml(tr("Contract Name", "规则名称"))}</th><td>${escapeHtml(contractName)}</td></tr>
      <tr><th>${escapeHtml(tr("Contract SHA-256", "规则 SHA-256"))}</th><td><code>${escapeHtml(pred.contract.sha256)}</code></td></tr>
      <tr><th>${escapeHtml(tr("Verified At (UTC)", "验收时间 (UTC)"))}</th><td><code>${escapeHtml(pred.verifiedAt)}</code></td></tr>
      <tr><th>${escapeHtml(tr("Reviewer Label", "审核人标记"))}</th><td>${escapeHtml(reviewerLabel)}</td></tr>
      ${compareRow}
    </tbody>
  </table>

  <h2>${escapeHtml(tr("Deterministic Rule Results", "规则逐项结果"))}</h2>
  <table>
    <thead>
      <tr>
        <th>${escapeHtml(tr("Status", "状态"))}</th>
        <th>${escapeHtml(tr("Rule ID", "规则项"))}</th>
        <th>${escapeHtml(tr("Type", "类型"))}</th>
        <th>${escapeHtml(tr("Observed", "核对结果"))}</th>
      </tr>
    </thead>
    <tbody>
${rowsHtml}
    </tbody>
  </table>

  <div class="notice">
    ${escapeHtml(tr(
      "Verification boundary: A reviewer label is an unauthenticated local statement, not a cryptographic digital signature. Raw CSV rows are not embedded in this report. Recipients can independently reproduce these checks using the original CSV bytes and the agreed contract matching the SHA-256 digests above.",
      "验收边界说明：审核人标记仅为本地人工记录，不是密码学数字签名。本报告不包含任何 CSV 原始行。接收方可使用原始 CSV 字节及与上述 SHA-256 一致的约定规则本地独立复算全部结果。"
    ))}
  </div>

  <footer class="foot">
    <span>Statement: ${escapeHtml(stmt._type)}</span>
    <span>Predicate: ${escapeHtml(stmt.predicateType)}</span>
  </footer>
</article>
</body>
</html>
`;
}

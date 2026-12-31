# Release verification / 验证记录

- **Engine unit tests (9):** exact cents, same totals vs duplicates/missing events, multiple partial refunds, currency/date mismatch, footer counts and amounts, official ALL shape, UTF-8/GB18030, native XLSX with text identifiers and real date cells, reject formulas, numeric identifiers and unsafe archive structures.
- **Backend integration (4):** validate role gates and Origin, complete exception-to-review flow, concurrent idempotent ingestion, persist across restart, verified SQLite backup and safe CSV export.
- **Browser end-to-end (1):** real Chromium against two-worker Gunicorn. Operator loads ERP CSV + WeChat XLSX, reviewer cannot approve unresolved work, operator records reason, reviewer approves preserving the difference, downloads evidence, restarts service, reopens on mobile, downloads CSV. Watching requests establishes no third-party app requests during the test.
- **Official compatibility:** [WeChat's public ALL workbook](https://pay.wechatpay.cn/doc/v3/merchant/4013071246) parsed 45 details and checked the footer. All 45 matched an ERP fixture reconstructed in memory from that same sample; this tests the format, **not independent data accuracy**. The WeChat example file and its identifiers are not distributed here.
- **Synthetic volume:** 30,000 records per side, 6,060,583 and 1,290,052 bytes, 30,000 matched. One cloud engine run took 0.69 seconds; excludes HTTP, database, review, and competing production load. This is not a throughput or SLO promise.

```bash
cd examples/desk
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -W error::ResourceWarning -m unittest -v test_engine test_backend
cd ../..
npm ci
npx playwright install chromium
PYTHON_BIN="$PWD/examples/desk/.venv/bin/python" node --test tests/desk.e2e.mjs
```

No live merchant production process, bank reconciliation, external penetration test, or third-party financial audit was performed.

Three consecutive final local rounds passed (9 engine + 4 backend + 1
browser journey per round). The existing browser-only app also passed its
11 regression tests. Browser screenshots were captured from the running Desk
server during the final round, with fictional inputs.

## 双源商户号验证

后续回归使用合成账单：两边一致正常处理，缺字段、空明细、混商户、商户号不符或 ERP XLSX 使用数值单元格均拒绝。浏览器先验证错商户且没有新增历史，然后更换正确账样，从同一入口完成审核、导出和重启复查。历史记录单独检查可读、拒绝新审批、有未校验标记。未验证真实 ERP 出口、上游数据真实性、正式商户身份或银行到账。


## 关账凭证离线重跑

`test_verify_receipt.py` 分别验证正确双源、对调或修改原件、自洽但不符合原始计算的凭证，以及汇总或规则不匹配。现有浏览器流程额外把实际下载的 JSON 喂给离线命令，使用合成 ERP CSV 和 WeChat XLSX 原件重跑，互换两份原件必须失败。复核理由不参与引擎重算，仍由人工判断。

设计参考：[in-toto Statement v1](https://in-toto.io/Statement/v1) 的输入制品摘要、[Frictionless Table Schema](https://specs.frictionlessdata.io/table-schema/) 对结构约束的显式建模、[Great Expectations Checkpoint](https://docs.greatexpectations.io/docs/core/trigger_actions_based_on_results/create_a_checkpoint/) 的固定规则重验模式。实现复用 Desk 既有引擎和收据格式，不新增外部服务、第三方模块或复制上游代码。

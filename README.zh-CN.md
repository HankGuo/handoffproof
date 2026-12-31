# HandoffProof

**面向 AI 与外包交付 CSV 的确定性验收，以及可复核的 in-toto 回执。**

[English README](README.md)

AI Agent 和外包同事交来的 CSV，合计金额常常是对的，但行可能缺失、重复，或行内加减已经对不上。HandoffProof 用事先约定的合同核对交付文件的原始字节，并生成一份拿到同一文件就能复跑的验收回执。

- **零运行时依赖。** 浏览器、CLI（`npx`）、MCP、GitHub Action。不上传、不登录、不调用模型。
- **精确金额计算。** 原生 `BigInt` 定点运算，精确到 4 位小数。`0.1 + 0.2 == 0.3` 成立。
- **标准证据。** v1 JSON 回执，以及 [`in-toto Statement v1`](https://in-toto.io/Statement/v1)（`predicateType: https://handoffproof.dev/attestation/v1`）。回执不包含原始 CSV 行。

```sh
npx handoffproof verify deliverable.csv --contract handoff.yaml
```

## 只看总额不够

只核对 `SUM(amount)` 会放过真正不合格的交付：

1. 外包发票明细合计 **450.00**，但 `INV-1042` 重复，`INV-1043` 缺失。
2. 平台卖家打款文件合计 **800.00**，其中一行被删掉，另一行金额被抬高。
3. 支付结算合计 **300.00**，但有一行 `gross - fee != net`。

可运行样例在 [`examples/`](examples/)。问题文件退出码为 `2`，修正文件为 `0`。

## 和常见表格校验工具的差别

| | HandoffProof | Frictionless | Great Expectations |
| --- | --- | --- | --- |
| 用途 | 按事先约定的合同验收一份 CSV，并给出可复跑回执 | 用 Frictionless Standards 描述、提取、校验、转换表格数据 | 在 Python 数据质量流程里对批次运行 Expectations |
| 运行时 | Node.js 22+ 或浏览器；**零运行时 npm 依赖** | Python 包 [`frictionless`](https://framework.frictionlessdata.io/) | Python 库 [GX Core](https://docs.greatexpectations.io/docs/core/introduction/) |
| 金额计算 | 精确 `BigInt` 定点，4 位小数；不接受货币符号和千分位逗号 | Table Schema 类型与约束 | 列级 Expectation；常见 CSV 流程经 pandas 读入 |
| 证据 | 绑定 CSV 与合同 SHA-256 的 v1 回执和 in-toto Statement v1 | Validation Report | Validation Result、Checkpoint、Data Docs |
| Agent / CI | 浏览器、`npx` CLI、原生 MCP、复合 GitHub Action | CLI 与 Python API | Python API；生产环境通常走 Checkpoint |

Frictionless 和 Great Expectations 是通用表格 / 流水线校验器。HandoffProof 只做一件事：同一规则、同一字节、同一回执，在本地验收交付文件。

## 合同

在收到文件之前写好 `handoff.yaml` 或 JSON。支持 `columns`、`rows`、`unique`、`nonempty`、`sum`、`range`、`cross_column`。金额必须写成 `300.00` 这样的普通小数。

## 用法

```sh
npx handoffproof verify deliverable.csv --contract handoff.yaml
npx handoffproof verify deliverable.csv --contract handoff.yaml --format in-toto --out attestation.json
npm run serve
```

MCP 文件路径只能落在允许的根目录内。用 `--root` 或 `HANDOFFPROOF_ROOT` 配置；默认是进程当前工作目录。`../`、根目录之外的绝对路径、以及符号链接逃逸都会被拒绝。

GitHub Action：

```yaml
- uses: HankGuo/handoffproof@v0.3.0
  with:
    csv: deliverable.csv
    contract: handoff.yaml
```

微信支付对账台是 [`examples/desk/`](examples/desk/) 下的可选示例，不是 CSV 验收主产品。

通过只说明这些规则在这些字节上成立。它不是法定审计，也不是数字签名。MIT 许可。

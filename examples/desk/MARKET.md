# 场景和产品边界

## 为什么不是另一个通用 Agent

在 2026-10-16 至 12-16 的公众号库范围，逐页扫描了 287 篇有明确日期的正文（全库目录 378 条）。企业工作流反复出现「数据来自不同系统、例外必须有人处理、结果要能交接」，而不是订单 CSV 通用检查有确定购买需求。库中一篇平台披露的电信企业案例使用多表对账、差异交给人；属于供应商发布的使用案例，不是本产品的销售证明。

## 可核实需求

| 信号 | 说明 | 边界 |
| --- | --- | --- |
| [微信支付交易账单](https://pay.wechatpay.cn/doc/v3/merchant/4013071246)和[商户下载指引](https://pay.wechatpay.cn/doc/v3/merchant/4013071252) | 商户能拿到支付、退款、手续费等明细。订单、退款和账单口径不是同一个概念。 | 支持一种正式表结构不意味着支持所有账户历史导出。 |
| [淘宝开放平台账务核对说明](https://developer.alibaba.com/docs/doc.htm?articleId=121793&docType=1&treeId=826)和[抖音小程序对账指引](https://partner.open-douyin.com/docs/resource/zh-CN/mini-app/open-capacity/business-monetization/guaranteed-payment/fund-settlement/paymentt) | 多系统、按事件匹配的场景可迁移；同一订单可多次发生事件。 | 这些平台目前**不是**支持接入项。 |
| [商家给 SAP / Excel 对账服务发的公开需求](https://www.upwork.com/freelance-jobs/apply/Supplier-Reconciliation-Project-SAP-4HANA-and-Excel_~022129196440803476672/) | 可核验的买家主动提出、有报价字段的相邻服务。 | 不代表已成交，也不是对本产品的付费意愿。 |
| [旺店通产品](https://m.wangdian.cn/special/53042)、[PerfectXL 客户案例](https://www.perfectxl.com/about-us/clients/client-cases/strategic-pricing-cost-management/)和[现成开源差异引擎](https://github.com/nomnut/excel-reconciliation) | 对账、差异提醒和交付报告不是市场空白。 | 不以算法、哈希或“AI”作为壁垒。 |

首发对象是有自有订单系统、仍需手核微信日报的商户运营财务，或给他们做系统交付的小团队。只卖同一商户、同一账日可关闭的异常工作流，不要求更换 ERP，更不替人做账户操作。

壁垒假设：客户用过的字段映射与异常规则、经授权脱敏的回归账样、历次核对记录和有明确责任的交付流程。当前是可部署产品，不宣称已获得这些商业护城河。以相同原始文件比较人工与工具的总耗时、放行后返工数、误报率以及复核人能否独立完成；真实留存和付费才决定是否加其他适配器。

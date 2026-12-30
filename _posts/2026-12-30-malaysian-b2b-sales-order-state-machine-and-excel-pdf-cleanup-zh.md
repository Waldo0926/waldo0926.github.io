---
layout: post
date: 2026-12-30 17:30:00 +0800
project: Internal Tools
description: "结合马来西亚本地 SQL 会计软件与 3 天报税规则，重构内部 ERP 的 5 步销售单状态机、6 类不限份数多文件单据中心，并修复供应商 Excel 转 PDF 时的首空白页、软换行断字与本地模型翻译错行问题。"
ref: malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup
lang: zh-Hans
source_checked: 2026-12-30
title: "贴合真实财税流程重构内部 ERP：订单状态机、多单据回传与供应商 Excel/PDF 清洗"
tags: [FastAPI, Vue, State Machine, Playwright, Excel]
image: /assets/og/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup-zh.png
---

> **脱敏说明**：本文已隐去公司名称、同事姓名、客户名称、私有仓库名与商业报价金额，文中示例均做了匿名与泛化处理。

内部 ERP 交给财务、销售和仓管日常使用后，有两个模块很快暴露了“教科书流程”和真实业务之间的落差。

第一处是销售单。最初的实现沿用了最常见的模板：客户确认报价、扣库存、登记回款、传一份收据 PDF、发货。但放到马来西亚的 B2B 实际场景里，这套逻辑跑不通。财务的正式单据（`PI`、`ORC`、`DO`、`INV`）都是在本地 SQL Accounting 会计软件里开出来的，不会在 ERP 里重做一遍；更重要的是，当地财税规定正式发票（Tax Invoice，简称 `INV`）一旦开出，3 天内就必须完成报税。因此客户只付了定金或者货还没发完时，财务绝对不会提前开正式 `INV`，而是先开形式发票（`PI`），有现货的先分批开送货单（`DO`）发出，等所有批次全部送达签收并且全款收齐后，才会开出正式 `INV`。偏偏旧版订单弹窗里只有一个 `receipt_pdf_url` 上传框，财务传完 `ORC` 再传 `DO` 或 `INV` 就会把上一份文件覆盖掉，而且传完以后既不推进状态，也不会通知销售。

第二处是供应商报价换算。财务拿了一份 11 行的中英混排 KTV 询价 Excel 试跑导入，网页预览看着还算正常，点导出 PDF 后第一页却几乎全白，表格从第二页才开始；内部核算表里还多出一列说不清含义的“成本小计 (RMB)”，产品名称全挤在格子左上角；更麻烦的是原表单元格里的手动换行被程序切碎成了 `2、线`、`5、/132dB` 和单位列里的 `1、项目/ 2、项`。

## 把一团乱麻的销售单改造成 5 步状态机

财务吐槽最多的一点是：待办中心里确实收到了提醒，但不知道下一步该干嘛，传完文件待办也不会消。根本原因在于旧版把所有没付清全款的订单全塞进了同一个 `settlements` 队列里，不管这张单是在等开 `PI`、等核实定金、等收尾款还是等开正式 `INV`。

我在后端抽了一个单一事实来源 `sales_order_workflow_stage(order)`，按真实责任交接把订单拆成 5 步，同时把待办中心拆成互不重叠的队列，保证任意时刻每张单只挂在当前责任人的名下：

1. **待财务开 PI（`pending_pi`）**：销售点“客户已确认”生成销售单后，订单进入财务的 `pi_requests` 待办，并直接展示完整客户开票资料（联系人、职务、电话、邮箱、地址、原报价单号、折扣运费与贸易付款条款）。财务在 SQL 软件做好 `PI` 后直接上传 PDF（不限份数），系统自动清掉财务的 `pi_requests` 待办，并把订单推到销售的 `my_pi_ready` 待办里。
2. **回款提交与财务放行（`awaiting_payment` 至 `pending_finance_confirm`）**：销售下载 `PI` 发给客户，收到款或学校 LO 后，在销售单里选择回款方式（全款、定金并填金额、学校 LO 并填编号，或申请先发货再收款并填审批说明），上传客户汇款水单提交给财务。此时系统还不扣库存，直到财务核对到账（顶部卡片支持一键把销售提交的信息填入核实表单）、点保存放行并上传收款收据 `ORC` 后，才扣减库存并通知仓管。把“销售提报”和“财务核实”分开后，也顺手修掉了以前提成工作台保存 `proforma_only` 或 `cod_credit` 时把实收金额误覆写成订单总额的 Bug。
3. **分批发货与缺货备货提醒（`ready_to_ship`、`partial_shipped`、`shipped`）**：财务放行扣库存时，如果订单里有任何商品现货不足（`backorder_qty > 0`），后端立刻向仓管采购、销售、财务和管理层推送 `stock_shortage` 提醒，逐项列出需购、锁现货和缺货数量，方便第一时间安排备货，现货部分则先开第一批 `DO` 发出。
4. **多批签收与尾款拦截（`pending_balance`）**：仓管、销售或财务任何一方拿到客户签字盖章的送货单，都可以拍照或上传多份签收 `DO` 并确认“全部货物已签收”。如果此时 `balance_due > 0`，订单进入 `pending_balance`（已签收 · 待收尾款），继续挂在财务的待收尾款队列里提醒催款，不会提前触发正式发票待办。
5. **全款收齐后开正式 INV 并结单（`pending_final_invoice` 至 `completed`）**：一旦 `delivery_status == "delivered"` 且 `balance_due == 0`，尾款待办自动消失，订单马上进入财务高优的 `final_invoices` 队列并提示 3 天报税窗口。财务上传 SQL 正式 `INV` 回传销售后，订单自动变成 `completed`。如果遇到极少数需要提前开票的特殊合同，财务依然可以手动提前上传 `INV`，系统不做死锁。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/order-state-machine-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/order-state-machine-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="贴合马来西亚财税实务的 B2B 销售单 5 步状态机与多单据闭环图：阶段 1 财务上传 SQL 形式发票 PI；阶段 2 销售提交回款凭证待财务核实放行，缺货时同步发送 stock_shortage 备货提醒；阶段 3 仓管分批发货与多批 DO 签收。分支 A 在尚有尾款时停留在 pending_balance 暂不触发正式 INV；分支 B 在全款收齐且全部签收后触发 3 天报税期的正式 INV 待办，上传后自动完结。">
    </picture>
  </div>
  <figcaption>同一套派生状态函数同时驱动网页端角标、待办队列和移动端原生待办分组。</figcaption>
</figure>

另外在订单底部补了一个售后与质保反馈区（`after_sales_json`）。销售、技术或仓管可以关联本单具体商品型号，记录产品质量/QC 问题、质保维修、物流安装问题或客户建议。只要登记了质量或质保类问题，系统会自动通知仓管采购、技术团队、本单销售和管理层，处理完可写上结论并标记闭环，给后续采购选品和 QC 留一份可直接追溯的账。

## 把单个上传框改成 6 类多文件单据中心与合并回传

财务的实际操作习惯是打开一张订单，把 SQL 里刚导出来的 `ORC`、`DO`、甚至 `INV` 一次性全传上去，然后希望系统把这些文件一并回传给销售和仓管。

我没有往表里硬加四五个固定字段，而是在 `sales_orders` 上加了 `documents_json` 数组（同时保留读取旧单据 `receipt_pdf_url` 和 `signed_do_url` 的向后兼容），划分为 6 个不限份数的槽位：`pi`、`payment_proof`、`orc`、`do`、`signed_do`、`inv`。每个槽位都支持 `<input type="file" multiple>` 一次多选上传，后端按角色卡权限（例如只有财务和管理层能传 `pi`、`orc`、`inv`，无关销售尝试下载直接返回 403），下载接口 `GET /api/v1/sales-orders/{id}/documents/{doc_id}` 原样返回真实文件名。手机端 App 也同步在 `exportFileNameFromUrl` 里补了这个路径的解析，防止安卓和 iOS 从 WebView 下载时丢失 `.pdf` 或 `.jpg` 后缀。

为了避免财务连传 4 份文件时给同事狂弹 4 条通知，上传接口增加了 `notify_now=false` 参数并返回刚入库的文件 ID 列表。财务端弹窗默认勾选“批量传完后一并回传通知”，在当前弹窗里攒下所有新上传的文件 ID，等全部传完点一下横幅按钮（或者直接点底部“保存并一并回传”），前端只发一次 `POST /notify-documents`，后端按接收人分组发出一条汇总通知（比如“一并上传了 3 份单据：收款收据 ORC×1、送货单 DO×2”）。

## 修掉供应商 Excel 转 PDF 里的 3 个难缠问题

供应商报价工具负责把国内供应商发来的人民币 Excel 按两个汇率系数（`成本 × 乘数 ÷ 除数`，默认每步向上取整）换算成马币，再用 Playwright Chromium 导出内部核算版和客户版 PDF。拿真实的 11 行中英混排 KTV 询价表一跑，立刻撞上了三个很典型的文档处理坑。

### 1. 为什么网页预览正常，导出 PDF 第一页却是空白

网页里看一切正常，导出的 A4 横向 PDF 第一页却只剩公司抬头和标题，整张报价表被推到了第二页。

翻开生成的 HTML 模板很快找到原因：旧 CSS 给每一行都写了 `tr.line { page-break-inside: avoid; }`，而且表格没设 `table-layout: fixed`。这份询价表第一行的备注列里塞了一段 120 个英文词的产品说明，挤在仅占 8% 宽度的窄列里，把第一行撑得比第一页抬头下面的剩余高度还高。Chromium 为了遵守“行内不分页”，只能把表头和第一行整块踢到第二页，第一页就空了。

解决办法很直接：给表格加上 `table-layout: fixed`，检测到长备注时自动把备注列放宽到 `15.5%`（内部版）或 `18%`（客户版），同时把 `page-break-inside: avoid` 改成只加在短行 `.compact` 上。顺手也改了表头结构：删掉容易看晕的“成本小计 (RMB)”列和底部人民币汇总，让内部版从左到右直接排成 `成本单价 (RMB)`、`×1.8`、`÷1.63 单价 (RM)`、`小计 (RM)`，同时把产品名称列在 HTML、PDF 和 Excel 里统一改为水平垂直居中。

### 2. Excel 软换行被切碎成乱七八糟的编号

供应商在 Excel 格子里习惯按 Alt+Enter 手动换行对齐，读出来的字符串往往长这样：

```text
音频连接线/音箱插座/专用线材/视频\n线
12寸两分频全频; 126\n/132dB; 21.3kg
item /\n项
```

旧逻辑直接按 `\n` 拆行再逐行加 `1、`、`2、`，结果变成了 `2、线`、`5、/132dB`，连单位列都冒出了 `1、项目/ 2、项`。

我在编号和翻译之前加了一层 `unwrap_text()` 清洗。对于 `name`、`unit`、`title`、`brand`、`model` 这些单行字段，直接把所有软换行无缝拼回一行；对于多行 `spec` 技术参数，如果上一行没有句末标点、首尾挂着 `/`、`;`、`,` 等连接符，或者下一行只是 1 到 3 个字的短尾巴，就自动拼回上一行。同时把要点编号严格限制在 `spec` 字段，单位列永远不再进编号逻辑。

处理中英双语混排单元格（如 `pcs / 只`、`System Wiring & Accessories / 系统布线及辅材`）时，我把 `/` 切分写成了两段式：先匹配带空白的 ` / `，没命中再退回匹配两侧都不是数字的 `/`（`(?<!\d)\s*/\s*(?!\d)`）。这样既能干净拆出纯中文或纯英文，又不会把 `126/132dB` 这种技术参数比值误劈成两半。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/excel-pdf-cleanup-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/excel-pdf-cleanup-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="供应商 Excel 到报价 PDF 的 3 类排版与清洗修复管线图：痛点 1 通过 table-layout fixed、长备注动态加宽至 15.5% 与仅短行禁分页修掉 PDF 首空白页；痛点 2 用 unwrap_text 合并软换行并用两段式斜杠切分保护 126/132dB 同时清洗单位与参数；痛点 3 跳过客户专有名词、把 Ollama 批次从 20 降到 10 并在原位缓存 orig/zh/en 三种版本。">
    </picture>
  </div>
  <figcaption>确定性换行合并与双语剥离先跑在最前面，既减少了送进本地大模型的文本量，也避免了把脏格式放大。</figcaption>
</figure>

### 3. 本地小模型翻译错行与客户名误译

同一份表里还踩了两个翻译坑：一是把客户抬头 `to_name`（一家酒店的英文名）也送去翻译，结果被音译成了一个怪名字；二是把 20 条混排字符串打包一次发给本地 Ollama 模型时，模型偶尔少回一行，导致后面的产品名称全部错位一行。

把 `to_name` 排除出翻译队列、在调用模型前先用确定性规则剥离双语重复内容、同时把单批发送条数从 20 降到 10 以后，两类问题都消失了。现在导入时会默认按当前 ERP 语言自动转成纯中文或纯英文，并把 `orig`、`zh`、`en` 三个版本缓存在同一张报价单里，顶部随时一键切换，且绝对不会改动任何已算好的马币金额。

## 一次 CI 顺手抓出来的分页坑和剩余边界

提交 PR 后，全量 242 个后端测试在 CI 里挂了 1 个，报错非常直观：`assert 30 == 31`。我单独跑新测试时是全绿的，放到全量套件最后跑时却失败了。查了一下发现，通知列表接口默认每页只返回最新 30 条，前面的用例已经往测试销售账号里塞满了 30 条通知，新测试再发一条合并通知，第一页长度依然是 30。把断言改成按 `link_id == so_id` 比对新增通知 ID 差集后，全量测试一次通过。

这套方案目前还有两个刻意保留的边界。第一，外部 SQL Accounting 软件没有开放本地写入接口，所以财务依然需要把导出的 PDF 上传到 ERP 单据中心，只是多选上传和一并回传把操作压到了几秒钟。第二，虽然默认规则是“全部 DO 签收且全款收齐”才触发正式 `INV` 待办，但系统保留了财务随时提前上传 `INV` 的入口，用来应付个别必须先开票才能走付款审批的政企或学校单子。

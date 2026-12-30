---
layout: post
date: 2026-12-30 17:30:00 +0800
project: Internal Tools
description: "跟财务同事一起试用内部 ERP 时，发现销售单流转和马来西亚本地的 SQL 会计、3 天报税习惯对不上，供应商 Excel 转 PDF 也有几处排版和断行问题。记录这次重做销售单流转、多文件回传和 PDF 导出的过程。"
ref: malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup
lang: zh-Hans
source_checked: 2026-12-30
title: "销售单全卡在财务待办，以及供应商 Excel 转 PDF 的几个坑"
tags: [FastAPI, Vue, State Machine, Playwright, Excel]
image: /assets/og/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup-zh.png
---

> **脱敏说明**：本文已隐去公司名称、同事姓名、客户名称、私有仓库名与商业金额，代码与示例均改写为通用数据。

下午财务同事在试用系统时发来几张截图，很客气地问能不能在销售单里多加几个上传位置，方便她把平时一起开的 INV、DO 和 ORC 都传上去。我顺着看了一遍，发现旁边刚试导出来的一份报价单 PDF 也有点问题，第一页几乎空白，表格从第二页才开始，里面一行商品参数还被切成了 `2、线`。

后来和财务、销售、仓管各自聊了一下平时到底怎么交接单子，才意识到之前按常规思路写的订单流程，跟马来西亚本地的实际做法有几处对不上。

## 旧版销售单为什么全卡在财务待办里

以前销售单的逻辑很简单：销售点成交、扣库存、财务登记回款、传一份收据 PDF、仓管发货。

在马来西亚实际跑起来完全不是这样。财务的正式单据（`PI`、`ORC`、`DO`、`INV`）都是在本地 SQL Accounting 软件里开的，不会在 ERP 里重填；更关键的是，本地税务要求正式发票（Tax Invoice，简称 `INV`）一旦开出，3 天内就得报税。所以客户只付了定金，或者货虽然发完签收了但尾款还没齐时，财务绝不会开正式 `INV`。真实的顺序是先开形式发票（`PI`），有现货的先分批开送货单（`DO`）发走，等所有批次全部签收并且全款到账，最后才开正式 `INV`。

旧版待办中心把所有没结清的订单全塞进了同一个 `settlements` 列表。财务传完一份文件，既不会消掉自己的待办，也不会通知销售去下载；弹窗里也只有一个 `receipt_pdf_url` 字段，刚传完 `ORC`，再传 `DO` 或 `INV` 就把上一份覆盖了。

我先把整张销售单的流转收进了一个状态函数 `sales_order_workflow_stage(o)`：

```python
def sales_order_workflow_stage(o: SalesOrder) -> str:
    if o.stock_status == "cancelled":
        return "cancelled"
    if o.is_historical:
        return "completed"
    if (o.stock_status or PENDING_STOCK_STATUS) == PENDING_STOCK_STATUS:
        if o.payment_submitted_at is not None:
            return "pending_finance_confirm"
        if o.pi_sent_at is not None:
            return "awaiting_payment"
        return "pending_pi"
    d_st = o.delivery_status or "pending_ship"
    if d_st in ("pending_ship", "partial_shipped", "shipped"):
        return d_st
    bal = max(Decimal("0.00"), to_money(o.total_amount) - to_money(o.received_amount or 0))
    if bal > 0:
        return "pending_balance"
    if o.final_invoice_at is None:
        return "pending_final_invoice"
    return "completed"
```

待办中心跟着拆成几个互不重叠的队列，每张单只挂在当前轮到动手的那个人名下。

销售点“客户已确认”后，订单先进财务的 `pi_requests`，页面上直接展开客户联系人、电话、邮箱、地址、付款条款和商品明细，方便对照着在 SQL 里开 `PI`。财务把 `PI` PDF 传上来后，`pi_sent_at` 写上时间，财务这边待办自动消掉，订单同时推到销售的 `my_pi_ready` 并弹出通知。

销售下载 `PI` 发给客户，收到钱或者学校 LO 后，在订单弹窗里选回款方式（全款、定金加实收金额、学校 LO 加编号，或者申请先货后付并写审批人），顺手把客户的汇款截图或 LO 传上去提交。这一步还不扣库存。财务打开弹窗，顶部会亮出销售刚填的回款信息和凭证链接，点一下就能自动填进下面的核实表单；确认保存后才扣库存并上传 `ORC`。把销售提报和财务核实拆开后，顺手也修掉了一个老 Bug：以前在提成工作台保存 `proforma_only` 或 `cod_credit` 时，前端会把订单总额错写进实收金额。

放行扣库存时，如果订单里有商品现货不够（`backorder_qty > 0`），后端立刻发一条 `stock_shortage` 通知给采购、仓管、销售、财务和管理层，写清楚每个型号需购多少、锁了多少现货、还缺多少，方便马上备货，有货的先按 `partial_shipped` 分批开 `DO` 发出。

送完货谁拿到客户签字盖章的 `DO`（仓管、销售或财务都可以），就拍照或传 PDF 并确认全部已签收。这时候如果 `balance_due > 0`，订单落到 `pending_balance`，继续挂在财务的待收尾款队列里，不会乱弹正式发票提醒；等尾款收齐清零，待收尾款消失，订单马上进入高优的 `final_invoices` 提醒 3 天内开正式 `INV`。财务把 SQL 的 `INV` 传上来通知销售后，订单才变成 `completed`。如果遇到少数必须先开票才能付款的政企合同，财务也依然可以随时手动提前上传 `INV`，系统不拦着。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/order-state-machine-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/order-state-machine-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="销售单从上传 PI、回款放行、分批 DO 签收到尾款检查与开正式 INV 的流转图：已签收但未收齐全款时停在 pending_balance，全款到齐才进入 pending_final_invoice，上传 INV 后完结。">
    </picture>
  </div>
  <figcaption>每个阶段只挂在一个人的待办里，全部签收且尾款清零后才触发正式发票提醒。</figcaption>
</figure>

订单最下面还加了一块售后记录（`after_sales_json`）。销售、仓管或技术可以下拉选本单的商品型号，登记质量问题、质保维修、安装问题或客户建议。只要记的是质量或质保，系统会自动发通知给采购、仓管和技术，处理完再补一句结论标成已解决，以后采购看哪批货爱出毛病直接翻记录就行。

## 六个上传槽位和合并通知

为了不往 `sales_orders` 里硬塞四五个写死的文件列，我加了一个 `documents_json` 数组（老订单的 `receipt_pdf_url` 和 `signed_do_url` 继续兼容读取），分出 6 个槽位：`pi`、`payment_proof`、`orc`、`do`、`signed_do`、`inv`。每个槽位都不限上传份数，支持一次多选，按角色控制上传和删除权限，下载接口 `GET /api/v1/sales-orders/{id}/documents/{doc_id}` 原样带上原文件名。手机 App 里也同步改了 `exportFileNameFromUrl()`，避免在安卓和 iOS 的 WebView 里下载时丢掉 `.pdf` 或 `.jpg` 后缀。

财务同事平时经常一次从 SQL 导出一张 `ORC` 加两张 `DO` 一起传。每传一份就发一条推送会连续弹出好几条提醒打扰同事，所以我给上传接口加了 `notify_now=false`，返回刚存好的文件 ID。弹窗开着的时候把新传的文件 ID 攒下来，传完所有槽位点一下按钮（或者直接点底部的保存），调一次 `POST /notify-documents`，销售和仓管就只收到一条汇总提醒（比如 `ORC×1、DO×2`）。

## 供应商报价单导出 PDF 第一页为什么是白的

同样是下午，我们拿了一份 11 行的中英混排 KTV 询价 Excel 试导入供应商报价换算工具。浏览器预览没毛病，导出 A4 横向 PDF 后第一页却只剩公司抬头和标题，正文全跑到第二页去了。

翻了一下渲染出来的 HTML 就看出原因了：每行商品都写了 `tr.line { page-break-inside: avoid; }`，表格还没加 `table-layout: fixed`。这份表第一行的备注列里有一段 120 个词的英文介绍，被挤在 8% 宽的窄列里，把第一行撑得比第一页抬头下面的剩余空间还高。Chromium 按照规则执行“行内不分页”，直接把表头和第一行整块推到了第二页。

我给表格加上 `table-layout: fixed`，碰到长备注时把备注列动态放宽到 `15.5%`（内部版）或 `18%`（客户版），并把 `page-break-inside: avoid` 改成只加在短行 `.compact` 上，第一页空白立刻没了。顺手也把内部核算表里那列容易看混的“成本小计 (RMB)”删掉，让列顺序从左到右直接排成 `成本单价 (RMB)`、`×1.8`、`÷1.63 单价 (RM)`、`小计 (RM)`，同时把产品名称列在网页、PDF 和 Excel 里都改成水平垂直居中。

## Excel 软换行乱编号和本地小模型翻译错行

同一份 KTV 表格还暴露了两个文本清洗的毛病。供应商习惯在 Excel 格子里按 Alt+Enter 硬敲换行对齐，读出来的原文长这样：

```text
音频连接线/音箱插座/专用线材/视频\n线
12寸两分频全频; 126\n/132dB; 21.3kg
item /\n项
```

旧代码直接按 `\n` 拆行再顺手加 `1、`、`2、`，结果变成了 `2、线`、`5、/132dB`，连单位列都冒出来 `1、项目/ 2、项`。

我在编号和翻译前面加了一层 `unwrap_text()`。产品名、单位、标题、品牌、型号这些单行字段直接把所有软换行拼回一行；技术参数 `spec` 里，只要上一行没写完句子、首尾粘着 `/` 或 `;`，或者下一行只剩 1 到 3 个字，就拼回上一行。要点编号也改成只给 `spec` 用，单位列永远不再加序号。

碰到 `pcs / 只` 或中英各写一遍的技术参数时，我把 `/` 拆分成两步：先找两边带空格的 ` / `，找不到再找两边都不是数字的 `/`（`(?<!\d)\s*/\s*(?!\d)`）。这样 `126/132dB` 这种比值不会被劈开，`pcs / 只` 和 `System Wiring & Accessories / 系统布线及辅材` 都能干净留下一边。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/excel-pdf-cleanup-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/excel-pdf-cleanup-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="供应商 Excel 转 PDF 三处修复的前后对比：修复 Playwright 第一页空白、合并软换行并保护 126/132dB 同时拆开双语单位与参数、跳过客户名称并把本地 Ollama 翻译批次从 20 降到 10。">
    </picture>
  </div>
  <figcaption>先把软换行和双语重复在规则层清干净，送进本地模型的话少了一大半，也避免了怪编号。</figcaption>
</figure>

翻译这块还踩了两个坑。一个是把抬头里的客户名 `to_name`（一家酒店名）也送进了模型，结果被音译成了一个怪名字；另一个是把 20 条混排文本打包一次发给本地 Ollama 小模型，返回数组偶尔少一行，后面几行的产品名称就全串位了。把 `to_name` 挪出翻译列表、先跑完上面的双语剥离、再把单批条数从 20 降到 10，这两个问题都没再出现。每张报价单里还会缓存 `orig`、`zh`、`en` 三个版本，顶部随时切语言，不会动到任何马币价格。

## 本地全过、上了 CI 才挂的一条断言

推上 PR 后，全量 242 个后端测试过了 241 个，唯独我新写的合并通知测试挂在了一行：`assert 30 == 31`。

在本地单独跑这个测试文件时明明是绿的。翻了一下日志才反应过来，`/api/v1/workspace/notifications` 默认每页最多返 30 条。跑全量套件时，前面的测试用例早就往测试销售账号里塞满了 30 条通知，我再发一条合并通知，第一页长度照样是 30。改成按 `link_id == so_id` 比对新增通知的 ID 差集以后，242 个测试全部变绿。

因为 SQL Accounting 没有开放本地写入接口，财务同事现在还是需要把导出的 PDF 上传到 ERP，不过多选上传加合并回传已经把动作压成了一次。剩下的 `PI` 提醒、缺货备货通知和全款后的 3 天开票提醒，网页端和手机 App 现在都能自动流转起来了。

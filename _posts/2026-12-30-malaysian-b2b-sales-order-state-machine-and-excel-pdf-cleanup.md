---
layout: post
date: 2026-12-30 17:30:00 +0800
project: Internal Tools
description: "Refactoring an internal ERP around real Malaysian accounting and tax rules: a 5-step sales order state machine, a 6-category multi-file document hub with bundled notifications, and deterministic cleanup for supplier Excel-to-PDF conversion."
ref: malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup
lang: en
source_checked: 2026-12-30
title: "Modeling a Real B2B Order State Machine, Multi-Doc Hub, and Supplier Excel-to-PDF Cleanup"
tags: [FastAPI, Vue, State Machine, Playwright, Excel]
image: /assets/og/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup.png
---

> **Anonymization note**: Company names, colleague names, client names, private repository names, and commercial pricing figures have been removed or replaced with generic examples.

When our internal ERP went into daily use by finance, sales, and warehouse staff, two parts of the system ran straight into reality.

First, the original sales order flow followed a textbook pattern: confirm quote, lock stock, record payment, upload one receipt PDF, ship. In practice, Malaysian B2B accounting works very differently. Finance generates official documents in a separate local accounting package (SQL Accounting) rather than inside the ERP, and under local tax filing rules, issuing a formal Tax Invoice (`INV`) starts a strict 3-day reporting window. Because of that, finance never issues a formal `INV` when a client only pays a deposit or signs a Delivery Order (`DO`). They issue a Proforma Invoice (`PI`) first, ship in partial `DO` batches as stock arrives, wait until every batch is delivered and full payment clears, and only then issue the formal `INV`. Meanwhile, our order form only had one `receipt_pdf_url` input, so uploading a new `DO` or `ORC` overwrote the previous file and never notified the salesperson.

Second, finance tested importing a real 11-row mixed Chinese/English supplier RFQ workbook into the ERP's supplier quote converter. The browser preview looked acceptable, yet the exported Chromium PDF had a nearly blank Page 1, the cost table carried a confusing RMB subtotal column, product names sat pinned to the top-left corner, and wrapped Excel cells turned into broken numbered bullets like `2、线` and `5、/132dB`.

## Turning a messy order page into a 5-step state machine

The biggest complaint from finance was that the To-do Center felt noisy without actually moving orders forward. Every unpaid order sat in one generic "payments" bucket regardless of whether finance still needed to issue a `PI`, verify a deposit slip, chase a remaining balance, or issue a final `INV`.

I replaced that flat status check with a single derived function, `sales_order_workflow_stage(order)`, and split the To-do Center into non-overlapping queues so each order has exactly one active owner at a time:

1. **Pending PI (`pending_pi`)**: When a salesperson clicks "Client accepted" on a quotation, the order enters finance's `pi_requests` queue with full customer billing details (contact person, title, phone, email, address, trade terms, payment terms, and line items). Finance prepares the `PI` in SQL Accounting and uploads the PDF(s), which clears `pi_requests` and moves the order into the salesperson's `my_pi_ready` queue.
2. **Payment claim and release (`awaiting_payment` to `pending_finance_confirm`)**: After downloading the `PI` and collecting payment, the salesperson selects the settlement mode (`full_paid`, `deposit_paid` with amount, `lo_received` with school LO number, or `cod_credit` with approval note), uploads payment proofs, and submits to finance. Stock stays untouched until finance verifies the claim, adopts the prefilled form, confirms release, and uploads the Official Receipt (`ORC`). Separating claims from verification also fixed an earlier bug in the commission workbench where saving `proforma_only` or `cod_credit` accidentally wrote `grand_total` into `received_amount`.
3. **Partial shipping and shortage restock alerts (`ready_to_ship`, `partial_shipped`, `shipped`)**: On release, the backend locks spot inventory and pushes the order to the warehouse `deliveries` queue. Whenever any line ends up with `backorder_qty > 0`, the backend immediately sends a `stock_shortage` notification listing each item's ordered, locked, and short quantities to purchasing/warehouse, sales, finance, and leadership so restocking starts right away while spot items ship in a first `DO` batch.
4. **Delivery confirmation and balance hold (`pending_balance`)**: Warehouse, sales, or finance can upload signed `DO` photos or PDFs across multiple deliveries and confirm when all goods are delivered. If `balance_due > 0`, the order moves into `pending_balance` on finance's balance queue instead of triggering a formal invoice reminder too early.
5. **Formal Tax Invoice and closure (`pending_final_invoice` to `completed`)**: The moment `delivery_status == "delivered"` and `balance_due == 0`, the order leaves the balance queue and lands in finance's high-priority `final_invoices` queue with a 3-day tax filing reminder. Uploading the official SQL `INV` notifies sales to forward it to the client and marks the order `completed`. Finance can still manually upload an `INV` early whenever an exceptional deal requires it.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/order-state-machine-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/order-state-machine-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Diagram of the 5-step B2B sales order state machine and multi-document hub: Step 1 Finance issues SQL PI; Step 2 Sales submits payment mode and proofs for Finance release (triggering stock_shortage restock alerts if backorder > 0); Step 3 Warehouse ships partial DOs and confirms delivery. Branch A holds orders with unpaid balance in pending_balance without triggering INV; Branch B triggers pending_final_invoice with a 3-day tax reminder once paid in full and delivered, closing to completed on INV upload.">
    </picture>
  </div>
  <figcaption>One derived stage function drives table badges, To-do queues, and notifications across Web ERP and the mobile app.</figcaption>
</figure>

To close the loop after delivery, I also added a per-order after-sales log (`after_sales_json`) where sales, technical staff, or warehouse can record quality/QC defects, warranty repairs, delivery issues, or client suggestions tied to specific order line SKUs. Logging a quality or warranty issue automatically notifies purchasing/warehouse, technical support, sales, and leadership, and tracks resolution notes until closed.

## Replacing one file input with a 6-category hub and bundled alerts

Finance rarely uploads a single file at a time. In a typical session they export an `ORC`, one or two `DO` PDFs, and sometimes an `INV` from SQL Accounting and upload them together.

Instead of adding four separate fixed columns, I added a `documents_json` list on `sales_orders` (while keeping read compatibility with legacy `receipt_pdf_url` and `signed_do_url` rows) with six categories: `pi`, `payment_proof`, `orc`, `do`, `signed_do`, and `inv`. Each slot accepts unlimited multi-select uploads, enforces role permissions (for instance, only finance or leadership can upload `pi`, `orc`, and `inv`; unrelated sales accounts get HTTP 403 on downloads), and serves files with their original filename via `GET /api/v1/sales-orders/{id}/documents/{doc_id}`. On the mobile app side, I extended `exportFileNameFromUrl` so Android and iOS keep the real `.pdf` or `.jpg` extension when opening or sharing files from the embedded WebView.

To prevent notification spam when uploading several files in a row, the upload endpoint accepts `notify_now=false` and returns the newly added document IDs. The modal keeps a "bundle notify after upload" checkbox enabled by default for finance, tracks every file uploaded during that open dialog, and fires one aggregated `POST /notify-documents` call (either from the banner button or automatically on Save). Colleagues receive one readable summary such as `Official Receipt ORC×1, Delivery Order DO×2` instead of three separate pings.

## Three ugly failure modes in supplier Excel-to-PDF conversion

The supplier quote tool converts China RMB price lists into Malaysian RM quotations using two conversion factors (`cost × multiplier ÷ divisor`, rounded up by default) and exports both internal costing sheets and client-facing PDFs via Playwright Chromium. Testing it against a real KTV equipment RFQ exposed three concrete bugs.

### 1. Why the browser preview worked while the PDF had a blank Page 1

In the browser preview, everything looked normal. In the exported A4 landscape PDF, Page 1 showed only the company letterhead and title while the entire table jumped to Page 2.

Checking the rendered HTML caught the culprit immediately. Every table row carried `tr.line { page-break-inside: avoid; }`, and the table had no `table-layout: fixed`. Row 1 happened to contain a 120-word English remark squeezed into an 8% wide column, making that single `<tr>` taller than the remaining space below the letterhead on Page 1. Obeying `page-break-inside: avoid`, Chromium pushed Row 1 and the table header down to Page 2, leaving Page 1 empty.

I switched the table to `table-layout: fixed`, dynamically widened the remark column to `15.5%` (internal) or `18%` (client) whenever any line has a long remark, and applied a `.compact` break-avoid class only to short rows. While touching the template, I also removed the confusing `Cost Subtotal (RMB)` column and footer sum so the internal costing columns read left to right as `Unit Cost (RMB)`, `×multiplier`, `÷divisor Unit Price (RM)`, and `Subtotal (RM)`, and centered product names vertically and horizontally in both HTML/PDF and Excel.

### 2. Soft line breaks turning into numbered garbage

Suppliers frequently press Alt+Enter inside Excel cells to wrap text visually mid-word, producing strings like:

```text
音频连接线/音箱插座/专用线材/视频\n线
12寸两分频全频; 126\n/132dB; 21.3kg
item /\n项
```

Our old parser split every cell on `\n` and prefixed each line with `1、`, `2、`, `3、`, turning those cells into `2、线`, `5、/132dB`, and `1、项目/ 2、项` inside the unit column.

I added an `unwrap_text()` pass before numbering or translation. For single-line fields (`name`, `unit`, `title`, `brand`, `model`), all soft breaks rejoin cleanly into one line. For multi-line `spec` fields, lines that continue mid-sentence, start or end on punctuation (`/`, `;`, `,`), or end in a 1 to 3 character orphan fragment merge back onto the previous line. Only `spec` is ever allowed to enter bullet numbering, so `unit` never gets `1、` prefixes again.

To strip bilingual `English / Chinese` cells into pure Chinese or pure English cleanly, I made the `/` splitter two-pass: it checks whitespace-padded ` / ` first and only falls back to bare `/` when neither side is a digit (`(?<!\d)\s*/\s*(?!\d)`). That keeps technical ratios like `126/132dB` untouched while cleanly reducing `pcs / 只` to `只` and `System Wiring & Accessories / 系统布线及辅材` to `系统布线及辅材`.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/excel-pdf-cleanup-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/excel-pdf-cleanup-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Diagram of the three-stage supplier Excel-to-PDF cleanup pipeline: Bug 1 fixes Chromium blank Page 1 via table-layout fixed, dynamic 15.5% remark width, compact-only break avoidance, and cleaner conversion columns; Bug 2 rejoins Excel soft wraps and splits bilingual cells cleanly without breaking 126/132dB ratios or numbering units; Bug 3 skips proper client names, shrinks Ollama chunks from 20 to 10, and caches orig/zh/en variants in-place.">
    </picture>
  </div>
  <figcaption>Deterministic unwrapping and bilingual splitting run before the local LLM sees a single token, cutting both latency and translation errors.</figcaption>
</figure>

### 3. Local LLM row drift and translated proper names

Two translation quirks showed up on the same workbook. First, passing `to_name` (a client hotel name) through the translator turned it into a phonetic Chinese guess. Second, sending 20 mixed strings to our local Ollama model in one batch occasionally caused the returned JSON array to shift by one index, assigning one product's name to the next row.

Skipping `to_name`, running deterministic bilingual stripping before building the LLM queue, and dropping the batch size from 20 to 10 eliminated both issues. Every quote now caches `orig`, `zh`, and `en` variants inside its JSON payload so users can auto-translate on import and switch languages in place without touching any calculated prices.

## A small CI catch and remaining edges

One extra lesson came from running the full 242-test backend suite in CI. My new workflow test passed when run alone, yet failed in full-suite CI with `assert 30 == 31`. The notification endpoint caps each page at 30 rows by default; by the time the new test ran at the end of the suite, the seeded sales account already had 30 notifications from earlier tests, so adding one more still returned 30 items on page 1. Switching the assertion to diff newly created notification IDs filtered by `link_id == so_id` fixed the flaky check cleanly.

A couple of practical limits remain by design. Because the external SQL Accounting software has no local API we can write to, uploading exported PDFs into the ERP hub is still a manual step, though the multi-select uploader and bundled notifications cut it down to a few seconds. And while full payment before formal `INV` is the default state transition, finance keeps the freedom to upload an `INV` early whenever a government or enterprise contract requires invoicing before disbursement.

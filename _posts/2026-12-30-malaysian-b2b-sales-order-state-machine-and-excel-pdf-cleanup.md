---
layout: post
date: 2026-12-30 17:30:00 +0800
project: Internal Tools
description: "Working through real finance feedback on our internal ERP: aligning sales orders with Malaysian SQL Accounting and 3-day tax filing rules, adding multi-file document uploads, and fixing three bugs in supplier Excel-to-PDF exports."
ref: malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup
lang: en
source_checked: 2026-12-30
title: "Why Finance Got Stuck on Our ERP Orders, and Fixing Supplier Excel-to-PDF Exports"
tags: [FastAPI, Vue, State Machine, Playwright, Excel]
image: /assets/og/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup.png
---

> **Anonymization note**: Company names, colleague names, client names, private repository names, and commercial numbers have been removed or replaced with generic examples.

In the afternoon, our finance colleague shared a few screenshots while trying out the ERP and asked if we could add more upload slots so she could attach INV, DO, and ORC files together. Looking through the screenshots, I also noticed a supplier quote PDF we had just tested exporting: page 1 was almost blank, the table started on page 2, and one wrapped Chinese cell had turned into `2、线` ("2. cable").

After talking with finance, sales, and the warehouse about how they actually hand off orders day to day, it became clear that the first version of the order flow did not match local accounting practice.

## Our sales order flow did not match Malaysian accounting

The first version of the ERP treated an order as a flat record: confirm the quote, lock stock, record payment, upload one receipt PDF, ship.

That is not how our finance team works in Malaysia. They issue official documents (`PI`, `ORC`, `DO`, `INV`) inside a separate local accounting program (SQL Accounting), not inside our ERP. More importantly, once a formal Tax Invoice (`INV`) is issued under local tax rules, there is a 3-day window to file tax. Because of that, finance does not issue a formal `INV` when a client pays a deposit, or even after all deliveries are signed if a balance is still unpaid. They send a Proforma Invoice (`PI`) first, ship whatever is in stock across one or more Delivery Orders (`DO`), wait until every batch is signed and the full amount arrives, and only then issue the formal `INV`.

Meanwhile, our To-do Center dumped every unpaid order into one `settlements` list. Finance saw the item, uploaded a file, and nothing happened: the to-do did not disappear, the order status did not move, and the salesperson never got notified that the `PI` was ready. Worse, the dialog only had one `receipt_pdf_url` column, so uploading a `DO` or `INV` silently overwrote the `ORC` uploaded ten minutes earlier.

I pulled the whole lifecycle into one helper function on `SalesOrder`:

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

With that in place, I split the To-do Center so an order only sits in the queue of the person who actually needs to act next.

When a salesperson marks a quote as accepted, the new sales order lands in finance's `pi_requests` queue with all customer contact details, address, payment terms, and line items attached. Once finance uploads the SQL `PI` PDF, `pi_sent_at` is set, the item leaves `pi_requests`, and it shows up in the salesperson's `my_pi_ready` queue with a notification.

After sending the `PI` and receiving money or a school LO, the salesperson picks the payment type in the order modal (`full_paid`, `deposit_paid` with amount, `lo_received` with LO number, or `cod_credit` with an approval note), uploads the bank slip or LO, and submits it to finance. Stock is still untouched at this point. Finance sees the claimed details in a yellow banner at the top of the modal, can click one button to copy them into the verification form, and saves to release stock and upload the `ORC`. Separating the salesperson's claim from finance's confirmation also surfaced an older bug in the commission workbench, where saving `proforma_only` or `cod_credit` accidentally copied `grand_total` into `received_amount`.

When finance releases an order, the backend checks each line's `backorder_qty`. If spot stock is short, it sends a `stock_shortage` notification listing the exact ordered, locked, and short counts to purchasing, warehouse, sales, finance, and management right away, while warehouse ships whatever is on hand using `partial_shipped` and multiple `DO`s.

Anyone who gets the client's signature (warehouse, sales, or finance) can upload signed `DO` photos or PDFs and mark all goods delivered. If `balance_due` is still above zero, the order moves into `pending_balance` on finance's balance queue and waits there instead of asking for a Tax Invoice too early. As soon as the final balance is recorded, `balance_due` hits zero and the order jumps straight into `final_invoices` with a 3-day tax reminder. Uploading the formal `INV` notifies the salesperson and marks the order `completed`. Finance can still upload an `INV` early by hand if a specific government or corporate contract requires invoicing before payment.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/order-state-machine-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/order-state-machine-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Flow of a sales order from PI upload to payment release, partial DO shipping, balance check, and final Tax Invoice: unpaid delivered orders wait in pending_balance, while fully paid delivered orders move to pending_final_invoice and finish on INV upload.">
    </picture>
  </div>
  <figcaption>Each stage puts the order in one person's queue. Formal Tax Invoice reminders wait until all goods are signed and the balance is zero.</figcaption>
</figure>

We also added a small after-sales log (`after_sales_json`) at the bottom of each order. Sales, warehouse, or tech staff can pick a SKU from that order and log a quality defect, warranty claim, installation issue, or client suggestion. Quality and warranty entries ping purchasing, warehouse, and tech support automatically, and stay open until someone records how it was resolved.

## Six document slots and one notification instead of four

Rather than adding four separate columns to `sales_orders`, I stored uploaded files in a `documents_json` list (still reading legacy `receipt_pdf_url` and `signed_do_url` values so older orders keep their files) across six slots: `pi`, `payment_proof`, `orc`, `do`, `signed_do`, and `inv`. Each slot takes multiple files at once, enforces role rules on upload and delete, and serves downloads with the original filename via `GET /api/v1/sales-orders/{id}/documents/{doc_id}`. In the companion Expo app, I added that route to `exportFileNameFromUrl()` so files downloaded from the WebView keep their real `.pdf` or `.jpg` extension on Android and iOS.

Finance often exports an `ORC` and two `DO`s from SQL Accounting and uploads them in one sitting. Sending a separate push notification per upload would send several alerts in a row to colleagues. The upload endpoint now accepts `notify_now=false` and returns the new document IDs; the modal collects those IDs while it stays open and fires one `POST /notify-documents` call (either from the top bar or automatically on Save), sending a single summary notification such as `ORC×1, DO×2` to sales and warehouse.

## Why the supplier quote PDF had a blank first page

In the same afternoon, we tested importing a real 11-row Chinese/English KTV RFQ workbook into our supplier quote converter. The browser preview looked fine, yet the exported A4 landscape PDF had an almost empty page 1 with just the letterhead and title.

Inspecting the HTML template showed why right away. Every row had `tr.line { page-break-inside: avoid; }`, and the table did not set `table-layout: fixed`. Row 1 carried a 120-word English remark squeezed into an 8% column, making that single `<tr>` taller than the remaining space below the letterhead on page 1. Chromium followed `page-break-inside: avoid` literally and pushed the whole table onto page 2.

Switching the table to `table-layout: fixed`, widening the remark column to `15.5%` (internal) or `18%` (client) when long remarks are present, and only putting `page-break-inside: avoid` on short `.compact` rows fixed page 1 immediately. While editing the template, I also dropped the confusing RMB cost subtotal column so the internal columns read left to right as `Unit Cost (RMB)`, `×1.8`, `÷1.63 Unit Price (RM)`, and `Subtotal (RM)`, and centered product names vertically and horizontally in both HTML/PDF and Excel.

## Wrapped Excel cells and local translation drift

The same KTV spreadsheet also turned up ugly text artifacts in the spec and unit columns. Suppliers frequently press Alt+Enter inside Excel cells to wrap lines visually, leaving raw strings like:

```text
音频连接线/音箱插座/专用线材/视频\n线
12寸两分频全频; 126\n/132dB; 21.3kg
item /\n项
```

The old parser split every cell on `\n` and numbered each line, which produced `2、线`, `5、/132dB`, and `1、项目/ 2、项` inside the unit column.

I added an `unwrap_text()` pass before numbering and translation. Single-line fields (`name`, `unit`, `title`, `brand`, `model`) merge all soft breaks back onto one line. In `spec`, a line merges into the previous one when it continues mid-sentence, touches `/` or `;`, or is a 1 to 3 character orphan fragment. Bullet numbering is now restricted strictly to `spec`, so units never get numbered.

For bilingual cells like `pcs / 只` or mixed English/Chinese specs, I wrote a two-pass `/` splitter: it checks spaced ` / ` first and only falls back to bare `/` when neither side is a digit (`(?<!\d)\s*/\s*(?!\d)`). That keeps `126/132dB` intact while reducing `pcs / 只` to `只` and `System Wiring & Accessories / 系统布线及辅材` to `系统布线及辅材`.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/excel-pdf-cleanup-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/malaysian-b2b-sales-order-state-machine-and-excel-pdf-cleanup/excel-pdf-cleanup-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Before and after comparison of three fixes in the supplier Excel-to-PDF converter: fixing blank page 1 in Playwright, rejoining soft wraps and splitting bilingual cells without breaking 126/132dB, and shrinking Ollama batches from 20 to 10 while keeping client names untranslated.">
    </picture>
  </div>
  <figcaption>Rejoining wrapped cells and stripping bilingual halves before calling Ollama cut down the number of strings sent to the model and stopped garbled bullets.</figcaption>
</figure>

Two translation bugs showed up on the same import. Sending `to_name` (a hotel name) into the translator turned it into a strange phonetic Chinese spelling, and batching 20 mixed strings into one local Ollama request sometimes shifted the returned JSON array by one row, putting a product's name on the wrong item. Leaving `to_name` alone, stripping bilingual pairs deterministically before calling Ollama, and cutting the chunk size from 20 to 10 fixed both. Each quote also caches `orig`, `zh`, and `en` text in place so finance can switch languages from the top bar without touching any prices.

## The one test that only failed in CI

After pushing the PR, 241 of 242 backend tests passed in CI, and my new sales order test failed on a single line: `assert 30 == 31`.

It had passed locally when run on its own. In the full suite, `/api/v1/workspace/notifications` defaults to returning the latest 30 rows per page. By the time my test ran near the end, earlier tests had already created 30 notifications for the seeded sales user, so adding one more bundled notification still returned 30 items on page 1. Diffing the newly created notification IDs for `link_id == so_id` instead of checking total page length fixed it, and all 242 tests went green.

Because SQL Accounting has no local write API, finance still uploads the exported PDFs into the ERP by hand, now in one multi-select batch instead of overwriting a single slot. Everything else, from `PI` alerts to stock shortage warnings and the 3-day `INV` queue, now runs automatically on both web and mobile.

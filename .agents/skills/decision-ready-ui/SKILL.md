---
name: decision-ready-ui
description: Design and verify interactive UIs around the user's real decision and thought process — asking clarifying questions when intent is unclear, representing concrete before/after state instead of raw backend shapes, and verifying against real production payloads. Includes a dedicated section for accounting and financial review workflows.
---

# Decision-Ready Information Design

## Core Principle: Design Around the User's Decision, Not the Backend Schema

Most broken review screens, tables, and detail views share the same root cause: **the developer mirrored the backend JSON structure instead of modeling the decision the human needs to make.**

When a user looks at an interactive view — approving an action, comparing two states, scanning a batch, or verifying an attachment — they are trying to answer 2–4 concrete questions in seconds. If the UI forces them to translate raw keys, expand `Technical JSON`, or mentally reconstruct what will actually change, the UI has failed even if the backend is 100% correct.

---

## 1. Ask for Clarification Before Guessing the User's Intent

Before designing or modifying a screen that presents operational data for human action:

1. **Name the exact user decision** the screen supports (e.g., *"Confirm whether to approve this change"*, *"Verify whether this file replaces or appends to an existing one"*, *"Spot which 2 items in a 25-item batch are risky"*).
2. **If you do not clearly understand the user's thought process or what they look for first, ASK a brief, concrete question before building.**
   - Good: *"When reviewing a 25-item batch, do you care most about a top-level rollup (what uniform change is happening + total $) or per-row vendor/line details — or both?"*
   - Good: *"When attaching a PDF to a record that already has one, do you want to compare the old PDF side-by-side and know that upload adds a second file rather than overwriting?"*
   - Bad: Silently rendering a generic `Object.keys()` table (`b1 | update | Bill | 457 | Line 2`) because it was quick to wire from the API payload.
3. **Never ship a generic placeholder view as "done"** just because every action type hits a fallback renderer. When a new action type or workflow is introduced, verify what information the human needs to feel confident clicking the primary action.

---

## 2. Universal Rules for Human-Interactive Information

### Show Concrete Values & Deltas, Never Bare Container Keys
- Never display structural keys (`Line 2`, `updates`, `payload`) without the **actual values that are changing (`Before → After`)**.
- Always anchor each row in **human identity**: display name, context/description, human-readable date, primary magnitude (amount/count/size), and only the leaf fields that actually differ.
- When a bulk/batch operation applies one uniform change across many records, add a **one-line rollup summary** above the table stating total count, aggregate impact, the uniform change, and explicitly confirming what stays untouched.

### Every Mutated Field Must Be Visible Outside Raw JSON
- A reviewer should never need to expand `Technical JSON` or inspect raw logs to verify what clicking Submit/Approve/Execute will actually write.
- Generic/universal endpoints (e.g. `entity_create`, `batch`, `attach`) must receive the same first-class structured presentation as specialized ones — never let a generic tool fall through to a blank screen.
- Resolve internal/opaque IDs (`VendorRef: 76`, `prop_2a26bd36c21b`) to human names automatically, while keeping exact technical identifiers accessible on demand.

### Separate Signals, Commentary, and Actual State
Keep three distinct layers visually separate so the user's eye never has to untangle them:
1. **Signals (top line):** Urgency, revision (`Rev 0`, `Rev 1`), relative timing (`in 2 days`), magnitude/impact, and risk. Never attach misleading urgency flags (like `Overdue` or `Cash impact`) to non-urgent documentation actions.
2. **Agent / System Commentary (own line):** Plain-English explanation of *why* this was proposed and any open questions for the human.
3. **Actual Written State (body):** Clean structured fields, verbatim text/memos, line tables, and Before vs After diffs showing exactly what will be persisted.

### Deduplicate Repetitive Warnings Without Hiding Audit Detail
- Never dump 25 identical per-item warnings onto the screen.
- Group warnings that share a normalized template into one clear summary line (including whether it is benign for the current edit) with a collapsible `Show all N items` disclosure so zero audit data is lost.
- Keep unique warnings and hard blockers expanded and prominent.

### Plain Language First, Technical Precision on Hover
- Format dates human-readably (`Nov 16, 2026`) with quiet relative countdowns (`in 2 days`, `3d overdue`) where timing matters.
- Use human-readable reference names and clean hyphenated titles (`Action - Description`).
- Render technical API/schema tokens in plain English with a subtle dotted underline whose hover/focus tooltip reveals the exact variable, enum, or ID (`job` → `CustomerRef · QBO project/job reference`).

### Verify Against Real Production Payloads Before Shipping
- Never verify a review UI solely with toy/idealized mocks.
- Before deploying, inspect **real live payloads** for every affected action type, render them in headless Chromium (`html_preview`), verify zero console errors, and ask: *"Could a non-developer domain expert make a confident Approve/Reject decision from this screen alone without expanding raw JSON?"*

---

## 3. Applying This to Accounting & Financial Review Boards

When applying these principles to bookkeeping, AP/AR, and QuickBooks Online workflows (such as AGK Ledger):

- **Bills & Transactions (`bill_create`, `entity_create`, `journal_entry`):** Always display **QBO Fields** (resolved Vendor/Customer, Invoice #, human-readable Invoice Date & Due Date, A/P or Payment Account), a dedicated verbatim **QBO Memo (`PrivateNote`)** block, and the structured **Line Items** table (resolved GL Account, Project/Job, Description, Billable status, Amount) — regardless of whether the transaction came through a specialized or generic tool.
- **Batch Updates (`batch`):** Compute leaf-level diffs inside every `Line N` / header update. Surface a top rollup (e.g., *`25 operations (3 Bills, 22 Purchases) · $85,335.85 affected · Uniform change: billable → not billable (amounts, accounts, and jobs unchanged)`*), show each row's record ID, description, account/job, exact changed field, and amount, and deduplicate repetitive `linked transaction(s)` notices.
- **PDF & Document Attachments (`bill_attach_pdf`, `entity_attach_pdf`):**
  - Show the **Target Record** (Vendor, Doc #, Invoice Date, Amount, and **Paid vs Open Balance** status) plus its **Existing QBO Memo (unchanged)**.
  - Show **Attachments — Before vs After**, listing every existing QBO attachment with size and a live **`Open existing ↗`** viewer link alongside `+ <new filename>`, explicitly noting that QBO upload **appends** alongside existing files rather than overwriting them.
  - Never score documentation-only attachment backfills on already-paid historical bills as `Overdue` or `Cash impact`.
- **In-Place Revisions (`Rev 0` → `Rev 1`+):** Allow pending text/memo refinements with visible revision numbers and an audited **Revision History**, while locking proposals once approved or executed.

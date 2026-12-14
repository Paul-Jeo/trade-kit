# Product

<!-- impeccable:product-schema 1 -->

Design context for the workspace. See [current product requirements](docs/REQUIREMENTS.md) for supported workflows and languages.

## Platform

web

## Users

- **Primary users:** Yuri (彭鑫宇) and foreign-trade colleagues managing B2B export business (solar PV for the Philippines, float glass and glass bottles for Vietnam, and steam generators). They use the site daily on desktop and occasionally on mobile to track leads, draft quotations, switch multi-company headers/seals, translate trade documents, and export formal PDFs.
- **Secondary users:** Overseas B2B buyers receiving read-only quotation share links (`/share/:token`) or viewing the screen together with sales reps during meetings/calls (via "Client Presentation Mode").

## Product Purpose

Trade Kit (外贸全流程工作台) helps export teams track leads, log follow-ups, check PV FOB pricing, create orders, translate documents, generate PDFs and share quotations with customers.

Success means:
- One workspace replaces jumping between Feishu Base CRM and a separate quotation tool without losing a single CRM capability or document feature.
- Every quotation, PI, contract, commercial invoice, and packing list stays accurate to the cent and consistent across internal records and customer-facing share links.
- External customers never see internal notes, cost calculators, or internal CRM statuses.

## Positioning

Small export teams use the workspace to track seven sales stages, prioritize customers by tier, issue multilingual documents for several companies and send read-only quotation links.

## Operating Context

- **Core workflows:**
  1. Business overview dashboard (KPIs, 7-stage sales funnel, attention orders, owner workload, brand & volume breakdown).
  2. Full CRM workspace (List + quick priority filters + batch actions, 7-stage Kanban, Follow-up Logs, Archived D-tier with restore, unified customer drawer with 1-click "create quotation", lossless Feishu customer list import).
  3. Multi-company 5-in-1 document workflow (Quotation, PI, Sales Contract, Commercial Invoice, Packing List), template/column/module ordering, bilingual/Vietnamese (`gemini-vi-v3`) translation & glossary, product library with internal PV FOB `$0.090/W` redline calculator, electronic seals, historical PDF archive, and member accounts.
  4. External sharing & client demos: read-only `/share/:token` links (sanitized snapshot, print/PDF ready) and site-wide Client Presentation Mode hiding internal notes and cost tools.
- **Explicitly out of scope:** Live social/Meta inbox messaging and AI auto-reply remain outside this web app (intentionally cut per user decision so the site runs cleanly on any public server without local browser-bridge dependencies).

## Capabilities and Constraints

- **Data & Billing Integrity:** All monetary calculations use `Decimal`; legacy multi-scheme quotation PDF bytes must stay untouched; Vietnamese `gemini-vi-v3` strategy and fixed translations stay frozen; all freeze tests (`server/legacy-pdf-freeze.test.ts`, `server/vietnamese-freeze.test.ts`, `src/company-upgrade.test.ts`, `server/open-access.test.ts`) are immutable.
- **Public Sharing Security:** Public deployment with external `/share/:token` links requires `QUOTE_OPEN_ACCESS=0` so unauthenticated visitors can only read specific share tokens while workspace APIs remain login-protected.
- **Plain Language UI:** All user-facing Chinese UI copy must speak plain business language for non-technical trade reps (no engineering jargon such as 接口, 请求, 同步, 副本, 修订, 字段, 校验, JSON).
- **Docker Build Isolation:** `src/` must never import from `tests/` (excluded by `.dockerignore`).

## Brand Commitments

- **Multi-company neutral host:** The workspace serves multiple export entities (e.g., Jiangsu Hongyi PV, glass export entities) and must feel like an authoritative, calm financial/trade ledger rather than a single flashy consumer brand.
- **Approved Visual Constitution:** `DESIGN.md` (Stripe financial precision × Vercel neutral surface discipline + `calm-ui` interaction and motion standards).

## Evidence on Hand

- Real Feishu CRM dataset (205 Philippine PV customers) available locally at `~/Documents/外贸/pv-data/feishu_crm_cache.json` and importable via file upload.
- Existing production-tested formal PDF renderers, company seals, multi-language templates, and golden freeze test fixtures in `tests/freeze/`.
- Never fabricate customer testimonials, fake metrics, or fake certifications.

## Product Principles

1. **Zero feature loss, zero clutter:** Keep 100% of Trade Kit document power and 100% of Feishu CRM workflows, organized through progressive disclosure rather than cutting functionality.
2. **Complexity belongs to the system:** Automate calculations, redline checks, revision conflict guards, and customer-safe sanitization so reps never make costly mistakes.
3. **Internal vs. external strict boundary:** Internal cost calculators, CRM notes, and unbought quotation options never leak into formal customer views or shared links.
4. **Honest states & draft protection:** Never fake success on irreversible actions (sharing, exporting, saving); preserve user drafts on network or server errors.

## Accessibility & Inclusion

- Desktop-first daily operations (1440×900+) with full responsive support down to narrow windows (360px) and mobile touchscreens (390×844, inputs ≥16px).
- Full keyboard navigation with visible focus rings, WCAG AA text contrast (≥4.5:1), tabular right-aligned numbers, light & dark system themes, and respectful `prefers-reduced-motion` support.

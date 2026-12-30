# Product

<!-- impeccable:product-schema 1 -->

Design context for the workspace. See [current product requirements](docs/REQUIREMENTS.md) for supported workflows and languages.

## Platform

web

## Users

- **Primary users:** Export sales reps who manage conversations, follow up with buyers and prepare multilingual documents for multiple export entities. They work mainly on desktop and check customer details on mobile during visits.
- **Secondary users:** Overseas B2B buyers who receive read-only quotation links (`/share/:token`).

## Product Purpose

Vela (Trade Kit) helps export teams find prospects, manage conversations across platforms and turn customer requirements into orders and trade documents.

Success means:
- Reps can review customer history, visit notes and follow-ups in the CRM before drafting a reply or quotation.
- Every quotation, PI, contract, commercial invoice, and packing list stays accurate to the cent and consistent across internal records and customer-facing share links.
- External customers never see internal notes, cost calculators, or internal CRM statuses.

## Positioning

Small export teams use Vela to coordinate outreach, customer visits and sales across multiple export entities. Each entity uses its own document templates and seals.

## Operating Context

- **Core workflows:**
  1. Business overview dashboard (KPIs, 7-stage sales funnel, attention orders, owner workload, brand & volume breakdown).
  2. Find prospects, manage conversations across platforms, draft replies with Copilot and run authorized Bot workflows.
  3. Track customers through seven CRM stages, plan itineraries, record meeting minutes and schedule follow-ups.
  4. Consult the trade guide and knowledge base, look up products and use the glossary when translating documents.
  5. Generate a quotation, pro forma invoice, sales contract, commercial invoice and packing list from one order using the selected entity's templates and seal. Archive formal PDFs and share a sanitized quotation snapshot via `/share/:token`.

## Capabilities and Constraints

- **Data & Billing Integrity:** All monetary calculations use `Decimal`; legacy multi-scheme quotation PDF bytes must stay untouched; Vietnamese `gemini-vi-v3` strategy and fixed translations stay frozen; all freeze tests (`server/legacy-pdf-freeze.test.ts`, `server/vietnamese-freeze.test.ts`, `src/company-upgrade.test.ts`, `server/open-access.test.ts`) are immutable.
- **Public Sharing Security:** Public deployment with external `/share/:token` links requires `QUOTE_OPEN_ACCESS=0` so unauthenticated visitors can only read specific share tokens while workspace APIs remain login-protected.
- **Plain Language UI:** All user-facing Chinese UI copy must speak plain business language for non-technical trade reps (no engineering jargon such as 接口, 请求, 同步, 副本, 修订, 字段, 校验, JSON).
- **Docker Build Isolation:** `src/` must never import from `tests/` (excluded by `.dockerignore`).

## Brand Commitments

- **Multi-company neutral host:** Keep workspace branding neutral. Use the selected export entity's identity on its documents.
- **Approved Visual Constitution:** Follow [DESIGN.md](DESIGN.md) (Scheme B, Linear) and `calm-ui` for layout, interaction and motion.

## Evidence on Hand

- Standalone PostgreSQL-backed customer profiles and follow-up logs with backward compatibility for previously migrated customer records.
- Existing production-tested formal PDF renderers, company seals, multi-language templates, and golden freeze test fixtures in `tests/freeze/`.
- Never fabricate customer testimonials, fake metrics, or fake certifications.

## Product Principles

1. **Zero feature loss, zero clutter:** Keep 100% of Trade Kit document power and 100% of standalone CRM workflows, organized through progressive disclosure rather than cutting functionality.
2. **Complexity belongs to the system:** Automate calculations, redline checks, revision conflict guards, and customer-safe sanitization so reps never make costly mistakes.
3. **Internal vs. external strict boundary:** Internal cost calculators, CRM notes, and unbought quotation options never leak into formal customer views or shared links.
4. **Honest states & draft protection:** Never fake success on irreversible actions (sharing, exporting, saving); preserve user drafts on network or server errors.

## Accessibility & Inclusion

- Desktop-first daily operations (1440×900+) with full responsive support down to narrow windows (360px) and mobile touchscreens (390×844, inputs ≥16px).
- Full keyboard navigation with visible focus rings, WCAG AA text contrast (≥4.5:1), tabular right-aligned numbers, light & dark system themes, and respectful `prefers-reduced-motion` support.

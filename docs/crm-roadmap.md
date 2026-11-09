# CRM: competitive position and roadmap

Veska's edge over HubSpot, Salesforce, Pipedrive, Zoho, Attio and Odoo is that CRM, support, finance, HR and ops share one self-hosted database and one AI agent that works from Slack, WhatsApp and email. This page tracks where the CRM itself stands against them.

## Shipped in the revenue intelligence release

API at `/api/v1/crm-intel`, UI at **CRM > Revenue Intelligence**, migration `0034_crm_intelligence.sql`.

| Capability | Veska | Comparable to |
|---|---|---|
| Activity timeline (note, call, email, meeting, task, SMS, WhatsApp, stage change, form submission, merge) | `/activities`, `/notes` | HubSpot timeline, Pipedrive activities |
| Tasks due and overdue ("my day") | `/tasks` | Pipedrive, Salesforce tasks |
| Explainable lead scoring (fit plus engagement, grades A to D, every point itemised) | `/contacts/:id/score`, `/contacts/score-all` | HubSpot predictive scoring (Enterprise tier), Salesforce Einstein |
| Duplicate detection (Gmail dot and plus aware email, phone, name plus company) and merge that re-links deals and activities | `/duplicates`, `/contacts/merge` | HubSpot duplicates, Salesforce matching rules |
| Weighted forecast by close month with commit, best case, win rate, average deal size, sales cycle | `/forecast` | Pipedrive revenue forecast, Salesforce forecasting |
| Deal health score with risk signals and a next best action | `/deals/health`, `/deals/:id/health` | Salesforce Einstein deal insights, HubSpot deal score |
| Multiple pipelines | `/pipelines` | All |
| Required lost reasons and lost-reason analytics | `/deals/:id/stage`, `/lost-reasons` | Pipedrive, HubSpot |
| Web-to-lead forms: embeddable, honeypot spam filter, email dedupe, round-robin owner, optional auto deal, workflow trigger | `/forms` (manage), public `/forms/:key` | HubSpot forms, Salesforce web-to-lead |
| Industry presets: 17 pipelines with stage probabilities, custom fields and lost reasons (SaaS, agency, real estate, healthcare, manufacturing, wholesale, financial services, education, construction, hospitality, legal, nonprofit, recruiting, automotive, insurance, logistics, general B2B) | `/industry-presets` | Zoho and Salesforce industry editions |
| AI agent tools: `get_sales_forecast`, `get_deal_health`, `score_leads`, `find_duplicate_contacts`, `log_crm_activity`; `create_crm_note` now works (its route was missing) | `packages/ai` | HubSpot Breeze, Salesforce Agentforce |

Workflow events emitted: `web_form_submitted`, `deal_won`, `deal_lost`.

## Next, in priority order

1. **Unify the two CRM data models.** Leads, contacts, companies and deals exist both as generic `entityRecords` (`/crm`) and as real tables (`/crm-tables`, `/crm-intel`). The list pages use the first, the pipeline board and intelligence use the second. Move list pages and the AI read tools to the tables, and add a real `crmCompanies` table with contact links.
2. **Sequences and cadences**: multi-step email, WhatsApp and task sequences with auto-stop on reply.
3. **Two-way email sync and tracking**: Gmail and IMAP sync onto the activity timeline, open and click tracking.
4. **Quotes linked to deals**: line items from the existing product catalog and price lists, discounts, PDF via document templates, e-signature, won quote to invoice.
5. **Meeting scheduler**: public booking links on the existing Google Calendar plugin, booked meetings logged as activities.
6. **AI writing**: draft follow-ups from deal context, call and meeting summaries into the timeline, and a daily digest of deals at risk sent to Slack or WhatsApp.
7. **Territories and assignment rules** beyond round-robin (by region, industry, deal size).
8. **Calling**: click to call and call logging through a telephony plugin.
9. **Scheduled rescoring** via the job queue, and score-change workflow triggers.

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

## Shipped: one CRM data model

Migration `0035_crm_unify.sql`. `/crm`, `/crm-tables` and `/crm-intel` now all read and write the same tables: `crmCompanies` (new), `crmContacts`, `dealStages` and `crmDeals`.

- Leads are contacts with `lifecycleStage = 'lead'` and a `leadStatus`. Qualifying a lead promotes it to a contact and opens a linked deal.
- `/crm` keeps its `{ id, data, createdAt }` response envelope and accepts snake_case or camelCase input, so the admin pages and AI tools work unchanged. It gains get, update and delete by id for leads, contacts, companies and deals; the admin detail pages needed these and they did not exist before.
- Deals can carry their own probability, which overrides the stage default in the forecast. Legacy stage slugs such as `proposal` and `closed_won` still resolve.
- Moving a deal's stage logs a timeline activity. Winning a deal still creates a sales order. Losing one requires a reason.
- Global search, analytics, the dashboard, CSV contact import (now skips emails that already exist) and the demo seed all use the tables.
- The migration copies existing generic CRM records into the tables, keeping their ids, and leaves the originals in place. It is safe to run twice.

## Shipped: sales sequences

API at `/api/v1/crm-sequences`, UI at **CRM > Sequences**, migration `0036_crm_sequences.sql`. Comparable to HubSpot Sequences, Salesforce Cadences, Outreach and Apollo.

- **Steps:** email, WhatsApp, SMS, call task and to-do task, up to 30 per sequence, each with a delay in days. Templates fill in `{{first_name}}`, `{{company}}` and `{{sender_name}}`, and accept fallbacks such as `{{first_name | there}}`. Unknown placeholders are rejected when you save.
- **Send window:** set days, hours and an IANA timezone for each sequence. Steps that fall outside the window move to its next opening. Scheduling is correct across DST changes and in half-hour and 45-minute timezones (India, Nepal).
- **Automatic stops:** an email or WhatsApp reply is matched to the contact by address or phone, logged on their timeline, and stops their sequences. Sequences also stop when a meeting is logged, when the contact unsubscribes, or after 3 failed delivery attempts.
- **Compliance:** every sequence email carries a signed one-click unsubscribe link (`/forms/u/:contactId/:sig`). It sets `doNotContact`, which enrollment and the runner both respect.
- **Fallbacks:** WhatsApp steps with no connected channel, and SMS steps (no SMS adapter yet), become tasks for the owner instead of being dropped.
- **Enrollment:** add up to 1000 contacts at a time. Contacts are skipped, with the reason reported, when they opted out, are already enrolled, or lack the email or phone the steps need. Each enrollment can be paused, resumed or stopped, and each sequence reports enrolled, replied, meetings, unsubscribed and reply rate.
- **Running:** a repeatable `crm.run_sequences` job runs every 5 minutes, and `POST /crm-sequences/run` runs due steps on demand. Due steps are claimed under a lease with `FOR UPDATE SKIP LOCKED`, so overlapping runs never send twice.
- **Starter templates:** inbound lead follow-up, cold outreach, post-demo, re-engage, renewal, real estate showing, clinic consultation and quote follow-up.
- **AI tools:** `list_sequences`, `enroll_in_sequence`.

## Shipped: quotes, meeting scheduler, email tracking, daily rescoring

Migration `0037_crm_quotes_scheduler.sql`. UI at **CRM > Quotes** and **CRM > Scheduler**.

**Quotes** (`/api/v1/crm-quotes`, public page `/forms/q/:token`). Comparable to HubSpot Quotes, Pipedrive Smart Docs and Salesforce CPQ basics.
- Line items can come from the product catalog or be typed freely. Each line has quantity, unit price, line discount, tax rate (from the tenant's tax rates) and an optional recurring period.
- A whole-quote discount is spread across lines before tax. Totals are rounded per line, so they always add up. Quotes are numbered `Q-YYYY-NNNN` per tenant.
- Email the quote with a tracked link, copy the customer link, or duplicate a sent quote as a new revision. Only drafts can be edited or deleted; sent quotes are kept for the record.
- On the public page the customer reviews the quote and accepts it by typing their name and email and agreeing to the terms. Veska records the signer's IP address. They can also decline with a reason. First view, acceptance and decline are logged on the timeline, and acceptance cannot happen twice.
- Accepting a quote:
  - marks the deal won and sets its value to the quote amount before tax;
  - drafts an invoice whose line items reproduce the quote totals exactly;
  - triggers the `quote_accepted` and `deal_won` workflows.
- A quote accepted offline (signed on paper) can be recorded with `POST /crm-quotes/:id/mark-accepted`.

**Meeting scheduler** (`/api/v1/crm-scheduler`, public page `/forms/book/:key`). Comparable to HubSpot Meetings and Calendly.
- Each booking page sets meeting length, buffer, minimum notice, how many days ahead people can book, and working days and hours in an IANA timezone.
- Free slots are the working hours minus the owner's CRM meetings (plus the buffer). Slots line up with the start of the working day in the page's timezone.
- When a visitor books, Veska matches or creates the contact, logs a meeting activity, and stops that contact's meeting-sensitive sequences. It also emails a confirmation with a signed calendar invite (.ics) and triggers the `meeting_booked` workflow.
- Bookings for the same owner are serialised with an advisory lock, so two visitors cannot take the same slot.
- The public page works without JavaScript. `/forms/book/:key/slots` returns the free slots as JSON for custom widgets.

**Email open and click tracking.** Sequence emails and quote emails include an open pixel. Their links go through signed redirects at `/track/*`. Opens, clicks, first-open and first-click times are stored on the email activity. Unsigned or forged links are refused, so the redirect can't be abused to send people to other sites.

**Daily rescoring.** A daily `crm.rescore_contacts` job re-scores every tenant's contacts, so scores drop when engagement goes quiet.

**AI tools:** `list_quotes`, `create_quote`, `get_booking_links`.

## Shipped: AI writing, territories, alerts and customer pricing

Migration `0038_crm_assignment_pricing.sql`. API at `/api/v1/crm-ai`. UI: the **AI assistant** panel on every deal and contact page, and **CRM > Automation**.

**AI writing.** It uses the tenant's configured model (Anthropic, OpenAI-compatible or Ollama), and every call is logged to `aiUsageLogs`. Comparable to HubSpot Breeze and Salesforce Einstein.
- *Draft follow-up* writes an email from the deal or contact history toward a goal you set. You review and edit it, then copy it or open it in your mail app. Nothing is sent automatically.
- *Summarise* returns where things stand, next steps and risks, and can save the result as a note.
- *Meeting notes*: paste notes or a call transcript to get a summary and decisions saved to the timeline, with each action item created as a dated task.
- CRM text, including customer emails, is passed to the model as fenced data, with an instruction to ignore any requests inside it. The model is told to use only facts from the record. If the model replies in the wrong format, the draft text is still returned instead of failing. If the AI provider is down, the API returns a clear 503 error.

**Daily pipeline digest.** Lists deals at risk with their next best action, tasks due today and overdue, deals expected to close this week, and grade-A leads. It is built from data, not generated by the AI. It is sent at 03:00 UTC to channels routed for `crm.daily_digest`, and can also be previewed or sent on demand.

**Notification dispatch.** Notification channels configured in Settings now actually deliver:
- Slack incoming webhooks (only `hooks.slack.com` URLs are accepted);
- generic webhooks, signed with an `X-Veska-Signature` header when a secret is set;
- email.

Every event also creates an in-app notification. Events so far: `crm.daily_digest` and `crm.hot_lead`.

**Assignment rules and territories.**
- Rules are evaluated by priority. Each has conditions on country, region, city, industry, employee count, source, title, email domain, company, tags or lifecycle stage, using is, is not, any of, contains, ends with, at least, at most and is set.
- The first matching rule assigns the next owner from its pool. The pool rotates with one atomic update, so simultaneous leads still split evenly.
- Rules apply to new contacts created without an owner, and to web-form leads when the form has no owner pool of its own. *Assign unassigned contacts now* covers imports. Open deals without an owner follow their contact.
- Contacts gain `country` and `region` fields.

**Score-change triggers.** Every grade change after a contact's first scoring triggers the `lead_grade_changed` workflow. A lead that reaches grade A also sends a `crm.hot_lead` alert.

**Customer price lists on quotes.**
- A company can be put on a price list. A quote uses the price list given explicitly, else the company's, else the tenant's default list that is currently in date.
- For each catalog item without a typed price, the most specific entry wins: a product-specific quantity break, then an entry for all products, then the list's percentage adjustment. A typed unit price always wins.
- The catalog picker shows the customer's price next to the list price.

**AI tools:** `draft_follow_up_email`, `summarize_account`, `log_meeting_notes`, `get_pipeline_digest`.

## Next, in priority order

1. **Two-way mailbox sync**: Gmail and IMAP sync of sent and received mail onto the timeline.
2. **Quote PDFs** through document templates.
3. **Calendar sync for the scheduler**: read Google Calendar busy times so personal events also block slots.
4. **Calling**: click to call, call logging and recording transcripts through a telephony plugin (meeting-notes extraction already handles the transcript).
5. **Send AI drafts from Veska** with tracking, instead of copying to a mail app.
6. **Forecast categories and quotas** per rep, with attainment in the digest.

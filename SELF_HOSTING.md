# Self-hosting Veska

This guide covers everything you need to run Veska on your own infrastructure.

## Prerequisites

- **Docker 24+** and **Docker Compose v2**
- **Node.js 22+** and **pnpm 9+** (for local development only)
- An **Anthropic API key** (for the AI configuration and action agents)
- Optional: a **Slack app**, **Twilio** WhatsApp sender or **Telegram** bot, to use Veska from chat

## Quick start — prebuilt images (recommended)

The fastest path to a running Veska instance. No Node, no source checkout, just Docker:

```bash
mkdir veska && cd veska
curl -fsSL https://raw.githubusercontent.com/arunrajiah/veska/main/docker-compose.standalone.yml -o docker-compose.yml

# Configure: create a .env file next to the compose file and set at minimum:
#   ANTHROPIC_API_KEY=sk-ant-...        (or LLM_PROVIDER=ollama for local models)
#   MAGIC_LINK_SECRET=<openssl rand -hex 32>
#   SETTINGS_ENCRYPTION_KEY=<openssl rand -hex 16>
#   POSTGRES_PASSWORD=<random string>
#   POSTGRES_APP_PASSWORD=<random string>

docker compose up -d
```

Migrations run automatically before the API starts. Visit http://localhost:3000 and create your company and the first admin account. Images are published to GHCR for amd64 and arm64 on every push to `main` and every release; pin a release by setting `VESKA_TAG=v0.1.0` in `.env`.

## Quick start — build from source

Use this when you want to run modified code:

```bash
git clone https://github.com/arunrajiah/veska.git
cd veska

# 1. Configure environment
cp .env.example .env
#    Edit .env and set at minimum:
#    - ANTHROPIC_API_KEY
#    - MAGIC_LINK_SECRET (openssl rand -hex 32)
#    - SETTINGS_ENCRYPTION_KEY (openssl rand -hex 16)

# 2. Build and start all services
docker compose up -d

# 3. Run database migrations
docker compose exec api node packages/core/dist/db/migrate.js

# 4. Open the admin UI and create the first admin account
open http://localhost:3000
```

## Deployment targets

### Bare VPS (Ubuntu 22.04+)

```bash
# Install Docker
curl -fsSL https://get.docker.com | sh

# Fetch the standalone compose file (prebuilt images) and configure
mkdir -p /opt/veska && cd /opt/veska
curl -fsSL https://raw.githubusercontent.com/arunrajiah/veska/main/docker-compose.standalone.yml -o docker-compose.yml
# Create .env with the secrets listed in the quick start above

# Start
docker compose up -d
```

To build from source on the VPS instead, clone the repo and use `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d`.

One-click deploy templates (Railway, Fly.io, Helm) are planned — see [ROADMAP.md](ROADMAP.md). Contributions welcome.

## Environment variables

See [.env.example](.env.example) for the full list with descriptions. Minimum required:

| Variable | Description |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis connection string |
| `ANTHROPIC_API_KEY` | Anthropic API key for AI agents |
| `MAGIC_LINK_SECRET` | 32+ char secret for signing login links. The API does not start in production without it |
| `SETTINGS_ENCRYPTION_KEY` | 32 random characters that encrypt saved mail and chat credentials. Keep it: changing it makes them unreadable |
| `CAMPAIGN_EMAILS_PER_MINUTE` | Emails a minute for each campaign, 60 by default |
| `API_PUBLIC_URL` | Public https address of the API. Needed for links in campaigns and surveys, and for WhatsApp, Telegram, inbound email and Slack and plugin webhooks |
| `ADMIN_BASE_URL` | Address people open the admin at. Used in emails and as the return address when a plugin signs in (`<address>/oauth/callback`). Default `http://localhost:3000` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional. Sign-in with Google for mailboxes and calendars |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT` | Optional. Sign-in with Microsoft for mailboxes and calendars |
| `ALLOW_CUSTOM_PLUGINS` | `true` lets admins upload plugins that are not part of Veska. Only for code you trust fully |

## First login and inviting people

The first visit asks for a company name and an admin account. After that, sign-up is closed: invite people from **Team**. Set `ALLOW_SIGNUP=true` only if strangers may create their own company on your server.

Invitations and password resets are sent by email, so save your SMTP details under **Settings** first.

## Upgrading to automatic accounting

`pnpm db:migrate` posts your existing invoices, payments, expenses and payroll to the ledger once. Back up the database first, then check **Finance > Accounting** and compare the profit and loss with your own books.

## Connecting plugins

Open **Plugins**, add one and follow the steps shown. Stripe and Shopify need the webhook address on that page. Xero, QuickBooks and Google Calendar need an app in their developer pages with the redirect address shown there.

## Google and Microsoft sign-in

This lets people connect their own mailbox (**CRM > Mailbox**) and calendar (**CRM > Scheduler**) by signing in. Without it, mailboxes that accept app passwords and private calendar addresses (iCal) still work. Outlook.com and Microsoft 365 mailboxes need it.

The redirect address for both is `<ADMIN_BASE_URL>/oauth/callback`. Restart the API after setting the variables.

**Google.** In the Google Cloud console, create a project, enable the Google Calendar API and create an OAuth client of type *Web application*. Add these scopes to the consent screen: `https://mail.google.com/`, `calendar.events` and `calendar.freebusy`. Reading mail is a restricted scope: if everyone is in your Google Workspace, set the audience to *Internal*. Otherwise Google asks for a review, and until then only the test users you list can connect and have to sign in again every 7 days.

**Microsoft.** In the Entra admin center, register an app with a *Web* redirect address and create a client secret. Add these delegated permissions: `IMAP.AccessAsUser.All` (Office 365 Exchange Online), and `Mail.Send` and `Calendars.ReadWrite` (Microsoft Graph). IMAP must be allowed for the mailbox. Secrets expire, so note the date.

## Importing bank statements

Open **Finance > Bank**, add an account with its balance on the first day you want to import, and upload a CSV, OFX, QFX or CAMT.053 file. The opening balance is posted against Owner's equity if the books show something else for that day.

## Calling

Calls run through your own Twilio account, which charges for the number and for each minute.

1. Buy a phone number with voice in Twilio, and make sure `API_PUBLIC_URL` is the public https address of the API.
2. Open **CRM > Calls**, choose **Set up calling**, and enter the account SID, auth token and number.
3. Each person saves their own phone number on the same page. The **Call** button on a contact or deal rings that phone first.

Turning on incoming calls replaces the voice webhook that is set on the number in Twilio.

Recording is off by default. When it is on, the other person hears a notice first. Many places require consent to record, so check the law where you and your customers are.

For transcripts, summaries and follow-up tasks, set `TRANSCRIPTION_BASE_URL` to a service with the OpenAI `/audio/transcriptions` API, plus `TRANSCRIPTION_API_KEY` and `TRANSCRIPTION_MODEL` if it needs them. Recordings are sent to that service. A Whisper server on your own machine works too.

## Website chat

Open **CRM > Website chat > Setup**, describe what the AI may tell visitors, and paste the line of code into your website. It needs `API_PUBLIC_URL` too. Choose only knowledge base categories that the public may read. If your website sends a Content-Security-Policy header, allow the address of the API in `script-src` and `frame-src`. Chats of visitors who never leave contact details are deleted after 90 days without a message.

## Email campaigns and surveys

Campaigns, surveys and sequences use the outgoing email account under **Settings**. The links in them need `API_PUBLIC_URL` to be a public https address.

- Set up SPF, DKIM and DMARC for your sending domain. Gmail and Yahoo reject bulk email without them.
- Failure reports for addresses that do not work go to the sender address. Connect that mailbox under **CRM > Mailbox**, and Veska reads them and stops writing to those addresses.
- Veska sends 60 emails a minute per campaign. Set `CAMPAIGN_EMAILS_PER_MINUTE` to the limit of your mail provider. Normal mailboxes such as Gmail allow only a few hundred emails a day, so use a provider made for bulk email for larger lists.

## Connecting chat channels

Set `API_PUBLIC_URL`, then open **Channels > Chat channels**. Each channel shows its setup steps and its own webhook address.

- **Slack**: bot token and signing secret. Add an app-level token to use Socket Mode, which needs no public address.
- **WhatsApp**: Twilio account SID, auth token and sender number.
- **Telegram**: bot token from @BotFather. Veska registers the webhook itself.
- **Email**: point your provider's inbound webhook at the address shown.

Team members choose **Link my account** and send the code from their chat app. The assistant then answers them there with the same permissions they have in Veska. On WhatsApp, Telegram and email, messages from anyone else become support tickets.

Behind a reverse proxy, make sure it sets `X-Forwarded-For`. Sign-in limits are counted per address.

## Database roles and row-level security

Veska ships row-level security policies that pin every tenant-scoped query to the
tenant on the request's session. They are enforced only when request-scoped queries
run as a non-superuser, so the API uses two connections:

- `DATABASE_URL` — privileged role. Migrations, seeding, auth, and background workers.
- `DATABASE_APP_URL` — non-superuser role for request-scoped queries. In Docker this
  role (`veska_app`) is created automatically on first start by
  `docker/initdb/01-app-role.sh`; set `POSTGRES_APP_PASSWORD` to override its default
  password and update `DATABASE_APP_URL` to match.

If `DATABASE_APP_URL` is unset the API falls back to `DATABASE_URL` and behaves as
before, with isolation enforced by the application layer only.

## Upgrades

Prebuilt images (standalone compose): migrations run automatically on every `up`.

```bash
docker compose pull
docker compose up -d
```

Source checkout:

```bash
git pull origin main
docker compose up -d --build
docker compose exec api node packages/core/dist/db/migrate.js
```

Migrations are always forward-only and safe to run on a live instance.

## Data & backups

Veska stores all data in PostgreSQL. Back up your database regularly:

```bash
# Example: pg_dump to S3
docker compose exec postgres pg_dump -U veska veska | \
  aws s3 cp - s3://your-bucket/veska-$(date +%Y%m%d).sql
```

## Security hardening

For production deployments:

1. **Never expose the Postgres or Redis ports publicly.** Use internal networking.
2. **Run behind a TLS-terminating reverse proxy** (Caddy, nginx, Traefik).
3. **Rotate `MAGIC_LINK_SECRET` periodically.** Existing links stop working. Set `SETTINGS_ENCRYPTION_KEY` first, or saved mail and chat credentials become unreadable too.
4. **Use a secrets manager** (Vault, AWS Secrets Manager, Doppler) for credentials instead of `.env` files.
5. **Enable Postgres RLS** — it is enabled by default in the migration; do not disable it.

## Getting help

- [GitHub Discussions](https://github.com/arunrajiah/veska/discussions) — community support
- [GitHub Issues](https://github.com/arunrajiah/veska/issues) — bug reports

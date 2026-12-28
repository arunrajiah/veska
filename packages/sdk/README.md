# @veska/sdk

TypeScript SDK for building plugins on the [Veska](https://github.com/arunrajiah/veska) platform.

## Install

```bash
npm install @veska/sdk
# or
pnpm add @veska/sdk
```

## Usage

```ts
import type { RecordEvent, VeskaPluginContext } from '@veska/sdk';

// Listed in the manifest as  "events": { "Invoice.paid": "onInvoicePaid" }
export async function onInvoicePaid(
  { record }: RecordEvent<{ number?: string; total?: number }>,
  ctx: VeskaPluginContext<{ apiKey: string }>,
): Promise<void> {
  // A run can be repeated after a failure, so remember what is already done.
  if (await ctx.storage.get(`sent:${record.id}`)) return;

  const res = await fetch('https://api.example.com/payments', {
    method: 'POST',
    headers: { authorization: `Bearer ${ctx.config.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ number: record.data.number, total: record.data.total }),
  });
  if (!res.ok) throw new Error(`example.com answered ${res.status}`); // tried again later

  await ctx.storage.set(`sent:${record.id}`, true);
  await ctx.audit.log('payment.sent', { invoiceId: record.id });
}
```

`fetch` only reaches the hosts in the manifest's `networkWhitelist`.

## Scaffold a plugin

```bash
npx @veska/cli create-plugin my-plugin
```

## API

### `VeskaPluginContext`

Injected into every plugin handler. Provides safe, tenant-scoped access to the platform.

| Property | Description |
|---|---|
| `ctx.tenantId` | The tenant this execution is scoped to |
| `ctx.pluginId` | This plugin's own ID |
| `ctx.config` | The settings from the manifest's `config`. With `oauth`, `accessToken` is always a fresh one |
| `ctx.storage.get(key)` / `set(key, value)` | Remembers small values between runs |
| `ctx.entities.find(query)` | Query entity records |
| `ctx.entities.findOne(type, id)` | Fetch a single entity |
| `ctx.entities.create(mutation)` | Create an entity record |
| `ctx.entities.update(type, id, data)` | Update an entity record |
| `ctx.entities.delete(type, id)` | Delete an entity record |
| `ctx.workflows.trigger(event, context?)` | Start the workflows listening for this CRM event |
| `ctx.channels.send(msg)` | Send a message via Slack/WhatsApp/Email |
| `ctx.audit.log(action, details?)` | Write to the audit log |

### `PluginManifestSchema`

Zod schema for validating `manifest.json`. The parts that make a plugin run:

| Field | Description |
|---|---|
| `config` | Settings the admin fills in: `text`, `secret` or `select`. Secrets are stored encrypted |
| `events` | Record changes to run on, for example `"Invoice.paid": "onInvoicePaid"` |
| `inbound` | Webhooks from the other service: how they are signed, and which handler gets which event |
| `oauth` | Sign-in addresses and scopes. Veska keeps the tokens and refreshes them |
| `networkWhitelist` | The only hosts the plugin can call |

The [official plugins](../../plugins/official) show each of these in use.

## License

Apache 2.0

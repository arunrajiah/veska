'use client';

import { apiFetch } from '@/lib/api-client';
import { useState } from 'react';
import { X, Globe, Hash, Mail } from 'lucide-react';
import type { NotifChannel } from './page.js';
import { errorText } from '../settings/_errors';

const CHANNEL_TYPES = [
  { value: 'slack', label: 'Slack', Icon: Hash },
  { value: 'email', label: 'Email', Icon: Mail },
  { value: 'webhook', label: 'Webhook', Icon: Globe },
] as const;

interface FieldProps {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}

function Field({ label, required, children }: FieldProps) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      {children}
    </div>
  );
}

const inputClass =
  'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900 focus:border-transparent';
interface ConfigProps {
  type: NotifChannel['type'];
  config: Record<string, string>;
  onChange: (key: string, value: string) => void;
}

function ConfigFields({ type, config, onChange }: ConfigProps) {
  if (type === 'slack') {
    return (
      <Field label="Slack incoming webhook URL" required>
        <input
          type="url"
          required
          pattern="https://hooks\.slack\.com/.*"
          title="The address starts with https://hooks.slack.com/"
          value={config.webhookUrl ?? ''}
          onChange={(e) => onChange('webhookUrl', e.target.value)}
          placeholder="https://hooks.slack.com/services/..."
          className={inputClass}
        />
      </Field>
    );
  }
  if (type === 'email') {
    return (
      <Field label="Send to" required>
        <input
          type="email"
          multiple
          required
          value={config.recipients ?? ''}
          onChange={(e) => onChange('recipients', e.target.value)}
          placeholder="team@example.com, sales@example.com"
          className={inputClass}
        />
      </Field>
    );
  }
  if (type === 'webhook') {
    return (
      <>
        <Field label="Webhook URL" required>
          <input
            type="url"
            required
            value={config.webhookUrl ?? ''}
            onChange={(e) => onChange('webhookUrl', e.target.value)}
            placeholder="https://example.com/hooks/veska"
            className={inputClass}
          />
        </Field>
        <Field label="Signing secret (optional)">
          <input
            type="password"
            autoComplete="off"
            value={config.webhookSecret ?? ''}
            onChange={(e) => onChange('webhookSecret', e.target.value)}
            className={inputClass}
          />
        </Field>
      </>
    );
  }
  return <p className="text-sm text-gray-500">Notifications cannot be sent to this type of channel.</p>;
}

/** The settings as text fields. Addresses are stored as a list and shown separated by commas. */
function toFields(config: Record<string, unknown> = {}): Record<string, string> {
  const fields: Record<string, string> = {};
  const recipients = [config['recipients'] ?? config['email'] ?? config['to'] ?? []].flat();
  if (recipients.length) fields.recipients = recipients.join(', ');
  const url = config['webhookUrl'] ?? config['url'];
  if (url) fields.webhookUrl = String(url);
  if (config['webhookSecret']) fields.webhookSecret = String(config['webhookSecret']);
  return fields;
}

function toConfig(type: string, fields: Record<string, string>): Record<string, unknown> {
  if (type === 'email') {
    return { recipients: (fields.recipients ?? '').split(',').map((e) => e.trim()).filter(Boolean) };
  }
  if (type === 'webhook') return { webhookUrl: fields.webhookUrl, webhookSecret: fields.webhookSecret ?? '' };
  return { webhookUrl: fields.webhookUrl };
}

interface Props {
  mode: 'add' | 'edit';
  channel?: NotifChannel;
  onClose: () => void;
  onSaved: (channel: NotifChannel) => void;
}

export function ChannelModal({ mode, channel, onClose, onSaved }: Props) {
  const [type, setType] = useState<NotifChannel['type']>(channel?.type ?? 'slack');
  const [name, setName] = useState(channel?.name ?? '');
  const [config, setConfig] = useState(toFields(channel?.config));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function handleConfigChange(key: string, value: string) {
    setConfig((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('Name is required.');
      return;
    }
    setSaving(true);
    setError('');

    try {
      const saved =
        mode === 'add'
          ? await apiFetch<NotifChannel>('/notification-channels/channels', {
              method: 'POST',
              body: JSON.stringify({ type, name: name.trim(), config: toConfig(type, config), enabled: true }),
            })
          : await apiFetch<NotifChannel>(`/notification-channels/channels/${channel!.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ name: name.trim(), config: toConfig(type, config) }),
            });
      onSaved(saved);
    } catch (err) {
      setError(errorText(err, 'Could not save the channel.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <h2 className="text-base font-semibold text-gray-900">
            {mode === 'add' ? 'Connect a Channel' : 'Edit Channel'}
          </h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="px-6 py-5 space-y-4">
          {/* Type selector (only for add) */}
          {mode === 'add' && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Channel Type <span className="text-red-500">*</span>
              </label>
              <div className="grid grid-cols-3 gap-2">
                {CHANNEL_TYPES.map(({ value, label, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => {
                      setType(value);
                      setConfig({});
                    }}
                    className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border-2 text-xs font-medium transition-colors ${
                      type === value
                        ? 'border-gray-900 bg-gray-50 text-gray-900'
                        : 'border-gray-200 text-gray-500 hover:border-gray-300'
                    }`}
                  >
                    <Icon size={18} />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Name */}
          <Field label="Channel Name" required>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                type === 'slack' ? 'Slack #general' : type === 'email' ? 'Sales team' : 'My webhook'
              }
              className={inputClass}
            />
          </Field>

          {/* Dynamic config fields */}
          <ConfigFields type={type} config={config} onChange={handleConfigChange} />

          {error && (
            <p className="text-sm text-red-600 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">
              {error}
            </p>
          )}

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="text-sm border border-gray-200 text-gray-600 px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="text-sm bg-gray-900 text-white px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors disabled:opacity-50"
            >
              {saving ? 'Saving…' : mode === 'add' ? 'Connect' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

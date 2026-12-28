'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  X,
  MapPin,
  Users,
  Clock,
  CalendarDays,
} from 'lucide-react';

import { currentIdentityId } from '@/lib/api-client';
import { callApi, messageOf, nameFor, personName, type Person } from '../service-desk/_api';

// ─── Types ────────────────────────────────────────────────────────────────────

interface CalendarEvent {
  id: string;
  title: string;
  type: string;
  status: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  location: string | null;
  meetingUrl: string | null;
  description: string | null;
  organizerId: string;
  maxAttendees: number | null;
  attendeeCount?: string;
}

interface Attendee {
  userId: string;
  userName: string | null;
  userEmail: string | null;
  status: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const EVENT_TYPE_COLORS: Record<string, { pill: string; dot: string }> = {
  meeting: { pill: 'bg-blue-100 text-blue-700', dot: 'bg-blue-500' },
  training: { pill: 'bg-purple-100 text-purple-700', dot: 'bg-purple-500' },
  social: { pill: 'bg-green-100 text-green-700', dot: 'bg-green-500' },
  announcement: { pill: 'bg-amber-100 text-amber-700', dot: 'bg-amber-500' },
  holiday: { pill: 'bg-red-100 text-red-700', dot: 'bg-red-500' },
  general: { pill: 'bg-gray-100 text-gray-600', dot: 'bg-gray-400' },
};

const DEFAULT_TYPE_COLORS: { pill: string; dot: string } = {
  pill: 'bg-gray-100 text-gray-600',
  dot: 'bg-gray-400',
};

function typeColors(type?: string): { pill: string; dot: string } {
  return (
    EVENT_TYPE_COLORS[type ?? 'general'] ?? EVENT_TYPE_COLORS['general'] ?? DEFAULT_TYPE_COLORS
  );
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const DAYS_OF_WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function firstDayOfWeek(year: number, month: number): number {
  // 0=Mon…6=Sun
  const d = new Date(year, month, 1).getDay();
  return (d + 6) % 7;
}

function formatTime(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

// An all-day event is stored as midnight UTC of its calendar dates, so it stays on the
// same day whatever time zone it is read in. Timed events are shown in local time.
function formatDate(dateStr: string, allDay: boolean): string {
  return new Date(dateStr).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(allDay ? { timeZone: 'UTC' } : {}),
  });
}

function dayOf(dateStr: string, allDay: boolean): string {
  const d = new Date(dateStr);
  return allDay ? d.toISOString().slice(0, 10) : isoDate(d.getFullYear(), d.getMonth(), d.getDate());
}

function timeOf(dateStr: string): string {
  const d = new Date(dateStr);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// ─── New Event Slide-over ─────────────────────────────────────────────────────

interface EventFormProps {
  event: CalendarEvent | null;
  onClose: () => void;
  onSaved: () => void;
}

const BLANK_EVENT = {
  title: '',
  type: 'meeting',
  startDate: '',
  startTime: '',
  endDate: '',
  endTime: '',
  allDay: false,
  location: '',
  meetingUrl: '',
  maxAttendees: '',
  description: '',
};

function EventForm({ event, onClose, onSaved }: EventFormProps) {
  const [form, setForm] = useState(
    event
      ? {
          title: event.title,
          type: event.type,
          startDate: dayOf(event.startAt, event.allDay),
          startTime: event.allDay ? '' : timeOf(event.startAt),
          endDate: dayOf(event.endAt, event.allDay),
          endTime: event.allDay ? '' : timeOf(event.endAt),
          allDay: event.allDay,
          location: event.location ?? '',
          meetingUrl: event.meetingUrl ?? '',
          maxAttendees: event.maxAttendees ? String(event.maxAttendees) : '',
          description: event.description ?? '',
        }
      : BLANK_EVENT,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function set(field: string, value: string | boolean) {
    setForm((p) => ({ ...p, [field]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) {
      setError('Title is required');
      return;
    }
    if (!form.startDate || (!form.allDay && !form.startTime)) {
      setError(form.allDay ? 'Start date is required' : 'Start date and time are required');
      return;
    }
    const endDate = form.endDate || form.startDate;
    let startAt: string;
    let endAt: string;
    if (form.allDay) {
      startAt = `${form.startDate}T00:00:00.000Z`;
      endAt = `${endDate}T00:00:00.000Z`;
    } else {
      const start = new Date(`${form.startDate}T${form.startTime}:00`);
      // Without an end time the event lasts an hour
      const end = form.endTime
        ? new Date(`${endDate}T${form.endTime}:00`)
        : new Date(start.getTime() + 60 * 60 * 1000);
      startAt = start.toISOString();
      endAt = end.toISOString();
    }
    setSaving(true);
    setError('');
    try {
      const body = {
        title: form.title,
        type: form.type,
        startAt,
        endAt,
        allDay: form.allDay,
        location: form.location || null,
        meetingUrl: form.meetingUrl || null,
        maxAttendees: form.maxAttendees ? parseInt(form.maxAttendees) : null,
        description: form.description || null,
      };
      if (event) await callApi(`/events/${event.id}`, 'PUT', body);
      else await callApi('/events', 'POST', { ...body, organizerId: currentIdentityId() ?? '' });
      onSaved();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex">
      <div className="flex-1 bg-black/40" onClick={onClose} />
      <div className="w-[480px] bg-white h-full overflow-y-auto flex flex-col shadow-2xl">
        <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900">{event ? 'Edit Event' : 'New Event'}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 transition-colors">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 p-6 space-y-4">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Title *</label>
            <input
              type="text"
              value={form.title}
              onChange={(e) => set('title', e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
              placeholder="Event title"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Type</label>
            <select
              value={form.type}
              onChange={(e) => set('type', e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
            >
              <option value="meeting">Meeting</option>
              <option value="training">Training</option>
              <option value="social">Social</option>
              <option value="announcement">Announcement</option>
              <option value="holiday">Holiday</option>
              <option value="general">General</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="allDay"
              checked={form.allDay}
              onChange={(e) => set('allDay', e.target.checked)}
              className="w-4 h-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
            />
            <label htmlFor="allDay" className="text-sm text-gray-700">
              All day
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">Start date *</label>
              <input
                type="date"
                value={form.startDate}
                onChange={(e) => set('startDate', e.target.value)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            {!form.allDay && (
              <div>
                <label className="block text-xs text-gray-500 mb-1">Start time</label>
                <input
                  type="time"
                  value={form.startTime}
                  onChange={(e) => set('startTime', e.target.value)}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
                />
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">End date</label>
              <input
                type="date"
                value={form.endDate}
                onChange={(e) => set('endDate', e.target.value)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            {!form.allDay && (
              <div>
                <label className="block text-xs text-gray-500 mb-1">End time</label>
                <input
                  type="time"
                  value={form.endTime}
                  onChange={(e) => set('endTime', e.target.value)}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
                />
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Location</label>
            <input
              type="text"
              value={form.location}
              onChange={(e) => set('location', e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
              placeholder="Conference room, office, etc."
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Meeting URL</label>
            <input
              type="url"
              value={form.meetingUrl}
              onChange={(e) => set('meetingUrl', e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
              placeholder="https://meet.example.com/..."
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Max attendees</label>
            <input
              type="number"
              value={form.maxAttendees}
              onChange={(e) => set('maxAttendees', e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
              placeholder="Leave blank for unlimited"
              min="1"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Description</label>
            <textarea
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900 resize-none"
              rows={3}
              placeholder="Event description…"
            />
          </div>
          {error && <p className="text-sm text-red-500">{error}</p>}
          <div className="flex gap-2 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-gray-700 transition-colors disabled:opacity-50"
            >
              {saving ? 'Saving…' : event ? 'Save changes' : 'Create event'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Event Detail Modal ───────────────────────────────────────────────────────

function EventDetailModal({
  event,
  people,
  onClose,
  onChanged,
}: {
  event: CalendarEvent;
  people: Person[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  const [rsvping, setRsvping] = useState(false);
  const [error, setError] = useState('');
  const colors = typeColors(event.type);
  const me = currentIdentityId();
  const myAttendee = attendees.find((a) => a.userId === me);

  const loadAttendees = useCallback(async () => {
    try {
      const full = await callApi<{ attendees: Attendee[] }>(`/events/${event.id}`);
      setAttendees(full.attendees);
    } catch (err) {
      setError(messageOf(err));
    }
  }, [event.id]);

  useEffect(() => {
    void loadAttendees();
  }, [loadAttendees]);

  async function handleRsvp(status: string) {
    if (!me) return;
    setRsvping(true);
    setError('');
    try {
      if (!myAttendee) {
        const person = people.find((p) => p.identityId === me);
        await callApi(`/events/${event.id}/attendees`, 'POST', {
          userId: me,
          userName: person ? personName(person) : null,
          userEmail: person?.email ?? null,
        });
      }
      await callApi(`/events/${event.id}/attendees/${me}/rsvp`, 'PUT', { status });
      onChanged();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      await loadAttendees();
      setRsvping(false);
    }
  }

  const RSVP_BADGE: Record<string, string> = {
    accepted: 'bg-green-100 text-green-700',
    declined: 'bg-red-100 text-red-700',
    tentative: 'bg-amber-100 text-amber-700',
    invited: 'bg-gray-100 text-gray-500',
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-white rounded-xl shadow-2xl w-[560px] max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-gray-100 flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-medium capitalize ${colors.pill}`}
              >
                {event.type}
              </span>
              {event.status === 'cancelled' && (
                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700">
                  Cancelled
                </span>
              )}
            </div>
            <h2 className="text-base font-semibold text-gray-900">{event.title}</h2>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 transition-colors mt-1"
          >
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          <div className="flex items-start gap-3">
            <Clock size={15} className="text-gray-400 mt-0.5 flex-shrink-0" />
            <div className="text-sm text-gray-700">
              <p>{formatDate(event.startAt, event.allDay)}</p>
              {dayOf(event.endAt, event.allDay) !== dayOf(event.startAt, event.allDay) && (
                <p className="text-gray-500">to {formatDate(event.endAt, event.allDay)}</p>
              )}
              <p className="text-xs text-gray-400 mt-0.5">
                {event.allDay
                  ? 'All day'
                  : `${formatTime(event.startAt)} to ${formatTime(event.endAt)}`}
              </p>
            </div>
          </div>
          {event.location && (
            <div className="flex items-start gap-3">
              <MapPin size={15} className="text-gray-400 mt-0.5 flex-shrink-0" />
              <p className="text-sm text-gray-700">{event.location}</p>
            </div>
          )}
          {event.meetingUrl && (
            <div className="flex items-start gap-3">
              <CalendarDays size={15} className="text-gray-400 mt-0.5 flex-shrink-0" />
              <a
                href={event.meetingUrl}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-indigo-600 hover:underline truncate"
              >
                {event.meetingUrl}
              </a>
            </div>
          )}
          <div className="flex items-start gap-3">
            <Users size={15} className="text-gray-400 mt-0.5 flex-shrink-0" />
            <p className="text-sm text-gray-700">
              Organized by <span className="font-medium">{nameFor(people, event.organizerId)}</span>
            </p>
          </div>
          {event.description && (
            <p className="text-sm text-gray-600 bg-gray-50 rounded-lg px-3 py-2">
              {event.description}
            </p>
          )}

          {/* Attendees */}
          {attendees.length > 0 && (
            <div>
              <p className="text-xs font-medium text-gray-500 mb-2 uppercase tracking-wider">
                Attendees ({attendees.length})
              </p>
              <div className="space-y-1">
                {attendees.map((a) => (
                  <div
                    key={a.userId}
                    className="flex items-center justify-between py-1.5 px-3 rounded-lg hover:bg-gray-50"
                  >
                    <div className="flex items-center gap-2">
                      <div className="w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 text-xs font-medium flex items-center justify-center">
                        {(a.userName ?? a.userEmail ?? '?')[0]?.toUpperCase()}
                      </div>
                      <span className="text-sm text-gray-700">{a.userName ?? a.userEmail ?? nameFor(people, a.userId)}</span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-medium capitalize ${RSVP_BADGE[a.status] ?? RSVP_BADGE.invited}`}
                    >
                      {a.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}

          {/* RSVP buttons */}
          <div className={event.status === 'cancelled' ? 'hidden' : ''}>
            <p className="text-xs font-medium text-gray-500 mb-2 uppercase tracking-wider">
              Your RSVP
            </p>
            <div className="flex gap-2">
              {(['accepted', 'declined', 'tentative'] as const).map((status) => (
                <button
                  key={status}
                  onClick={() => void handleRsvp(status)}
                  disabled={rsvping}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors disabled:opacity-50 capitalize ${
                    myAttendee?.status === status
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {status}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Events List Tab ──────────────────────────────────────────────────────────

function EventsList({
  people,
  version,
  onEdit,
  onChanged,
}: {
  people: Person[];
  version: number;
  onEdit: (ev: CalendarEvent) => void;
  onChanged: () => void;
}) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [error, setError] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);

  const fetchEvents = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (fromDate) params.set('from', new Date(`${fromDate}T00:00:00`).toISOString());
      if (toDate) params.set('to', new Date(`${toDate}T23:59:59`).toISOString());
      if (typeFilter !== 'all') params.set('type', typeFilter);
      setEvents(await callApi<CalendarEvent[]>(`/events?${params.toString()}`));
      setError('');
    } catch (err) {
      setEvents([]);
      setError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, typeFilter]);

  useEffect(() => {
    void fetchEvents();
  }, [fetchEvents, version]);

  async function cancelEvent(ev: CalendarEvent) {
    if (!confirm(`Cancel "${ev.title}"?`)) return;
    try {
      await callApi(`/events/${ev.id}/cancel`, 'PUT');
      onChanged();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  const STATUS_BADGE: Record<string, string> = {
    scheduled: 'bg-green-100 text-green-700',
    cancelled: 'bg-red-100 text-red-700',
  };

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="flex flex-wrap gap-3 bg-white border border-gray-200 rounded-xl px-4 py-3">
        <div>
          <label className="block text-xs text-gray-500 mb-1">From</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
          />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">To</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
          />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Type</label>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
          >
            <option value="all">All types</option>
            <option value="meeting">Meeting</option>
            <option value="training">Training</option>
            <option value="social">Social</option>
            <option value="announcement">Announcement</option>
            <option value="holiday">Holiday</option>
            <option value="general">General</option>
          </select>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-16 bg-white border border-gray-200 rounded-xl">
          <div className="w-6 h-6 border-2 border-gray-300 border-t-gray-900 rounded-full animate-spin" />
        </div>
      ) : events.length === 0 ? (!error && (
        <div className="flex flex-col items-center py-20 text-center bg-white border border-gray-200 rounded-xl">
          <CalendarDays size={40} className="text-gray-300 mb-4" />
          <p className="text-sm font-medium text-gray-500">No events found</p>
          <p className="text-xs text-gray-400 mt-1">Try adjusting the date range or type filter.</p>
        </div>
      )) : (
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100">
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Title</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Type</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                    Date / Time
                  </th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                    Location
                  </th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                    Organizer
                  </th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                    Attendees
                  </th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Status</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => {
                  const colors = typeColors(ev.type);
                  return (
                    <tr
                      key={ev.id}
                      className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50"
                    >
                      <td className="px-4 py-3 font-medium text-gray-900">{ev.title}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium capitalize ${colors.pill}`}
                        >
                          {ev.type}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-600">
                        <div>{formatDate(ev.startAt, ev.allDay)}</div>
                        <div className="text-gray-400">
                          {ev.allDay ? 'All day' : formatTime(ev.startAt)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-500">{ev.location ?? '-'}</td>
                      <td className="px-4 py-3 text-xs text-gray-500">{nameFor(people, ev.organizerId)}</td>
                      <td className="px-4 py-3 text-xs text-gray-500">
                        {Number(ev.attendeeCount ?? 0)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium capitalize ${STATUS_BADGE[ev.status] ?? STATUS_BADGE.scheduled}`}
                        >
                          {ev.status}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => setSelectedEvent(ev)}
                            className="px-2.5 py-1 rounded-lg text-xs font-medium text-indigo-600 bg-indigo-50 hover:bg-indigo-100 transition-colors"
                          >
                            View
                          </button>
                          {ev.status !== 'cancelled' && (
                            <>
                              <button
                                onClick={() => onEdit(ev)}
                                className="px-2.5 py-1 rounded-lg text-xs font-medium text-gray-600 bg-gray-100 hover:bg-gray-200 transition-colors"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => void cancelEvent(ev)}
                                className="px-2.5 py-1 rounded-lg text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 transition-colors"
                              >
                                Cancel
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selectedEvent && (
        <EventDetailModal
          event={selectedEvent}
          people={people}
          onClose={() => setSelectedEvent(null)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

// ─── Calendar Grid ────────────────────────────────────────────────────────────

function CalendarGrid({
  people,
  version,
  onChanged,
}: {
  people: Person[];
  version: number;
  onChanged: () => void;
}) {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth());
  const [calData, setCalData] = useState<Map<string, CalendarEvent[]>>(new Map());
  const [loading, setLoading] = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);

  const fetchCalendar = useCallback(async (y: number, m: number) => {
    setLoading(true);
    try {
      // A day either side, because all-day events are stored in UTC
      const from = new Date(y, m, 0).toISOString();
      const to = new Date(y, m + 1, 2).toISOString();
      const grouped = await callApi<Record<string, CalendarEvent[]>>(
        `/events/calendar?from=${from}&to=${to}`,
      );
      // The API groups by UTC start day; show each event on every local day it covers.
      const map = new Map<string, CalendarEvent[]>();
      const monthDays = Array.from({ length: daysInMonth(y, m) }, (_, i) => isoDate(y, m, i + 1));
      for (const ev of Object.values(grouped).flat()) {
        if (ev.status === 'cancelled') continue;
        const first = dayOf(ev.startAt, ev.allDay);
        const last = dayOf(ev.endAt, ev.allDay);
        for (const day of monthDays) {
          if (day >= first && day <= last) map.set(day, [...(map.get(day) ?? []), ev]);
        }
      }
      setCalData(map);
      setError('');
    } catch (err) {
      setCalData(new Map());
      setError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchCalendar(year, month);
  }, [year, month, version, fetchCalendar]);

  function prevMonth() {
    if (month === 0) {
      setYear((y) => y - 1);
      setMonth(11);
    } else setMonth((m) => m - 1);
  }
  function nextMonth() {
    if (month === 11) {
      setYear((y) => y + 1);
      setMonth(0);
    } else setMonth((m) => m + 1);
  }
  function goToday() {
    setYear(today.getFullYear());
    setMonth(today.getMonth());
  }

  const totalDays = daysInMonth(year, month);
  const startOffset = firstDayOfWeek(year, month);
  const todayStr = isoDate(today.getFullYear(), today.getMonth(), today.getDate());
  const selectedDayEvents = selectedDay ? (calData.get(selectedDay) ?? []) : [];

  return (
    <div className="flex gap-4">
      {/* Calendar panel */}
      <div className="flex-1">
        {/* Header row */}
        <div className="flex items-center gap-3 mb-4">
          <button
            onClick={prevMonth}
            className="p-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-100 transition-colors"
          >
            <ChevronLeft size={16} />
          </button>
          <span className="font-semibold text-gray-900 min-w-[140px] text-center">
            {MONTHS[month]} {year}
          </span>
          <button
            onClick={nextMonth}
            className="p-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-100 transition-colors"
          >
            <ChevronRight size={16} />
          </button>
          <button
            onClick={goToday}
            className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm text-gray-700 hover:bg-gray-100 transition-colors"
          >
            Today
          </button>
          {loading && (
            <div className="w-4 h-4 border-2 border-gray-300 border-t-gray-700 rounded-full animate-spin" />
          )}
        </div>

        {error && (
          <p role="alert" className="mb-3 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">
            Could not load the calendar: {error}
          </p>
        )}

        {/* Day of week header */}
        <div className="grid grid-cols-7 gap-px mb-1">
          {DAYS_OF_WEEK.map((d) => (
            <div key={d} className="text-center text-xs font-medium text-gray-400 py-1">
              {d}
            </div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="grid grid-cols-7 gap-px bg-gray-200 border border-gray-200 rounded-xl overflow-hidden">
          {/* Empty cells before month start */}
          {Array.from({ length: startOffset }).map((_, i) => (
            <div key={`empty-${i}`} className="bg-gray-50 min-h-[100px]" />
          ))}
          {/* Day cells */}
          {Array.from({ length: totalDays }).map((_, i) => {
            const day = i + 1;
            const dateStr = isoDate(year, month, day);
            const events = calData.get(dateStr) ?? [];
            const isToday = dateStr === todayStr;
            const isSelected = dateStr === selectedDay;

            return (
              <div
                key={dateStr}
                onClick={() => setSelectedDay(isSelected ? null : dateStr)}
                className={`bg-white min-h-[100px] p-2 cursor-pointer transition-colors ${
                  isSelected ? 'ring-2 ring-inset ring-indigo-400' : 'hover:bg-indigo-50/30'
                }`}
              >
                <div className="flex items-center justify-end mb-1">
                  <span
                    className={`text-xs font-medium w-6 h-6 flex items-center justify-center rounded-full ${
                      isToday ? 'bg-indigo-600 text-white' : 'text-gray-700'
                    }`}
                  >
                    {day}
                  </span>
                </div>
                <div className="space-y-0.5">
                  {events.slice(0, 3).map((ev) => {
                    const colors = typeColors(ev.type);
                    return (
                      <div
                        key={ev.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedEvent(ev);
                        }}
                        className={`px-1.5 py-0.5 rounded text-xs truncate cursor-pointer ${colors.pill} hover:opacity-80`}
                      >
                        {ev.title}
                      </div>
                    );
                  })}
                  {events.length > 3 && (
                    <div className="text-xs text-gray-400 px-1">+{events.length - 3} more</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Day detail panel */}
      {selectedDay && (
        <div className="w-72 flex-shrink-0 bg-white border border-gray-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
            <p className="text-sm font-semibold text-gray-900">
              {new Date(selectedDay + 'T12:00:00').toLocaleDateString('en-US', {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
              })}
            </p>
            <button
              onClick={() => setSelectedDay(null)}
              className="text-gray-400 hover:text-gray-700 transition-colors"
            >
              <X size={14} />
            </button>
          </div>
          <div className="p-4">
            {selectedDayEvents.length === 0 ? (
              <div className="text-center py-8">
                <CalendarDays size={28} className="text-gray-300 mx-auto mb-2" />
                <p className="text-xs text-gray-400">No events this day</p>
              </div>
            ) : (
              <div className="space-y-2">
                {selectedDayEvents.map((ev) => {
                  const colors = typeColors(ev.type);
                  return (
                    <div
                      key={ev.id}
                      onClick={() => setSelectedEvent(ev)}
                      className="p-3 rounded-lg border border-gray-100 hover:border-indigo-200 cursor-pointer transition-colors group"
                    >
                      <div className="flex items-start gap-2">
                        <div
                          className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${colors.dot}`}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-gray-900 truncate group-hover:text-indigo-700">
                            {ev.title}
                          </p>
                          <p className={`text-xs mt-0.5 capitalize ${colors.pill.split(' ')[1]}`}>
                            {ev.type}
                          </p>
                          {!ev.allDay && (
                            <p className="text-xs text-gray-400 mt-0.5">
                              {formatTime(ev.startAt)}
                            </p>
                          )}
                          {ev.location && (
                            <p className="text-xs text-gray-400 flex items-center gap-1 mt-0.5">
                              <MapPin size={10} /> {ev.location}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Event detail modal */}
      {selectedEvent && (
        <EventDetailModal
          event={selectedEvent}
          people={people}
          onClose={() => setSelectedEvent(null)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

// ─── CalendarClient ───────────────────────────────────────────────────────────

export function CalendarClient() {
  const [tab, setTab] = useState<'calendar' | 'events'>('calendar');
  // 'new', the event being edited, or null when the form is closed
  const [form, setForm] = useState<CalendarEvent | 'new' | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  // Raised after every change so the open tab loads again
  const [version, setVersion] = useState(0);
  const changed = () => setVersion((v) => v + 1);

  useEffect(() => {
    // Only used for names; without it the stored ids are shown
    callApi<{ users: Person[] }>('/users')
      .then((r) => setPeople(r.users))
      .catch(() => {});
  }, []);

  return (
    <div className="px-8 py-8 max-w-6xl">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Calendar</h1>
          <p className="text-sm text-gray-500 mt-1">
            Manage events, meetings, and company calendar.
          </p>
        </div>
        <button
          onClick={() => setForm('new')}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-gray-700 transition-colors"
        >
          <Plus size={15} /> New event
        </button>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 mb-6 border-b border-gray-200">
        {(
          [
            ['calendar', 'Calendar'],
            ['events', 'Events List'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px ${
              tab === key
                ? 'border-gray-900 text-gray-900'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'calendar' && <CalendarGrid people={people} version={version} onChanged={changed} />}
      {tab === 'events' && (
        <EventsList people={people} version={version} onEdit={setForm} onChanged={changed} />
      )}

      {form && (
        <EventForm
          event={form === 'new' ? null : form}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            changed();
          }}
        />
      )}
    </div>
  );
}

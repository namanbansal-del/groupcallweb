import React, { useCallback, useEffect, useState } from 'react';
import { X, Calendar, Download, Copy, Check, ExternalLink, Trash2 } from 'lucide-react';

interface ScheduledMeeting {
  id: string;
  title: string;
  scheduledAt: string;
  durationMinutes: number;
  hostName?: string;
  roomCode?: string;
}

interface ScheduleMeetingModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultRoomId: string;
  serverUrl?: string;
  hostName?: string;
}

export const ScheduleMeetingModal: React.FC<ScheduleMeetingModalProps> = ({
  isOpen,
  onClose,
  defaultRoomId,
  serverUrl = '',
  hostName = 'Host',
}) => {
  const [title, setTitle] = useState('Team Sync Meeting');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [time, setTime] = useState('15:00');
  const [durationMins, setDurationMins] = useState(60);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [scheduledList, setScheduledList] = useState<ScheduledMeeting[]>([]);

  const fetchScheduled = useCallback(async () => {
    if (!serverUrl) return;
    try {
      const res = await fetch(`${serverUrl}/api/calling/scheduled`);
      const data = await res.json().catch(() => ({}));
      if (Array.isArray(data?.meetings)) {
        setScheduledList(data.meetings);
      }
    } catch {}
  }, [serverUrl]);

  useEffect(() => {
    if (isOpen) {
      setStatusMsg(null);
      fetchScheduled();
    }
  }, [isOpen, fetchScheduled]);

  if (!isOpen) return null;

  const inviteUrl = `${window.location.origin}/?room=${defaultRoomId}`;

  const getStartEnd = () => {
    const start = new Date(`${date}T${time}:00`);
    const end = new Date(start.getTime() + durationMins * 60000);
    const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    return { startIso: start.toISOString(), start: fmt(start), end: fmt(end) };
  };

  const handleSaveToServer = async () => {
    if (!serverUrl) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const { startIso } = getStartEnd();
      const res = await fetch(`${serverUrl}/api/calling/schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || 'Team Sync Meeting',
          scheduledAt: startIso,
          durationMinutes: durationMins,
          hostName,
          roomCode: defaultRoomId,
        }),
      });
      if (res.ok) {
        setStatusMsg('Meeting scheduled on server!');
        fetchScheduled();
      } else {
        setStatusMsg('Could not save schedule to server.');
      }
    } catch {
      setStatusMsg('Network error saving schedule.');
    } finally {
      setSaving(false);
    }
  };

  const handleCancelScheduled = async (id: string) => {
    if (!serverUrl) return;
    try {
      await fetch(`${serverUrl}/api/calling/schedule/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      setScheduledList((prev) => prev.filter((m) => m.id !== id));
    } catch {}
  };

  const handleDownloadIcs = () => {
    const { start, end } = getStartEnd();
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//GroupCall 50 Web//EN',
      'BEGIN:VEVENT',
      `UID:${defaultRoomId}-${Date.now()}@groupcallweb`,
      `DTSTAMP:${start}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${title}`,
      `DESCRIPTION:Join the video meeting: ${inviteUrl}`,
      `LOCATION:${inviteUrl}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.replace(/\s+/g, '-')}-${defaultRoomId}.ics`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleGoogleCalendar = () => {
    const { start, end } = getStartEnd();
    const gUrl = new URL('https://calendar.google.com/calendar/render');
    gUrl.searchParams.set('action', 'TEMPLATE');
    gUrl.searchParams.set('text', title);
    gUrl.searchParams.set('dates', `${start}/${end}`);
    gUrl.searchParams.set('details', `Join the GroupCall 50 Web meeting: ${inviteUrl}`);
    gUrl.searchParams.set('location', inviteUrl);
    window.open(gUrl.toString(), '_blank', 'noopener,noreferrer');
  };

  const handleCopyInvite = () => {
    const msg = `${title}\nDate: ${date} at ${time} (${durationMins} mins)\nJoin Link: ${inviteUrl}`;
    navigator.clipboard.writeText(msg);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="auth-modal-backdrop" onClick={onClose}>
      <div className="auth-modal-card" onClick={(e) => e.stopPropagation()} style={{ maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="auth-modal-header">
          <div className="auth-modal-title-wrap">
            <h2 className="auth-modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Calendar size={18} color="#2563EB" />
              <span>Schedule Meeting</span>
            </h2>
            <p className="auth-modal-subtitle">
              Schedule a call &amp; create a calendar invite ({defaultRoomId})
            </p>
          </div>
          <button type="button" className="auth-modal-close" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="auth-modal-form">
          <div className="auth-field-group">
            <label>Meeting Title</label>
            <div className="auth-field-input-wrap">
              <input
                type="text"
                value={title}
                maxLength={80}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Meeting title"
              />
            </div>
          </div>

          <div className="auth-phone-row">
            <div className="auth-field-group" style={{ flex: 1 }}>
              <label>Date</label>
              <div className="auth-field-input-wrap">
                <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
            <div className="auth-field-group" style={{ flex: 1 }}>
              <label>Time</label>
              <div className="auth-field-input-wrap">
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </div>
            </div>
          </div>

          <div className="auth-field-group">
            <label>Duration</label>
            <select
              className="auth-country-select"
              style={{ width: '100%' }}
              value={durationMins}
              onChange={(e) => setDurationMins(Number(e.target.value))}
            >
              <option value={15}>15 minutes</option>
              <option value={30}>30 minutes</option>
              <option value={45}>45 minutes</option>
              <option value={60}>60 minutes</option>
              <option value={90}>90 minutes (Free limit)</option>
            </select>
          </div>

          {statusMsg && (
            <div className="auth-feedback-alert feedback-success" style={{ marginBottom: 6 }}>
              <span>{statusMsg}</span>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
            <button
              type="button"
              className="auth-modal-submit"
              onClick={handleSaveToServer}
              disabled={saving}
            >
              <Calendar size={15} />
              <span>{saving ? 'Scheduling…' : 'Save Scheduled Meeting'}</span>
            </button>
            <button type="button" className="lobby-secondary-auth-btn" onClick={handleGoogleCalendar}>
              <ExternalLink size={15} />
              <span>Add to Google Calendar</span>
            </button>
            <button type="button" className="lobby-secondary-auth-btn" onClick={handleDownloadIcs}>
              <Download size={15} />
              <span>Download .ICS Calendar File</span>
            </button>
            <button type="button" className="lobby-secondary-auth-btn" onClick={handleCopyInvite}>
              {copied ? <Check size={15} color="#10B981" /> : <Copy size={15} />}
              <span>{copied ? 'Invite Copied!' : 'Copy Invite Details'}</span>
            </button>
          </div>

          {scheduledList.length > 0 && (
            <div style={{ marginTop: 14, borderTop: '1px solid #E2E8F0', paddingTop: 12 }}>
              <strong style={{ fontSize: 12, color: '#475569' }}>Upcoming Scheduled Meetings</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                {scheduledList.slice(0, 5).map((m) => (
                  <div
                    key={m.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      background: '#F8FAFC',
                      border: '1px solid #E2E8F0',
                      borderRadius: 8,
                      padding: '6px 10px',
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700, color: '#0F172A' }}>{m.title}</div>
                      <div style={{ color: '#64748B', fontSize: 11 }}>
                        {new Date(m.scheduledAt).toLocaleString()} · {m.durationMinutes}m
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCancelScheduled(m.id)}
                      style={{ background: 'none', border: 'none', color: '#EF4444', cursor: 'pointer' }}
                      title="Cancel meeting"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

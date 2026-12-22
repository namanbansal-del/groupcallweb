import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  BarChart2,
  HelpCircle,
  ThumbsUp,
  Plus,
  PenTool,
  Trash2,
  Grid,
  Download,
  Mail,
  MessageCircle,
} from 'lucide-react';
import type { CaptionEntry, Participant, PollItem, QAItem } from '../types';
import type { ChatMessage } from '../hooks/useWebGroupCall';

// ── 1. Polls & Q&A Modal (#8) ───────────────────────────────────────────
export const PollsQAModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  isHost: boolean;
  selfId: string;
  polls: PollItem[];
  questions: QAItem[];
  onCreatePoll: (q: string, opts: string[]) => void;
  onVotePoll: (pollId: string, optionId: string) => void;
  onAskQuestion: (text: string) => void;
  onUpvoteQuestion: (qId: string) => void;
}> = ({
  isOpen,
  onClose,
  isHost,
  selfId,
  polls,
  questions,
  onCreatePoll,
  onVotePoll,
  onAskQuestion,
  onUpvoteQuestion,
}) => {
  const [tab, setTab] = useState<'polls' | 'qa'>('polls');
  const [newQ, setNewQ] = useState('');
  const [optsText, setOptsText] = useState('Yes\nNo');
  const [qaInput, setQaInput] = useState('');

  if (!isOpen) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="host-controls-modal light-extras-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
        <div className="host-modal-header">
          <div className="host-header-info">
            <div className="host-shield-badge">
              <BarChart2 size={20} color="#2563EB" />
            </div>
            <div>
              <h2 className="host-modal-title">Polls &amp; Q&amp;A</h2>
              <p className="host-modal-desc">Live meeting polls and participant questions</p>
            </div>
          </div>
          <button type="button" className="btn-modal-close" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className="auth-modal-tabs" style={{ marginBottom: 14 }}>
          <button
            type="button"
            className={`auth-modal-tab ${tab === 'polls' ? 'tab-active' : ''}`}
            onClick={() => setTab('polls')}
          >
            <BarChart2 size={14} />
            <span>Polls ({polls.length})</span>
          </button>
          <button
            type="button"
            className={`auth-modal-tab ${tab === 'qa' ? 'tab-active' : ''}`}
            onClick={() => setTab('qa')}
          >
            <HelpCircle size={14} />
            <span>Q&amp;A ({questions.length})</span>
          </button>
        </div>

        {tab === 'polls' ? (
          <div style={{ maxHeight: 380, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {isHost && (
              <div className="extra-card-box">
                <strong style={{ fontSize: 13 }}>Create a Poll</strong>
                <input
                  className="form-input"
                  style={{ marginTop: 8 }}
                  placeholder="Poll question..."
                  value={newQ}
                  onChange={(e) => setNewQ(e.target.value)}
                />
                <textarea
                  className="form-input"
                  style={{ marginTop: 8, minHeight: 58 }}
                  placeholder="One option per line"
                  value={optsText}
                  onChange={(e) => setOptsText(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-host-mute-all"
                  style={{ width: '100%', justifyContent: 'center', marginTop: 4, background: '#2563EB' }}
                  onClick={() => {
                    const opts = optsText.split('\n').map((s) => s.trim()).filter(Boolean);
                    if (newQ.trim() && opts.length >= 2) {
                      onCreatePoll(newQ.trim(), opts);
                      setNewQ('');
                    }
                  }}
                >
                  <Plus size={14} /> Launch Poll
                </button>
              </div>
            )}
            {polls.length === 0 && <p style={{ color: '#94A3B8', fontSize: 13 }}>No polls yet.</p>}
            {(Array.isArray(polls) ? polls : []).map((poll) => {
              const safeOpts = Array.isArray(poll?.options) ? poll.options : [];
              const getCount = (o: any) =>
                Math.max(
                  Array.isArray(o?.votes) ? o.votes.length : 0,
                  Number(o?.count ?? o?.voteCount ?? (typeof o?.votes === 'number' ? o.votes : 0)) || 0
                );
              const totalVotes = safeOpts.reduce((s, o) => s + getCount(o), 0);
              return (
                <div key={poll.id || poll.question} className="extra-card-box">
                  <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>{poll.question}</div>
                  {safeOpts.map((rawOpt: any, idx: number) => {
                    const opt = typeof rawOpt === 'string' ? { id: String(idx), text: rawOpt, votes: [] } : rawOpt;
                    const optId = opt?.id ?? String(idx);
                    const count = getCount(opt);
                    const pct = totalVotes ? Math.round((count / totalVotes) * 100) : 0;
                    const voted = Array.isArray(opt?.votes) ? opt.votes.includes(selfId) : false;
                    return (
                      <button
                        key={optId}
                        type="button"
                        className={`poll-option-btn ${voted ? 'voted' : ''}`}
                        onClick={() => onVotePoll(poll.id, optId)}
                      >
                        <span>{opt?.text || `Option ${idx + 1}`}</span>
                        <span>{count} ({pct}%)</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ maxHeight: 380, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="form-input"
                placeholder="Ask a question..."
                value={qaInput}
                onChange={(e) => setQaInput(e.target.value)}
              />
              <button
                type="button"
                className="btn-host-mute-all"
                style={{ background: '#2563EB', whiteSpace: 'nowrap' }}
                onClick={() => {
                  if (qaInput.trim()) {
                    onAskQuestion(qaInput.trim());
                    setQaInput('');
                  }
                }}
              >
                Ask
              </button>
            </div>
            {questions.length === 0 && <p style={{ color: '#94A3B8', fontSize: 13 }}>No questions asked yet.</p>}
            {(Array.isArray(questions) ? questions : []).map((q) => {
              const upCount = Math.max(
                Array.isArray(q?.upvotes) ? q.upvotes.length : 0,
                Number((q as any)?.upvoteCount ?? (q as any)?.count ?? (typeof q?.upvotes === 'number' ? q.upvotes : 0)) || 0
              );
              return (
                <div key={q.id || q.text} className="extra-card-box" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{q.text}</div>
                    <div style={{ fontSize: 11, color: '#94A3B8' }}>Asked by {q.author || 'Participant'}</div>
                  </div>
                  <button
                    type="button"
                    className="lobby-test-speaker-btn"
                    onClick={() => onUpvoteQuestion(q.id)}
                    style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                  >
                    <ThumbsUp size={12} /> {upCount}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

// ── 2. Shared Whiteboard Modal (#10) ────────────────────────────────────
export const WhiteboardModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  socket: any;
  roomId: string | null;
}> = ({ isOpen, onClose, socket, roomId }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPosRef = useRef<{ x: number; y: number } | null>(null);
  const [color, setColor] = useState('#2563EB');

  useEffect(() => {
    if (!socket || !isOpen) return;
    socket.emit('whiteboard:toggle', { enabled: true, mode: 'whiteboard', roomId });
    const onDraw = (d: any) => {
      const ctx = canvasRef.current?.getContext('2d');
      if (!ctx) return;
      ctx.strokeStyle = d.color || '#2563EB';
      ctx.lineWidth = d.size || 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(d.x0, d.y0);
      ctx.lineTo(d.x1, d.y1);
      ctx.stroke();
    };
    const onClear = () => {
      const c = canvasRef.current;
      const ctx = c?.getContext('2d');
      if (c && ctx) ctx.clearRect(0, 0, c.width, c.height);
    };
    const onToggled = (payload: any) => {
      if (payload && payload.enabled === false) {
        onClose();
      }
    };
    socket.on('whiteboard:draw', onDraw);
    socket.on('whiteboard:drawn', onDraw);
    socket.on('whiteboard:clear', onClear);
    socket.on('whiteboard:cleared', onClear);
    socket.on('whiteboard:toggled', onToggled);
    return () => {
      socket.emit('whiteboard:toggle', { enabled: false, mode: 'whiteboard', roomId });
      socket.off('whiteboard:draw', onDraw);
      socket.off('whiteboard:drawn', onDraw);
      socket.off('whiteboard:clear', onClear);
      socket.off('whiteboard:cleared', onClear);
      socket.off('whiteboard:toggled', onToggled);
    };
  }, [socket, isOpen, roomId, onClose]);

  if (!isOpen) return null;

  const getCoords = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * 700,
      y: ((e.clientY - rect.top) / rect.height) * 400,
    };
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="host-controls-modal light-extras-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 740 }}>
        <div className="host-modal-header">
          <div className="host-header-info">
            <div className="host-shield-badge">
              <PenTool size={18} color="#2563EB" />
            </div>
            <div>
              <h2 className="host-modal-title">Shared Whiteboard</h2>
              <p className="host-modal-desc">Draw and annotate together in real time</p>
            </div>
          </div>
          <button type="button" className="btn-modal-close" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center' }}>
          {['#2563EB', '#EF4444', '#10B981', '#F59E0B', '#0F172A'].map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              style={{
                width: 24,
                height: 24,
                borderRadius: '50%',
                background: c,
                border: color === c ? '3px solid #FFFFFF' : 'none',
                boxShadow: color === c ? '0 0 0 2px #2563EB' : 'none',
                cursor: 'pointer',
              }}
            />
          ))}
          <button
            type="button"
            className="lobby-test-speaker-btn"
            style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}
            onClick={() => {
              const c = canvasRef.current;
              const ctx = c?.getContext('2d');
              if (c && ctx) ctx.clearRect(0, 0, c.width, c.height);
              socket?.emit('whiteboard:clear', { roomId });
            }}
          >
            <Trash2 size={13} /> Clear
          </button>
        </div>

        <canvas
          ref={canvasRef}
          width={700}
          height={400}
          style={{
            width: '100%',
            background: '#FFFFFF',
            borderRadius: 12,
            cursor: 'crosshair',
            touchAction: 'none',
          }}
          onMouseDown={(e) => {
            drawingRef.current = true;
            lastPosRef.current = getCoords(e);
          }}
          onMouseUp={() => {
            drawingRef.current = false;
            lastPosRef.current = null;
          }}
          onMouseLeave={() => {
            drawingRef.current = false;
            lastPosRef.current = null;
          }}
          onMouseMove={(e) => {
            if (!drawingRef.current || !lastPosRef.current) return;
            const pos = getCoords(e);
            const ctx = canvasRef.current?.getContext('2d');
            if (ctx) {
              ctx.strokeStyle = color;
              ctx.lineWidth = 3;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(lastPosRef.current.x, lastPosRef.current.y);
              ctx.lineTo(pos.x, pos.y);
              ctx.stroke();
            }
            socket?.emit('whiteboard:draw', {
              roomId,
              x0: lastPosRef.current.x,
              y0: lastPosRef.current.y,
              x1: pos.x,
              y1: pos.y,
              color,
            });
            lastPosRef.current = pos;
          }}
        />
      </div>
    </div>
  );
};

// ── 3. Breakout Rooms Modal (#7) ────────────────────────────────────────
export const BreakoutRoomsModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  participants: Participant[];
  mainRoomId: string | null;
  onOpenBreakout: (assignments: { socketId: string; breakoutRoomCode: string; roomName: string }[]) => void;
  onCloseBreakout: () => void;
}> = ({ isOpen, onClose, participants, mainRoomId, onOpenBreakout, onCloseBreakout }) => {
  const [roomCount, setRoomCount] = useState(2);

  if (!isOpen) return null;

  const handleAssignAndOpen = () => {
    const assignments = participants
      .filter((p) => p.socketId)
      .map((p, idx) => {
        const roomNum = (idx % roomCount) + 1;
        return {
          socketId: p.socketId!,
          breakoutRoomCode: `${mainRoomId || 'ROOM'}-BR${roomNum}`,
          roomName: `Breakout Room ${roomNum}`,
        };
      });
    onOpenBreakout(assignments);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="host-controls-modal light-extras-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
        <div className="host-modal-header">
          <div className="host-header-info">
            <div className="host-shield-badge">
              <Grid size={18} color="#2563EB" />
            </div>
            <div>
              <h2 className="host-modal-title">Breakout Rooms</h2>
              <p className="host-modal-desc">Split participants into smaller group rooms</p>
            </div>
          </div>
          <button type="button" className="btn-modal-close" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className="auth-field-group" style={{ marginBottom: 14 }}>
          <label>Number of Breakout Rooms</label>
          <select
            className="auth-country-select"
            style={{ width: '100%' }}
            value={roomCount}
            onChange={(e) => setRoomCount(Number(e.target.value))}
          >
            <option value={2}>2 Breakout Rooms</option>
            <option value={3}>3 Breakout Rooms</option>
            <option value={4}>4 Breakout Rooms</option>
          </select>
        </div>

        <p style={{ fontSize: 12, color: '#94A3B8', marginBottom: 16 }}>
          {participants.length} remote participant(s) will be evenly assigned across {roomCount} rooms.
        </p>

        <div style={{ display: 'flex', gap: 10 }}>
          <button type="button" className="auth-modal-submit" onClick={handleAssignAndOpen}>
            Open Breakout Rooms
          </button>
          <button
            type="button"
            className="lobby-secondary-auth-btn"
            style={{ marginTop: 0 }}
            onClick={() => {
              onCloseBreakout();
              onClose();
            }}
          >
            Close All &amp; Return
          </button>
        </div>
      </div>
    </div>
  );
};

// ── 4. Meeting Recap, Attendance CSV & Transcript Modal (#9, #18, #19, #20) ─
export const MeetingRecapModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  roomId: string | null;
  serverUrl: string;
  durationSec: number;
  participants: Participant[];
  chat: ChatMessage[];
  captions: CaptionEntry[];
  socket?: any;
}> = ({ isOpen, onClose, roomId, serverUrl, durationSec, participants, chat, captions, socket }) => {
  if (!isOpen) return null;

  const mins = Math.floor(durationSec / 60);
  const secs = durationSec % 60;
  const durationLabel = `${mins}m ${secs}s`;
  const attendeeNames = participants.map((p) => p.name).join(', ');

  const recapText = [
    `Meeting Recap — Room: ${roomId || 'Meeting'}`,
    `Duration: ${durationLabel}`,
    `Participants (${participants.length}): ${attendeeNames}`,
    chat.length > 0 ? `\nKey Chat Messages (${chat.length}):\n` + chat.slice(-5).map((m) => `- ${m.name}: ${m.text}`).join('\n') : '',
    captions.length > 0 ? `\nTranscript Highlights:\n` + captions.slice(-8).map((c) => `- ${c.userName}: ${c.text}`).join('\n') : '',
  ]
    .filter(Boolean)
    .join('\n');

  const triggerCsvDownload = (csvText: string) => {
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Attendance-${roomId || 'Meeting'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadAttendanceCsv = async () => {
    try {
      if (socket?.connected && roomId) {
        const socketCsv = await new Promise<string | null>((resolve) => {
          const timer = window.setTimeout(() => resolve(null), 1000);
          socket.emit('attendance:get', { roomCode: roomId }, (res: any) => {
            window.clearTimeout(timer);
            if (typeof res?.csv === 'string' && res.csv.trim()) {
              resolve(res.csv);
            } else if (Array.isArray(res?.attendance)) {
              const rows = res.attendance.map((r: any) => {
                const joined = new Date(r.joinTime || r.joinedAt).toLocaleString();
                const left = (r.leaveTime || r.leftAt) ? new Date(r.leaveTime || r.leftAt).toLocaleString() : 'Still in call';
                const durSec = Math.max(0, Math.round((((r.leaveTime || r.leftAt) || Date.now()) - (r.joinTime || r.joinedAt)) / 1000));
                return `"${r.userName || r.name}","${joined}","${left}",${durSec}`;
              });
              resolve(['"Name","Joined At","Left At","Duration (sec)"', ...rows].join('\n'));
            } else {
              resolve(null);
            }
          });
        });
        if (socketCsv) {
          triggerCsvDownload(socketCsv);
          return;
        }
      }

      const res = await fetch(`${serverUrl}/api/rooms/${encodeURIComponent(roomId || '')}/attendance`);
      const data = await res.json();
      const rows = (data.records || []).map((r: any) => {
        const joined = new Date(r.joinTime).toLocaleString();
        const left = r.leaveTime ? new Date(r.leaveTime).toLocaleString() : 'Still in call';
        const durSec = Math.max(0, Math.round(((r.leaveTime || Date.now()) - r.joinTime) / 1000));
        return `"${r.userName}","${joined}","${left}",${durSec}`;
      });
      triggerCsvDownload(['"Name","Joined At","Left At","Duration (sec)"', ...rows].join('\n'));
    } catch {}
  };

  const handleDownloadTranscript = () => {
    const lines = captions.map(
      (c) => `[${new Date(c.ts).toLocaleTimeString()}] (${c.lang}) ${c.userName}: ${c.text}`
    );
    const blob = new Blob([lines.join('\n') || 'No captions recorded yet.'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Transcript-${roomId || 'Meeting'}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="host-controls-modal light-extras-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
        <div className="host-modal-header">
          <div className="host-header-info">
            <div className="host-shield-badge">
              <Download size={18} color="#2563EB" />
            </div>
            <div>
              <h2 className="host-modal-title">Meeting Recap &amp; Reports</h2>
              <p className="host-modal-desc">Attendance CSV, transcript &amp; instant summary sharing</p>
            </div>
          </div>
          <button type="button" className="btn-modal-close" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <pre
          style={{
            background: '#0F172A',
            color: '#E2E8F0',
            padding: 12,
            borderRadius: 10,
            fontSize: 12,
            whiteSpace: 'pre-wrap',
            maxHeight: 190,
            overflowY: 'auto',
            marginBottom: 14,
          }}
        >
          {recapText}
        </pre>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button type="button" className="lobby-secondary-auth-btn" onClick={handleDownloadAttendanceCsv}>
            <Download size={15} /> Download Attendance Report (CSV)
          </button>
          <button type="button" className="lobby-secondary-auth-btn" onClick={handleDownloadTranscript}>
            <Download size={15} /> Download Captions Transcript (.txt)
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <a
              href={`https://wa.me/?text=${encodeURIComponent(recapText)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="auth-modal-submit"
              style={{ flex: 1, textDecoration: 'none', background: '#16A34A' }}
            >
              <MessageCircle size={15} /> Share on WhatsApp
            </a>
            <a
              href={`mailto:?subject=${encodeURIComponent(`Meeting Recap - ${roomId}`)}&body=${encodeURIComponent(recapText)}`}
              className="auth-modal-submit"
              style={{ flex: 1, textDecoration: 'none' }}
            >
              <Mail size={15} /> Send via Email
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};

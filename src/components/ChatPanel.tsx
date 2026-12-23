import React, { useEffect, useRef, useState } from 'react';
import { X, Send, Paperclip, FileText } from 'lucide-react';
import type { ChatFileAttachment, ChatMessage } from '../hooks/useWebGroupCall';

interface ChatPanelProps {
  isOpen: boolean;
  onClose: () => void;
  messages: ChatMessage[];
  onSend: (text: string, file?: ChatFileAttachment) => void;
  selfId: string;
  isChatDisabled?: boolean;
}

const URL_REGEX = /(https?:\/\/[^\s]+|www\.[^\s]+)/gi;

function renderMessageWithLinks(text: string): React.ReactNode {
  const parts = text.split(URL_REGEX);
  return parts.map((part, idx) => {
    if (URL_REGEX.test(part)) {
      URL_REGEX.lastIndex = 0;
      const href = part.startsWith('http') ? part : `https://${part}`;
      return (
        <a
          key={idx}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="chat-link"
        >
          {part}
        </a>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  isOpen,
  onClose,
  messages,
  onSend,
  selfId,
  isChatDisabled = false,
}) => {
  const [text, setText] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isOpen]);

  if (!isOpen) return null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isChatDisabled) return;
    const t = text.trim();
    if (!t) return;
    onSend(t);
    setText('');
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFileError(null);
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) {
      setFileError('File size must be under 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onSend(text.trim() || `Shared a file: ${f.name}`, {
          name: f.name,
          type: f.type,
          dataUrl: reader.result,
        });
        setText('');
      }
    };
    reader.readAsDataURL(f);
    e.target.value = '';
  };

  return (
    <aside className="side-panel" aria-label="In-call messages">
      <div className="side-panel-head">
        <h2>In-call messages</h2>
        <button type="button" className="drawer-close-btn" onClick={onClose} aria-label="Close chat">
          <X size={18} />
        </button>
      </div>
      <p className="side-panel-note">
        Messages are saved for this room so late joiners can catch up.
      </p>
      <div className="chat-list">
        {messages.length === 0 && <div className="drawer-empty">No messages yet</div>}
        {messages.map((m) => (
          <div key={m.id} className={`chat-msg ${m.userId === selfId ? 'chat-msg-me' : ''}`}>
            <div className="chat-meta">
              <strong>{m.userId === selfId ? 'You' : m.name}</strong>
              <span>{new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <div className="chat-text">{renderMessageWithLinks(m.text)}</div>
            {m.file &&
              /^https?:\/\/|^data:(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain)/i.test(
                m.file.dataUrl || ''
              ) && (
              <div style={{ marginTop: 6 }}>
                {m.file.type.startsWith('image/') ? (
                  <a href={m.file.dataUrl} download={m.file.name}>
                    <img
                      src={m.file.dataUrl}
                      alt={m.file.name}
                      style={{ maxWidth: '100%', borderRadius: 8, marginTop: 4 }}
                    />
                  </a>
                ) : (
                  <a
                    href={m.file.dataUrl}
                    download={m.file.name}
                    className="chat-link"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}
                  >
                    <FileText size={13} />
                    <span>{m.file.name}</span>
                  </a>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {fileError && (
        <div style={{ color: '#F87171', fontSize: 11, padding: '0 14px 6px' }}>{fileError}</div>
      )}
      <form className="chat-form" onSubmit={submit}>
        <input
          ref={fileInputRef}
          type="file"
          style={{ display: 'none' }}
          onChange={handleFileChange}
          disabled={isChatDisabled}
        />
        <button
          type="button"
          className="chat-send"
          style={{ background: '#334155' }}
          onClick={() => fileInputRef.current?.click()}
          disabled={isChatDisabled}
          title="Attach image or file (max 2MB)"
          aria-label="Attach file"
        >
          <Paperclip size={15} />
        </button>
        <input
          className="form-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={isChatDisabled ? 'Chat is disabled by the meeting host' : 'Send a message'}
          maxLength={500}
          disabled={isChatDisabled}
        />
        <button type="submit" className="chat-send" aria-label="Send" disabled={isChatDisabled || !text.trim()}>
          <Send size={16} />
        </button>
      </form>
    </aside>
  );
};

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Users,
  ArrowRight,
  Dices,
  Shield,
  LogIn,
  LogOut,
  Volume2,
  FlipHorizontal2,
  Calendar,
} from 'lucide-react';
import type { CallMode } from '../types';
import { AuthModal, type AuthUser } from './AuthModal';
import { ScheduleMeetingModal } from './ScheduleMeetingModal';

interface LobbyProps {
  onJoin: (
    roomId: string,
    name: string,
    mode: CallMode,
    cameraEnabled?: boolean,
    micEnabled?: boolean,
    existingStream?: MediaStream | null,
    isHost?: boolean,
    hostSecret?: string
  ) => void;
  defaultName?: string;
  defaultRoomId?: string;
  serverUrl: string;
  onUpdateServerUrl: (url: string) => void;
  isSocketConnected?: boolean;
}

function generateMeetCode(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let str = '';
  for (let i = 0; i < 10; i++) {
    str += chars[bytes[i] % chars.length];
  }
  return `${str.slice(0, 3)}-${str.slice(3, 7)}-${str.slice(7, 10)}`;
}

function getOrCreateHostSecret(code: string): string {
  const key = `groupcall_host_secret_${code.toUpperCase()}`;
  try {
    let secret = localStorage.getItem(key);
    if (!secret) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      secret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(key, secret);
    }
    return secret;
  } catch {
    return `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  }
}

function getStoredHostSecret(code: string): string | undefined {
  try {
    return localStorage.getItem(`groupcall_host_secret_${code.toUpperCase()}`) || undefined;
  } catch {
    return undefined;
  }
}

export const Lobby: React.FC<LobbyProps> = ({
  onJoin,
  defaultName = '',
  defaultRoomId,
  serverUrl,
  onUpdateServerUrl,
  isSocketConnected = false,
}) => {
  const [authenticatedUser, setAuthenticatedUser] = useState<AuthUser | null>(() => {
    try {
      const stored = localStorage.getItem('calling_currentUser');
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  });
  // Never force-open Sign In modal on initial load so guests can join via invite link (BUG-02)
  const [showAuthModal, setShowAuthModal] = useState<boolean>(false);

  const isInviteLink = Boolean(
    new URLSearchParams(window.location.search).get('room')
  );

  const [roomId, setRoomId] = useState(() => {
    if (defaultRoomId) return defaultRoomId.toUpperCase();
    const fresh = generateMeetCode();
    getOrCreateHostSecret(fresh);
    return fresh;
  });

  // BUG-01: Empty field with grey hint before sign-in
  const [name, setName] = useState(() => authenticatedUser?.name || defaultName || '');
  const mode: CallMode = 'video';
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);

  // BUG-08: Remember last mic/camera preference
  const [cameraEnabled, setCameraEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('groupcall_pref_cam');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [micEnabled, setMicEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('groupcall_pref_mic');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  // BUG-20: Do NOT mirror by default
  const [mirrorPreview, setMirrorPreview] = useState(false);

  // BUG-08: Device selection & mic level meter
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>(() => {
    try {
      return localStorage.getItem('groupcall_device_mic') || '';
    } catch {
      return '';
    }
  });
  const [selectedCamId, setSelectedCamId] = useState<string>(() => {
    try {
      return localStorage.getItem('groupcall_device_cam') || '';
    } catch {
      return '';
    }
  });
  const [selectedSpeakerId, setSelectedSpeakerId] = useState<string>(() => {
    try {
      return localStorage.getItem('groupcall_device_speaker') || '';
    } catch {
      return '';
    }
  });
  const [micLevel, setMicLevel] = useState(0);
  const [testingSpeaker, setTestingSpeaker] = useState(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [permissionBanner, setPermissionBanner] = useState<string | null>(null);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [customServerUrl, setCustomServerUrl] = useState(serverUrl);
  const [isJoining, setIsJoining] = useState(false);

  // Host secret exists only for rooms created by this user (BUG-21)
  const storedHostSecret = getStoredHostSecret(roomId);
  const isMeetingCreator = Boolean(storedHostSecret);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);

  useEffect(() => {
    if (authenticatedUser?.name) {
      setName(authenticatedUser.name);
    } else if (defaultName) {
      setName(defaultName);
    }
  }, [authenticatedUser?.name, defaultName]);

  const refreshDevices = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioInputs(devices.filter((d) => d.kind === 'audioinput'));
      setVideoInputs(devices.filter((d) => d.kind === 'videoinput'));
      setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput'));
    } catch {}
  }, []);

  // Setup live mic level bar
  const startMicMeter = useCallback((stream: MediaStream | null) => {
    if (meterRafRef.current) cancelAnimationFrame(meterRafRef.current);
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (!stream || stream.getAudioTracks().length === 0) {
      setMicLevel(0);
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length;
        const track = stream.getAudioTracks()[0];
        setMicLevel(track && track.enabled ? Math.min(100, Math.round((avg / 80) * 100)) : 0);
        meterRafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      setMicLevel(0);
    }
  }, []);

  // Initialize camera & mic preview
  useEffect(() => {
    let active = true;

    async function startPreview() {
      try {
        setCameraError(null);
        setPermissionBanner(null);

        const videoConstraints: MediaTrackConstraints | boolean = cameraEnabled
          ? {
              ...(selectedCamId ? { deviceId: { exact: selectedCamId } } : { facingMode: 'user' }),
              width: { ideal: 1280, min: 640 },
              height: { ideal: 720, min: 360 },
              aspectRatio: { ideal: 1.7777777778 },
            }
          : false;

        const audioConstraints: MediaTrackConstraints | boolean = selectedMicId
          ? { deviceId: { exact: selectedMicId } }
          : true;

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
            audio: audioConstraints,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: cameraEnabled,
            audio: true,
          });
        }

        if (!micEnabled) {
          stream.getAudioTracks().forEach((t) => {
            t.enabled = false;
          });
        }

        if (active) {
          if (previewStreamRef.current) {
            previewStreamRef.current.getTracks().forEach((t) => t.stop());
          }
          previewStreamRef.current = stream;
          setPreviewStream(stream);
          startMicMeter(stream);
          refreshDevices();
          if (videoRef.current && cameraEnabled) {
            videoRef.current.srcObject = stream;
            videoRef.current.play().catch(() => {});
          }
        } else {
          stream.getTracks().forEach((t) => t.stop());
        }
      } catch (err: any) {
        if (active) {
          // Try audio-only fallback if camera blocked/missing
          try {
            const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (active) {
              if (!micEnabled) {
                audioOnly.getAudioTracks().forEach((t) => (t.enabled = false));
              }
              previewStreamRef.current = audioOnly;
              setPreviewStream(audioOnly);
              startMicMeter(audioOnly);
              refreshDevices();
            } else {
              audioOnly.getTracks().forEach((t) => t.stop());
            }
          } catch {}

          const blocked =
            err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
          setCameraError(
            blocked
              ? 'Camera/microphone access is blocked. Click the lock/camera icon in your browser address bar, allow Camera & Microphone, and reload.'
              : 'Could not access camera device. Check permissions or close other apps using the camera.'
          );
        }
      }
    }

    startPreview();

    return () => {
      active = false;
      if (meterRafRef.current) cancelAnimationFrame(meterRafRef.current);
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      if (previewStreamRef.current) {
        previewStreamRef.current.getTracks().forEach((t) => t.stop());
        previewStreamRef.current = null;
      }
    };
  }, [mode, selectedCamId, selectedMicId]);

  useEffect(() => {
    if (videoRef.current) {
      if (previewStream && cameraEnabled && previewStream.getVideoTracks().length > 0) {
        videoRef.current.srcObject = previewStream;
        videoRef.current.play().catch(() => {});
      } else {
        videoRef.current.srcObject = null;
      }
    }
  }, [previewStream, cameraEnabled]);

  const togglePreviewCam = async () => {
    const nextState = !cameraEnabled;
    setCameraEnabled(nextState);
    try {
      localStorage.setItem('groupcall_pref_cam', String(nextState));
    } catch {}

    if (!nextState) {
      if (previewStreamRef.current) {
        previewStreamRef.current.getVideoTracks().forEach((t) => {
          t.stop();
          previewStreamRef.current?.removeTrack(t);
        });
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setPreviewStream((prev) => (prev ? new MediaStream(prev.getAudioTracks()) : null));
    } else {
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: selectedCamId
            ? { deviceId: { exact: selectedCamId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        const newVideoTrack = videoStream.getVideoTracks()[0];
        if (newVideoTrack) {
          if (!previewStreamRef.current) {
            previewStreamRef.current = new MediaStream([newVideoTrack]);
          } else {
            previewStreamRef.current.addTrack(newVideoTrack);
          }
          const updatedStream = new MediaStream(previewStreamRef.current.getTracks());
          setPreviewStream(updatedStream);
          setCameraError(null);
          refreshDevices();
          if (videoRef.current) {
            videoRef.current.srcObject = updatedStream;
            videoRef.current.play().catch(() => {});
          }
        }
      } catch (err: any) {
        setCameraEnabled(false);
        setCameraError(
          err?.name === 'NotAllowedError'
            ? 'Camera access is blocked. Allow camera permission in your browser address bar.'
            : 'Unable to start camera.'
        );
      }
    }
  };

  const togglePreviewMic = () => {
    const nextState = !micEnabled;
    setMicEnabled(nextState);
    try {
      localStorage.setItem('groupcall_pref_mic', String(nextState));
    } catch {}
    if (previewStreamRef.current) {
      previewStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = nextState;
      });
    }
  };

  const handleTestSpeaker = async () => {
    if (testingSpeaker) return;
    setTestingSpeaker(true);
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      if (selectedSpeakerId && typeof (ctx as any).setSinkId === 'function') {
        await (ctx as any).setSinkId(selectedSpeakerId).catch(() => {});
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.18);
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.45);
      setTimeout(() => {
        ctx.close().catch(() => {});
        setTestingSpeaker(false);
      }, 500);
    } catch {
      setTestingSpeaker(false);
    }
  };

  const handleAuthSuccess = (user: AuthUser) => {
    setAuthenticatedUser(user);
    setName(user.name);
    try {
      localStorage.setItem('groupcall_user_name', user.name);
    } catch {}
  };

  const handleSignOut = () => {
    try {
      localStorage.removeItem('calling_authToken');
      localStorage.removeItem('calling_currentUser');
      localStorage.removeItem('groupcall_user_name');
    } catch {}
    setAuthenticatedUser(null);
    setName('');
  };

  // BUG-07: Generate uppercase room ID and update browser URL
  const generateRandomRoom = () => {
    const newCode = generateMeetCode();
    getOrCreateHostSecret(newCode);
    setRoomId(newCode);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('room', newCode);
      window.history.replaceState(null, '', url.toString());
    } catch {}
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPermissionBanner(null);

    const trimmedRoom = roomId.trim().toUpperCase();
    const trimmedName = name.trim();
    if (!trimmedRoom || !trimmedName) return;

    setIsJoining(true);
    try {
      let stream = previewStreamRef.current;

      // BUG-06: Ensure browser camera/microphone permission is explicitly requested when joining
      const needsCamera = cameraEnabled && (!stream || stream.getVideoTracks().length === 0);
      const needsMic = micEnabled && (!stream || stream.getAudioTracks().length === 0);

      if (needsCamera || needsMic) {
        try {
          const freshStream = await navigator.mediaDevices.getUserMedia({
            video: needsCamera
              ? selectedCamId
                ? { deviceId: { exact: selectedCamId }, width: { ideal: 1280 }, height: { ideal: 720 } }
                : { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }
              : false,
            audio: needsMic
              ? selectedMicId
                ? { deviceId: { exact: selectedMicId } }
                : true
              : false,
          });
          if (!stream) {
            stream = freshStream;
          } else {
            freshStream.getTracks().forEach((t) => stream!.addTrack(t));
          }
          previewStreamRef.current = stream;
        } catch (permErr: any) {
          if (permErr?.name === 'NotAllowedError' || permErr?.name === 'PermissionDeniedError') {
            setPermissionBanner(
              'Camera or microphone permission is blocked. Click the lock/camera icon in your browser address bar, allow access, and try joining again.'
            );
            setIsJoining(false);
            return;
          }
        }
      }

      if (!cameraEnabled && stream) {
        stream.getVideoTracks().forEach((t) => {
          t.stop();
          stream?.removeTrack(t);
        });
      }

      previewStreamRef.current = null;
      setPreviewStream(null);

      // Update URL to match joined room
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('room', trimmedRoom);
        window.history.replaceState(null, '', url.toString());
      } catch {}

      const hostSecret = getStoredHostSecret(trimmedRoom);
      const isHost = Boolean(hostSecret);

      onJoin(
        trimmedRoom,
        trimmedName,
        mode,
        cameraEnabled,
        micEnabled,
        stream,
        isHost,
        hostSecret
      );
    } finally {
      setIsJoining(false);
    }
  };

  return (
    <div className="lobby-wrapper">
      <div className="lobby-card">
        <div className="lobby-grid">
          {/* Left Column: Camera Preview & Device Selector */}
          <div className="lobby-preview-col">
            <div className="preview-container">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className={`preview-video ${mirrorPreview ? 'video-mirrored' : ''}`}
                style={{
                  display:
                    cameraEnabled && previewStream && previewStream.getVideoTracks().length > 0
                      ? 'block'
                      : 'none',
                }}
              />
              {(!cameraEnabled || !previewStream || previewStream.getVideoTracks().length === 0) && (
                <div className="preview-placeholder">
                  <div className="preview-avatar">
                    {name ? name.slice(0, 1).toUpperCase() : '?'}
                  </div>
                  <span className="preview-status-text">
                    {cameraError || (!cameraEnabled ? 'Camera is Off' : 'Starting camera preview...')}
                  </span>
                </div>
              )}

              {/* Quick Preview Media Toggles */}
              <div className="preview-controls">
                <button
                  type="button"
                  className={`preview-ctrl-btn ${!micEnabled ? 'ctrl-off' : ''}`}
                  onClick={togglePreviewMic}
                  title={micEnabled ? 'Mute Microphone' : 'Unmute Microphone'}
                >
                  {micEnabled ? <Mic size={20} /> : <MicOff size={20} />}
                </button>
                <button
                  type="button"
                  className={`preview-ctrl-btn ${!cameraEnabled ? 'ctrl-off' : ''}`}
                  onClick={togglePreviewCam}
                  title={cameraEnabled ? 'Turn Off Camera' : 'Turn On Camera'}
                >
                  {cameraEnabled ? <Video size={20} /> : <VideoOff size={20} />}
                </button>
                <button
                  type="button"
                  className={`preview-ctrl-btn ${mirrorPreview ? 'ctrl-active' : ''}`}
                  onClick={() => setMirrorPreview((v) => !v)}
                  title={mirrorPreview ? 'Disable Mirror View' : 'Mirror Camera Preview'}
                >
                  <FlipHorizontal2 size={18} />
                </button>
              </div>
            </div>

            {/* Device Selectors & Mic Level Bar (BUG-08) */}
            <div className="lobby-devices-bar">
              <div className="lobby-device-select-wrap">
                <Mic size={14} color="#64748B" />
                <select
                  aria-label="Select microphone"
                  className="lobby-device-select"
                  value={selectedMicId}
                  onChange={(e) => {
                    setSelectedMicId(e.target.value);
                    try {
                      localStorage.setItem('groupcall_device_mic', e.target.value);
                    } catch {}
                  }}
                >
                  {audioInputs.length === 0 && <option value="">Default Microphone</option>}
                  {audioInputs.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `Microphone ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lobby-device-select-wrap">
                <Video size={14} color="#64748B" />
                <select
                  aria-label="Select camera"
                  className="lobby-device-select"
                  value={selectedCamId}
                  onChange={(e) => {
                    setSelectedCamId(e.target.value);
                    try {
                      localStorage.setItem('groupcall_device_cam', e.target.value);
                    } catch {}
                  }}
                >
                  {videoInputs.length === 0 && <option value="">Default Camera</option>}
                  {videoInputs.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `Camera ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lobby-device-select-wrap">
                <Volume2 size={14} color="#64748B" />
                <select
                  aria-label="Select speaker"
                  className="lobby-device-select"
                  value={selectedSpeakerId}
                  onChange={(e) => {
                    setSelectedSpeakerId(e.target.value);
                    try {
                      localStorage.setItem('groupcall_device_speaker', e.target.value);
                    } catch {}
                  }}
                >
                  {audioOutputs.length === 0 && <option value="">Default Speaker</option>}
                  {audioOutputs.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `Speaker ${idx + 1}`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="lobby-test-speaker-btn"
                  onClick={handleTestSpeaker}
                  disabled={testingSpeaker}
                >
                  {testingSpeaker ? 'Playing...' : 'Test'}
                </button>
              </div>

              <div className="lobby-mic-meter-row">
                <span className="lobby-mic-meter-label">Mic Level</span>
                <div className="lobby-mic-meter-track">
                  <div
                    className="lobby-mic-meter-fill"
                    style={{ width: `${micEnabled ? micLevel : 0}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Header & Join Form */}
          <div className="lobby-action-col">
            <div className="lobby-header">
              <div className="lobby-header-top-row">
                <div className="lobby-badge">
                  <Users size={16} color="#2563EB" />
                  <span>GroupCall 50 Web</span>
                </div>

                {authenticatedUser ? (
                  <div className="lobby-account-pill">
                    <div className="lobby-account-avatar">
                      {authenticatedUser.name.slice(0, 1).toUpperCase()}
                    </div>
                    <span className="lobby-account-name">{authenticatedUser.name}</span>
                    <button
                      type="button"
                      className="lobby-account-logout"
                      onClick={handleSignOut}
                      title="Sign Out"
                    >
                      <LogOut size={13} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="lobby-signin-link-btn"
                    onClick={() => setShowAuthModal(true)}
                  >
                    <LogIn size={14} />
                    <span>Sign In</span>
                  </button>
                )}
              </div>

              <h1 className="lobby-title">Enterprise WebRTC Group Calling</h1>
              <p className="lobby-subtitle">
                HD Video Meetings supporting up to 50 concurrent participants
              </p>
            </div>

            <form onSubmit={handleSubmit} className="lobby-form">
              <div className="form-group">
                <label className="form-label" htmlFor="userNameInput">
                  Your Name
                </label>
                <input
                  id="userNameInput"
                  type="text"
                  className="form-input"
                  placeholder="Enter your name"
                  value={name}
                  maxLength={40}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '6px',
                  }}
                >
                  <label className="form-label" htmlFor="roomIdInput" style={{ margin: 0 }}>
                    Meeting Room ID
                  </label>
                  <button
                    type="button"
                    onClick={generateRandomRoom}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--primary)',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: 0,
                    }}
                  >
                    <Dices size={14} />
                    <span>New Clean Room</span>
                  </button>
                </div>
                <input
                  id="roomIdInput"
                  type="text"
                  className="form-input"
                  placeholder="e.g. PTS-FKPI-BOC"
                  value={roomId}
                  maxLength={20}
                  onChange={(e) => setRoomId(e.target.value.toUpperCase())}
                  required
                />
              </div>

              {isMeetingCreator && (
                <div className="host-creator-badge">
                  <Shield size={15} color="#2563EB" />
                  <span>You created this meeting room — you will join as Host.</span>
                </div>
              )}

              {permissionBanner && (
                <div className="server-warning-box" style={{ marginBottom: '10px' }}>
                  {permissionBanner}
                </div>
              )}

              <button type="submit" className="join-submit-btn" disabled={isJoining}>
                <span>
                  {isJoining
                    ? 'Requesting permissions...'
                    : isMeetingCreator
                    ? 'Start Meeting as Host 👑'
                    : isInviteLink || !authenticatedUser
                    ? 'Ask to Join Meeting'
                    : 'Join Video Meeting'}
                </span>
                <ArrowRight size={18} />
              </button>

              {!authenticatedUser && (
                <button
                  type="button"
                  className="lobby-secondary-auth-btn"
                  onClick={() => setShowAuthModal(true)}
                >
                  <LogIn size={15} />
                  <span>Sign In / Sign Up (Optional)</span>
                </button>
              )}

              <button
                type="button"
                className="lobby-secondary-auth-btn"
                onClick={() => setShowScheduleModal(true)}
              >
                <Calendar size={15} />
                <span>Schedule Meeting &amp; Calendar Invite</span>
              </button>
            </form>

            {/* Server Connection Status Bar */}
            <div className="server-config-section">
              <div className="server-status-bar">
                <span
                  className={`server-status-pill ${
                    isSocketConnected ? 'status-connected' : 'status-disconnected'
                  }`}
                >
                  <span className="status-dot" />
                  {isSocketConnected ? 'Server Online' : 'Server Disconnected'}
                </span>

                <button
                  type="button"
                  className="server-config-toggle"
                  onClick={() => setShowServerConfig(!showServerConfig)}
                >
                  <span>Change Server URL</span>
                </button>
              </div>

              {!isSocketConnected && (
                <div className="server-warning-box">
                  Cannot reach signaling server at <code>{serverUrl}</code>. Multiple users
                  cannot see each other without a connected signaling server.
                </div>
              )}

              {showServerConfig && (
                <div className="server-config-card">
                  <label className="server-config-label">
                    Backend Signaling Server URL:
                  </label>
                  <div className="server-input-row">
                    <input
                      type="text"
                      className="server-input"
                      placeholder="e.g. https://tech.techugo.com:1065"
                      value={customServerUrl}
                      onChange={(e) => setCustomServerUrl(e.target.value)}
                    />
                    <button
                      type="button"
                      className="server-save-btn"
                      onClick={() => {
                        onUpdateServerUrl(customServerUrl.trim());
                        setShowServerConfig(false);
                      }}
                    >
                      Save & Connect
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Login, Signup & Password Reset Modal */}
      <AuthModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        serverUrl={serverUrl}
        onAuthSuccess={handleAuthSuccess}
      />

      {/* Schedule Meeting Modal (#13) */}
      <ScheduleMeetingModal
        isOpen={showScheduleModal}
        onClose={() => setShowScheduleModal(false)}
        defaultRoomId={roomId}
        serverUrl={serverUrl}
        hostName={name || authenticatedUser?.name || 'Host'}
      />
    </div>
  );
};

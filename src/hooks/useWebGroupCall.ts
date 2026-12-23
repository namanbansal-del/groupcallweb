import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CallMode,
  CaptionEntry,
  GroupCallState,
  HostSettings,
  Participant,
  PollItem,
  QAItem,
} from '../types';
import { VirtualBackgroundProcessor, BackgroundMode } from '../utils/virtualBackground';

export interface ChatFileAttachment {
  name: string;
  type: string;
  dataUrl: string;
}

export interface ChatMessage {
  id: string;
  userId: string;
  name: string;
  text: string;
  ts: number;
  file?: ChatFileAttachment;
}

const FALLBACK_ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun2.l.google.com:19302',
      ],
    },
  ],
};

export function useWebGroupCall({
  socket,
  currentUser,
  serverUrl,
}: {
  socket: any;
  currentUser: { id: string; name: string; avatar?: string };
  serverUrl?: string;
}) {
  const initialLocal: Participant = {
    id: currentUser.id,
    socketId: socket?.id || currentUser.id,
    userId: currentUser.id,
    name: currentUser.name,
    avatar: currentUser.avatar,
    isMuted: false,
    isCameraOff: false,
    isSpeaking: false,
    isHandRaised: false,
    isScreenSharing: false,
    isHost: false,
    stream: null,
  };

  const [callState, setCallState] = useState<GroupCallState>({
    roomId: null,
    mode: 'video',
    status: 'idle',
    participants: [],
    localParticipant: initialLocal,
    activeSpeakerId: null,
    isMuted: false,
    isCameraOff: false,
    isHandRaised: false,
    isScreenSharing: false,
    isHost: false,
    hostSocketId: null,
    startedAt: undefined,
    hostSettings: {
      allowScreenShare: true,
      allowChat: true,
      allowUnmute: true,
      allowCamera: true,
      requireApprovalToJoin: true,
    },
    hostNotification: null,
    knockRequests: [],
    durationSec: 0,
    error: null,
  });

  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [unreadChat, setUnreadChat] = useState(0);
  const [reactions, setReactions] = useState<{ id: string; emoji: string; name: string }[]>([]);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [remoteRecorders, setRemoteRecorders] = useState<
    { socketId: string; userName: string; recordingType?: string }[]
  >([]);
  const [removedNotice, setRemovedNotice] = useState<string | null>(null);
  const [speakingWhileMuted, setSpeakingWhileMuted] = useState(false);
  const [noiseCancellation, setNoiseCancellation] = useState(true);
  const [isWeakNetwork, setIsWeakNetwork] = useState(false);
  const [audioOnlyMode, setAudioOnlyMode] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [polls, setPolls] = useState<PollItem[]>([]);
  const [questions, setQuestions] = useState<QAItem[]>([]);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [captionLang, setCaptionLang] = useState('en-IN');
  const [captionsList, setCaptionsList] = useState<CaptionEntry[]>([]);
  const [breakoutAssignment, setBreakoutAssignment] = useState<{
    mainRoomCode: string;
    breakoutRoomCode: string;
    roomName: string;
  } | null>(null);
  const [recordingConsentPrompt, setRecordingConsentPrompt] = useState<{
    recorderName: string;
    recordingType: string;
  } | null>(null);
  const [declinedRecorderIds, setDeclinedRecorderIds] = useState<string[]>([]);
  const [activeMicId, setActiveMicId] = useState<string>('');
  const [activeCamId, setActiveCamId] = useState<string>('');
  const [ninetyMinWarning, setNinetyMinWarning] = useState<string | null>(null);

  const micAlertCooldownRef = useRef<number>(0);
  const speechRecRef = useRef<any>(null);

  const pushReaction = useCallback((emoji: string, name: string) => {
    const id = `${Date.now()}-${Math.random()}`;
    setReactions((p) => [...p, { id, emoji, name }]);
    setTimeout(() => setReactions((p) => p.filter((r) => r.id !== id)), 3000);
  }, []);

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [iceConfig, setIceConfig] = useState<RTCConfiguration>(FALLBACK_ICE_SERVERS);
  const iceConfigRef = useRef<RTCConfiguration>(FALLBACK_ICE_SERVERS);
  iceConfigRef.current = iceConfig;

  const localStreamRef = useRef<MediaStream | null>(null);
  const rawCameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const [virtualBgMode, setVirtualBgMode] = useState<BackgroundMode>('none');
  const vbProcessorRef = useRef<VirtualBackgroundProcessor | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const peerStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const peerScreenStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const dataChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const pendingCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const processedCandidatesRef = useRef<Set<string>>(new Set());
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const hostSecretRef = useRef<string | undefined>(undefined);
  const hasConnectedOnceRef = useRef<boolean>(false);
  const stateRef = useRef(callState);
  stateRef.current = callState;
  const toggleScreenShareRef = useRef<() => void>(() => {});
  const leaveGroupCallRef = useRef<() => void>(() => {});
  const onUserDisconnectedRef = useRef<((payload: any) => void) | null>(null);
  const iceRestartAttemptsRef = useRef<Map<string, number>>(new Map());
  const startSpeechRecognizerRef = useRef<(lang: string) => void>(() => {});
  const stopSpeechRecognizerRef = useRef<() => void>(() => {});
  const remoteWantsCaptionsRef = useRef<boolean>(false);
  const kickedPeerIdsRef = useRef<Set<string>>(new Set());
  const recentlyAdmittedRef = useRef<Set<string>>(new Set());
  const MAX_ICE_RESTART_ATTEMPTS = 3;

  // ── ICE Candidate Buffer to prevent race conditions ─────────────
  const queueCandidate = useCallback((peerId: string, candidate: RTCIceCandidateInit) => {
    const list = pendingCandidatesRef.current.get(peerId) || [];
    list.push(candidate);
    pendingCandidatesRef.current.set(peerId, list);
  }, []);

  const drainPendingCandidates = useCallback(async (peerId: string, pc: RTCPeerConnection) => {
    const queued = pendingCandidatesRef.current.get(peerId);
    if (queued && queued.length > 0) {
      for (const cand of queued) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        } catch (err) {
          console.warn(`[Web Mesh] Error adding drained candidate for ${peerId}:`, err);
        }
      }
      pendingCandidatesRef.current.delete(peerId);
    }
  }, []);

  // ── Web Audio Analyser for Speaking Pulse ────────────────────────
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const remoteAnalysersRef = useRef<
    Map<string, { analyser: AnalyserNode; dataArray: Uint8Array; source: MediaStreamAudioSourceNode }>
  >(new Map());

  const getOrCreateAudioContext = useCallback(() => {
    if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        audioContextRef.current = new AudioCtx();
      }
    }
    if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
      audioContextRef.current.resume().catch(() => {});
    }
    return audioContextRef.current;
  }, []);

  // Crisp, louder three-note chime when someone asks to join (Waiting Room)
  const playKnockChime = useCallback(() => {
    try {
      const ctx = getOrCreateAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const compressor = ctx.createDynamicsCompressor();
      compressor.connect(ctx.destination);
      const notes = [659.25, 880, 1174.66]; // E5 -> A5 -> D6
      notes.forEach((freq, idx) => {
        const start = now + idx * 0.11;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.65, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
        osc.connect(gain);
        gain.connect(compressor);
        osc.start(start);
        osc.stop(start + 0.35);
      });
    } catch {}
  }, [getOrCreateAudioContext]);

  const attachRemoteAudioAnalyser = useCallback(
    (peerId: string, stream: MediaStream) => {
      try {
        const audioTracks = stream.getAudioTracks();
        if (audioTracks.length === 0) return;
        const ctx = getOrCreateAudioContext();
        if (!ctx) return;

        if (remoteAnalysersRef.current.has(peerId)) {
          const old = remoteAnalysersRef.current.get(peerId);
          try {
            old?.source.disconnect();
          } catch {}
          remoteAnalysersRef.current.delete(peerId);
        }

        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.4;
        source.connect(analyser);

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        remoteAnalysersRef.current.set(peerId, { analyser, dataArray, source });
      } catch (e) {
        console.warn('[Web Audio] Error setting up remote analyser for', peerId, e);
      }
    },
    [getOrCreateAudioContext]
  );

  useEffect(() => {
    const resumeAudio = () => {
      if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
        audioContextRef.current.resume().catch(() => {});
      }
    };
    window.addEventListener('click', resumeAudio);
    window.addEventListener('touchstart', resumeAudio);
    window.addEventListener('keydown', resumeAudio);
    return () => {
      window.removeEventListener('click', resumeAudio);
      window.removeEventListener('touchstart', resumeAudio);
      window.removeEventListener('keydown', resumeAudio);
    };
  }, []);

  // ── Helper to upsert a participant into the list safely without duplicates ──
  const upsertParticipant = useCallback(
    (
      list: Participant[],
      info: {
        id: string;
        socketId?: string;
        userId?: string;
        name: string;
        isMuted?: boolean;
        isCameraOff?: boolean;
        isHandRaised?: boolean;
        isScreenSharing?: boolean;
        isHost?: boolean;
        stream?: MediaStream | null;
        screenStream?: MediaStream | null;
      }
    ): Participant[] => {
      const myUserId = currentUser.id;
      const mySocketId = socket?.id;
      const primaryId = info.id || info.socketId || info.userId;
      if (!primaryId) return list;

      // Never add self or recently kicked socketId as a remote participant
      if (
        primaryId === myUserId ||
        primaryId === mySocketId ||
        info.socketId === mySocketId ||
        info.userId === myUserId ||
        (info.socketId && kickedPeerIdsRef.current.has(info.socketId)) ||
        (!info.socketId && kickedPeerIdsRef.current.has(primaryId))
      ) {
        return list;
      }

      const index = list.findIndex(
        (p) =>
          p.id === primaryId ||
          (info.socketId && (p.socketId === info.socketId || p.id === info.socketId)) ||
          (info.userId && (p.userId === info.userId || p.id === info.userId)) ||
          (info.name && p.name && info.name === p.name && (info.name.startsWith('User_') || !info.name.includes(' ')))
      );

      if (index >= 0) {
        const existing = list[index];
        const updated = [...list];
        // Prefer real name over generic placeholder names like "Participant (xxxx)" or "User_xxxx"
        const isCurrentPlaceholder =
          existing.name.startsWith('Participant (') || existing.name.startsWith('User_');
        const isNewPlaceholder =
          info.name.startsWith('Participant (') || info.name.startsWith('User_');
        const bestName =
          !isNewPlaceholder && info.name
            ? info.name
            : isCurrentPlaceholder && !isNewPlaceholder
            ? info.name
            : existing.name || info.name;

        updated[index] = {
          ...existing,
          name: bestName,
          socketId: info.socketId || existing.socketId,
          userId: info.userId || existing.userId,
          isMuted: typeof info.isMuted === 'boolean' ? info.isMuted : existing.isMuted,
          isCameraOff: typeof info.isCameraOff === 'boolean' ? info.isCameraOff : existing.isCameraOff,
          isHandRaised: typeof info.isHandRaised === 'boolean' ? info.isHandRaised : existing.isHandRaised,
          isScreenSharing: typeof info.isScreenSharing === 'boolean' ? info.isScreenSharing : existing.isScreenSharing,
          isHost: typeof info.isHost === 'boolean' ? info.isHost : existing.isHost,
          stream: info.stream !== undefined ? info.stream : existing.stream,
          screenStream: info.screenStream !== undefined ? info.screenStream : existing.screenStream,
        };
        return updated;
      }

      return [
        ...list,
        {
          id: primaryId,
          socketId: info.socketId || primaryId,
          userId: info.userId || primaryId,
          name: info.name || `User_${primaryId.slice(0, 4)}`,
          isMuted: info.isMuted ?? false,
          isCameraOff: info.isCameraOff ?? false,
          isSpeaking: false,
          isHandRaised: info.isHandRaised ?? false,
          isScreenSharing: info.isScreenSharing ?? false,
          isHost: info.isHost ?? false,
          stream: info.stream || null,
          screenStream: info.screenStream || null,
        },
      ];
    },
    [currentUser.id, socket?.id]
  );

  // ── Setup P2P DataChannel for Real-Time Direct Hand-Raise & Name Sync ────
  const setupDataChannel = useCallback(
    (peerId: string, dc: RTCDataChannel) => {
      dataChannelsRef.current.set(peerId, dc);

      const sendSync = () => {
        if (dc.readyState === 'open') {
          try {
            dc.send(
              JSON.stringify({
                type: 'sync-user',
                name: stateRef.current.localParticipant.name,
                isHandRaised: stateRef.current.localParticipant.isHandRaised,
                isScreenSharing: stateRef.current.localParticipant.isScreenSharing,
                isHost: stateRef.current.isHost,
                userId: currentUser.id,
              })
            );
            if (stateRef.current.isHost) {
              dc.send(
                JSON.stringify({
                  type: 'host-settings',
                  settings: stateRef.current.hostSettings,
                })
              );
            }
          } catch (e) {
            console.warn('[DataChannel] sendSync error:', e);
          }
        }
      };

      dc.onopen = () => {
        sendSync();
      };

      dc.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          const isFromHost =
            !stateRef.current.hostSocketId || peerId === stateRef.current.hostSocketId;

          if (data.type === 'host-mute') {
            if (!isFromHost) return;
            const isMe = data.targetId === currentUser.id || data.targetId === socket?.id;
            if (isMe && !stateRef.current.isHost) {
              localStreamRef.current?.getAudioTracks().forEach((t) => {
                t.enabled = false;
              });
              setCallState((p) => ({
                ...p,
                isMuted: true,
                localParticipant: { ...p.localParticipant, isMuted: true },
                hostNotification: 'You were muted by the meeting host.',
              }));
              if (socket?.connected) {
                socket.emit('toggle-audio', { enabled: false });
              }
            }
            return;
          }

          if (data.type === 'host-mute-all') {
            if (!isFromHost) return;
            const isMeHost =
              stateRef.current.isHost ||
              (data.hostSocketId &&
                (data.hostSocketId === socket?.id || data.hostSocketId === currentUser.id));

            if (!isMeHost) {
              localStreamRef.current?.getAudioTracks().forEach((t) => {
                t.enabled = false;
              });
              setCallState((p) => ({
                ...p,
                isMuted: true,
                localParticipant: { ...p.localParticipant, isMuted: true },
                participants: p.participants.map((part) => ({ ...part, isMuted: true })),
                hostNotification: 'All participants were muted by the meeting host.',
              }));
              if (socket?.connected) {
                socket.emit('toggle-audio', { enabled: false, isMuted: true });
              }
            } else {
              setCallState((p) => ({
                ...p,
                participants: p.participants.map((part) => ({ ...part, isMuted: true })),
              }));
            }
            return;
          }

          if (data.type === 'host-stop-screenshare') {
            if (!isFromHost) return;
            const isMe = data.targetId === currentUser.id || data.targetId === socket?.id;
            if (isMe && stateRef.current.isScreenSharing) {
              toggleScreenShare();
              setCallState((p) => ({
                ...p,
                hostNotification: 'Your screen sharing was stopped by the host.',
              }));
            }
            return;
          }

          if (data.type === 'host-remove') {
            if (!isFromHost) return;
            const isMe =
              data.targetId === currentUser.id ||
              data.targetId === socket?.id ||
              (data.targetUserId && data.targetUserId === currentUser.id);
            if (isMe) {
              leaveGroupCallRef.current();
              setRemovedNotice('You were removed from the meeting by the host.');
            } else if (data.targetId || data.targetUserId) {
              const tid = data.targetId || data.targetUserId;
              if (data.targetId) {
                kickedPeerIdsRef.current.add(data.targetId);
                window.setTimeout(() => kickedPeerIdsRef.current.delete(data.targetId), 15000);
              }
              const pc = peersRef.current.get(tid);
              if (pc) {
                pc.close();
                peersRef.current.delete(tid);
              }
              setCallState((p) => ({
                ...p,
                participants: p.participants.filter(
                  (x) => x.id !== tid && x.socketId !== tid && x.userId !== tid
                ),
              }));
            }
            return;
          }

          if (data.type === 'host-settings') {
            if (!isFromHost) return;
            if (data.settings) {
              setCallState((p) => ({ ...p, hostSettings: data.settings }));
              if (!data.settings.allowScreenShare && stateRef.current.isScreenSharing && !stateRef.current.isHost) {
                toggleScreenShare();
                setCallState((p) => ({
                  ...p,
                  hostNotification: 'Screen sharing has been disabled by the meeting host.',
                }));
              }
            }
            return;
          }

          if (data.type === 'chat') {
            setChat((p) => {
              const dup = p.some(
                (m) =>
                  m.id === data.id ||
                  (m.text === data.text &&
                    m.name === data.name &&
                    Math.abs(m.ts - (data.ts || 0)) < 5000)
              );
              return dup
                ? p
                : [
                    ...p,
                    {
                      id: data.id,
                      userId: data.userId,
                      name: data.name,
                      text: data.text,
                      ts: data.ts,
                    },
                  ];
            });
            setUnreadChat((n) => n + 1);
            return;
          }
          if (data.type === 'caption-sync') {
            remoteWantsCaptionsRef.current = Boolean(data.enabled);
            if (data.enabled) {
              startSpeechRecognizerRef.current(data.lang || captionLang);
            } else if (!captionsEnabled) {
              stopSpeechRecognizerRef.current();
            }
            return;
          }

          if (data.type === 'caption' && data.text) {
            const entry: CaptionEntry = {
              id: data.id || `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              userName: data.userName || 'Speaker',
              text: data.text,
              lang: data.lang || 'en-IN',
              ts: data.ts || Date.now(),
            };
            setCaptionsList((prev) => {
              const idx = prev.findIndex((c) => c.id === entry.id);
              if (idx >= 0) {
                return prev.map((c, i) => (i === idx ? entry : c));
              }
              return [...prev.slice(-199), entry];
            });
            return;
          }

          if (data.type === 'poll:upsert' && data.poll) {
            setPolls((prev) => {
              const incoming = data.poll;
              const idx = prev.findIndex(
                (p) =>
                  p.id === incoming.id ||
                  p.question.trim().toLowerCase() === String(incoming.question || '').trim().toLowerCase()
              );
              return idx >= 0 ? prev.map((p, i) => (i === idx ? incoming : p)) : [...prev, incoming];
            });
            return;
          }

          if (data.type === 'poll:vote' && data.pollId) {
            setPolls((prev) =>
              prev.map((p) =>
                p.id !== data.pollId
                  ? p
                  : {
                      ...p,
                      options: p.options.map((o) => {
                        const clean = (Array.isArray(o.votes) ? o.votes : []).filter((u) => u !== data.userId);
                        return o.id === data.optionId ? { ...o, votes: [...clean, data.userId] } : { ...o, votes: clean };
                      }),
                    }
              )
            );
            return;
          }

          if (data.type === 'qa:upsert' && data.question) {
            setQuestions((prev) => {
              const incoming = data.question;
              const idx = prev.findIndex(
                (q) =>
                  q.id === incoming.id ||
                  q.text.trim().toLowerCase() === String(incoming.text || '').trim().toLowerCase()
              );
              return idx >= 0 ? prev.map((q, i) => (i === idx ? incoming : q)) : [...prev, incoming];
            });
            return;
          }

          if (data.type === 'qa:upvote' && data.questionId) {
            setQuestions((prev) =>
              prev.map((q) => {
                if (q.id !== data.questionId) return q;
                const list = Array.isArray(q.upvotes) ? q.upvotes : [];
                const has = list.includes(data.userId);
                return { ...q, upvotes: has ? list.filter((u) => u !== data.userId) : [...list, data.userId] };
              })
            );
            return;
          }

          if (data.type === 'reaction') {
            pushReaction(data.emoji, data.name);
            return;
          }

          if (data.type === 'sync-user' || data.type === 'name-change') {
            const realName = (data.name || '').trim();
            setCallState((prev) => ({
              ...prev,
              participants: prev.participants.map((p) => {
                const match =
                  p.id === peerId ||
                  p.socketId === peerId ||
                  (data.userId && p.userId === data.userId);
                if (match) {
                  return {
                    ...p,
                    name: realName || p.name,
                    isHandRaised:
                      typeof data.isHandRaised === 'boolean' ? data.isHandRaised : p.isHandRaised,
                    isScreenSharing:
                      typeof data.isScreenSharing === 'boolean'
                        ? data.isScreenSharing
                        : p.isScreenSharing,
                    isHost: typeof data.isHost === 'boolean' ? data.isHost : p.isHost,
                  };
                }
                return p;
              }),
            }));
          } else if (data.type === 'camera-toggle') {
            const isCameraOff =
              typeof data.isCameraOff === 'boolean' ? data.isCameraOff : !data.enabled;
            setCallState((prev) => ({
              ...prev,
              participants: prev.participants.map((p) => {
                const match =
                  p.id === peerId ||
                  p.socketId === peerId ||
                  (data.userId && p.userId === data.userId);
                return match ? { ...p, isCameraOff } : p;
              }),
            }));
          } else if (data.type === 'hand-raise') {
            const isHandRaised = !!data.isHandRaised;
            setCallState((prev) => ({
              ...prev,
              participants: prev.participants.map((p) => {
                const match =
                  p.id === peerId ||
                  p.socketId === peerId ||
                  (data.userId && p.userId === data.userId);
                return match ? { ...p, isHandRaised } : p;
              }),
            }));
          } else if (data.type === 'screen-share') {
            const isScreenSharing = !!data.isScreenSharing;
            const remoteCameraOff =
              typeof data.isCameraOff === 'boolean' ? data.isCameraOff : undefined;
            setCallState((prev) => ({
              ...prev,
              participants: prev.participants.map((p) => {
                const match =
                  p.id === peerId ||
                  p.socketId === peerId ||
                  (data.userId && p.userId === data.userId);
                return match
                  ? {
                      ...p,
                      isScreenSharing,
                      isCameraOff: isScreenSharing
                        ? false
                        : remoteCameraOff !== undefined
                        ? remoteCameraOff
                        : p.isCameraOff,
                    }
                  : p;
              }),
            }));
          }
        } catch (err) {
          console.warn('[DataChannel] Error parsing packet:', err);
        }
      };

      dc.onclose = () => {
        dataChannelsRef.current.delete(peerId);
      };
    },
    [currentUser.id, pushReaction]
  );

  // ── Fetch ICE Config from REST Endpoint (/api/webrtc/config) ─────
  useEffect(() => {
    let active = true;
    async function fetchIce() {
      if (!serverUrl) return;
      try {
        const res = await fetch(`${serverUrl}/api/webrtc/config`);
        const data = await res.json();
        if (active && data?.iceServers && Array.isArray(data.iceServers)) {
          setIceConfig({ iceServers: data.iceServers });
        }
      } catch (err) {
        console.warn('[Web ICE Config] Using fallback Google STUN');
      }
    }
    fetchIce();
    return () => {
      active = false;
    };
  }, [serverUrl]);

  const setupAudioDetection = useCallback(
    (stream: MediaStream) => {
      try {
        const audioTrack = stream.getAudioTracks()[0];
        if (!audioTrack) return;

        const ctx = getOrCreateAudioContext();
        if (!ctx) return;

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.4;

        const source = ctx.createMediaStreamSource(stream);
        source.connect(analyser);

        analyserRef.current = analyser;
        const localDataArray = new Uint8Array(analyser.frequencyBinCount);

        if (animFrameRef.current) {
          cancelAnimationFrame(animFrameRef.current);
        }

        const checkAudioLevel = () => {
          // 1. Check local audio level
          if (analyserRef.current) {
            analyserRef.current.getByteFrequencyData(localDataArray);
            let sum = 0;
            for (let i = 0; i < localDataArray.length; i++) {
              sum += localDataArray[i];
            }
            const avg = sum / localDataArray.length;
            const isSpeaking = avg > 18 && !stateRef.current.isMuted;

            if (stateRef.current.localParticipant.isSpeaking !== isSpeaking) {
              setCallState((prev) => ({
                ...prev,
                localParticipant: { ...prev.localParticipant, isSpeaking },
              }));
            }

            // Detect speaking while muted (#23)
            if (stateRef.current.isMuted && avg > 24 && Date.now() - micAlertCooldownRef.current > 6000) {
              micAlertCooldownRef.current = Date.now();
              setSpeakingWhileMuted(true);
            } else if (!stateRef.current.isMuted && speakingWhileMuted) {
              setSpeakingWhileMuted(false);
            }
          }

          // 2. Check remote audio levels from all connected peers
          if (remoteAnalysersRef.current.size > 0) {
            let hasChanged = false;
            const nextParticipants = stateRef.current.participants.map((p) => {
              const entry =
                remoteAnalysersRef.current.get(p.id) ||
                (p.socketId ? remoteAnalysersRef.current.get(p.socketId) : undefined) ||
                (p.userId ? remoteAnalysersRef.current.get(p.userId) : undefined);

              if (entry) {
                entry.analyser.getByteFrequencyData(entry.dataArray as any);
                let sum = 0;
                for (let i = 0; i < entry.dataArray.length; i++) {
                  sum += entry.dataArray[i];
                }
                const avg = sum / entry.dataArray.length;
                const isSpeaking = avg > 18 && !p.isMuted;
                if (p.isSpeaking !== isSpeaking) {
                  hasChanged = true;
                  return { ...p, isSpeaking };
                }
              }
              return p;
            });

            if (hasChanged) {
              setCallState((prev) => ({
                ...prev,
                participants: nextParticipants,
              }));
            }
          }

          animFrameRef.current = requestAnimationFrame(checkAudioLevel);
        };

        checkAudioLevel();
      } catch (e) {
        console.warn('Audio detection not supported:', e);
      }
    },
    [getOrCreateAudioContext]
  );

  const applyVideoEncodingQuality = useCallback((pc: RTCPeerConnection, lowBandwidth = false) => {
    try {
      if (pc.signalingState === 'closed') return;
      pc.getSenders().forEach((sender) => {
        if (!sender.track || sender.track.kind !== 'video') return;
        try {
          if ('contentHint' in sender.track && !sender.track.contentHint) {
            sender.track.contentHint = 'motion';
          }
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          params.encodings[0].maxBitrate = lowBandwidth ? 500_000 : 1_800_000;
          params.encodings[0].maxFramerate = lowBandwidth ? 15 : 30;
          (params as any).degradationPreference = 'maintain-resolution';
          sender.setParameters(params).catch(() => {});
        } catch {}
      });
    } catch {}
  }, []);

  // ── Helper to attach/bind local media tracks to peer transceivers ──
  const attachLocalTracksToPeer = useCallback(async (pc: RTCPeerConnection) => {
    const audioTrack = localStreamRef.current?.getAudioTracks()[0];
    const cameraTrack = localStreamRef.current?.getVideoTracks()[0];
    const screenTrack =
      stateRef.current.isScreenSharing && screenStreamRef.current
        ? screenStreamRef.current.getVideoTracks()[0]
        : null;

    const transceivers = pc.getTransceivers();

    // 1. Audio Transceiver
    const audioTransceiver = transceivers.find(
      (t) => t.receiver.track?.kind === 'audio' || t.sender.track?.kind === 'audio'
    );
    if (audioTransceiver && audioTransceiver.sender) {
      audioTransceiver.direction = 'sendrecv';
      if (audioTrack && audioTransceiver.sender.track !== audioTrack) {
        await audioTransceiver.sender.replaceTrack(audioTrack).catch(() => {});
      }
    } else if (audioTrack) {
      try {
        pc.addTrack(audioTrack, localStreamRef.current!);
      } catch (e) {}
    }

    // 2. Video Transceivers (Index 0 = Camera, Index 1 = Screen Share)
    const videoTransceivers = transceivers.filter(
      (t) =>
        t.receiver.track?.kind === 'video' ||
        t.sender.track?.kind === 'video' ||
        t.mid === '1' ||
        t.mid === '2'
    );

    // Video Transceiver 0: Camera Video
    if (videoTransceivers[0] && videoTransceivers[0].sender) {
      videoTransceivers[0].direction = 'sendrecv';
      if (cameraTrack && videoTransceivers[0].sender.track !== cameraTrack) {
        await videoTransceivers[0].sender.replaceTrack(cameraTrack).catch(() => {});
      }
    } else if (cameraTrack) {
      try {
        pc.addTrack(cameraTrack, localStreamRef.current!);
      } catch (e) {}
    }

    // Video Transceiver 1: Screen Share Video (only send if screenTrack is actively present)
    if (videoTransceivers[1] && videoTransceivers[1].sender) {
      if (screenTrack) {
        videoTransceivers[1].direction = 'sendrecv';
        if (videoTransceivers[1].sender.track !== screenTrack) {
          await videoTransceivers[1].sender.replaceTrack(screenTrack).catch(() => {});
        }
      } else {
        videoTransceivers[1].direction = 'recvonly';
        if (videoTransceivers[1].sender.track) {
          await videoTransceivers[1].sender.replaceTrack(null).catch(() => {});
        }
      }
    }
    applyVideoEncodingQuality(pc);
  }, [applyVideoEncodingQuality]);

  // ── Create Peer Connection for a Remote Peer (socketId) ───────────
  const createPeer = useCallback(
    async (remoteSocketId: string, _remoteUserName?: string, isInitiator: boolean = false) => {
      if (
        !remoteSocketId ||
        remoteSocketId === socket?.id ||
        remoteSocketId === currentUser.id ||
        kickedPeerIdsRef.current.has(remoteSocketId)
      ) {
        return null as any;
      }

      if (peersRef.current.has(remoteSocketId)) {
        return peersRef.current.get(remoteSocketId)!;
      }

      const pc = new RTCPeerConnection(iceConfigRef.current);
      peersRef.current.set(remoteSocketId, pc);

      // As initiator, add local tracks and transceivers before creating offer
      if (isInitiator) {
        const audioTrack = localStreamRef.current?.getAudioTracks()[0];
        const cameraTrack = localStreamRef.current?.getVideoTracks()[0];
        const screenTrack =
          stateRef.current.isScreenSharing && screenStreamRef.current
            ? screenStreamRef.current.getVideoTracks()[0]
            : null;

        if (audioTrack) {
          try {
            pc.addTrack(audioTrack, localStreamRef.current!);
          } catch (e) {}
        }
        if (cameraTrack) {
          try {
            pc.addTrack(cameraTrack, localStreamRef.current!);
          } catch (e) {}
        }
        if (screenTrack && screenStreamRef.current) {
          try {
            pc.addTrack(screenTrack, screenStreamRef.current);
          } catch (e) {}
        }

        const transceivers = pc.getTransceivers();
        const hasAudio = transceivers.some((t) => t.sender.track?.kind === 'audio');
        const videoTransceivers = transceivers.filter((t) => t.sender.track?.kind === 'video');

        if (!hasAudio) {
          try {
            pc.addTransceiver('audio', { direction: 'sendrecv' });
          } catch (e) {}
        }
        // Transceiver 0: Camera Video
        if (videoTransceivers.length < 1) {
          try {
            pc.addTransceiver('video', { direction: 'sendrecv' });
          } catch (e) {}
        }
        // Transceiver 1: Screen Share Video (only allocate if actively presenting screen)
        if (screenTrack && videoTransceivers.length < 2) {
          try {
            pc.addTransceiver('video', { direction: 'sendrecv' });
          } catch (e) {}
        }
        applyVideoEncodingQuality(pc);
      }

      // P2P DataChannel setup for real name & hand-raise messaging
      if (isInitiator) {
        try {
          const dc = pc.createDataChannel('groupcall-control');
          setupDataChannel(remoteSocketId, dc);
        } catch (e) {
          console.warn('[Web Mesh] Error creating DataChannel:', e);
        }
      }

      pc.ondatachannel = (event) => {
        setupDataChannel(remoteSocketId, event.channel);
      };

      // Handle peer connection state transitions to reap dead/ghost peers immediately
      pc.onconnectionstatechange = () => {
        const cState = pc.connectionState;
        if (cState === 'failed' || cState === 'closed') {
          console.warn(`[Web Mesh] Peer connection ${cState} with ${remoteSocketId}, removing tile immediately.`);
          onUserDisconnectedRef.current?.({ socketId: remoteSocketId, userId: remoteSocketId });
        }
      };

      // Handle ICE connection state changes and auto-restart on disconnect/failure
      pc.oniceconnectionstatechange = () => {
        const iceState = pc.iceConnectionState;
        if (iceState === 'failed' || iceState === 'disconnected') {
          const attempts = (iceRestartAttemptsRef.current.get(remoteSocketId) || 0) + 1;
          iceRestartAttemptsRef.current.set(remoteSocketId, attempts);
          if (attempts > MAX_ICE_RESTART_ATTEMPTS) {
            console.warn(`[Web Mesh] ICE restart limit reached for ${remoteSocketId}, removing ghost participant.`);
            onUserDisconnectedRef.current?.({ socketId: remoteSocketId, userId: remoteSocketId });
            return;
          }
          console.warn(`[Web Mesh] ICE ${iceState} with ${remoteSocketId}. Triggering restartIce (attempt ${attempts})...`);
          try {
            if (typeof pc.restartIce === 'function') {
              pc.restartIce();
            }
            if (pc.signalingState === 'stable') {
              pc.createOffer({ iceRestart: true })
                .then((offer) => pc.setLocalDescription(offer))
                .then(() => {
                  if (pc.localDescription) {
                    socket?.emit('offer', {
                      targetId: remoteSocketId,
                      to: remoteSocketId,
                      offer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
                    });
                  }
                })
                .catch((err) => console.warn('[Web Mesh] restartIce offer failed:', err));
            }
          } catch (e) {
            console.warn('[Web Mesh] restartIce error:', e);
          }
        }
        if (iceState === 'connected') {
          iceRestartAttemptsRef.current.delete(remoteSocketId);
        }
      };

      // Relay ICE candidates without duplicate emissions
      pc.onicecandidate = (event) => {
        if (event.candidate && socket?.connected) {
          const candidateData = event.candidate.toJSON();
          socket.emit('ice-candidate', {
            targetId: remoteSocketId,
            to: remoteSocketId,
            candidate: candidateData,
          });
        }
      };

      // Remote stream received: Create a new MediaStream instance to trigger React re-renders
      pc.ontrack = (event) => {

        if (event.track.kind === 'video') {
          let stream = peerStreamsRef.current.get(remoteSocketId);
          if (!stream) {
            stream = new MediaStream();
            peerStreamsRef.current.set(remoteSocketId, stream);
          }

          const existingVideoTracks = stream.getVideoTracks().filter((t) => t.readyState === 'live');

          const isPeerSignaledScreenSharing = !!stateRef.current.participants.find(
            (p) => p.id === remoteSocketId || p.socketId === remoteSocketId
          )?.isScreenSharing;

          // A track is a screen share track ONLY IF:
          // 1. The remote peer has explicitly signaled that they are sharing their screen (via socket/datachannel), AND
          // 2. The peer already has an active camera track and this is a distinct 2nd video track
          const isScreenShareTrack =
            isPeerSignaledScreenSharing &&
            existingVideoTracks.length > 0 &&
            !existingVideoTracks.some((t) => t.id === event.track.id);

          if (isScreenShareTrack) {
            let screenStream = peerScreenStreamsRef.current.get(remoteSocketId);
            if (!screenStream) {
              screenStream = new MediaStream();
            }
            if (!screenStream.getTracks().some((t) => t.id === event.track.id)) {
              screenStream.addTrack(event.track);
            }
            const freshScreenStream = new MediaStream(screenStream.getTracks());
            peerScreenStreamsRef.current.set(remoteSocketId, freshScreenStream);

            event.track.onended = () => {
              setCallState((prev) => ({
                ...prev,
                participants: prev.participants.map((p) =>
                  p.id === remoteSocketId || p.socketId === remoteSocketId
                    ? { ...p, isScreenSharing: false, screenStream: null }
                    : p
                ),
              }));
            };

            setCallState((prev) => ({
              ...prev,
              participants: prev.participants.map((p) =>
                p.id === remoteSocketId || p.socketId === remoteSocketId
                  ? { ...p, isScreenSharing: true, screenStream: freshScreenStream }
                  : p
              ),
            }));
            return;
          }

          // Primary Camera Video Track:
          if (!stream.getTracks().some((t) => t.id === event.track.id)) {
            stream.addTrack(event.track);
          }
          const freshStream = new MediaStream(stream.getTracks());
          peerStreamsRef.current.set(remoteSocketId, freshStream);

          event.track.onunmute = () => {
            setCallState((prev) => ({
              ...prev,
              participants: prev.participants.map((p) =>
                p.id === remoteSocketId || p.socketId === remoteSocketId
                  ? {
                      ...p,
                      stream: new MediaStream(peerStreamsRef.current.get(remoteSocketId)?.getTracks() || []),
                      isCameraOff: false,
                    }
                  : p
              ),
            }));
          };

          setCallState((prev) => {
            const exists = prev.participants.some(
              (p) => p.id === remoteSocketId || p.socketId === remoteSocketId
            );
            if (exists) {
              return {
                ...prev,
                participants: prev.participants.map((p) =>
                  p.id === remoteSocketId || p.socketId === remoteSocketId
                    ? {
                        ...p,
                        stream: freshStream,
                        isCameraOff: false,
                      }
                    : p
                ),
              };
            }
            return {
              ...prev,
              participants: upsertParticipant(prev.participants, {
                id: remoteSocketId,
                socketId: remoteSocketId,
                name: _remoteUserName || `User_${remoteSocketId.slice(0, 4)}`,
                stream: freshStream,
                isCameraOff: false,
              }),
            };
          });
          return;
        }

        // Camera / Audio Track
        let stream = peerStreamsRef.current.get(remoteSocketId);
        if (!stream) {
          stream = new MediaStream();
        }

        if (!stream.getTracks().some((t) => t.id === event.track.id)) {
          stream.addTrack(event.track);
        }

        event.track.onunmute = () => {
          setCallState((prev) => ({
            ...prev,
            participants: prev.participants.map((p) =>
              p.id === remoteSocketId || p.socketId === remoteSocketId
                ? { ...p, stream: new MediaStream(peerStreamsRef.current.get(remoteSocketId)?.getTracks() || []) }
                : p
            ),
          }));
        };

        // Create a new reference so React hooks and child components re-render immediately
        const freshStream = new MediaStream(stream.getTracks());
        peerStreamsRef.current.set(remoteSocketId, freshStream);

        // Attach remote audio analyser for live speaking pulse
        if (freshStream.getAudioTracks().length > 0) {
          attachRemoteAudioAnalyser(remoteSocketId, freshStream);
        }

        const hasVideo = freshStream.getVideoTracks().length > 0;

        setCallState((prev) => {
          const exists = prev.participants.some(
            (p) => p.id === remoteSocketId || p.socketId === remoteSocketId
          );
          if (exists) {
            return {
              ...prev,
              participants: prev.participants.map((p) =>
                p.id === remoteSocketId || p.socketId === remoteSocketId
                  ? {
                      ...p,
                      stream: freshStream,
                      isCameraOff: hasVideo ? false : p.isCameraOff,
                    }
                  : p
              ),
            };
          }
          return {
            ...prev,
            participants: upsertParticipant(prev.participants, {
              id: remoteSocketId,
              socketId: remoteSocketId,
              name: _remoteUserName || `User_${remoteSocketId.slice(0, 4)}`,
              stream: freshStream,
              isCameraOff: !hasVideo,
            }),
          };
        });
      };

      if (isInitiator) {
        try {
          const offer = await pc.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: true,
          });
          await pc.setLocalDescription(offer);

          const offerData = { type: offer.type, sdp: offer.sdp };
          socket?.emit('offer', {
            targetId: remoteSocketId,
            to: remoteSocketId,
            offer: offerData,
          });
        } catch (e) {
          console.error('Error creating offer for peer', remoteSocketId, e);
        }
      }

      return pc;
    },
    [attachRemoteAudioAnalyser, currentUser.id, setupDataChannel, socket, upsertParticipant]
  );

  // ── Join Group Call ──────────────────────────────────────────────
  const joinGroupCall = useCallback(
    async (
      roomId: string,
      mode: CallMode = 'video',
      userName?: string,
      cameraEnabled: boolean = true,
      micEnabled: boolean = true,
      existingStream?: MediaStream | null,
      isHost: boolean = false,
      hostSecret?: string
    ) => {
      const roomCode =
        roomId.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20) || 'TEST-ROOM';
      const effectiveName = (userName || currentUser.name || 'Guest').trim().slice(0, 40);
      const initialCameraOff = mode === 'audio' || !cameraEnabled;
      const initialMuted = !micEnabled;
      hostSecretRef.current = hostSecret;
      setRemovedNotice(null);

      try {
        setCallState((prev) => ({
          ...prev,
          roomId: roomCode,
          mode,
          status: 'joining',
          isCameraOff: initialCameraOff,
          isMuted: initialMuted,
          isHost: false, // Server confirms host via per-meeting hostSecret
          hostNotification: null,
          knockRequests: [],
          error: null,
          localParticipant: {
            ...prev.localParticipant,
            name: effectiveName,
            isCameraOff: initialCameraOff,
            isMuted: initialMuted,
            isHost: false,
            socketId: socket?.id || currentUser.id,
            userId: currentUser.id,
          },
        }));

        let stream: MediaStream | null = null;

        // 1. Reuse existing live stream if passed from Lobby (prevents iOS Safari NotReadableError)
        if (
          existingStream &&
          existingStream.getTracks().some((t) => t.readyState === 'live')
        ) {
          stream = existingStream;
          if (initialCameraOff) {
            stream.getVideoTracks().forEach((track) => {
              track.stop();
              stream?.removeTrack(track);
            });
          }
          if (initialMuted) {
            stream.getAudioTracks().forEach((track) => {
              track.enabled = false;
            });
          }
        } else {
          // 2. Otherwise acquire fresh media with mobile-safe constraints
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: true,
              video: initialCameraOff
                ? false
                : {
                    facingMode: 'user',
                    width: { ideal: 1280, min: 640 },
                    height: { ideal: 720, min: 360 },
                    frameRate: { ideal: 30, max: 30 },
                    aspectRatio: { ideal: 1.7777777778 },
                  },
            });

            if (stream && initialMuted) {
              stream.getAudioTracks().forEach((track) => {
                track.enabled = false;
              });
            }
          } catch (mediaErr: any) {
            console.warn('getUserMedia initial error, trying mobile fallback:', mediaErr);
            if (!initialCameraOff) {
              try {
                // Secondary fallback: relaxed constraints without resolution bounds
                stream = await navigator.mediaDevices.getUserMedia({
                  audio: true,
                  video: { facingMode: 'user' },
                });
                if (stream && initialMuted) {
                  stream.getAudioTracks().forEach((track) => {
                    track.enabled = false;
                  });
                }
              } catch (secondErr) {
                try {
                  stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                  if (stream && initialMuted) {
                    stream.getAudioTracks().forEach((track) => {
                      track.enabled = false;
                    });
                  }
                } catch {
                  stream = null;
                }
              }
            }
          }
        }

        // Determine actual camera state based on real live video track availability
        const actualCameraOff =
          !stream ||
          stream.getVideoTracks().length === 0 ||
          stream.getVideoTracks().every((t) => t.readyState === 'ended') ||
          initialCameraOff;

        localStreamRef.current = stream;
        rawCameraTrackRef.current = stream ? stream.getVideoTracks()[0] || null : null;
        setLocalStream(stream);

        if (stream) {
          setupAudioDetection(stream);
        }

        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = window.setInterval(() => {
          setCallState((prev) => {
            const start = startedAtRef.current || prev.startedAt;
            const durationSec = start
              ? Math.max(0, Math.floor((Date.now() - start) / 1000))
              : prev.durationSec + 1;
            return { ...prev, durationSec };
          });
        }, 1000);

        setCallState((prev) => ({
          ...prev,
          status: isHost ? 'joined' : 'joining',
          isCameraOff: actualCameraOff,
          isMuted: initialMuted,
          isHost,
          localParticipant: {
            ...prev.localParticipant,
            name: effectiveName,
            stream,
            isMuted: initialMuted,
            isCameraOff: actualCameraOff,
            isHost,
          },
        }));

        const emitJoin = () => {
          if (!socket) return;
          const urlInviteToken =
            typeof window !== 'undefined'
              ? new URLSearchParams(window.location.search).get('inviteToken') || undefined
              : undefined;
          socket.emit(
            'join-room',
            {
              roomCode,
              roomId: roomCode,
              userName: effectiveName,
              name: effectiveName,
              displayName: effectiveName,
              userId: currentUser.id,
              isHost,
              hostSecret: hostSecretRef.current,
              inviteToken: urlInviteToken,
              user: {
                id: currentUser.id,
                name: effectiveName,
                userName: effectiveName,
                isHost,
              },
              isCameraOff: actualCameraOff,
              isMuted: initialMuted,
            },
            (ack: any) => {
              if (ack) {
                if (ack.isWaiting || ack.status === 'waiting_approval') {
                  setCallState((prev) => ({
                    ...prev,
                    status: 'waiting_approval',
                    roomId: ack.roomCode || roomCode,
                  }));
                } else {
                  setCallState((prev) => ({ ...prev, status: 'joined' }));
                  if (ack.startedAt) {
                    startedAtRef.current = ack.startedAt;
                    setCallState((prev) => ({
                      ...prev,
                      startedAt: ack.startedAt,
                      durationSec: Math.max(0, Math.floor((Date.now() - ack.startedAt) / 1000)),
                    }));
                  }
                  const amHost =
                    typeof ack.peerInfo?.isHost === 'boolean'
                      ? ack.peerInfo.isHost
                      : ack.hostSocketId
                      ? ack.hostSocketId === socket?.id
                      : isHost;
                  if (ack.hostSocketId || ack.peerInfo?.isHost !== undefined) {
                    setCallState((prev) => ({
                      ...prev,
                      hostSocketId: ack.hostSocketId || prev.hostSocketId,
                      isHost: amHost,
                      localParticipant: { ...prev.localParticipant, isHost: amHost },
                    }));
                  }
                  if (amHost) {
                    // Sync default Waiting Room = ON to backend when host creates/joins room
                    const syncedSettings = {
                      ...stateRef.current.hostSettings,
                      waitingRoom: Boolean(stateRef.current.hostSettings.requireApprovalToJoin),
                      requireApprovalToJoin: Boolean(stateRef.current.hostSettings.requireApprovalToJoin),
                      allowMic: stateRef.current.hostSettings.allowUnmute,
                      allowVideo: stateRef.current.hostSettings.allowCamera,
                    };
                    socket?.emit('update-host-controls', { settings: syncedSettings, roomId: roomCode });
                    socket?.emit('host:settings-update', { settings: syncedSettings, roomId: roomCode });
                  } else if (ack.settings) {
                    onHostSettingsUpdate(ack.settings);
                  }
                  socket.emit('chat:get-history', { roomCode }, (res: any) => {
                    if (Array.isArray(res?.messages)) {
                      setChat(res.messages);
                    }
                  });
                }
              } else {
                setCallState((prev) => ({ ...prev, status: 'joined' }));
              }
            }
          );
        };

        if (socket?.connected) {
          emitJoin();
        } else if (socket) {
          socket.once('connect', emitJoin);
          socket.connect();
        }
      } catch (err: any) {
        setCallState((prev) => ({
          ...prev,
          status: 'idle',
          error: err?.message || 'Failed to join group call',
        }));
      }
    },
    [currentUser, socket, setupAudioDetection]
  );

  // ── Network Offline / Online & Auto Re-join on Socket Reconnection ───
  useEffect(() => {
    const onOffline = () => setIsOffline(true);
    const onOnline = () => {
      setIsOffline(false);
      if (socket && !socket.connected) {
        socket.connect();
      }
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [socket]);

  useEffect(() => {
    if (!socket) return;
    if (socket.connected) {
      hasConnectedOnceRef.current = true;
    }
    const handleConnect = () => {
      setIsOffline(false);
      if (!hasConnectedOnceRef.current) {
        hasConnectedOnceRef.current = true;
        return; // Initial connection — not a reconnect
      }
      if (stateRef.current.status === 'joined' && stateRef.current.roomId) {
        socket.emit('join-room', {
          roomCode: stateRef.current.roomId,
          roomId: stateRef.current.roomId,
          userName: stateRef.current.localParticipant.name,
          name: stateRef.current.localParticipant.name,
          displayName: stateRef.current.localParticipant.name,
          userId: currentUser.id,
          hostSecret: hostSecretRef.current,
          user: {
            id: currentUser.id,
            name: stateRef.current.localParticipant.name,
            userName: stateRef.current.localParticipant.name,
          },
          isCameraOff: stateRef.current.isCameraOff,
          isMuted: stateRef.current.isMuted,
        });
      }
    };
    const handleDisconnect = () => {
      if (stateRef.current.status === 'joined') {
        setIsOffline(true);
      }
    };
    const handleConnectError = () => {
      if (stateRef.current.status === 'joined' || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        setIsOffline(true);
      }
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
    };
  }, [socket, currentUser.id]);

  // ── Handle iOS / Mobile App Switching & Audio Interruption Recovery ─────────
  useEffect(() => {
    const handleVisibilityOrFocus = async () => {
      // Re-connect socket if it dropped while in background
      if (socket && !socket.connected) {
        socket.connect();
      }

      // Resume AudioContext if suspended (e.g. after phone call or alarm on iOS)
      if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
        audioContextRef.current.resume().catch(() => {});
      }

      // Verify and recover local audio/video tracks
      const localStream = localStreamRef.current;
      if (localStream) {
        const vTracks = localStream.getVideoTracks();
        if (vTracks.length > 0) {
          vTracks.forEach((t) => {
            if (t.readyState === 'live') {
              t.enabled = !stateRef.current.isCameraOff;
            }
          });
        }

        const aTracks = localStream.getAudioTracks();
        const micDead = aTracks.length === 0 || aTracks.some((t) => t.readyState === 'ended');
        if (micDead && !stateRef.current.isMuted) {
          console.warn('[AudioRecovery] Local mic track ended during device interruption, re-acquiring...');
          try {
            const newStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const newTrack = newStream.getAudioTracks()[0];
            if (newTrack && localStreamRef.current) {
              aTracks.forEach((t) => {
                localStreamRef.current?.removeTrack(t);
                t.stop();
              });
              localStreamRef.current.addTrack(newTrack);
              peersRef.current.forEach(async (pc) => {
                const transceivers = pc.getTransceivers();
                const audioTransceiver = transceivers.find(
                  (t) => t.receiver.track?.kind === 'audio' || t.sender.track?.kind === 'audio'
                );
                if (audioTransceiver?.sender) {
                  await audioTransceiver.sender.replaceTrack(newTrack).catch(() => {});
                }
              });
            }
          } catch (micErr) {
            console.warn('[AudioRecovery] Failed to reacquire mic track:', micErr);
          }
        } else {
          aTracks.forEach((t) => {
            if (t.readyState === 'live') {
              t.enabled = !stateRef.current.isMuted;
            }
          });
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleVisibilityOrFocus();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [socket]);

  // ── Change Display Name ──────────────────────────────────────────
  const changeName = useCallback(
    (newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;

      setCallState((prev) => ({
        ...prev,
        localParticipant: { ...prev.localParticipant, name: trimmed },
      }));

      // 1. Direct P2P DataChannel broadcast (bypasses any server drops)
      const msg = JSON.stringify({
        type: 'name-change',
        name: trimmed,
        userId: currentUser.id,
      });
      dataChannelsRef.current.forEach((dc) => {
        if (dc.readyState === 'open') {
          try {
            dc.send(msg);
          } catch (e) {}
        }
      });

      // 2. Also emit over socket without duplicates
      if (socket?.connected) {
        const payload = {
          userName: trimmed,
          name: trimmed,
          userId: currentUser.id,
          socketId: socket.id,
          roomId: stateRef.current.roomId,
          roomCode: stateRef.current.roomId,
        };
        socket.emit('change-name', payload);
      }
    },
    [currentUser.id, socket]
  );

  // ── Cleanup ──────────────────────────────────────────────────────
  const cleanup = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    remoteAnalysersRef.current.forEach((val) => {
      try {
        val.source.disconnect();
      } catch {}
    });
    remoteAnalysersRef.current.clear();

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
      setLocalStream(null);
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    setScreenStream(null);

    dataChannelsRef.current.forEach((dc) => {
      try {
        dc.close();
      } catch (e) {}
    });
    dataChannelsRef.current.clear();

    peersRef.current.forEach((pc) => pc.close());
    peersRef.current.clear();
    peerStreamsRef.current.clear();
    peerScreenStreamsRef.current.clear();
    iceRestartAttemptsRef.current.clear();

    if (vbProcessorRef.current) {
      vbProcessorRef.current.destroy();
      vbProcessorRef.current = null;
    }
    setVirtualBgMode('none');
  }, []);

  // ── Leave Group Call ─────────────────────────────────────────────
  const leaveGroupCall = useCallback(() => {
    if (socket?.connected) {
      socket.emit('leave-room');
    }

    cleanup();
    setChat([]);
    setUnreadChat(0);
    setRemoteRecorders([]);

    setCallState((prev) => ({
      ...prev,
      status: 'idle',
      // Keep roomId so user can rejoin the same meeting (BUG-23)
      participants: [],
      durationSec: 0,
      isScreenSharing: false,
      isHost: false,
      hostNotification: null,
      knockRequests: [],
    }));
  }, [cleanup, socket]);

  // ── Toggle Microphone ────────────────────────────────────────────
  const toggleMute = useCallback(() => {
    if (stateRef.current.isMuted && !stateRef.current.isHost && !stateRef.current.hostSettings.allowUnmute) {
      setCallState((prev) => ({
        ...prev,
        hostNotification: 'The host has disabled unmuting for participants.',
      }));
      return;
    }

    const nextMuted = !stateRef.current.isMuted;
    if (localStreamRef.current) {
      const aTracks = localStreamRef.current.getAudioTracks();
      const dead = aTracks.length === 0 || aTracks.every((t) => t.readyState === 'ended');
      if (!nextMuted && dead) {
        navigator.mediaDevices?.getUserMedia({ audio: true }).then((newStream) => {
          const newTrack = newStream.getAudioTracks()[0];
          if (newTrack && localStreamRef.current) {
            aTracks.forEach((t) => {
              localStreamRef.current?.removeTrack(t);
              t.stop();
            });
            localStreamRef.current.addTrack(newTrack);
            peersRef.current.forEach(async (pc) => {
              const transceivers = pc.getTransceivers();
              const audioTransceiver = transceivers.find(
                (t) => t.receiver.track?.kind === 'audio' || t.sender.track?.kind === 'audio'
              );
              if (audioTransceiver?.sender) {
                await audioTransceiver.sender.replaceTrack(newTrack).catch(() => {});
              }
            });
          }
        }).catch((err) => {
          console.warn('[AudioRecovery] Failed to reacquire mic track on unmute:', err);
        });
      } else {
        aTracks.forEach((track) => {
          track.enabled = !nextMuted;
        });
      }
    }
    setCallState((prev) => ({
      ...prev,
      isMuted: nextMuted,
      localParticipant: { ...prev.localParticipant, isMuted: nextMuted },
    }));

    if (socket?.connected) {
      socket.emit('toggle-audio', { enabled: !nextMuted });
    }
  }, [socket]);

  // ── Toggle Camera (Complete Hardware Sensor Power Down) ───────────
  const toggleCamera = useCallback(async () => {
    if (stateRef.current.isCameraOff && !stateRef.current.isHost && !stateRef.current.hostSettings.allowCamera) {
      setCallState((prev) => ({
        ...prev,
        hostNotification: 'The host has disabled video for participants.',
      }));
      return;
    }

    const nextCameraOff = !stateRef.current.isCameraOff;

    if (nextCameraOff) {
      // Stopping camera: Stop all video tracks completely so camera hardware sensor powers down
      vbProcessorRef.current?.stop();
      rawCameraTrackRef.current = null;
      setVirtualBgMode('none');

      if (localStreamRef.current) {
        localStreamRef.current.getVideoTracks().forEach((track) => {
          track.stop();
          localStreamRef.current?.removeTrack(track);
        });
      }
      peersRef.current.forEach((pc) => {
        const transceivers = pc.getTransceivers();
        const videoTransceiver = transceivers.find(
          (t) =>
            t.sender.track?.kind === 'video' ||
            t.receiver.track?.kind === 'video' ||
            t.mid === '1'
        );
        if (videoTransceiver && videoTransceiver.sender) {
          videoTransceiver.sender.replaceTrack(null).catch(() => {});
        } else {
          const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
          if (sender) sender.replaceTrack(null).catch(() => {});
        }
      });
    } else {
      // Starting camera: acquire fresh video track from getUserMedia
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: 1280, min: 640 },
            height: { ideal: 720, min: 360 },
            frameRate: { ideal: 30, max: 30 },
            aspectRatio: { ideal: 1.7777777778 },
          },
        });
        const newTrack = videoStream.getVideoTracks()[0];
        if (newTrack) {
          if (!localStreamRef.current) {
            localStreamRef.current = new MediaStream();
          }
          localStreamRef.current.addTrack(newTrack);
          rawCameraTrackRef.current = newTrack;

          peersRef.current.forEach((pc) => {
            const transceivers = pc.getTransceivers();
            const videoTransceiver = transceivers.find(
              (t) =>
                t.sender.track?.kind === 'video' ||
                t.receiver.track?.kind === 'video' ||
                t.mid === '1'
            );
            if (videoTransceiver && videoTransceiver.sender) {
              videoTransceiver.sender.replaceTrack(newTrack).catch(() => {});
              videoTransceiver.direction = 'sendrecv';
            } else {
              const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
              if (sender) {
                sender.replaceTrack(newTrack).catch(() => {});
              } else {
                try {
                  pc.addTrack(newTrack, localStreamRef.current!);
                } catch (e) {}
              }
            }
            applyVideoEncodingQuality(pc);
          });
        }
      } catch (err) {
        console.warn('Could not re-enable camera:', err);
      }
    }

    const currentLocalStream = localStreamRef.current
      ? new MediaStream(localStreamRef.current.getTracks())
      : null;

    setCallState((prev) => ({
      ...prev,
      isCameraOff: nextCameraOff,
      localParticipant: {
        ...prev.localParticipant,
        isCameraOff: nextCameraOff,
        stream: currentLocalStream,
      },
    }));

    // Broadcast camera toggle over DataChannel to prevent remote tile freezing
    const cameraMsg = JSON.stringify({
      type: 'camera-toggle',
      isCameraOff: nextCameraOff,
      enabled: !nextCameraOff,
      userId: currentUser.id,
    });
    dataChannelsRef.current.forEach((dc) => {
      if (dc.readyState === 'open') {
        try {
          dc.send(cameraMsg);
        } catch (e) {}
      }
    });

    if (socket?.connected) {
      socket.emit('toggle-video', { enabled: !nextCameraOff });
    }
  }, [currentUser.id, socket]);

  // ── Apply Virtual Background (Blur, Office, Custom) ───────────────
  const applyVirtualBackground = useCallback(
    async (mode: BackgroundMode, customImgUrl?: string) => {
      setVirtualBgMode(mode);

      if (!localStreamRef.current) return;

      if (!vbProcessorRef.current) {
        vbProcessorRef.current = new VirtualBackgroundProcessor();
      }

      if (mode === 'none') {
        if (vbProcessorRef.current) {
          vbProcessorRef.current.stop();
        }
        const rawTrack = rawCameraTrackRef.current;
        if (rawTrack && rawTrack.readyState === 'live') {
          const currentVTrack = localStreamRef.current.getVideoTracks()[0];
          if (currentVTrack && currentVTrack !== rawTrack) {
            localStreamRef.current.removeTrack(currentVTrack);
            localStreamRef.current.addTrack(rawTrack);
          }
          peersRef.current.forEach((pc) => {
            const transceivers = pc.getTransceivers();
            const videoTransceiver = transceivers.find(
              (t) =>
                t.sender.track?.kind === 'video' ||
                t.receiver.track?.kind === 'video' ||
                t.mid === '1'
            );
            if (videoTransceiver && videoTransceiver.sender) {
              videoTransceiver.sender.replaceTrack(rawTrack).catch(() => {});
            } else {
              const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
              if (sender) sender.replaceTrack(rawTrack).catch(() => {});
            }
          });
          const freshStream = new MediaStream(localStreamRef.current.getTracks());
          setLocalStream(freshStream);
          setCallState((prev) => ({
            ...prev,
            localParticipant: {
              ...prev.localParticipant,
              stream: freshStream,
            },
          }));
        }
        return;
      }

      // If processor is already running, switch effect instantly on the fly without renegotiating or restarting
      if (vbProcessorRef.current && vbProcessorRef.current.isStarted()) {
        await vbProcessorRef.current.setMode(mode, customImgUrl);
        return;
      }

      // Ensure raw camera track is stored (never capture an already processed canvas track)
      if (!rawCameraTrackRef.current || rawCameraTrackRef.current.readyState === 'ended') {
        const vTrack = localStreamRef.current.getVideoTracks()[0];
        if (vTrack && !vbProcessorRef.current?.isStarted()) {
          rawCameraTrackRef.current = vTrack;
        }
      }

      if (!rawCameraTrackRef.current) return;

      const rawStream = new MediaStream([rawCameraTrackRef.current]);
      const processedTrack = await vbProcessorRef.current.start(rawStream, mode, customImgUrl);

      if (processedTrack) {
        const currentVTrack = localStreamRef.current.getVideoTracks()[0];
        if (currentVTrack) {
          localStreamRef.current.removeTrack(currentVTrack);
        }
        localStreamRef.current.addTrack(processedTrack);

        // Replace track on all connected peers
        peersRef.current.forEach((pc) => {
          const transceivers = pc.getTransceivers();
          const videoTransceiver = transceivers.find(
            (t) =>
              t.sender.track?.kind === 'video' ||
              t.receiver.track?.kind === 'video' ||
              t.mid === '1'
          );
          if (videoTransceiver && videoTransceiver.sender) {
            videoTransceiver.sender.replaceTrack(processedTrack).catch(() => {});
          } else {
            const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
            if (sender) sender.replaceTrack(processedTrack).catch(() => {});
          }
        });

        const freshStream = new MediaStream(localStreamRef.current.getTracks());
        setLocalStream(freshStream);
        setCallState((prev) => ({
          ...prev,
          localParticipant: {
            ...prev.localParticipant,
            stream: freshStream,
          },
        }));
      }
    },
    []
  );

  // ── Toggle Screen Sharing ────────────────────────────────────────
  const toggleScreenShare = useCallback(async () => {
    if (!stateRef.current.isScreenSharing && !stateRef.current.isHost && !stateRef.current.hostSettings.allowScreenShare) {
      setCallState((prev) => ({
        ...prev,
        hostNotification: 'Screen sharing is disabled by the meeting host.',
      }));
      return;
    }

    if (stateRef.current.isScreenSharing) {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      setScreenStream(null);

      const cameraTrack = localStreamRef.current?.getVideoTracks()[0] || null;

      // Reset screen transceiver on all peers
      peersRef.current.forEach(async (pc) => {
        const transceivers = pc.getTransceivers();
        const videoTransceivers = transceivers.filter(
          (t) =>
            t.receiver.track?.kind === 'video' ||
            t.sender.track?.kind === 'video' ||
            t.mid === '1' ||
            t.mid === '2'
        );
        if (videoTransceivers[1] && videoTransceivers[1].sender) {
          await videoTransceivers[1].sender.replaceTrack(null).catch(() => {});
        } else if (videoTransceivers[0] && videoTransceivers[0].sender) {
          await videoTransceivers[0].sender.replaceTrack(cameraTrack).catch(() => {});
        }
      });

      setCallState((prev) => ({
        ...prev,
        isScreenSharing: false,
        localParticipant: {
          ...prev.localParticipant,
          stream: localStreamRef.current,
          screenStream: null,
          isScreenSharing: false,
        },
      }));

      // Broadcast screen share stopped with camera state to peers via DataChannel
      const msg = JSON.stringify({
        type: 'screen-share',
        isScreenSharing: false,
        isCameraOff: stateRef.current.isCameraOff,
        userId: currentUser.id,
      });
      dataChannelsRef.current.forEach((dc) => {
        if (dc.readyState === 'open') {
          try { dc.send(msg); } catch (e) {}
        }
      });
      if (socket?.connected) {
        socket.emit('toggle-screen-share', {
          enabled: false,
          isScreenSharing: false,
          isCameraOff: stateRef.current.isCameraOff,
          userId: currentUser.id,
        });
      }
    } else {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
        });
        screenStreamRef.current = screenStream;
        setScreenStream(screenStream);

        const screenTrack = screenStream.getVideoTracks()[0];
        if (screenTrack && 'contentHint' in screenTrack) {
          screenTrack.contentHint = 'detail';
        }

        screenTrack.onended = () => {
          toggleScreenShare();
        };

        // Attach screen track to dedicated screen transceiver (index 1), keeping camera (index 0) active!
        peersRef.current.forEach(async (pc) => {
          const transceivers = pc.getTransceivers();
          const videoTransceivers = transceivers.filter(
            (t) =>
              t.receiver.track?.kind === 'video' ||
              t.sender.track?.kind === 'video' ||
              t.mid === '1' ||
              t.mid === '2'
          );
          if (videoTransceivers[1] && videoTransceivers[1].sender) {
            videoTransceivers[1].direction = 'sendrecv';
            await videoTransceivers[1].sender.replaceTrack(screenTrack).catch((err) => {
              console.warn('[ScreenShare] replaceTrack error on transceiver 1:', err);
            });
          } else if (videoTransceivers[0] && videoTransceivers[0].sender) {
            // Fallback for single-transceiver peers
            await videoTransceivers[0].sender.replaceTrack(screenTrack).catch((err) => {
              console.warn('[ScreenShare] replaceTrack error on fallback:', err);
            });
          }
        });

        setCallState((prev) => ({
          ...prev,
          isScreenSharing: true,
          localParticipant: {
            ...prev.localParticipant,
            stream: localStreamRef.current,
            screenStream,
            isScreenSharing: true,
          },
        }));

        // Broadcast screen share started to peers via DataChannel
        const msg = JSON.stringify({
          type: 'screen-share',
          isScreenSharing: true,
          isCameraOff: stateRef.current.isCameraOff,
          userId: currentUser.id,
        });
        dataChannelsRef.current.forEach((dc) => {
          if (dc.readyState === 'open') {
            try { dc.send(msg); } catch (e) {}
          }
        });
        if (socket?.connected) {
          socket.emit('toggle-screen-share', {
            enabled: true,
            isScreenSharing: true,
            isCameraOff: stateRef.current.isCameraOff,
            userId: currentUser.id,
          });
        }
      } catch (err) {
        console.warn('Screen share canceled or failed:', err);
      }
    }
  }, [currentUser.id, socket]);

  // ── Toggle Hand Raise (P2P DataChannel + Socket Fallback) ─────────
  const toggleHandRaise = useCallback(() => {
    const nextHand = !stateRef.current.isHandRaised;
    setCallState((prev) => ({
      ...prev,
      isHandRaised: nextHand,
      localParticipant: { ...prev.localParticipant, isHandRaised: nextHand },
    }));

    // 1. Direct WebRTC DataChannel broadcast to all peers (100% reliable)
    const msg = JSON.stringify({
      type: 'hand-raise',
      isHandRaised: nextHand,
      userId: currentUser.id,
      name: stateRef.current.localParticipant.name,
    });
    dataChannelsRef.current.forEach((dc) => {
      if (dc.readyState === 'open') {
        try {
          dc.send(msg);
        } catch (e) {
          console.warn('[DataChannel] send hand-raise error:', e);
        }
      }
    });

    // 2. Also emit over socket as fallback (no duplicates)
    if (socket?.connected) {
      const payload = {
        roomId: stateRef.current.roomId,
        roomCode: stateRef.current.roomId,
        userId: currentUser.id,
        socketId: socket.id,
        id: socket.id,
        isHandRaised: nextHand,
      };
      socket.emit('hand-raise', payload);
    }
  }, [currentUser.id, socket]);

  // ── Host control socket listeners (useCallback so they are stable for the socket effect deps) ──
  const onHostMuteUser = useCallback(
    (payload: any = {}) => {
      const targetId = payload.socketId || payload.userId || payload.targetId || payload.id;
      if (!targetId) return;
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) =>
          p.id === targetId || p.socketId === targetId || p.userId === targetId
            ? { ...p, isMuted: true }
            : p
        ),
      }));
      if (targetId === currentUser.id || targetId === socket?.id) {
        localStreamRef.current?.getAudioTracks().forEach((t) => {
          t.enabled = false;
        });
        setCallState((prev) => ({
          ...prev,
          isMuted: true,
          localParticipant: { ...prev.localParticipant, isMuted: true },
          hostNotification: 'You were muted by the meeting host.',
        }));
      }
    },
    [currentUser.id, socket]
  );

  const onHostMuteAll = useCallback(
    (payload: any = {}) => {
      const isMeHost =
        stateRef.current.isHost ||
        (payload?.hostSocketId &&
          (payload.hostSocketId === socket?.id || payload.hostSocketId === currentUser.id));

      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) => ({ ...p, isMuted: true })),
        hostNotification: isMeHost
          ? 'You muted all participants.'
          : 'All participants were muted by the meeting host.',
        ...(isMeHost
          ? {}
          : {
              isMuted: true,
              localParticipant: { ...prev.localParticipant, isMuted: true },
            }),
      }));

      if (!isMeHost) {
        localStreamRef.current?.getAudioTracks().forEach((t) => {
          t.enabled = false;
        });
        if (socket?.connected) {
          socket.emit('toggle-audio', { enabled: false, isMuted: true });
        }
      }
    },
    [currentUser.id, socket]
  );

  const onHostStopScreenShare = useCallback(
    (payload: any = {}) => {
      const targetId = payload.socketId || payload.userId || payload.targetId || payload.id;
      if (!targetId) return;
      const isMe = targetId === currentUser.id || targetId === socket?.id;
      if (isMe && stateRef.current.isScreenSharing) {
        toggleScreenShareRef.current();
      }
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) =>
          p.id === targetId || p.socketId === targetId || p.userId === targetId
            ? { ...p, isScreenSharing: false, screenStream: null }
            : p
        ),
      }));
    },
    [currentUser.id, socket]
  );

  const onHostRemove = useCallback((payload: any = {}) => {
    if (stateRef.current.status === 'idle') return;
    const targetId = payload?.targetSocketId || payload?.targetId || payload?.socketId;
    if (targetId && targetId !== socket?.id && targetId !== currentUser.id) {
      kickedPeerIdsRef.current.add(targetId);
      window.setTimeout(() => kickedPeerIdsRef.current.delete(targetId), 15000);
      const pc = peersRef.current.get(targetId);
      if (pc) {
        pc.close();
        peersRef.current.delete(targetId);
      }
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.filter(
          (p) => p.id !== targetId && p.socketId !== targetId && p.userId !== targetId
        ),
      }));
      return;
    }
    // Kicked user: stop tracks, close peer connections, disconnect socket, and return to Home (/)
    leaveGroupCallRef.current();
    try {
      socket?.disconnect();
    } catch {}
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      window.history.replaceState(null, '', '/');
    } else if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState(null, '', '/');
    }
    setCallState((prev) => ({ ...prev, roomId: null }));
    setRemovedNotice(payload?.reason || 'You were removed from the meeting by the host.');
  }, [currentUser.id, socket]);

  const onHostSettingsUpdate = useCallback(
    (payload: any = {}) => {
      const rawSettings = payload?.settings || payload || {};
      const prevSettings = stateRef.current.hostSettings;
      const allowMic = typeof rawSettings.allowMic === 'boolean'
        ? rawSettings.allowMic
        : (typeof rawSettings.allowUnmute === 'boolean' ? rawSettings.allowUnmute : true);
      const allowVideo = typeof rawSettings.allowVideo === 'boolean'
        ? rawSettings.allowVideo
        : (typeof rawSettings.allowCamera === 'boolean' ? rawSettings.allowCamera : true);
      const allowScreenShare = typeof rawSettings.allowScreenShare === 'boolean'
        ? rawSettings.allowScreenShare
        : true;
      const allowChat = typeof rawSettings.allowChat === 'boolean'
        ? rawSettings.allowChat
        : true;
      const allowRecording = typeof rawSettings.allowRecording === 'boolean'
        ? rawSettings.allowRecording
        : false;
      const waitingRoom = typeof rawSettings.waitingRoom === 'boolean'
        ? rawSettings.waitingRoom
        : (typeof rawSettings.requireApprovalToJoin === 'boolean' ? rawSettings.requireApprovalToJoin : true);

      const updated: HostSettings = {
        allowScreenShare,
        allowChat,
        allowMic,
        allowUnmute: allowMic,
        allowVideo,
        allowCamera: allowVideo,
        allowRecording,
        waitingRoom,
        requireApprovalToJoin: waitingRoom,
      };

      setCallState((prev) => ({
        ...prev,
        hostSettings: updated,
      }));

      // If host disabled mic permission, immediately disable participant's mic:
      if (!allowMic && !stateRef.current.isHost) {
        localStreamRef.current?.getAudioTracks().forEach((track) => (track.enabled = false));
        setCallState((prev) => ({
          ...prev,
          isMuted: true,
          localParticipant: { ...prev.localParticipant, isMuted: true },
          hostNotification: 'The host has turned off microphones for participants.',
        }));
        if (socket?.connected) {
          socket.emit('toggle-audio', { enabled: false, isMuted: true });
        }
      } else if (allowMic && !prevSettings.allowUnmute && !stateRef.current.isHost) {
        setCallState((prev) => ({
          ...prev,
          hostNotification: 'The host has re-enabled microphones. You can unmute now.',
        }));
      }

      // If host disabled video permission, immediately turn off participant's camera:
      if (!allowVideo && !stateRef.current.isHost) {
        localStreamRef.current?.getVideoTracks().forEach((track) => (track.enabled = false));
        setCallState((prev) => ({
          ...prev,
          isCameraOff: true,
          localParticipant: { ...prev.localParticipant, isCameraOff: true },
          hostNotification: 'The host has turned off cameras for participants.',
        }));
        if (socket?.connected) {
          socket.emit('toggle-video', { enabled: false, isCameraOff: true });
        }
      } else if (allowVideo && !prevSettings.allowCamera && !stateRef.current.isHost) {
        setCallState((prev) => ({
          ...prev,
          hostNotification: 'The host has re-enabled cameras.',
        }));
      }

      // If host disabled screen share, immediately stop participant's screen share:
      if (!allowScreenShare && stateRef.current.isScreenSharing && !stateRef.current.isHost) {
        toggleScreenShareRef.current();
      }
    },
    [socket]
  );

  // ── Socket Room Listeners (Frontend Integration Guide Compliant) ─
  useEffect(() => {
    if (!socket) return;

    // 1. Peer Discovery: Server sends existing users to joiner
    const onAllUsers = async (payload: any = {}) => {
      const rawUsers = Array.isArray(payload?.users)
        ? payload.users
        : Array.isArray(payload?.peers)
        ? payload.peers
        : Array.isArray(payload)
        ? payload
        : [];

      const startedAt = payload?.startedAt;
      const hostSocketId = payload?.hostSocketId;
      if (startedAt) {
        startedAtRef.current = startedAt;
      }
      if (Array.isArray(payload?.activeRecorders)) {
        setRemoteRecorders(payload.activeRecorders);
      }

      setCallState((prev) => {
        let currentList = prev.participants;
        for (const u of rawUsers) {
          const uid = u.socketId || u.userId || u.id;
          if (!uid) continue;
          currentList = upsertParticipant(currentList, {
            id: uid,
            socketId: u.socketId || u.id,
            userId: u.userId || u.id,
            name: u.userName || u.name || `User_${uid.slice(0, 4)}`,
            isMuted: u.isMuted ?? false,
            isCameraOff: typeof u.isCameraOff === 'boolean' ? u.isCameraOff : false,
            isHandRaised: u.isHandRaised ?? false,
            isHost: u.isHost ?? (hostSocketId ? hostSocketId === uid : false),
          });
        }
        // Only treat local user as host if server explicitly confirms via myInfo.isHost or hostSocketId
        const isMeHost =
          typeof payload?.myInfo?.isHost === 'boolean'
            ? payload.myInfo.isHost
            : hostSocketId
            ? hostSocketId === socket?.id
            : prev.isHost;

        return {
          ...prev,
          startedAt: startedAt || prev.startedAt,
          hostSocketId: hostSocketId || prev.hostSocketId,
          hostSettings: payload?.settings ? { ...prev.hostSettings, ...payload.settings } : prev.hostSettings,
          durationSec: startedAt
            ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
            : prev.durationSec,
          isHost: isMeHost,
          participants: currentList,
          localParticipant: {
            ...prev.localParticipant,
            isHost: isMeHost,
          },
        };
      });

      // Joiner initiates offers to all existing peers
      for (const user of rawUsers) {
        const targetSocketId = user?.socketId || user?.id;
        const targetUserId = user?.userId || user?.id;
        if (
          targetSocketId &&
          targetSocketId !== socket.id &&
          targetSocketId !== currentUser.id &&
          targetUserId !== currentUser.id
        ) {
          await createPeer(targetSocketId, user.userName || user.name, true);
        }
      }
    };

    // 2. Peer Discovery: Existing users receive new joiner
    const onUserConnected = async (payload: any = {}) => {
      const socketId = payload.socketId || payload.id || payload.user?.id;
      const userId = payload.userId || payload.user?.userId || payload.user?.id || socketId;
      const userName = payload.userName || payload.user?.name || `User_${(socketId || '').slice(0, 4)}`;

      if (!socketId) return;
      if (
        socketId === socket.id ||
        socketId === currentUser.id ||
        userId === currentUser.id ||
        kickedPeerIdsRef.current.has(socketId)
      ) {
        return; // Ignore self or kicked old socket
      }


      setCallState((prev) => ({
        ...prev,
        participants: upsertParticipant(prev.participants, {
          id: socketId,
          socketId,
          userId,
          name: userName,
          isCameraOff: typeof payload.isCameraOff === 'boolean' ? payload.isCameraOff : false,
          isHost: Boolean(payload.isHost),
        }),
      }));

      // Existing peer prepares connection and waits for the new joiner's offer
      await createPeer(socketId, userName, false);
    };

    // 3. Receiving SDP Offer
    const onOffer = async ({ from, offer, sdp, senderId, userName, name }: { from?: string; offer?: any; sdp?: any; senderId?: string; userName?: string; name?: string }) => {
      const peerId = from || senderId;
      const remoteOffer = offer || sdp;
      if (
        !peerId ||
        !remoteOffer ||
        peerId === socket.id ||
        peerId === currentUser.id ||
        kickedPeerIdsRef.current.has(peerId)
      ) return;

      const existingUser = stateRef.current.participants.find(
        (p) => p.socketId === peerId || p.id === peerId
      );
      const pc = await createPeer(peerId, userName || name || existingUser?.name, false);
      if (!pc) return;

      try {
        // Guard against duplicate / colliding offer processing
        if (pc.signalingState !== 'stable') {
          if (pc.signalingState === 'have-remote-offer') {
            console.warn(`[Web Mesh] Ignoring duplicate in-flight offer from ${peerId}`);
            return;
          }
          try {
            await pc.setLocalDescription({ type: 'rollback' });
          } catch (rbErr) {
            console.warn('[Web Mesh] Rollback failed, continuing:', rbErr);
          }
        }

        await pc.setRemoteDescription(new RTCSessionDescription(remoteOffer));
        // Crucial: Bind local tracks to transceivers so the answer includes local camera/screen with sendrecv!
        await attachLocalTracksToPeer(pc);
        // Drain buffered ICE candidates after setting remote description
        await drainPendingCandidates(peerId, pc);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        const answerData = { type: answer.type, sdp: answer.sdp };
        socket.emit('answer', {
          targetId: peerId,
          to: peerId,
          answer: answerData,
        });
      } catch (e) {
        console.error('Error handling offer from peer:', peerId, e);
      }
    };

    // 4. Receiving SDP Answer
    const onAnswer = async ({ from, answer, sdp, senderId }: { from?: string; answer?: any; sdp?: any; senderId?: string }) => {
      const peerId = from || senderId;
      const remoteAnswer = answer || sdp;
      if (!peerId || !remoteAnswer) return;

      const pc = peersRef.current.get(peerId);
      if (pc) {
        if (pc.signalingState !== 'have-local-offer') {
          console.warn(`[Web Mesh] Ignoring duplicate/unexpected answer from ${peerId} (signalingState: ${pc.signalingState})`);
          return;
        }
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(remoteAnswer));
          // Drain buffered ICE candidates after setting remote description
          await drainPendingCandidates(peerId, pc);
        } catch (e) {
          console.error('Error handling answer from peer:', peerId, e);
        }
      }
    };

    // 5. Receiving ICE Candidate
    const onIceCandidate = async ({ from, candidate, senderId }: { from?: string; candidate: any; senderId?: string }) => {
      const peerId = from || senderId;
      if (!peerId || !candidate) return;

      const candKey = `${peerId}_${candidate.candidate || candidate.sdpMid}_${candidate.sdpMLineIndex}`;
      if (processedCandidatesRef.current.has(candKey)) {
        return;
      }
      processedCandidatesRef.current.add(candKey);

      const pc = peersRef.current.get(peerId);
      if (pc && pc.remoteDescription && pc.remoteDescription.type) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          console.warn('Error adding ICE candidate from peer:', peerId, e);
        }
      } else {
        // Buffer candidate until remote description is set
        queueCandidate(peerId, candidate);
      }
    };

    // 6. User Disconnected / Left
    const onUserDisconnected = (payload: any = {}) => {
      const peerId = payload.socketId || payload.userId || payload.id;
      if (!peerId) return;


      // Close WebRTC peer connection
      for (const [key, pc] of peersRef.current.entries()) {
        if (key === peerId || key === payload.socketId || key === payload.userId) {
          pc.close();
          peersRef.current.delete(key);
          peerStreamsRef.current.delete(key);
          peerScreenStreamsRef.current.delete(key);
        }
      }
      dataChannelsRef.current.delete(peerId);

      // Clean up Web Audio analyser for this peer (prevents ghost audio detection & memory leak)
      const oldAnalyser = remoteAnalysersRef.current.get(peerId);
      if (oldAnalyser) {
        try {
          oldAnalyser.source.disconnect();
        } catch {}
        remoteAnalysersRef.current.delete(peerId);
      }
      // Also try socketId key
      const oldAnalyserBySocket = remoteAnalysersRef.current.get(payload.socketId);
      if (oldAnalyserBySocket && oldAnalyserBySocket !== oldAnalyser) {
        try {
          oldAnalyserBySocket.source.disconnect();
        } catch {}
        remoteAnalysersRef.current.delete(payload.socketId);
      }

      // Clear buffered ICE candidates for this peer (prevents unbounded memory growth)
      pendingCandidatesRef.current.delete(peerId);
      if (payload.socketId) pendingCandidatesRef.current.delete(payload.socketId);
      iceRestartAttemptsRef.current.delete(peerId);
      if (payload.socketId) iceRestartAttemptsRef.current.delete(payload.socketId);

      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.filter(
          (p) =>
            p.id !== peerId &&
            p.socketId !== peerId &&
            p.userId !== peerId &&
            (!payload.socketId || p.socketId !== payload.socketId) &&
            (!payload.userId || p.userId !== payload.userId)
        ),
      }));
    };
    onUserDisconnectedRef.current = onUserDisconnected;

    // 7. Peer Media Toggles
    const onPeerToggleAudio = ({ socketId, userId, id, enabled, isMuted }: any) => {
      const peerId = socketId || userId || id;
      if (!peerId) return;
      const effectiveMuted = typeof isMuted === 'boolean' ? isMuted : !enabled;
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) =>
          p.id === peerId || p.socketId === peerId || p.userId === peerId
            ? { ...p, isMuted: effectiveMuted }
            : p
        ),
      }));
    };

    const onPeerMediaToggle = ({ socketId, userId, id, isMuted, isCameraOff }: any) => {
      const peerId = socketId || userId || id;
      if (!peerId) return;
      setCallState((prev) => ({
        ...prev,
        ...(isMuted === false && prev.hostNotification === 'All participants have been muted.'
          ? { hostNotification: null }
          : {}),
        participants: prev.participants.map((p) => {
          if (p.id === peerId || p.socketId === peerId || p.userId === peerId) {
            return {
              ...p,
              ...(typeof isMuted === 'boolean' ? { isMuted } : {}),
              ...(typeof isCameraOff === 'boolean' ? { isCameraOff } : {}),
            };
          }
          return p;
        }),
      }));
    };

    const onPeerToggleVideo = ({ socketId, userId, id, enabled }: any) => {
      const peerId = socketId || userId || id;
      if (!peerId) return;
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) =>
          p.id === peerId || p.socketId === peerId || p.userId === peerId
            ? { ...p, isCameraOff: !enabled }
            : p
        ),
      }));
    };

    // 8. Hand Raise Listener (from Socket)
    const onPeerHandRaise = (payload: any = {}) => {
      const peerId = payload.socketId || payload.userId || payload.id || payload.user?.id;
      if (!peerId) return;

      const isHandRaised =
        typeof payload.isHandRaised === 'boolean'
          ? payload.isHandRaised
          : typeof payload.enabled === 'boolean'
          ? payload.enabled
          : typeof payload.raised === 'boolean'
          ? payload.raised
          : true;

      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) => {
          const match =
            p.id === peerId ||
            p.socketId === peerId ||
            p.userId === peerId ||
            (payload.socketId && p.socketId === payload.socketId) ||
            (payload.userId && p.userId === payload.userId) ||
            (payload.id && p.id === payload.id);
          return match ? { ...p, isHandRaised } : p;
        }),
      }));
    };

    // 9. Display Name Change Listener (from Socket)
    const onPeerNameChange = (payload: any = {}) => {
      const peerId = payload.socketId || payload.userId || payload.id;
      const updatedName = payload.userName || payload.name;
      if (!peerId || !updatedName) return;

      setCallState((prev) => {
        const oldPeer = prev.participants.find(
          (p) =>
            p.id === peerId ||
            p.socketId === peerId ||
            p.userId === peerId
        );
        const updatedNotification =
          oldPeer?.name && prev.hostNotification && prev.hostNotification.includes(oldPeer.name)
            ? prev.hostNotification.replace(oldPeer.name, updatedName)
            : prev.hostNotification;

        return {
          ...prev,
          hostNotification: updatedNotification,
          participants: prev.participants.map((p) => {
            const match =
              p.id === peerId ||
              p.socketId === peerId ||
              p.userId === peerId ||
              (payload.socketId && p.socketId === payload.socketId) ||
              (payload.userId && p.userId === payload.userId);
            return match ? { ...p, name: updatedName } : p;
          }),
        };
      });
    };

    // 10. Screen Share Toggle Listener (from Socket)
    const onPeerToggleScreenShare = (payload: any = {}) => {
      const peerId = payload.socketId || payload.userId || payload.id;
      if (!peerId) return;
      const isScreenSharing =
        typeof payload.enabled === 'boolean'
          ? payload.enabled
          : !!payload.isScreenSharing;
      const remoteCameraOff =
        typeof payload.isCameraOff === 'boolean' ? payload.isCameraOff : undefined;

      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) =>
          p.id === peerId || p.socketId === peerId || p.userId === peerId
            ? {
                ...p,
                isScreenSharing,
                isCameraOff: isScreenSharing
                  ? false
                  : remoteCameraOff !== undefined
                  ? remoteCameraOff
                  : p.isCameraOff,
              }
            : p
        ),
      }));
    };

    // 11. Waiting Room Approval Events
    const onWaitingApproval = ({ roomCode }: { roomCode: string }) => {
      setCallState((prev) => ({
        ...prev,
        status: 'waiting_approval',
        roomId: roomCode || prev.roomId,
      }));
    };

    const onAdmitted = (payload: any = {}, isLegacyRoomAdmitted = false) => {
      const targetRoom = payload?.roomCode || stateRef.current.roomId;
      setCallState((prev) => ({
        ...prev,
        status: 'joined',
        roomId: targetRoom,
        ...(payload?.startedAt ? { startedAt: payload.startedAt } : {}),
        ...(payload?.hostSocketId ? { hostSocketId: payload.hostSocketId } : {}),
      }));
      if (payload?.startedAt) {
        startedAtRef.current = payload.startedAt;
      }
      if (payload?.settings) {
        onHostSettingsUpdate(payload.settings);
      }
      if (targetRoom) {
        socket.emit('chat:get-history', { roomCode: targetRoom }, (res: any) => {
          if (Array.isArray(res?.messages)) {
            setChat(res.messages);
          }
        });
      }
      if (Array.isArray(payload?.users)) {
        onAllUsers(payload);
        return;
      }
      if (!isLegacyRoomAdmitted) {
        return;
      }
      // Legacy local server.js flow: emit join-room with isAdmitted: true
      socket.emit(
        'join-room',
        {
          roomCode: targetRoom,
          roomId: targetRoom,
          userName: stateRef.current.localParticipant.name,
          name: stateRef.current.localParticipant.name,
          displayName: stateRef.current.localParticipant.name,
          userId: currentUser.id,
          isAdmitted: true,
          isHost: false,
          user: {
            id: currentUser.id,
            name: stateRef.current.localParticipant.name,
            userName: stateRef.current.localParticipant.name,
            isHost: false,
          },
          isCameraOff: stateRef.current.isCameraOff,
          isMuted: stateRef.current.isMuted,
        },
        () => {}
      );
    };
    const onLegacyRoomAdmitted = (payload: any = {}) => onAdmitted(payload, true);
    const onAdmittedToRoom = (payload: any = {}) => onAdmitted(payload, false);

    const onDenied = ({ roomCode }: { roomCode: string }) => {
      setCallState((prev) => ({
        ...prev,
        status: 'denied',
        roomId: roomCode || prev.roomId,
      }));
    };

    const onKnockRequest = (req: { socketId: string; userId: string; userName: string }) => {
      if (!req?.socketId || recentlyAdmittedRef.current.has(req.socketId)) return;
      let shouldChime = false;
      setCallState((prev) => {
        if (prev.participants.some((p) => p.socketId === req.socketId || p.id === req.socketId)) {
          return prev;
        }
        const alreadyWaiting = prev.knockRequests.some((k) => k.socketId === req.socketId);
        if (!alreadyWaiting) {
          shouldChime = true;
        }
        return {
          ...prev,
          knockRequests: [
            ...prev.knockRequests.filter((k) => k.socketId !== req.socketId),
            req,
          ],
        };
      });
      if (shouldChime) {
        playKnockChime();
      }
    };

    const onHostChanged = (payload: any = {}) => {
      const newHost = payload.newHost || {};
      const newHostSocketId = newHost.socketId;
      if (!newHostSocketId) return;

      const isMeNowHost = socket?.id === newHostSocketId || currentUser.id === newHost.userId;
      setCallState((prev) => {
        const matched = prev.participants.find(
          (p) => p.socketId === newHostSocketId || p.id === newHostSocketId
        );
        const displayName = matched?.name || newHost.userName || 'A participant';
        return {
          ...prev,
          isHost: isMeNowHost,
          hostSocketId: newHostSocketId,
          hostNotification: isMeNowHost
            ? 'You are now the meeting host.'
            : `${displayName} is now the meeting host.`,
          participants: prev.participants.map((p) => ({
            ...p,
            isHost: p.socketId === newHostSocketId || p.id === newHostSocketId,
          })),
          localParticipant: {
            ...prev.localParticipant,
            isHost: isMeNowHost,
          },
        };
      });
    };

    const onRecordingStatus = (payload: any = {}) => {
      if (Array.isArray(payload?.activeRecorders)) {
        setRemoteRecorders(payload.activeRecorders);
        const others = payload.activeRecorders.filter((r: any) => r.socketId !== socket?.id);
        if (others.length > 0 && payload.isRecording) {
          setRecordingConsentPrompt({
            recorderName: others[0].userName || 'Host',
            recordingType: others[0].recordingType || 'audio',
          });
        } else {
          setRecordingConsentPrompt(null);
        }
      }
    };

    // Register clean, non-duplicate standard socket events
    socket.on('all-users', onAllUsers);
    socket.on('user-connected', onUserConnected);
    socket.on('offer', onOffer);
    socket.on('answer', onAnswer);
    socket.on('ice-candidate', onIceCandidate);
    socket.on('user-disconnected', onUserDisconnected);
    socket.on('user-left', onUserDisconnected);
    socket.on('toggle-audio', onPeerToggleAudio);
    socket.on('toggle-video', onPeerToggleVideo);
    socket.on('peer:toggle-audio', onPeerToggleAudio);
    socket.on('peer:toggle-video', onPeerToggleVideo);
    socket.on('peer:media-toggle', onPeerMediaToggle);
    socket.on('toggle-screen-share', onPeerToggleScreenShare);
    socket.on('peer:toggle-screen-share', onPeerToggleScreenShare);
    socket.on('hand-raise', onPeerHandRaise);
    socket.on('change-name', onPeerNameChange);
    socket.on('recording-status', onRecordingStatus);
    const onChatMessage = (raw: any) => {
      if (
        (raw?.socketId && raw.socketId === socket?.id) ||
        (raw?.userId && raw.userId === currentUser.id)
      ) {
        return;
      }
      const msg: ChatMessage = {
        id: raw?.id || `${raw?.socketId || 'srv'}-${raw?.ts || Date.now()}`,
        userId: raw?.userId || raw?.socketId || 'remote',
        name: raw?.name || raw?.userName || 'Participant',
        text: raw?.text || '',
        ts: raw?.ts || Date.now(),
        ...(raw?.file
          ? { file: raw.file }
          : raw?.fileUrl
          ? { file: { name: raw.fileName || 'attachment', size: 0, type: '', dataUrl: raw.fileUrl } }
          : {}),
      };
      if (!msg.text && !msg.file) return;
      setChat((p) => {
        const dup = p.some(
          (x) =>
            x.id === msg.id ||
            (x.text === msg.text &&
              x.name === msg.name &&
              Math.abs(x.ts - msg.ts) < 5000)
        );
        return dup ? p : [...p, msg];
      });
      setUnreadChat((c) => c + 1);
    };
    const normalizePoll = (raw: any): PollItem | null => {
      if (!raw?.question) return null;
      const rawOpts = Array.isArray(raw.options) ? raw.options : [];
      return {
        id: raw.id || `poll_${raw.createdAt || Date.now()}`,
        question: raw.question,
        createdBy: raw.createdBy || 'Host',
        createdAt: raw.createdAt || Date.now(),
        options: rawOpts.map((o: any, idx: number) => {
          if (typeof o === 'string') return { id: String(idx), text: o, votes: [] };
          const voters = Array.isArray(o?.voters)
            ? o.voters
            : Array.isArray(o?.votes)
            ? o.votes
            : [];
          const numCount =
            typeof o?.count === 'number'
              ? o.count
              : typeof o?.voteCount === 'number'
              ? o.voteCount
              : typeof o?.votes === 'number'
              ? o.votes
              : undefined;
          return {
            id: o?.id ?? String(idx),
            text: o?.text ?? `Option ${idx + 1}`,
            votes: voters,
            ...(numCount !== undefined ? { count: numCount } : {}),
          };
        }),
      };
    };
    const normalizeQa = (raw: any): QAItem | null => {
      if (!raw?.text) return null;
      const upvoters = Array.isArray(raw.upvotes)
        ? raw.upvotes
        : Array.isArray(raw.voters)
        ? raw.voters
        : [];
      const upNum =
        typeof raw.upvoteCount === 'number'
          ? raw.upvoteCount
          : typeof raw.count === 'number'
          ? raw.count
          : typeof raw.upvotes === 'number'
          ? raw.upvotes
          : undefined;
      return {
        id: raw.id || `qa_${raw.createdAt || Date.now()}`,
        text: raw.text,
        author: raw.author || raw.userName || 'Participant',
        upvotes: upvoters,
        createdAt: raw.createdAt || Date.now(),
        ...(upNum !== undefined ? { upvoteCount: upNum } : {}),
      } as QAItem;
    };
    const getPollTotal = (p: PollItem) =>
      p.options.reduce(
        (s, o: any) =>
          s + Math.max(Array.isArray(o?.votes) ? o.votes.length : 0, Number(o?.count ?? 0) || 0),
        0
      );
    const onPollUpsert = (rawPoll: any) => {
      const poll = normalizePoll(rawPoll);
      if (!poll) return;
      setPolls((prev) => {
        const qNorm = poll.question.trim().toLowerCase();
        const idx = prev.findIndex(
          (p) => p.id === poll.id || p.question.trim().toLowerCase() === qNorm
        );
        if (idx >= 0) {
          const existing = prev[idx];
          if (getPollTotal(poll) === 0 && getPollTotal(existing) > 0) {
            return prev.map((p, i) => (i === idx ? { ...poll, options: existing.options } : p));
          }
          return prev.map((p, i) => (i === idx ? poll : p));
        }
        return [...prev, poll];
      });
    };
    const getQaCount = (item: any) =>
      Math.max(
        Array.isArray(item?.upvotes) ? item.upvotes.length : 0,
        Number(item?.upvoteCount ?? item?.count ?? (typeof item?.upvotes === 'number' ? item.upvotes : 0)) || 0
      );
    const onQaUpsert = (rawQ: any) => {
      const q = normalizeQa(rawQ);
      if (!q) return;
      setQuestions((prev) => {
        const tNorm = q.text.trim().toLowerCase();
        const idx = prev.findIndex(
          (item) => item.id === q.id || item.text.trim().toLowerCase() === tNorm
        );
        if (idx >= 0) {
          const existing = prev[idx];
          if (getQaCount(q) === 0 && getQaCount(existing) > 0) {
            return prev.map((item, i) => (i === idx ? { ...q, upvotes: existing.upvotes } : item));
          }
          return prev.map((item, i) => (i === idx ? q : item));
        }
        return [...prev, q];
      });
    };
    const onRecordingStarted = (payload: any) => {
      const name = payload?.userName || 'Someone';
      setRemoteRecorders((prev) => (prev.includes(name) ? prev : [...prev, name]));
    };
    const onRecordingStopped = () => {
      setRemoteRecorders([]);
    };
    const onRoomLocked = (payload: any) => {
      setRemovedNotice(payload?.reason || 'This meeting is locked by the host.');
      leaveGroupCallRef.current?.();
    };
    const onBreakoutAssigned = (payload: any) => {
      const code = payload?.subRoomCode || payload?.breakoutRoomCode;
      if (code) {
        setBreakoutAssignment({ ...payload, breakoutRoomCode: code });
      }
    };
    const onBreakoutClosed = (payload: any) => {
      setBreakoutAssignment(null);
      setCallState((prev) => ({
        ...prev,
        hostNotification: payload?.mainRoomCode
          ? 'Breakout rooms closed. Returning to main meeting.'
          : 'Breakout rooms closed.',
      }));
    };
    const onBreakoutHelpRequested = (payload: any) => {
      setCallState((prev) => ({
        ...prev,
        hostNotification: `${payload?.userName || 'A participant'} requested help in ${payload?.roomName || 'a breakout room'}.`,
      }));
    };
    const onMeetingTimeWarning = (payload: any) => {
      setNinetyMinWarning(
        payload?.message ||
          (payload?.remainingMinutes
            ? `Free meeting ends in ${payload.remainingMinutes} minutes (90-min limit).`
            : 'Free meeting limit approaching.')
      );
    };
    const onMeetingEnded = () => {
      setRemovedNotice('Meeting ended (90-minute free limit reached).');
      leaveGroupCallRef.current?.();
    };

    socket.on('chat:history', (payload: any) => {
      if (Array.isArray(payload?.messages)) {
        setChat(payload.messages);
      }
    });
    socket.on('chat:message', onChatMessage);
    socket.on('polls:sync', (payload: any) => {
      if (Array.isArray(payload?.polls)) {
        payload.polls.forEach((p: any) => onPollUpsert(p));
      }
    });
    socket.on('poll:created', onPollUpsert);
    socket.on('poll:updated', onPollUpsert);
    socket.on('poll:closed', onPollUpsert);
    socket.on('qa:sync', (payload: any) => {
      if (Array.isArray(payload?.questions)) {
        payload.questions.forEach((q: any) => onQaUpsert(q));
      }
    });
    socket.on('qa:added', onQaUpsert);
    socket.on('qa:updated', onQaUpsert);
    socket.on('room:lock-changed', (payload: any) => {
      setIsLocked(Boolean(payload?.isLocked));
      setCallState((prev) => ({
        ...prev,
        hostNotification: payload?.isLocked
          ? 'The host locked this meeting.'
          : 'The host unlocked this meeting.',
      }));
    });
    socket.on('room:locked', onRoomLocked);
    socket.on('host:cohost-granted', () => {
      setCallState((prev) => ({
        ...prev,
        isHost: true,
        localParticipant: { ...prev.localParticipant, isHost: true, isCoHost: true },
        hostNotification: 'You have been made a Co-Host.',
      }));
    });
    socket.on('peer:cohost-updated', (payload: any) => {
      if (!payload?.socketId) return;
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) =>
          p.socketId === payload.socketId || p.id === payload.socketId
            ? { ...p, isHost: true, isCoHost: true }
            : p
        ),
      }));
    });
    socket.on('breakout:assigned', onBreakoutAssigned);
    socket.on('breakout:return', onBreakoutClosed);
    socket.on('breakout:closed', onBreakoutClosed);
    socket.on('breakout:help-requested', onBreakoutHelpRequested);
    socket.on('caption:line', (payload: any) => {
      if (!payload?.text) return;
      if (
        (payload.socketId && payload.socketId === socket?.id) ||
        (payload.userId && payload.userId === currentUser.id)
      ) {
        return;
      }
      const entry: CaptionEntry = {
        id: payload.id || `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        userName: payload.userName || 'Speaker',
        text: payload.text,
        lang: payload.lang || 'en-IN',
        ts: payload.ts || Date.now(),
      };
      setCaptionsList((prev) => {
        const idx = prev.findIndex((c) => c.id === entry.id);
        if (idx >= 0) {
          return prev.map((c, i) => (i === idx ? entry : c));
        }
        return [...prev.slice(-199), entry];
      });
    });
    socket.on('recording-started', onRecordingStarted);
    socket.on('recording-stopped', onRecordingStopped);
    socket.on('recording:consent-response', (payload: any) => {
      if (payload && payload.accepted === false) {
        const sid = payload.socketId || payload.userId;
        if (sid) {
          setDeclinedRecorderIds((prev) => (prev.includes(sid) ? prev : [...prev, sid]));
        }
      }
    });
    socket.on('meeting:time-warning', onMeetingTimeWarning);
    socket.on('meeting-ended', onMeetingEnded);
    // Waiting room events
    socket.on('room:waiting-approval', onWaitingApproval);
    socket.on('room:admitted', onLegacyRoomAdmitted);
    socket.on('admitted-to-room', onAdmittedToRoom);
    socket.on('room:denied', onDenied);
    socket.on('rejected-from-room', onDenied);
    socket.on('room:knock-request', onKnockRequest);
    socket.on('user-waiting', onKnockRequest);
    // Host control events from signaling server
    socket.on('force-mute', onHostMuteAll);
    socket.on('host:mute-user', onHostMuteUser);
    socket.on('host:mute-all', onHostMuteAll);
    socket.on('host:stop-screenshare', onHostStopScreenShare);
    socket.on('host-remove', onHostRemove);
    socket.on('kicked-from-room', onHostRemove);
    socket.on('user-kicked', onHostRemove);
    socket.on('removed-from-room', onHostRemove);
    socket.on('host-controls-updated', onHostSettingsUpdate);
    socket.on('peer:host-settings', onHostSettingsUpdate);
    socket.on('host:settings-update', onHostSettingsUpdate);
    socket.on('host-changed', onHostChanged);

    return () => {
      socket.off('all-users', onAllUsers);
      socket.off('user-connected', onUserConnected);
      socket.off('offer', onOffer);
      socket.off('answer', onAnswer);
      socket.off('ice-candidate', onIceCandidate);
      socket.off('user-disconnected', onUserDisconnected);
      socket.off('user-left', onUserDisconnected);
      socket.off('toggle-audio', onPeerToggleAudio);
      socket.off('toggle-video', onPeerToggleVideo);
      socket.off('peer:toggle-audio', onPeerToggleAudio);
      socket.off('peer:toggle-video', onPeerToggleVideo);
      socket.off('peer:media-toggle', onPeerMediaToggle);
      socket.off('toggle-screen-share', onPeerToggleScreenShare);
      socket.off('peer:toggle-screen-share', onPeerToggleScreenShare);
      socket.off('hand-raise', onPeerHandRaise);
      socket.off('change-name', onPeerNameChange);
      socket.off('recording-status', onRecordingStatus);
      socket.off('chat:message', onChatMessage);
      socket.off('poll:created', onPollUpsert);
      socket.off('poll:updated', onPollUpsert);
      socket.off('poll:closed', onPollUpsert);
      socket.off('qa:added', onQaUpsert);
      socket.off('qa:updated', onQaUpsert);
      socket.off('room:locked', onRoomLocked);
      socket.off('breakout:assigned', onBreakoutAssigned);
      socket.off('breakout:return', onBreakoutClosed);
      socket.off('breakout:closed', onBreakoutClosed);
      socket.off('breakout:help-requested', onBreakoutHelpRequested);
      socket.off('recording-started', onRecordingStarted);
      socket.off('recording-stopped', onRecordingStopped);
      socket.off('meeting:time-warning', onMeetingTimeWarning);
      socket.off('meeting-ended', onMeetingEnded);
      socket.off('room:waiting-approval', onWaitingApproval);
      socket.off('room:admitted', onLegacyRoomAdmitted);
      socket.off('admitted-to-room', onAdmittedToRoom);
      socket.off('room:denied', onDenied);
      socket.off('rejected-from-room', onDenied);
      socket.off('room:knock-request', onKnockRequest);
      socket.off('user-waiting', onKnockRequest);
      socket.off('force-mute', onHostMuteAll);
      socket.off('host:mute-user', onHostMuteUser);
      socket.off('host:mute-all', onHostMuteAll);
      socket.off('host:stop-screenshare', onHostStopScreenShare);
      socket.off('host-remove', onHostRemove);
      socket.off('kicked-from-room', onHostRemove);
      socket.off('user-kicked', onHostRemove);
      socket.off('removed-from-room', onHostRemove);
      socket.off('host-controls-updated', onHostSettingsUpdate);
      socket.off('peer:host-settings', onHostSettingsUpdate);
      socket.off('host:settings-update', onHostSettingsUpdate);
      socket.off('host-changed', onHostChanged);
    };
  }, [
    createPeer,
    currentUser.id,
    drainPendingCandidates,
    queueCandidate,
    socket,
    upsertParticipant,
    onHostMuteUser,
    onHostMuteAll,
    onHostStopScreenShare,
    onHostRemove,
    onHostSettingsUpdate,
  ]);

  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  // Broadcast instant leave on page unload / tab close / refresh
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (socket && stateRef.current.roomId) {
        socket.emit('leave-room', { roomCode: stateRef.current.roomId });
        socket.emit('user-disconnected', { socketId: socket.id, roomCode: stateRef.current.roomId });
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handleBeforeUnload);
    };
  }, [socket]);

  const broadcast = useCallback((obj: unknown) => {
    const msg = JSON.stringify(obj);
    dataChannelsRef.current.forEach((dc) => {
      if (dc.readyState === 'open') {
        try {
          dc.send(msg);
        } catch {}
      }
    });
  }, []);

  const sendChat = useCallback(
    (text: string, file?: ChatFileAttachment) => {
      if (!stateRef.current.isHost && !stateRef.current.hostSettings.allowChat) {
        setCallState((prev) => ({
          ...prev,
          hostNotification: 'In-call chat is disabled by the meeting host.',
        }));
        return;
      }

      const cleanText = text.trim().slice(0, 500);
      if (!cleanText && !file) return;

      const m: ChatMessage = {
        id: `${currentUser.id}-${Date.now()}`,
        userId: currentUser.id,
        name: stateRef.current.localParticipant.name,
        text: cleanText,
        ts: Date.now(),
        ...(file ? { file } : {}),
      };
      setChat((p) => [...p, m]);
      broadcast({ type: 'chat', ...m });
      socket?.emit('chat:send', {
        id: m.id,
        roomCode: stateRef.current.roomId,
        roomId: stateRef.current.roomId,
        userName: m.name,
        userId: currentUser.id,
        text: cleanText,
        fileUrl: file?.dataUrl,
        fileName: file?.name,
      });
    },
    [broadcast, currentUser.id, socket]
  );

  const sendReaction = useCallback(
    (emoji: string) => {
      const name = stateRef.current.localParticipant.name;
      pushReaction(emoji, 'You');
      broadcast({ type: 'reaction', emoji, name, userId: currentUser.id });
    },
    [broadcast, currentUser.id, pushReaction]
  );

  const clearUnread = useCallback(() => setUnreadChat(0), []);

  // ── Host Admin Controls ───────────────────────────────────────────
  const hostMuteParticipant = useCallback(
    (peerId: string) => {
      if (!stateRef.current.isHost) return;
      broadcast({ type: 'host-mute', targetId: peerId });
      socket?.emit('host:mute-user', { targetId: peerId, roomId: stateRef.current.roomId });
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) =>
          p.id === peerId || p.socketId === peerId || p.userId === peerId
            ? { ...p, isMuted: true }
            : p
        ),
      }));
    },
    [broadcast, socket]
  );

  const hostMuteAll = useCallback(() => {
    if (!stateRef.current.isHost) return;
    broadcast({ type: 'host-mute-all', hostSocketId: socket?.id || currentUser.id });
    socket?.emit('mute-all', { roomId: stateRef.current.roomId });
    socket?.emit('host:mute-all', { roomId: stateRef.current.roomId });
    setCallState((prev) => ({
      ...prev,
      participants: prev.participants.map((p) => ({ ...p, isMuted: true })),
      hostNotification: 'All participants have been muted.',
    }));
  }, [broadcast, currentUser.id, socket]);

  const hostStopScreenShare = useCallback(
    (peerId: string) => {
      if (!stateRef.current.isHost) return;
      broadcast({ type: 'host-stop-screenshare', targetId: peerId });
      socket?.emit('host:stop-screenshare', { targetId: peerId, roomId: stateRef.current.roomId });
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.map((p) =>
          p.id === peerId || p.socketId === peerId || p.userId === peerId
            ? { ...p, isScreenSharing: false, screenStream: null }
            : p
        ),
      }));
    },
    [broadcast, socket]
  );

  const hostRemoveParticipant = useCallback(
    (peerId: string) => {
      if (!stateRef.current.isHost) return;
      const target = stateRef.current.participants.find(
        (p) => p.id === peerId || p.socketId === peerId || p.userId === peerId
      );
      const targetSocketId = target?.socketId || peerId;
      const targetUserId = target?.userId || peerId;
      kickedPeerIdsRef.current.add(targetSocketId);
      window.setTimeout(() => kickedPeerIdsRef.current.delete(targetSocketId), 15000);
      const payload = {
        targetId: targetSocketId,
        targetSocketId,
        socketId: targetSocketId,
        userId: targetUserId,
        roomId: stateRef.current.roomId,
        roomCode: stateRef.current.roomId,
      };
      broadcast({ type: 'host-remove', targetId: targetSocketId, targetUserId });
      socket?.emit('host:remove-user', payload);
      socket?.emit('kick-user', payload);
      socket?.emit('remove-user', payload);
      socket?.emit('kick-participant', payload);
      socket?.emit('remove-participant', payload);
      window.setTimeout(() => {
        const pc = peersRef.current.get(targetSocketId) || peersRef.current.get(peerId);
        if (pc) {
          pc.close();
          peersRef.current.delete(targetSocketId);
          peersRef.current.delete(peerId);
        }
      }, 150);
      setCallState((prev) => ({
        ...prev,
        participants: prev.participants.filter(
          (p) =>
            p.id !== peerId &&
            p.socketId !== peerId &&
            p.userId !== peerId &&
            p.socketId !== targetSocketId
        ),
      }));
    },
    [broadcast, socket]
  );

  const hostUpdateSettings = useCallback(
    (newSettings: Partial<HostSettings>) => {
      if (!stateRef.current.isHost) return;
      const allowMic = typeof newSettings.allowMic === 'boolean'
        ? newSettings.allowMic
        : (typeof newSettings.allowUnmute === 'boolean' ? newSettings.allowUnmute : stateRef.current.hostSettings.allowUnmute);
      const allowVideo = typeof newSettings.allowVideo === 'boolean'
        ? newSettings.allowVideo
        : (typeof newSettings.allowCamera === 'boolean' ? newSettings.allowCamera : stateRef.current.hostSettings.allowCamera);
      const allowScreenShare = typeof newSettings.allowScreenShare === 'boolean'
        ? newSettings.allowScreenShare
        : stateRef.current.hostSettings.allowScreenShare;
      const allowChat = typeof newSettings.allowChat === 'boolean'
        ? newSettings.allowChat
        : stateRef.current.hostSettings.allowChat;
      const allowRecording = typeof newSettings.allowRecording === 'boolean'
        ? newSettings.allowRecording
        : Boolean(stateRef.current.hostSettings.allowRecording);
      const waitingRoom = typeof newSettings.waitingRoom === 'boolean'
        ? newSettings.waitingRoom
        : (typeof newSettings.requireApprovalToJoin === 'boolean' ? newSettings.requireApprovalToJoin : stateRef.current.hostSettings.requireApprovalToJoin);

      const updated: HostSettings = {
        allowScreenShare,
        allowChat,
        allowMic,
        allowUnmute: allowMic,
        allowVideo,
        allowCamera: allowVideo,
        allowRecording,
        waitingRoom,
        requireApprovalToJoin: waitingRoom,
      };

      setCallState((prev) => ({
        ...prev,
        hostSettings: updated,
      }));
      broadcast({ type: 'host-settings', settings: updated });
      socket?.emit('update-host-controls', { settings: updated, roomId: stateRef.current.roomId });
      socket?.emit('host:settings-update', { settings: updated, roomId: stateRef.current.roomId });
    },
    [broadcast, socket]
  );

  const clearHostNotification = useCallback(() => {
    setCallState((prev) => ({ ...prev, hostNotification: null }));
  }, []);

  // Auto-dismiss transient host notification banners after 5 seconds
  useEffect(() => {
    if (!callState.hostNotification) return;
    const t = window.setTimeout(() => {
      setCallState((prev) => ({ ...prev, hostNotification: null }));
    }, 5000);
    return () => window.clearTimeout(t);
  }, [callState.hostNotification]);

  const admitParticipant = useCallback(
    (targetSocketId: string) => {
      if (!socket || !stateRef.current.isHost) return;
      kickedPeerIdsRef.current.delete(targetSocketId);
      recentlyAdmittedRef.current.add(targetSocketId);
      window.setTimeout(() => recentlyAdmittedRef.current.delete(targetSocketId), 10000);
      socket.emit('admit-user', { targetSocketId });
      socket.emit('host:admit-entry', {
        targetId: targetSocketId,
        roomId: stateRef.current.roomId,
      });
      setCallState((prev) => ({
        ...prev,
        knockRequests: prev.knockRequests.filter((k) => k.socketId !== targetSocketId),
      }));
    },
    [socket]
  );

  const denyParticipant = useCallback(
    (targetSocketId: string) => {
      if (!socket || !stateRef.current.isHost) return;
      socket.emit('reject-user', { targetSocketId });
      socket.emit('host:deny-entry', {
        targetId: targetSocketId,
        roomId: stateRef.current.roomId,
      });
      setCallState((prev) => ({
        ...prev,
        knockRequests: prev.knockRequests.filter((k) => k.socketId !== targetSocketId),
      }));
    },
    [socket]
  );

  const makeHost = useCallback(
    (targetSocketId: string) => {
      if (!socket?.connected || !stateRef.current.isHost) return;
      socket.emit('make-host', { targetSocketId }, (res: any) => {
        if (res && !res.ok) {
          setCallState((prev) => ({
            ...prev,
            hostNotification: res.error || 'Failed to transfer host role.',
          }));
        }
      });
    },
    [socket]
  );

  const notifyRecordingStart = useCallback(
    (recType: 'audio' | 'screen'): Promise<{ ok: boolean; error?: string }> => {
      return new Promise((resolve) => {
        if (!stateRef.current.isHost && !stateRef.current.hostSettings.allowRecording) {
          resolve({ ok: false, error: 'Only the host (or permitted participants) can record this meeting.' });
          return;
        }
        if (!socket?.connected) {
          resolve({ ok: true });
          return;
        }
        let settled = false;
        const finish = (res: { ok: boolean; error?: string }) => {
          if (settled) return;
          settled = true;
          resolve(res);
        };
        const timer = window.setTimeout(() => finish({ ok: true }), 600);
        socket.emit('start-recording', { roomId: stateRef.current.roomId, recordingType: recType }, (res: any) => {
          window.clearTimeout(timer);
          finish(res || { ok: true });
        });
        socket.emit('recording:start', { roomId: stateRef.current.roomId, recordingType: recType }, (res: any) => {
          if (res && res.ok === false) {
            window.clearTimeout(timer);
            finish(res);
          }
        });
      });
    },
    [socket]
  );

  const notifyRecordingStop = useCallback(() => {
    socket?.emit('stop-recording', { roomId: stateRef.current.roomId });
    socket?.emit('recording:stop', { roomId: stateRef.current.roomId });
  }, [socket]);

  // ── Noise Cancellation (#12) ─────────────────────────────────────
  const toggleNoiseCancellation = useCallback(async () => {
    const next = !noiseCancellation;
    setNoiseCancellation(next);
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (track && typeof track.applyConstraints === 'function') {
      await track
        .applyConstraints({
          noiseSuppression: next,
          echoCancellation: next,
          autoGainControl: next,
        })
        .catch(() => {});
    }
    setCallState((prev) => ({
      ...prev,
      hostNotification: next ? 'Noise cancellation enabled.' : 'Noise cancellation turned off.',
    }));
  }, [noiseCancellation]);

  // ── Switch Mic / Camera Mid-Call (#25) ───────────────────────────
  const switchMicDevice = useCallback(async (deviceId: string) => {
    setActiveMicId(deviceId);
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: deviceId },
          noiseSuppression: noiseCancellation,
          echoCancellation: noiseCancellation,
          autoGainControl: noiseCancellation,
        },
      });
      const newTrack = s.getAudioTracks()[0];
      if (!newTrack) return;
      newTrack.enabled = !stateRef.current.isMuted;
      if (localStreamRef.current) {
        localStreamRef.current.getAudioTracks().forEach((t) => {
          localStreamRef.current?.removeTrack(t);
          t.stop();
        });
        localStreamRef.current.addTrack(newTrack);
      }
      peersRef.current.forEach(async (pc) => {
        const sender = pc.getSenders().find((sd) => sd.track?.kind === 'audio');
        if (sender) await sender.replaceTrack(newTrack).catch(() => {});
      });
      setupAudioDetection(localStreamRef.current || s);
    } catch {}
  }, [noiseCancellation, setupAudioDetection]);

  const switchCameraDevice = useCallback(async (deviceId: string) => {
    setActiveCamId(deviceId);
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      const newTrack = s.getVideoTracks()[0];
      if (!newTrack) return;
      rawCameraTrackRef.current = newTrack;
      if (localStreamRef.current) {
        localStreamRef.current.getVideoTracks().forEach((t) => {
          localStreamRef.current?.removeTrack(t);
          t.stop();
        });
        localStreamRef.current.addTrack(newTrack);
        const refreshed = new MediaStream(localStreamRef.current.getTracks());
        localStreamRef.current = refreshed;
        setLocalStream(refreshed);
        setCallState((prev) => ({
          ...prev,
          isCameraOff: false,
          localParticipant: { ...prev.localParticipant, stream: refreshed, isCameraOff: false },
        }));
      }
      peersRef.current.forEach(async (pc) => {
        const sender = pc.getSenders().find((sd) => sd.track?.kind === 'video');
        if (sender) await sender.replaceTrack(newTrack).catch(() => {});
      });
    } catch {}
  }, []);

  // ── Weak-Network Mode (#16) ──────────────────────────────────────
  const toggleAudioOnlyMode = useCallback(() => {
    const next = !audioOnlyMode;
    setAudioOnlyMode(next);
    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((t) => {
        t.enabled = !next && !stateRef.current.isCameraOff;
      });
    }
    setCallState((prev) => ({
      ...prev,
      hostNotification: next
        ? 'Weak-network mode: switched to audio only.'
        : 'Video resumed.',
    }));
  }, [audioOnlyMode]);

  useEffect(() => {
    if (callState.status !== 'joined') return;
    const prevBytesMap = new Map<string, { bytes: number; ts: number }>();

    const id = window.setInterval(async () => {
      try {
        const conn = (navigator as any).connection;
        const localBrowserWeak = Boolean(
          !navigator.onLine ||
            (conn &&
              (conn.effectiveType === '2g' ||
                conn.effectiveType === 'slow-2g' ||
                (conn.downlink && conn.downlink < 0.4)))
        );

        let anyWeak = localBrowserWeak;
        const peerPoorMap = new Map<string, boolean>();
        const now = Date.now();

        for (const [sid, pc] of peersRef.current.entries()) {
          if (pc.signalingState === 'closed') continue;
          let peerPoor = pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed';
          try {
            const stats = await pc.getStats();
            stats.forEach((report: any) => {
              if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime > 0.65) {
                anyWeak = true;
                peerPoor = true;
              }
              if (report.type === 'inbound-rtp' && report.kind === 'video' && typeof report.bytesReceived === 'number') {
                const prev = prevBytesMap.get(sid);
                prevBytesMap.set(sid, { bytes: report.bytesReceived, ts: now });
                if (prev && now - prev.ts >= 1500) {
                  const kbps = ((report.bytesReceived - prev.bytes) * 8) / ((now - prev.ts) / 1000) / 1000;
                  if (kbps < 25 || (typeof report.framesPerSecond === 'number' && report.framesPerSecond === 0)) {
                    peerPoor = true;
                  }
                }
              }
            });
          } catch {}
          peerPoorMap.set(sid, peerPoor);
        }

        setIsWeakNetwork(anyWeak);
        setCallState((prev) => {
          let changed = prev.localParticipant.isPoorNetwork !== localBrowserWeak;
          const nextParticipants = prev.participants.map((p) => {
            const sid = p.socketId || p.id;
            const poor = !p.isCameraOff && Boolean(peerPoorMap.get(sid));
            if (Boolean(p.isPoorNetwork) !== poor) {
              changed = true;
              return { ...p, isPoorNetwork: poor };
            }
            return p;
          });
          if (!changed) return prev;
          return {
            ...prev,
            localParticipant: { ...prev.localParticipant, isPoorNetwork: localBrowserWeak },
            participants: nextParticipants,
          };
        });
      } catch {}
    }, 3000);
    return () => window.clearInterval(id);
  }, [callState.status]);

  // ── 90-Minute Free Meeting Timer Warning (#15) ───────────────────
  useEffect(() => {
    if (callState.status !== 'joined') {
      setNinetyMinWarning(null);
      return;
    }
    if (callState.durationSec >= 5400) {
      setNinetyMinWarning('90-minute free meeting limit reached.');
    } else if (callState.durationSec >= 5100) {
      const minsLeft = Math.max(1, Math.ceil((5400 - callState.durationSec) / 60));
      setNinetyMinWarning(`Free meeting ends in ${minsLeft} minute${minsLeft === 1 ? '' : 's'} (90-min limit).`);
    }
  }, [callState.status, callState.durationSec]);

  // ── Live Captions & Transcript (#9, #18) ─────────────────────────
  const stopSpeechRecognizer = useCallback(() => {
    try {
      speechRecRef.current?.stop();
    } catch {}
    speechRecRef.current = null;
  }, []);

  const startSpeechRecognizer = useCallback((langToUse: string) => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return false;
    stopSpeechRecognizer();
    try {
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = langToUse;
      let activeUtteranceId = `cap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      let lastInterimBroadcast = 0;

      rec.onresult = (event: any) => {
        const last = event.results[event.results.length - 1];
        const text = last?.[0]?.transcript?.trim();
        if (!text || stateRef.current.isMuted) return;

        const remoteSpeaking = stateRef.current.participants.some((p) => p.isSpeaking && !p.isMuted);
        if (remoteSpeaking && !stateRef.current.localParticipant.isSpeaking) {
          return;
        }

        const isFinal = Boolean(last.isFinal);
        const entry: CaptionEntry = {
          id: activeUtteranceId,
          userName: stateRef.current.localParticipant.name,
          text,
          lang: langToUse,
          ts: Date.now(),
        };

        setCaptionsList((prev) => {
          const idx = prev.findIndex((c) => c.id === entry.id);
          if (idx >= 0) {
            return prev.map((c, i) => (i === idx ? entry : c));
          }
          return [...prev.slice(-199), entry];
        });

        const now = Date.now();
        if (isFinal || now - lastInterimBroadcast > 220) {
          lastInterimBroadcast = now;
          broadcast({ type: 'caption', ...entry });
          socket?.emit('caption:line', {
            id: entry.id,
            roomId: stateRef.current.roomId,
            userName: entry.userName,
            userId: currentUser.id,
            text,
            lang: langToUse,
            ts: entry.ts,
          });
        }

        if (isFinal) {
          activeUtteranceId = `cap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        }
      };
      rec.onend = () => {
        if (speechRecRef.current === rec) {
          try { rec.start(); } catch {}
        }
      };
      rec.start();
      speechRecRef.current = rec;
      return true;
    } catch {
      return false;
    }
  }, [broadcast, currentUser.id, socket, stopSpeechRecognizer]);

  startSpeechRecognizerRef.current = startSpeechRecognizer;
  stopSpeechRecognizerRef.current = stopSpeechRecognizer;

  const toggleCaptions = useCallback((forceState?: boolean, langOverride?: string) => {
    const next = typeof forceState === 'boolean' ? forceState : !captionsEnabled;
    const activeLang = langOverride || captionLang;
    setCaptionsEnabled(next);
    broadcast({ type: 'caption-sync', enabled: next, lang: activeLang });
    if (!next) {
      if (!remoteWantsCaptionsRef.current) {
        stopSpeechRecognizer();
      }
      return;
    }
    const started = startSpeechRecognizer(activeLang);
    if (!started) {
      setCallState((prev) => ({
        ...prev,
        hostNotification: 'Live captions require Chrome or Edge speech recognition support.',
      }));
      setCaptionsEnabled(false);
    }
  }, [broadcast, captionLang, captionsEnabled, startSpeechRecognizer, stopSpeechRecognizer]);

  // ── Co-Host, Lock, Link Controls, Polls, Q&A, Breakout, Consent ──
  const makeCoHost = useCallback((targetSocketId: string) => {
    if (!stateRef.current.isHost) return;
    socket?.emit('make-cohost', { targetSocketId });
  }, [socket]);

  const toggleLockRoom = useCallback(() => {
    if (!stateRef.current.isHost) return;
    const next = !isLocked;
    setIsLocked(next);
    socket?.emit('room:lock', { locked: next });
    socket?.emit('host:lock-room', { roomId: stateRef.current.roomId, locked: next });
  }, [isLocked, socket]);

  const updateLinkSettings = useCallback((expiresInMinutes: number, oneTimeLink: boolean) => {
    socket?.emit('room:create-invite', { expiresInMinutes, oneTime: oneTimeLink }, (res: any) => {
      if (res?.inviteToken && typeof window !== 'undefined') {
        const inviteUrl = `${window.location.origin}/?room=${encodeURIComponent(stateRef.current.roomId || '')}&inviteToken=${encodeURIComponent(res.inviteToken)}`;
        navigator.clipboard?.writeText(inviteUrl).catch(() => {});
        setCallState((prev) => ({
          ...prev,
          hostNotification: `Invite link copied (${oneTimeLink ? 'one-time' : `${expiresInMinutes}m expiry`}).`,
        }));
      }
    });
    socket?.emit('host:link-settings', {
      roomId: stateRef.current.roomId,
      expiresInMinutes,
      oneTimeLink,
    });
  }, [socket]);

  const createPoll = useCallback((question: string, options: string[]) => {
    const poll: PollItem = {
      id: `poll_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      question,
      options: options.map((text, idx) => ({ id: String(idx), text, votes: [] })),
      createdBy: stateRef.current.localParticipant.name,
      createdAt: Date.now(),
    };
    setPolls((prev) => [...prev, poll]);
    broadcast({ type: 'poll:upsert', poll });
    socket?.emit('poll:create', {
      id: poll.id,
      roomId: stateRef.current.roomId,
      roomCode: stateRef.current.roomId,
      question,
      options,
    });
  }, [broadcast, socket]);

  const votePoll = useCallback((pollId: string, optionId: string) => {
    const poll = polls.find((p) => p.id === pollId);
    const optionIndex = poll ? poll.options.findIndex((o) => o.id === optionId) : 0;
    setPolls((prev) =>
      prev.map((p) =>
        p.id !== pollId
          ? p
          : {
              ...p,
              options: p.options.map((o) => {
                const clean = (Array.isArray(o.votes) ? o.votes : []).filter((u) => u !== currentUser.id);
                return o.id === optionId ? { ...o, votes: [...clean, currentUser.id] } : { ...o, votes: clean };
              }),
            }
      )
    );
    broadcast({ type: 'poll:vote', pollId, optionId, userId: currentUser.id });
    socket?.emit('poll:vote', {
      roomId: stateRef.current.roomId,
      roomCode: stateRef.current.roomId,
      pollId,
      optionId,
      optionIndex: Math.max(0, optionIndex),
    });
  }, [broadcast, currentUser.id, polls, socket]);

  const closePoll = useCallback((pollId: string) => {
    socket?.emit('poll:close', { roomId: stateRef.current.roomId, roomCode: stateRef.current.roomId, pollId });
  }, [socket]);

  const askQuestion = useCallback((text: string) => {
    const q: QAItem = {
      id: `qa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      text,
      author: stateRef.current.localParticipant.name,
      upvotes: [],
      createdAt: Date.now(),
    };
    setQuestions((prev) => [...prev, q]);
    broadcast({ type: 'qa:upsert', question: q });
    socket?.emit('qa:ask', {
      id: q.id,
      roomId: stateRef.current.roomId,
      roomCode: stateRef.current.roomId,
      text,
      author: q.author,
      userName: q.author,
    });
  }, [broadcast, socket]);

  const upvoteQuestion = useCallback((questionId: string) => {
    setQuestions((prev) =>
      prev.map((q) => {
        if (q.id !== questionId) return q;
        const list = Array.isArray(q.upvotes) ? q.upvotes : [];
        const has = list.includes(currentUser.id);
        return { ...q, upvotes: has ? list.filter((u) => u !== currentUser.id) : [...list, currentUser.id] };
      })
    );
    broadcast({ type: 'qa:upvote', questionId, userId: currentUser.id });
    socket?.emit('qa:upvote', { roomId: stateRef.current.roomId, roomCode: stateRef.current.roomId, questionId });
  }, [broadcast, currentUser.id, socket]);

  const answerQuestion = useCallback((questionId: string) => {
    socket?.emit('qa:answer', { roomId: stateRef.current.roomId, roomCode: stateRef.current.roomId, questionId });
  }, [socket]);

  const openBreakoutRooms = useCallback((assignments: { socketId: string; breakoutRoomCode: string; roomName: string }[]) => {
    const roomNames = Array.from(new Set(assignments.map((a) => a.roomName)));
    socket?.emit('breakout:create', { count: roomNames.length || 2, roomNames });
    socket?.emit('breakout:open', { roomId: stateRef.current.roomId, assignments });
  }, [socket]);

  const closeBreakoutRooms = useCallback((mainRoomCode?: string) => {
    socket?.emit('breakout:close', { mainRoomCode: mainRoomCode || stateRef.current.roomId });
  }, [socket]);

  const broadcastBreakout = useCallback((message: string) => {
    socket?.emit('breakout:broadcast', { message });
  }, [socket]);

  const askBreakoutHelp = useCallback((roomName: string) => {
    socket?.emit('breakout:ask-help', { roomName });
  }, [socket]);

  const respondRecordingConsent = useCallback((accepted: boolean) => {
    setRecordingConsentPrompt(null);
    socket?.emit('recording:consent-response', { roomId: stateRef.current.roomId, accepted });
    if (!accepted) {
      setCallState((prev) => ({
        ...prev,
        hostNotification: 'You declined recording. Your stream will be excluded.',
      }));
    }
  }, [socket]);

  // Keep refs to late-defined callbacks so socket listeners can call them safely
  toggleScreenShareRef.current = toggleScreenShare;
  leaveGroupCallRef.current = leaveGroupCall;

  return {
    callState,
    localStream,
    screenStream,
    isOffline,
    remoteRecorders,
    removedNotice,
    clearRemovedNotice: () => setRemovedNotice(null),
    notifyRecordingStart,
    notifyRecordingStop,
    speakingWhileMuted,
    dismissMicAlert: () => setSpeakingWhileMuted(false),
    noiseCancellation,
    toggleNoiseCancellation,
    activeMicId,
    activeCamId,
    switchMicDevice,
    switchCameraDevice,
    isWeakNetwork,
    audioOnlyMode,
    toggleAudioOnlyMode,
    isLocked,
    toggleLockRoom,
    updateLinkSettings,
    polls,
    questions,
    createPoll,
    votePoll,
    closePoll,
    askQuestion,
    upvoteQuestion,
    answerQuestion,
    captionsEnabled,
    captionLang,
    setCaptionLang,
    captionsList,
    toggleCaptions,
    breakoutAssignment,
    openBreakoutRooms,
    closeBreakoutRooms,
    broadcastBreakout,
    askBreakoutHelp,
    recordingConsentPrompt,
    declinedRecorderIds,
    respondRecordingConsent,
    ninetyMinWarning,
    dismissNinetyMinWarning: () => setNinetyMinWarning(null),
    makeCoHost,
    socket,
    joinGroupCall,
    leaveGroupCall,
    changeName,
    toggleMute,
    toggleCamera,
    toggleScreenShare,
    toggleHandRaise,
    chat,
    unreadChat,
    reactions,
    sendChat,
    sendReaction,
    clearUnread,
    virtualBgMode,
    applyVirtualBackground,
    hostMuteParticipant,
    hostMuteAll,
    hostStopScreenShare,
    hostRemoveParticipant,
    hostUpdateSettings,
    clearHostNotification,
    admitParticipant,
    denyParticipant,
    makeHost,
  };
}

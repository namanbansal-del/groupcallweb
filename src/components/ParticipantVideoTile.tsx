import React, { useEffect, useRef, useState } from 'react';
import { MicOff, Hand, MonitorUp, Edit2, Pin, WifiOff } from 'lucide-react';
import type { Participant } from '../types';

interface ParticipantVideoTileProps {
  participant: Participant;
  isLocal?: boolean;
  isPinned?: boolean;
  onTogglePin?: () => void;
  onRename?: () => void;
}

export const ParticipantVideoTile: React.FC<ParticipantVideoTileProps> = ({
  participant,
  isLocal = false,
  isPinned = false,
  onTogglePin,
  onRename,
}) => {
  const {
    name,
    isMuted,
    isCameraOff,
    isSpeaking,
    isHandRaised,
    isScreenSharing,
    isHost,
    isPoorNetwork,
    stream,
  } = participant;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const initial = name ? name.slice(0, 1).toUpperCase() : '?';
  const [, setTrackVersion] = useState(0);
  const [hasFrames, setHasFrames] = useState(isLocal);

  // Check if live video tracks actually exist on this stream
  const hasLiveVideoTrack = !!(
    stream &&
    typeof stream.getVideoTracks === 'function' &&
    stream.getVideoTracks().length > 0 &&
    stream.getVideoTracks().some((t) => t.readyState !== 'ended')
  );

  const showVideo = hasLiveVideoTrack && !isCameraOff;

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    // Reset frame state on stream change
    if (!isLocal) {
      setHasFrames(false);
    }

    // Strict mobile / Safari inline autoplay compliance
    videoEl.muted = true;
    videoEl.defaultMuted = true;
    videoEl.playsInline = true;
    videoEl.setAttribute('playsinline', 'true');
    videoEl.setAttribute('webkit-playsinline', 'true');

    const checkReady = () => {
      const hasUnmutedRemoteTrack =
        isLocal ||
        Boolean(
          stream &&
            typeof stream.getVideoTracks === 'function' &&
            stream.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted)
        );
      if (videoEl && videoEl.videoWidth > 0 && hasUnmutedRemoteTrack) {
        setHasFrames(true);
      }
    };

    if (stream && showVideo) {
      if (videoEl.srcObject !== stream) {
        videoEl.srcObject = stream;
      }
      const playPromise = videoEl.play();
      if (playPromise !== undefined) {
        playPromise.then(checkReady).catch((err) => {
          if (err?.name !== 'AbortError') {
            console.warn('[ParticipantVideoTile] play() error:', err?.message || err);
          }
        });
      }
    } else {
      videoEl.srcObject = null;
      setHasFrames(false);
    }

    videoEl.addEventListener('loadeddata', checkReady);
    videoEl.addEventListener('playing', checkReady);
    videoEl.addEventListener('canplay', checkReady);
    videoEl.addEventListener('timeupdate', checkReady);
    videoEl.addEventListener('resize', checkReady);

    // Fast interval fallback for mobile devices to catch videoWidth > 0 immediately
    const checkTimer = window.setInterval(checkReady, 250);
    const stopCheckTimeout = window.setTimeout(() => window.clearInterval(checkTimer), 4000);

    // Auto-resume on mobile / iOS when user switches back from another app
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && videoEl && showVideo) {
        if (videoEl.paused) {
          videoEl.play().then(checkReady).catch(() => {});
        } else {
          checkReady();
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const handleUserInteraction = () => {
      if (videoEl && videoEl.paused && showVideo) {
        videoEl.play().then(checkReady).catch(() => {});
      }
    };
    window.addEventListener('touchstart', handleUserInteraction, { once: true });
    window.addEventListener('click', handleUserInteraction, { once: true });

    // Listen to video tracks muting, unmuting or ending
    if (stream) {
      const vTracks = stream.getVideoTracks();
      const onTrackUnmute = () => {
        setTrackVersion((v) => v + 1);
        if (videoEl && showVideo) {
          videoEl.play().then(checkReady).catch(() => {});
        }
      };
      const onTrackMute = () => {
        if (!isLocal) {
          setHasFrames(false);
        }
      };

      vTracks.forEach((t) => {
        t.addEventListener('unmute', onTrackUnmute);
        t.addEventListener('mute', onTrackMute);
        t.addEventListener('ended', onTrackMute);
      });

      return () => {
        window.clearInterval(checkTimer);
        window.clearTimeout(stopCheckTimeout);
        videoEl.removeEventListener('loadeddata', checkReady);
        videoEl.removeEventListener('playing', checkReady);
        videoEl.removeEventListener('canplay', checkReady);
        videoEl.removeEventListener('timeupdate', checkReady);
        videoEl.removeEventListener('resize', checkReady);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('touchstart', handleUserInteraction);
        window.removeEventListener('click', handleUserInteraction);
        vTracks.forEach((t) => {
          t.removeEventListener('unmute', onTrackUnmute);
          t.removeEventListener('mute', onTrackMute);
          t.removeEventListener('ended', onTrackMute);
        });
      };
    }

    return () => {
      window.clearInterval(checkTimer);
      window.clearTimeout(stopCheckTimeout);
      videoEl.removeEventListener('loadeddata', checkReady);
      videoEl.removeEventListener('playing', checkReady);
      videoEl.removeEventListener('canplay', checkReady);
      videoEl.removeEventListener('timeupdate', checkReady);
      videoEl.removeEventListener('resize', checkReady);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('touchstart', handleUserInteraction);
      window.removeEventListener('click', handleUserInteraction);
    };
  }, [stream, showVideo, isCameraOff, isScreenSharing, isLocal]);

  // Video feed is actively visible only when frames are rendering and network is healthy
  const isVideoRendering = showVideo && !isPoorNetwork && (isLocal || hasFrames);

  let mirrorPref = false;
  try {
    mirrorPref = localStorage.getItem('groupcall_mirror_video') === 'true';
  } catch {}
  const shouldMirror = isLocal && !isScreenSharing && mirrorPref;

  return (
    <div
      className={`video-tile-wrap ${isSpeaking && !isMuted ? 'speaking-active' : ''}`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={true}
        className={`video-elem ${shouldMirror ? 'video-mirrored' : ''} ${
          isScreenSharing ? 'video-screenshare' : ''
        }`}
        style={{
          display: showVideo && !isPoorNetwork ? 'block' : 'none',
          opacity: isVideoRendering ? 1 : 0,
          transition: 'opacity 0.2s ease',
        }}
      />
      {!isVideoRendering && (
        <div className="video-avatar-fallback">
          <div className={`avatar-circle-lg ${isSpeaking && !isMuted ? 'speaking-ring' : ''}`}>
            <span>{initial}</span>
          </div>
          <span className="avatar-center-name" title={name}>
            {name} {isLocal && '(You)'}
          </span>
          {isPoorNetwork && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                marginTop: 6,
                padding: '3px 8px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 600,
                background: 'rgba(245, 158, 11, 0.16)',
                color: '#F59E0B',
              }}
            >
              <WifiOff size={11} />
              Poor connection
            </span>
          )}
        </div>
      )}

      {/* Floating Badges */}
      <div className="video-badges-top">
        {isHandRaised && (
          <div className="badge-hand">
            <Hand size={14} className="badge-icon" />
            <span>Hand Raised</span>
          </div>
        )}

        {isScreenSharing && (
          <div className="badge-screen">
            <MonitorUp size={14} />
            <span>{isLocal ? 'Your Screen' : 'Presenting'}</span>
          </div>
        )}

        {onTogglePin && (
          <button
            type="button"
            className={`tile-pin-btn ${isPinned ? 'is-pinned' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin();
            }}
            title={isPinned ? 'Unpin feed' : 'Pin feed'}
            aria-label={isPinned ? 'Unpin feed' : 'Pin feed'}
          >
            <Pin size={13} />
          </button>
        )}
      </div>

      {/* Bottom Name & Mic Pill */}
      <div className="video-info-pill">
        {isLocal && onRename ? (
          <button
            type="button"
            className="participant-name-btn"
            onClick={(e) => {
              e.stopPropagation();
              onRename();
            }}
            title="Click to edit your display name"
          >
            <span className="participant-name">{name} (You)</span>
            <Edit2 size={11} className="name-edit-icon" />
          </button>
        ) : (
          <span className="participant-name" title={name}>
            {name} {isLocal && '(You)'}
          </span>
        )}
        {isHost && <span className="tag-host">👑 Host</span>}
        {isMuted ? (
          <div className="mic-badge-muted" title="Muted">
            <MicOff size={13} color="#EF4444" />
          </div>
        ) : (
          isSpeaking && (
            <div className="voice-wave-indicator" title="Speaking">
              <span className="bar bar1" />
              <span className="bar bar2" />
              <span className="bar bar3" />
            </div>
          )
        )}
      </div>
    </div>
  );
};

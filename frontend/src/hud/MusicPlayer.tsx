/**
 * Music inside the HUD. Two sources:
 *   - a file from your own Jarvis music folder, played directly, or
 *   - an embedded YouTube player, when the video's owner allows embedding.
 * Either way Jarvis turns it down while anyone is talking.
 */
import { useEffect, useRef } from 'react';
import { Music, X } from 'lucide-react';
import { getBase } from '../lib/api';
import type { MusicTrack } from './brain';

interface Props {
  track: MusicTrack;
  /** True while Jarvis is speaking or listening to you. */
  duck: boolean;
  onClose: () => void;
  /** The embed was refused (YouTube errors 100, 101, 150, 153). */
  onBlocked: () => void;
}

const FULL_VOLUME = 70;
const DUCKED_VOLUME = 12;
const YT_ORIGIN = 'https://www.youtube-nocookie.com';

export function MusicPlayer({ track, duck, onClose, onBlocked }: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const blockedRef = useRef(onBlocked);
  blockedRef.current = onBlocked;

  // Local file: plain volume control.
  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = (duck ? DUCKED_VOLUME : FULL_VOLUME) / 100;
  }, [duck, track.file]);

  // Embedded player: talk to it over postMessage.
  useEffect(() => {
    if (!track.videoId || track.file) return;
    const send = (message: object) => frameRef.current?.contentWindow?.postMessage(JSON.stringify(message), YT_ORIGIN);
    const volume = () => send({ event: 'command', func: 'setVolume', args: [duck ? DUCKED_VOLUME : FULL_VOLUME] });
    const hello = () => {
      send({ event: 'listening', id: 1, channel: 'widget' });
      volume();
    };
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== YT_ORIGIN || typeof e.data !== 'string') return;
      let data: { event?: string; info?: unknown };
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }
      if (data.event === 'onReady') {
        volume();
        send({ event: 'command', func: 'playVideo', args: [] });
      } else if (data.event === 'onError') {
        blockedRef.current();
      }
    };
    window.addEventListener('message', onMessage);
    hello();
    // The player ignores messages until it has loaded, so repeat for a while.
    const timer = window.setInterval(hello, 700);
    const stop = window.setTimeout(() => window.clearInterval(timer), 12000);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
      window.clearTimeout(stop);
    };
  }, [duck, track.videoId, track.file]);

  return (
    <div className={track.file ? 'jv-music jv-music-local' : 'jv-music'} role="region" aria-label="Music player">
      {track.file ? (
        <audio ref={audioRef} key={track.file} src={`${getBase()}/v1/hud/library/${encodeURIComponent(track.file)}`} autoPlay onEnded={onClose} onError={onClose} />
      ) : (
        <iframe
          ref={frameRef}
          key={track.videoId}
          src={`${YT_ORIGIN}/embed/${track.videoId}?autoplay=1&enablejsapi=1&playsinline=1&rel=0&origin=${encodeURIComponent(window.location.origin)}`}
          title={track.title}
          allow="autoplay; encrypted-media"
          referrerPolicy="strict-origin-when-cross-origin"
        />
      )}
      <div className="jv-music-bar">
        <Music size={13} />
        <span>{track.title}</span>
        <button type="button" onClick={onClose} aria-label="Stop music" title="Stop music">
          <X size={14} />
        </button>
      </div>
    </div>
  );
}

import { createPortal } from "react-dom";
import { useState, useRef, useCallback, useEffect } from "react";
import { useYouTubeSync, type SyncMessage } from "../hooks/useYouTubeSync";
import { useYouTubePlayer } from "../hooks/useYouTubePlayer";
import type { RoomDataConnection } from "../hooks/usePeer";
import type { PanelPlayback } from "../types/panels";

function SkipIcon({ forward = false }: { forward?: boolean }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    <path transform={forward ? "translate(24 0) scale(-1 1)" : undefined}
      d="M8 1 4 5l4 4M4 5h8a8.5 8.5 0 1 1-8.2 10.8" />
    <text x="12" y="16.5" textAnchor="middle" fontSize="9" fontWeight="700" fill="currentColor" stroke="none">10</text>
  </svg>;
}

const clock = (seconds: number) => Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");

interface YoutubeWidgetProps {
  id: string;
  dataConnection: RoomDataConnection | null;
  initialVideoId?: string;
  onClose?: () => void;
  /** 0–1 spatial volume multiplier updated by the parent on every canvas transform change. */
  spatialVolume?: number;

  backgroundHost?: HTMLElement | null;
  centerPlayHost?: HTMLElement | null;
  onRestore?: () => void;
  canRejoinBackground?: boolean;
  ownsBackground?: boolean;
  onBackground?: () => void;
  onMinimize?: () => void;
  /** Reports the loaded video's title so the parent can label the dock chip. */
  onTitleChange?: (title: string) => void;
  initialPlayback?: PanelPlayback;
  playbackRevision?: string;
  onPlaybackChange?: (playback: PanelPlayback) => void;
  onVideoChange?: (videoId: string) => void;
  title?: string;
}

function parseVideoId(input: string): string | null {
  try {
    const url = new URL(input.trim());
    const hostname = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");
    if (hostname === "youtu.be") return url.pathname.slice(1).split("/")[0];
    if (hostname !== "youtube.com") return null;
    if (url.searchParams.has("v")) return url.searchParams.get("v");
    const pathMatch = url.pathname.match(
      /^\/(?:embed|shorts|live)\/([^/?]+)/,
    );
    if (pathMatch) return pathMatch[1];
  } catch {
    // not a URL — treat as raw ID
    if (/^[a-zA-Z0-9_-]{11}$/.test(input.trim())) return input.trim();
  }
  return null;
}

function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

/** Project a playing media position onto this client's wall clock. */
function currentSyncedTime(time: number, sentAt?: number): number {
  if (!sentAt) return time;
  return time + Math.max(0, Date.now() - sentAt) / 1000;
}

export function YoutubeWidget({
  id,
  dataConnection,
  initialVideoId,
  onClose,
  spatialVolume = 1,

  backgroundHost,
  centerPlayHost,
  onRestore,
  onBackground,
  canRejoinBackground,
  ownsBackground,
  onMinimize,
  onTitleChange,
  initialPlayback,
  playbackRevision,
  onPlaybackChange,
  onVideoChange,
  title = "Make Together",
}: YoutubeWidgetProps) {
  const [posterId, setPosterId] = useState(initialVideoId);
  const [hasVideo, setHasVideo] = useState(false);
  const [inputValue, setInputValue] = useState(() =>
    initialVideoId ? watchUrl(initialVideoId) : "",
  );
  const [inputError, setInputError] = useState(false);

  const [playing, setPlaying] = useState(initialPlayback?.playing ?? false);
  const [position, setPosition] = useState(initialPlayback?.time ?? 0);
  const [duration, setDuration] = useState(0);
  const [blocked, setBlocked] = useState(false);
  // Wait for the actual state/position acknowledgement, never a fixed timeout.
  const applyingRef = useRef(false);
  const blockedRef = useRef(false);
  const videoRef = useRef(initialVideoId);
  const lastCorrection = useRef(0);
  const sampleRef = useRef<{ time: number; at: number; state: number } | null>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  // sendSync is set below after useYouTubeSync; use a ref to avoid circular deps
  const sendSyncRef = useRef<(msg: SyncMessage) => void>(() => {});
  // getTitle comes from the player hook below — same circular-dep dodge
  const getTitleRef = useRef<() => string | null>(() => null);
  const onTitleChangeRef = useRef(onTitleChange);
  onTitleChangeRef.current = onTitleChange;
  const lastReportedTitleRef = useRef<string | null>(null);
  const playbackStateRef = useRef({ time: initialPlayback?.time ?? 0, at: initialPlayback?.at ?? Date.now(), playing: initialPlayback?.playing ?? false });
  const onPlaybackChangeRef = useRef(onPlaybackChange);
  onPlaybackChangeRef.current = onPlaybackChange;

  // Called by useYouTubePlayer when the player's playback state changes
  const handleStateChange = useCallback(
    (state: number, getCurrentTime: () => number) => {
      // Video metadata arrives asynchronously, so check for a title on *every*
      // state change (including cued/buffering) rather than only 1 and 2.
      const title = getTitleRef.current();
      if (title && title !== lastReportedTitleRef.current) {
        lastReportedTitleRef.current = title;
        onTitleChangeRef.current?.(title);
      }

      const intent = playbackStateRef.current;
      const time = getCurrentTime();
      // YouTube draws a center button on its cue screen even with controls=0.
      // Keep real paused frames once this iframe has started playing.
      if (state === 1) setPosterId(undefined);
      if (state === 5 || state === 0 || state === -1) setPosterId(videoRef.current);
      if (state === 1) { blockedRef.current = false; setBlocked(false); }
      if (applyingRef.current && state !== 0) {
        const expected = intent.playing ? currentSyncedTime(intent.time, intent.at) : intent.time;
        if ((state === (intent.playing ? 1 : 2) || (!intent.playing && state === 5)) && Math.abs(time - expected) < 2) {
          applyingRef.current = false;
          sampleRef.current = null;
        }
        return;
      }
      if (blockedRef.current || (state !== 0 && state !== 1 && state !== 2)) return;
      const expected = intent.playing ? currentSyncedTime(intent.time, intent.at) : intent.time;
      const nextPlaying = state === 1;
      if (nextPlaying === intent.playing && Math.abs(time - expected) < 2) return;
      const at = Date.now();
      playbackStateRef.current = { time, at, playing: nextPlaying };
      setPlaying(nextPlaying); setPosition(time);
      onPlaybackChangeRef.current?.(playbackStateRef.current);
      sendSyncRef.current({ type: nextPlaying ? "play" : "pause", id, time, at });
    },
    [id],
  );

  const background = !!backgroundHost;
  const [captions, setCaptions] = useState(false);
  const { loadVideo, playVideo, pauseVideo, seekTo, setVolume, restorePlayback, getCurrentTime, getTitle, getDuration, getPlayerState } =
    useYouTubePlayer(playerContainerRef, { background, captions, onStateChange: handleStateChange, onAutoplayBlocked: () => { blockedRef.current = true; setBlocked(true); } });
  getTitleRef.current = getTitle;

  const [muted, setMuted] = useState(false);
  const localMute = background && muted;
  const previousBackground = useRef(background);
  // YouTube reads controls at construction. Queue the current intent for the
  // replacement iframe without broadcasting another play or seek to peers.
  useEffect(() => {
    if (previousBackground.current === background) return;
    previousBackground.current = background;
    setPosterId(videoRef.current);
    if (!videoRef.current) return;
    const { time, playing, at } = playbackStateRef.current;
    applyingRef.current = true;
    sampleRef.current = null;
    restorePlayback(videoRef.current, time, playing, at);
  }, [background, restorePlayback]);
  // Keep YouTube player volume in sync with spatial positioning
  useEffect(() => {
    setVolume(localMute ? 0 : spatialVolume * 100);
  }, [localMute, spatialVolume, setVolume]);

  // Auto-load if created with an initial video ID (e.g. from a background URL drop)
  useEffect(() => {
    if (initialVideoId) {
      setInputValue(watchUrl(initialVideoId));
      setHasVideo(true);
      applyingRef.current = true;
      videoRef.current = initialVideoId;
      setPosterId(initialVideoId);
      if (initialPlayback) {
        setPlaying(initialPlayback.playing); setPosition(initialPlayback.time);
        playbackStateRef.current = { ...initialPlayback, at: initialPlayback.at ?? Date.now() };
        restorePlayback(initialVideoId, initialPlayback.time, initialPlayback.playing, initialPlayback.at);
      }
      else {
        playbackStateRef.current = { time: 0, at: Date.now(), playing: true };
        setPlaying(true); loadVideo(initialVideoId);
      }
    }
    // Mount or authoritative room restore, not ordinary playhead persistence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackRevision]);

  useEffect(() => {
    if (!hasVideo) return;
    let tickCount = 0;
    const tick = () => {
      const intent = playbackStateRef.current;
      const time = intent.playing ? currentSyncedTime(intent.time, intent.at) : intent.time;
      setPosition(time); setDuration(getDuration());
      if (++tickCount % 4 === 0) onPlaybackChangeRef.current?.({ time, playing: intent.playing, at: Date.now() });
      const actual = getCurrentTime(), state = getPlayerState();
      if (applyingRef.current && !blockedRef.current && state === (intent.playing ? 1 : 2) && Math.abs(actual - time) < 2) applyingRef.current = false;
      if (dataConnection?.isLead && videoRef.current && tickCount % 12 === 0) {
        sendSyncRef.current({ type: "youtube-state", id, videoId: videoRef.current, time, playing: intent.playing, at: Date.now() });
      }
      // Slow iframe startup or buffering can miss the acknowledgement window.
      // Catch up locally instead of suppressing all subsequent iframe events.
      if (applyingRef.current && !blockedRef.current && state === 1 && intent.playing && Math.abs(actual - time) >= 2 && Date.now() - lastCorrection.current > 2000) {
        lastCorrection.current = Date.now();
        seekTo(time);
      }
      const previous = sampleRef.current;
      // A paused iframe seek need not emit any state-change event.
      if (!applyingRef.current && !blockedRef.current && state === 2 && previous?.state === 2 && Math.abs(actual - previous.time) > 0.5) {
        const at = Date.now();
        playbackStateRef.current = { time: actual, at, playing: false };
        setPosition(actual);
        sendSyncRef.current({ type: "seek", id, time: actual, at, playing: false });
      }
      sampleRef.current = applyingRef.current ? null : { time: actual, at: Date.now(), state };
    };
    const timer = setInterval(tick, 250);
    const recover = () => {
      if (document.visibilityState === "hidden") return;
      const intent = playbackStateRef.current;
      applyingRef.current = true; sampleRef.current = null;
      seekTo(intent.playing ? currentSyncedTime(intent.time, intent.at) : intent.time);
      if (intent.playing) playVideo(); else pauseVideo();
    };
    document.addEventListener("visibilitychange", recover);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", recover); };
  }, [id, dataConnection, getCurrentTime, getDuration, getPlayerState, hasVideo, seekTo, playVideo, pauseVideo]);

  const lastControl = useRef(0);
  const handleRemoteSync = useCallback(
    (msg: SyncMessage) => {
      if (!("id" in msg) || msg.id !== id) return;
      if (msg.type === "youtube-state") {
        if (Date.now() - lastControl.current < 1500 || dataConnection?.isLead || !msg.videoId || !Number.isFinite(msg.time) || !Number.isFinite(msg.at)) return;
        const current = playbackStateRef.current;
        if (videoRef.current && msg.at < current.at) return;
        const position = msg.playing ? currentSyncedTime(msg.time, msg.at) : msg.time;
        const changed = videoRef.current !== msg.videoId;
        const drift = Math.abs(position - getCurrentTime());
        if (!changed && current.playing === msg.playing && (drift < 1.5 || blockedRef.current)) return;
        applyingRef.current = true; sampleRef.current = null;
        playbackStateRef.current = { time: msg.time, at: msg.at, playing: msg.playing };
        setPosition(position); setPlaying(msg.playing);
        onPlaybackChangeRef.current?.(playbackStateRef.current);
        if (changed) {
          videoRef.current = msg.videoId;
          setPosterId(msg.videoId);
          setInputValue(watchUrl(msg.videoId)); setHasVideo(true); onVideoChange?.(msg.videoId);
          restorePlayback(msg.videoId, msg.time, msg.playing, msg.at);
        } else {
          seekTo(position);
          if (msg.playing) playVideo(); else pauseVideo();
        }
      } else if (msg.type === "load") {
        videoRef.current = msg.videoId;
        setPosterId(msg.videoId);
        applyingRef.current = true; sampleRef.current = null;
        playbackStateRef.current = { time: 0, at: msg.at ?? Date.now(), playing: true };
        onPlaybackChangeRef.current?.(playbackStateRef.current);
        setPlaying(true); setPosition(0);
        setInputValue(watchUrl(msg.videoId)); setHasVideo(true);
        restorePlayback(msg.videoId, 0, true, msg.at); onVideoChange?.(msg.videoId);
      } else if (msg.type === "play" || msg.type === "pause" || msg.type === "seek") {
        applyingRef.current = true; sampleRef.current = null;
        const playing = msg.type === "play" || (msg.type === "seek" && (msg.playing ?? playbackStateRef.current.playing));
        playbackStateRef.current = { time: msg.time, at: msg.at ?? Date.now(), playing };
        onPlaybackChangeRef.current?.(playbackStateRef.current);
        setPlaying(playing); setPosition(msg.time);
        seekTo(playing ? currentSyncedTime(msg.time, msg.at) : msg.time);
        if (playing) playVideo(); else pauseVideo();
      }
    },
    [id, dataConnection, getCurrentTime, restorePlayback, onVideoChange, playVideo, pauseVideo, seekTo],
  );

  const { sendSync } = useYouTubeSync({
    dataConnection,
    onRemoteSync: handleRemoteSync,
  });
  // Keep sendSyncRef current without re-creating handleStateChange on every render
  sendSyncRef.current = sendSync;

  const startVideo = (videoId: string) => {
    videoRef.current = videoId;
    setPosterId(videoId);
    applyingRef.current = true; sampleRef.current = null;
    playbackStateRef.current = { time: 0, at: Date.now(), playing: true };
    onPlaybackChangeRef.current?.(playbackStateRef.current);
    setPlaying(true); setPosition(0); setHasVideo(true); loadVideo(videoId);
  };

  const control = (time: number, nextPlaying: boolean, seeking = false) => {
    const at = Date.now();
    lastControl.current = at;
    applyingRef.current = true; sampleRef.current = null;
    playbackStateRef.current = { time, at, playing: nextPlaying };
    setPlaying(nextPlaying); setPosition(time);
    onPlaybackChangeRef.current?.(playbackStateRef.current);
    // Publish the intent even when this device is still waiting for audio permission.
    if (seeking) sendSync({ type: "seek", id, time, at, playing: nextPlaying });
    else sendSync({ type: nextPlaying ? "play" : "pause", id, time, at });
    seekTo(time);
    if (nextPlaying) playVideo(); else pauseVideo();
  };
  const sharedPosition = () => {
    const intent = playbackStateRef.current;
    return intent.playing ? currentSyncedTime(intent.time, intent.at) : intent.time;
  };

  const retryLocalPlayback = () => {
    applyingRef.current = true; sampleRef.current = null;
    seekTo(sharedPosition());
    if (playbackStateRef.current.playing) playVideo(); else pauseVideo();
  };

  const handleSubmit = () => {
    const videoId = parseVideoId(inputValue);
    if (!videoId) {
      setInputError(true);
      setTimeout(() => setInputError(false), 1500);
      return;
    }
    startVideo(videoId);
    onVideoChange?.(videoId);
    sendSync({ type: "load", id, videoId, at: playbackStateRef.current.at });
  };

  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    const videoId = parseVideoId(text);
    if (videoId) {
      e.preventDefault();
      setInputValue(text);
      startVideo(videoId);
      onVideoChange?.(videoId);
      sendSync({ type: "load", id, videoId, at: playbackStateRef.current.at });
    }
  };

  const backgroundLabel = canRejoinBackground ? "Rejoin YouTube background" : "Set YouTube as desktop background for everyone";
  const restoreLabel = ownsBackground ? "Restore YouTube panel for everyone" : "Restore YouTube panel on this device";
  const transport = <div className="youtube-transport no-drag shrink-0 flex flex-wrap items-center gap-2 px-3 py-2 bg-zinc-800 text-xs text-zinc-200">
        {backgroundHost && <button title="Rewind 10 seconds" aria-label="Rewind 10 seconds" onClick={() => control(Math.max(0, sharedPosition() - 10), playing, true)}><SkipIcon /></button>}
        <button className="min-h-11 px-3 rounded bg-zinc-700" title={playing ? "Pause for everyone" : "Play for everyone"}
          aria-label={playing ? "Pause YouTube for everyone" : "Play YouTube for everyone"} onClick={() => control(sharedPosition(), !playing)}>
          {backgroundHost ? <svg viewBox="0 0 24 24" aria-hidden="true">
            <path fill="currentColor" stroke="none" d={playing ? "M5 4h5v16H5zm9 0h5v16h-5z" : "M6 3v18l15-9z"} />
          </svg> : playing ? "Pause" : "Play"}
        </button>
        {backgroundHost && <button title="Forward 10 seconds" aria-label="Forward 10 seconds" disabled={!duration} onClick={() => control(Math.min(duration, sharedPosition() + 10), playing, true)}><SkipIcon forward /></button>}
        <input className="min-w-16 flex-1 h-11 accent-red-500" type="range" aria-label="YouTube playback position" min={0} max={duration || Math.max(1, position)} step={0.1} value={Math.min(position, duration || position)} disabled={!duration} onChange={event => control(Number(event.target.value), playbackStateRef.current.playing, true)}
          aria-valuetext={clock(position) + " of " + clock(duration)}
          style={backgroundHost ? { background: `linear-gradient(to right, #ff3549 ${duration ? position / duration * 100 : 0}%, #ffffff55 0) center / 100% 4px no-repeat` } : undefined} />
        <span className="tabular-nums">{clock(position)}{backgroundHost && <span className="text-zinc-400"> / {clock(duration)}</span>}</span>
        {backgroundHost && <button title={muted ? "Unmute on this device" : "Mute on this device"}
          aria-label={muted ? "Unmute on this device" : "Mute on this device"} onClick={() => setMuted(!muted)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3Z" />
            <path d={muted ? "m16 10 5 5m0-5-5 5" : "M16 9q3 3 0 6m3-9q6 6 0 12"} /></svg>
        </button>}
        {backgroundHost && <button title={captions ? "Turn off captions" : "Turn on captions"}
          aria-label="Closed captions on this device" aria-pressed={captions} onClick={() => setCaptions(value => !value)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2" y="4" width="20" height="16" rx="3" />
            <path d="M10 10a2.5 2.5 0 0 0-4.5 1.5v1a2.5 2.5 0 0 0 4.5 1.5m8-4a2.5 2.5 0 0 0-4.5 1.5v1A2.5 2.5 0 0 0 18 14" />
          </svg>
        </button>}
        {blocked && <button className="min-h-11 px-3 rounded bg-red-700" onClick={retryLocalPlayback}>Enable playback on this device</button>}
        {backgroundHost && <button className="rounded bg-zinc-700 px-2" onClick={onRestore}
          title={restoreLabel} aria-label={restoreLabel}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2" />
            <rect x="11" y="11" width="8" height="6" rx="1" fill="currentColor" stroke="none" /></svg>
        </button>}
      </div>;

  const poster = background && hasVideo && posterId;
  return (
    <div className="group flex flex-col h-full bg-zinc-900 border border-zinc-700 rounded-2xl overflow-hidden">
      {/* Header / drag handle */}
      <div className="drag-handle flex items-center justify-between px-3 py-2 bg-zinc-800 cursor-grab active:cursor-grabbing select-none shrink-0">
        <div className="flex min-w-0 items-center gap-2">
          <svg
            className="w-4 h-4 text-red-500"
            viewBox="0 0 24 24"
            fill="currentColor"
          >
            <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
          </svg>
          <span className="truncate text-xs font-semibold text-zinc-300">
            {title}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {hasVideo && onBackground && <button type="button" onClick={onBackground}
            className="youtube-background-button shrink-0 rounded bg-zinc-700 px-2 py-1 text-xs text-white hover:bg-zinc-600"
            aria-label={backgroundLabel} title={backgroundLabel}>{canRejoinBackground ? "Rejoin" : "Background"}</button>}
          {onMinimize && <button onClick={onMinimize} className="no-drag flex h-5 w-4 items-center justify-center text-base leading-none text-zinc-400 hover:text-white" title="Minimise to dock" aria-label="Minimise to dock">_</button>}
          {onClose && (
            <button
              onClick={onClose}
              className="text-zinc-500 hover:text-red-400 transition-colors"
              aria-label="Close"
            >
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div className="relative flex-1 min-h-0 overflow-hidden">
          {/* The URL control floats over the video instead of taking permanent
              space. Focus keeps it visible while the pointer moves to type. */}
          <div className="youtube-link-controls no-drag pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/90 to-transparent p-2 pb-6 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
            <div className="relative min-w-0">
              <input
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onPaste={onPaste}
                onKeyDown={(e) => e.key === "Enter" && handleSubmit()}
                placeholder="Paste a YouTube URL…"
                className={`w-full bg-zinc-900/95 text-zinc-100 text-xs rounded-lg px-3 py-2 outline-none border shadow-lg transition-colors placeholder:text-zinc-500 ${
                  inputValue ? "pr-6" : ""
                } ${
                  inputError
                    ? "border-red-500"
                    : "border-zinc-700 focus:border-brand-500"
                }`}
              />
              {inputValue && (
                <button
                  onClick={() => setInputValue("")}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors"
                  aria-label="Clear"
                  tabIndex={-1}
                >
                  <svg
                    className="w-3 h-3"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2.5}
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {!hasVideo && (
            <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-zinc-600">
              Paste a YouTube URL to watch together
            </div>
          )}

          {/* The container remains stable across player changes. */}
          <div
            ref={playerContainerRef}
            style={poster ? { visibility: "hidden" } : undefined}
            className={`absolute inset-0 h-full w-full ${!hasVideo ? "hidden" : ""}`}
          />
          {poster && (
            <div aria-hidden="true" className="youtube-background-poster absolute inset-0 bg-black bg-cover bg-center"
              style={{ backgroundImage: `url("https://i.ytimg.com/vi/${encodeURIComponent(poster)}/maxresdefault.jpg"), url("https://i.ytimg.com/vi/${encodeURIComponent(poster)}/hqdefault.jpg")` }} />
          )}
        </div>
      {centerPlayHost && hasVideo && (!playing || blocked || poster) && createPortal(
        <button type="button" data-canvas-chrome
          aria-label={playing ? "Resume background video on this device" : "Play background video for everyone"}
          className={`youtube-center-play pointer-events-auto absolute left-1/2 top-1/2 grid h-13 w-18 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-2xl bg-black/80 text-white ${blocked ? "" : "opacity-0 hover:opacity-100 focus-visible:opacity-100 active:opacity-100"}`}
          onPointerDown={event => event.stopPropagation()}
          onClick={() => {
            if (playbackStateRef.current.playing) retryLocalPlayback();
            else control(duration && sharedPosition() >= duration ? 0 : sharedPosition(), true);
          }}>
          <svg viewBox="0 0 24 24" className="size-8 fill-current" aria-hidden="true"><path d="M7 4v16l13-8z" /></svg>
        </button>, centerPlayHost
      )}
      {hasVideo && (backgroundHost ? createPortal(
        <div data-canvas-chrome role="group" aria-label="YouTube background controls"
          className="youtube-floating-bar" onPointerDown={event => event.stopPropagation()}>
          {transport}
        </div>, backgroundHost
      ) : transport)}
    </div>
  );
}

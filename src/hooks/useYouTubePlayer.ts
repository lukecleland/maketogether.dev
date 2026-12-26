import { useEffect, useRef, useCallback, type RefObject } from "react";

/**
 * useYouTubePlayer — a stable wrapper around the YouTube IFrame Player API.
 *
 * ## Why not react-youtube?
 * react-youtube wraps the player in React state, which causes it to recreate
 * the underlying iframe on re-renders. The YT.Player instance then loses its
 * internal iframe reference, breaking all subsequent postMessage calls with
 * a "target origin mismatch" error. This hook avoids that by:
 *
 * 1. Loading the iframe_api script exactly once (singleton `apiPromise`).
 * 2. Creating the YT.Player inside a raw DOM div that is appended directly to
 *    a stable container ref — React never touches the player element.
 * 3. Keeping the player mounted for the entire component lifetime; it is only
 *    destroyed on unmount.
 *
 * ## Echo prevention
 * `onStateChange` is called for every playback state transition, including
 * intermediate ones (buffering=3, cued=5). Callers should filter to terminal
 * states 1 (playing) and 2 (paused) and distinguish shared commands from local player events.
 */

// ----- Minimal YT types (avoids needing @types/youtube) -----
interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  loadVideoById(videoId: string, startSeconds?: number): void;
  cueVideoById(videoId: string, startSeconds?: number): void;
  getDuration(): number;
  getPlayerState(): number;
  setVolume(volume: number): void;
  // Caption module controls vary across YouTube embeds.
  loadModule?(name: "captions"): void;
  unloadModule?(name: "captions"): void;
  getOption?(name: "captions", option: "tracklist"): { languageCode: string }[] | undefined;
  setOption?(name: "captions", option: "track", track: { languageCode?: string }): void;
  destroy(): void;
  /**
   * Undocumented but long-stable API returning metadata for the loaded video.
   * Only populated once the player has fetched it, so read it on a state
   * change rather than immediately after `loadVideoById`.
   */
  getVideoData?(): { title?: string; video_id?: string };
}

interface YTPlayerOptions {
  width?: string | number;
  height?: string | number;
  playerVars?: Record<string, unknown>;
  events?: {
    onApiChange?: (event: { target: YTPlayer }) => void;
    onAutoplayBlocked?: () => void;
    onReady?: (event: { target: YTPlayer }) => void;
    onStateChange?: (event: { data: number; target: YTPlayer }) => void;
  };
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: YTPlayerOptions,
      ) => YTPlayer;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

// Singleton loader — the iframe_api script is never added twice
let apiPromise: Promise<void> | null = null;

function ensureYouTubeAPI(): Promise<void> {
  if (apiPromise) return apiPromise;
  if (window.YT?.Player) return (apiPromise = Promise.resolve());
  apiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(script);
  });
  return apiPromise;
}

// -----

function applyCaptions(player: YTPlayer, enabled: boolean, apiChanged = false) {
  // Module changes themselves fire onApiChange. Only request a module change
  // on playback or an explicit toggle, then select a track once available.
  if (!enabled) {
    player.setOption?.("captions", "track", {});
    if (!apiChanged) player.unloadModule?.("captions");
    return;
  }
  if (!apiChanged) player.loadModule?.("captions");
  const tracks = player.getOption?.("captions", "tracklist");
  const language = navigator.language.split("-")[0];
  const track = Array.isArray(tracks) ? tracks.find(t => t.languageCode === language) ?? tracks[0] : undefined;
  player.setOption?.("captions", "track", { languageCode: track?.languageCode ?? language });
}

interface UseYouTubePlayerOptions {
  captions?: boolean;
  background?: boolean;
  /**
   * Called when the player's state changes.
   * `getCurrentTime` is a function you call to get the current timestamp
   * (avoids holding a stale player reference in the callback closure).
   */
  onStateChange?: (state: number, getCurrentTime: () => number) => void;
  onAutoplayBlocked?: () => void;
}

export function useYouTubePlayer(
  containerRef: RefObject<HTMLDivElement | null>,
  options: UseYouTubePlayerOptions = {},
) {
  const background = !!options.background;
  const playerRef = useRef<YTPlayer | null>(null);
  const captionsRef = useRef(false);
  useEffect(() => {
    captionsRef.current = !!options.captions;
    if (background && playerRef.current) applyCaptions(playerRef.current, captionsRef.current);
  }, [background, options.captions]);
  const pendingTransportRef = useRef<{ time: number; playing: boolean; at: number } | null>(null);
  const pendingVolumeRef = useRef<number | null>(null);
  const pendingVideoRef = useRef<string | null>(null);
  const pendingPlaybackRef = useRef<{ videoId: string; time: number; playing: boolean; at?: number } | null>(null);
  // Always read the latest callback without re-creating the player
  const onBlockedRef = useRef(options.onAutoplayBlocked);
  const onStateChangeRef = useRef(options.onStateChange);
  useEffect(() => {
    onBlockedRef.current = options.onAutoplayBlocked;
    onStateChangeRef.current = options.onStateChange;
  }, [options.onAutoplayBlocked, options.onStateChange]);

  useEffect(() => {
    // containerRef.current is stable for the lifetime of the widget
    const container = containerRef.current;
    if (!container) return;

    // YT.Player replaces the target element with an iframe.
    // Use a child div so our container div stays intact.
    const div = document.createElement("div");
    container.appendChild(div);

    let player: YTPlayer | null = null;
    let cancelled = false;

    ensureYouTubeAPI().then(() => {
      if (cancelled || !window.YT?.Player) return;

      player = new window.YT.Player(div, {
        width: "100%",
        height: "100%",
        playerVars: {
          autoplay: 0,
          cc_load_policy: background && captionsRef.current ? 1 : 0,
          controls: background ? 0 : 1,
          playsinline: 1,
          modestbranding: 1,
          rel: 0,
          // Tells YouTube the exact origin allowed to communicate with the player.
          // This prevents the postMessage "target origin mismatch" error.
          origin: window.location.origin,
        },
        events: {
          onApiChange: ({ target }) => {
            if (!cancelled && background) applyCaptions(target, captionsRef.current, true);
          },
          onAutoplayBlocked: () => { if (!cancelled) onBlockedRef.current?.(); },
          onReady: ({ target }) => {
            if (cancelled) return;
            playerRef.current = target;
            if (pendingVolumeRef.current !== null) target.setVolume(pendingVolumeRef.current);
            const videoId = pendingPlaybackRef.current?.videoId ?? pendingVideoRef.current;
            const transport = pendingTransportRef.current ?? pendingPlaybackRef.current;
            if (videoId) {
              const time = transport ? transport.time + (transport.playing && transport.at !== undefined ? Math.max(0, Date.now() - transport.at) / 1000 : 0) : 0;
              if (transport?.playing === false) target.cueVideoById(videoId, time);
              else target.loadVideoById(videoId, time);
            } else if (transport) {
              target.seekTo(transport.time + (transport.playing && transport.at !== undefined ? Math.max(0, Date.now() - transport.at) / 1000 : 0), true);
              if (transport.playing) target.playVideo(); else target.pauseVideo();
            }
            pendingVideoRef.current = null;
            pendingPlaybackRef.current = null;
            pendingTransportRef.current = null;
          },
          onStateChange: ({ data, target }) => {
            if (cancelled || target.getPlayerState() !== data) return;
            if (background && data === 1) applyCaptions(target, captionsRef.current);
            onStateChangeRef.current?.(data, () => target.getCurrentTime());
          },
        },
      });
    });

    return () => {
      cancelled = true;
      try {
        player?.destroy();
      } catch {
        /* ignore errors during teardown */
      }
      playerRef.current = null;
      if (container.contains(div)) container.removeChild(div);
    };
  }, [background, containerRef]);

  const loadVideo = useCallback((videoId: string) => {
    pendingPlaybackRef.current = null;
    pendingTransportRef.current = null;
    if (playerRef.current) {
      playerRef.current.loadVideoById(videoId);
    } else {
      // Player not ready yet — queue and apply in onReady
      pendingVideoRef.current = videoId;
    }
  }, []);

  const playVideo = useCallback(() => {
    if (playerRef.current) playerRef.current.playVideo();
    else pendingTransportRef.current = { time: pendingTransportRef.current?.time ?? pendingPlaybackRef.current?.time ?? 0, playing: true, at: Date.now() };
  }, []);
  const pauseVideo = useCallback(() => {
    if (playerRef.current) playerRef.current.pauseVideo();
    else {
      const pending = pendingTransportRef.current ?? pendingPlaybackRef.current;
      const time = (pending?.time ?? 0) + (pending?.playing && pending.at !== undefined ? Math.max(0, Date.now() - pending.at) / 1000 : 0);
      pendingTransportRef.current = { time, playing: false, at: Date.now() };
    }
  }, []);
  const seekTo = useCallback((seconds: number) => {
    if (playerRef.current) playerRef.current.seekTo(seconds, true);
    else pendingTransportRef.current = { time: seconds, playing: pendingTransportRef.current?.playing ?? pendingPlaybackRef.current?.playing ?? false, at: Date.now() };
  }, []);

  const setVolume = useCallback((volume: number) => {
    pendingVolumeRef.current = Math.round(Math.max(0, Math.min(100, volume)));
    playerRef.current?.setVolume(pendingVolumeRef.current);
  }, []);

  const restorePlayback = useCallback((videoId: string, time: number, playing: boolean, at?: number) => {
    pendingTransportRef.current = null;
    const player = playerRef.current;
    if (!player) {
      pendingVideoRef.current = null;
      pendingPlaybackRef.current = { videoId, time, playing, at: at ?? Date.now() };
      return;
    }
    const position = time + (playing && at !== undefined ? Math.max(0, Date.now() - at) / 1000 : 0);
    if (playing) player.loadVideoById(videoId, position);
    else player.cueVideoById(videoId, position);
  }, []);

  const getCurrentTime = useCallback(() => playerRef.current?.getCurrentTime() ?? 0, []);

  const getDuration = useCallback(() => playerRef.current?.getDuration() ?? 0, []);
  const getPlayerState = useCallback(() => playerRef.current?.getPlayerState() ?? -1, []);

  /** Title of the loaded video, or null until the player has the metadata. */
  const getTitle = useCallback((): string | null => {
    try {
      return playerRef.current?.getVideoData?.()?.title || null;
    } catch {
      // getVideoData is undocumented — never let it break the caller
      return null;
    }
  }, []);

  return { loadVideo, playVideo, pauseVideo, seekTo, setVolume, restorePlayback, getCurrentTime, getTitle, getDuration, getPlayerState };
}

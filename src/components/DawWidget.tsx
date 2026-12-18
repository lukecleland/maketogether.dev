import { Toast } from './Toast';
import { DawRegionEditor } from './DawRegionEditor';
import { DawLoopSections } from './DawLoopSections';
import { DawRegionHistory } from '../utils/dawRegionHistory';
import { scheduleDawClick } from '../utils/dawClick';
import { useDawSync, type DawVoice } from "../hooks/useDawSync";
import type { RoomDataConnection } from "../hooks/usePeer";
import { dawActivityPosition, type DawActivity } from "../utils/dawSync";
import { createDawAudioContext, dawAudioNeedsGesture, resumeDawAudio } from '../utils/dawAudio';
import { DawCreateTrackDialog } from "./DawCreateTrackDialog";
import { DawWaveform } from "./DawWaveform";
import { DawInstrument } from "./DawInstrument";
import {
  useEffect,
  useCallback,
  useEffectEvent,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent,
} from "react";
import { DawPanDial } from "./DawPanDial";
import { DawMenu, type DawMenuItem } from "./DawMenu";
import { DawTransportIcon } from "./DawTransportIcon";
import { dawShortcut } from "../utils/dawShortcuts";
import type { RecordingClip } from "../types/panels";
import {
  audibleTracks,
  compareDawTracks,
  reorderDawTracks,
  scheduleDawNote,
  type DawMidiNote,
  visibleRegions,
  mergeDawTrack,
  mergeDawRegions,
  splitDawRegion,
  type DawRegion,
  dawEnd,
  regionDuration,
  isDawRegion,
  trimDawRegion,
  restoreDawRegion,
  unloopDawRegion,
  encodeWav,
  MAX_DAW_FILE_BYTES,
  MAX_DAW_SECONDS,
  scheduleDaw,
  type DawTrack,
} from "../utils/daw";

interface Props {
  id: string;
  dataConnection?: RoomDataConnection | null;
  title: string;
  tracks: DawTrack[];
  recordings: RecordingClip[];
  onTrack: (track: DawTrack) => void;
  onFile: (recording: RecordingClip) => void;
  onClose: () => void;
  onMinimize: () => void;
  onSave: () => void;
  transferProgress?: number;
  minimized?: boolean;
}

const button =
  "rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs hover:bg-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed";
const colours = ["#34d399", "#a78bfa", "#38bdf8", "#fbbf24", "#fb7185"];
const time = (seconds: number) => {
  const tenths = Math.max(0, Math.floor(seconds * 10));
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
};

export function DawWidget({
  id,
  dataConnection,
  title,
  tracks,
  recordings,
  onTrack,
  onFile,
  onClose,
  onMinimize,
  onSave,
  transferProgress,
  minimized = false,
}: Props) {
  const remoteActivityRef = useRef<DawActivity | null>(null);
  const remoteClockRef = useRef<{
    id: string;
    position: number;
    at: number;
  } | null>(null);
  const remotePosition = useCallback((activity: DawActivity) => {
    const clock = remoteClockRef.current;
    if (!clock || clock.id !== activity.id)
      return dawActivityPosition(activity);
    return Math.min(
      MAX_DAW_SECONDS,
      clock.position +
        ((activity.mode === "stopped" || activity.mode === "count-in")
          ? 0
          : (performance.now() - clock.at) / 1000),
    );
  }, []);
  const receivedCommandRef = useRef("");
  const preparingTake = useRef(false);
  const pickedTrack = useRef(false);
  const [peerRecording, setPeerRecording] = useState(false);
  const localTakeRef = useRef(false);
  const [remoteNotes, setRemoteNotes] = useState<DawMidiNote[]>([]);
  const contextRef = useRef<AudioContext | null>(null);
  const buffersRef = useRef(new Map<string, AudioBuffer>());
  const filesRef = useRef(new Map<string, File>());
  const [buffers, setBuffers] = useState(new Map<string, AudioBuffer>());
  const [selected, setSelectedLocal] = useState<string | null>(null);
  const [selectedRegionId, setSelectedRegionIdLocal] = useState<string | null>(
    null,
  );
  const [menu, setMenu] = useState<{
    kind: string;
    x: number;
    y: number;
    trackId?: string;
    regionId?: string;
  } | null>(null);
  const [trackDrag, setTrackDrag] = useState<{
    id: string;
    target: string;
    before: boolean;
  } | null>(null);
  const trackDragRef = useRef<{
    id: string;
    target: string;
    before: boolean;
    y: number;
    moved: boolean;
  } | null>(null);
  const clipboard = useRef<DawRegion | null>(null);
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const [playhead, setPlayhead] = useState(0);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [tempo, setTempo] = useState(120);
  const [click, setClick] = useState(false);
  const [clickSchedule, setClickSchedule] = useState(0);
  const [countIn, setCountIn] = useState(false);
  const [snap, setSnap] = useState(false);
  const historyRef = useRef(new DawRegionHistory());
  const editorGestureRef = useRef<string | undefined>(undefined);
  const [, refreshHistory] = useState(0);
  useEffect(() => { editorGestureRef.current = undefined; }, [selectedRegionId]);
  const [countInEndsAt, setCountInEndsAt] = useState<number | null>(null);
  const recordSetupCancelRef = useRef<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recording, setRecording] = useState(false);
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const [zoom, setZoomLocal] = useState(0);
  const setSelected = (value: string | null) => {
    pickedTrack.current = true;
    setSelectedLocal(value);
    sync.publishView({ selected: value });
  };
  const setSelectedRegionId = (value: string | null) => {
    setSelectedRegionIdLocal(value);
    sync.publishView({ region: value });
  };
  const setZoom = (value: number | ((previous: number) => number)) => {
    const next = typeof value === "function" ? value(zoom) : value;
    setZoomLocal(next);
    sync.publishView({ zoom: next });
  };
  const [viewportWidth, setViewportWidth] = useState(640);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [createTrackOpen, setCreateTrackOpen] = useState(false);
  const remoteVoicesRef = useRef(new Map<string, AudioScheduledSourceNode>());
  const remoteVoiceStateRef = useRef(new Map<string, DawVoice[]>());
  const instrumentNotes = useRef(new Map<number, AudioScheduledSourceNode>());
  const midiTake = useRef<{
    trackId: string;
    start: number;
    notes: DawMidiNote[];
    held: Map<number, number>;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [keyboardActive, setKeyboardActive] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [liveTake, setLiveTake] = useState<{
    trackId: string;
    start: number;
  } | null>(null);
  const [livePeaks, setLivePeaks] = useState<{ at: number; peak: number }[]>(
    [],
  );
  const analyserRef = useRef<AnalyserNode | null>(null);
  const microphoneSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef<number | null>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const recordingStartedRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const relinkRef = useRef<DawRegion | null>(null);
  const aliveRef = useRef(true);
  const revisionRef = useRef(0);
  const sourcesRef = useRef<AudioScheduledSourceNode[]>([]);
  const transportRequestRef = useRef(0);
  const transportRef = useRef({ active: false, at: 0, offset: 0 });
  const recorderRef = useRef<MediaRecorder | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const recordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef<{
    id: string;
    x: number;
    region: DawRegion;
    edge: string;
    gesture: string;
    scrollLeft: number;
    scrollPixelsPerSecond: number;
    pixelsPerSecond: number;
  } | null>(null);
  const active = tracks.filter((t) => !t.deleted).sort(compareDawTracks);
  const selectedTrack = active.find((t) => t.id === selected);
  const selectedRegion =
    selectedTrack &&
    visibleRegions(selectedTrack).find((r) => r.id === selectedRegionId);
  const duration = dawEnd(tracks);
  const cursor =
    recording && liveTake ? liveTake.start + recordingSeconds : playhead;
  const timelineSeconds = Math.max(
    30,
    duration + 5,
    Math.ceil((cursor + 5) / 30) * 30,
  );
  const trackHeaderWidth = viewportWidth < 600 ? 176 : 230;
  const fitWidth = Math.max(100, viewportWidth - trackHeaderWidth);
  // Zero zoom fits the complete timeline, including long imported tracks.
  const timelineWidth = fitWidth * 2 ** (zoom / 15);
  const pixelsPerSecond = timelineWidth / timelineSeconds;
  const rulerStep =
    [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(
      (step) => step * pixelsPerSecond >= 65,
    ) ?? 600;
  useEffect(() => {
    const node = timelineRef.current;
    if (!node) return;
    const resize = new ResizeObserver(() => setViewportWidth(node.clientWidth));
    resize.observe(node);
    setViewportWidth(node.clientWidth);
    return () => resize.disconnect();
  }, []);
  const missing = audibleTracks(tracks).some((t) =>
    visibleRegions(t).some((r) => !r.notes && !buffers.has(r.sourceId)),
  );

  const context = () => {
    if (!contextRef.current || contextRef.current.state === 'closed') {
      const ctx = createDawAudioContext();
      contextRef.current = ctx;
      ctx.onstatechange = () => {
        if (aliveRef.current) setAudioBlocked(dawAudioNeedsGesture(ctx));
      };
      setAudioBlocked(dawAudioNeedsGesture(ctx));
    }
    return contextRef.current;
  };
  const stopSources = () => {
    sourcesRef.current.forEach((source) => {
      try {
        source.stop();
      } catch {
        /* Already finished. */
      }
    });
    sourcesRef.current = [];
  };
  const stop = (reset = false, share = true) => {
    recordSetupCancelRef.current?.();
    setCountInEndsAt(null);
    const position = reset ? 0 : currentPosition();
    if (share) {
      sync.publish("stopped", position);
      remoteActivityRef.current = null;
    }
    transportRequestRef.current++;
    const transport = transportRef.current;
    setPlayhead(position);
    transport.active = false;
    stopSources();
    setPlaying(false);
  };

  useEffect(() => {
    aliveRef.current = true;
    const voices = instrumentNotes.current;
    const remoteVoices = remoteVoicesRef.current;
    return () => {
      aliveRef.current = false;
      recordSetupCancelRef.current?.();
      transportRef.current.active = false;
      sourcesRef.current.forEach((source) => {
        try {
          source.stop();
        } catch {
          /* Finished. */
        }
      });
      if (recordTimerRef.current) clearTimeout(recordTimerRef.current);
      if (recorderRef.current?.state === "recording")
        recorderRef.current.stop();
      voices.forEach((note) => {
        try {
          note.stop();
        } catch {
          /* stopped */
        }
      });
      voices.clear();
      remoteVoices.forEach((node) => {
        try {
          node.stop();
        } catch {
          /* stopped */
        }
      });
      remoteVoices.clear();
      midiTake.current = null;
      microphoneSourceRef.current?.disconnect();
      analyserRef.current?.disconnect();
      micRef.current?.getTracks().forEach((track) => track.stop());
      void contextRef.current?.close();
      contextRef.current = null;
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const releaseKeyboard = (event: PointerEvent) => {
      if (
        root &&
        !root.contains(event.target as Node) &&
        root.contains(document.activeElement)
      ) {
        (document.activeElement as HTMLElement | null)?.blur();
      }
    };
    document.addEventListener("pointerdown", releaseKeyboard, true);
    return () =>
      document.removeEventListener("pointerdown", releaseKeyboard, true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const decode = async () => {
      for (const clip of recordings) {
        if (filesRef.current.get(clip.id) === clip.file) continue;
        try {
          const decoded = await context().decodeAudioData(
            await clip.file.arrayBuffer(),
          );
          if (cancelled) return;
          filesRef.current.set(clip.id, clip.file);
          buffersRef.current.set(clip.id, decoded);
          setBuffers(new Map(buffersRef.current));
        } catch {
          if (!cancelled)
            setError(
              `Could not decode ${clip.name}. Try a WAV, MP3 or another browser-supported audio file.`,
            );
        }
      }
    };
    void decode();
    return () => {
      cancelled = true;
    };
  }, [recordings]);

  // Rebuild the remaining schedule on shared edits, retaining the local playhead.
  useEffect(() => {
    const transport = transportRef.current;
    const ctx = contextRef.current;
    if (!transport.active || !ctx) return;
    const position = remoteActivityRef.current?.mode === "playing"
      ? remotePosition(remoteActivityRef.current)
      : transport.offset + ctx.currentTime - transport.at;
    sourcesRef.current.forEach((source) => {
      try {
        source.stop();
      } catch {
        /* Finished. */
      }
    });
    sourcesRef.current = scheduleDaw(
      ctx,
      tracks,
      buffers,
      position,
      ctx.currentTime,
    );
    transport.offset = position;
    transport.at = ctx.currentTime;
  }, [tracks, buffers, remotePosition]);

  const publishTimelineEnd = useEffectEvent(() => {
    const activity = remoteActivityRef.current;
    if (!activity || activity.owner === sync.ownerId) sync.publish("stopped", MAX_DAW_SECONDS);
    remoteActivityRef.current = null;
  });

  const showingTake = recording || peerRecording;
  // One animation clock owns the visible playhead. Network snapshots and audio
  // scheduling must not write older positions over an already-rendered frame.
  useEffect(() => {
    if (!playing && !showingTake) return;
    let frame = 0;
    const tick = () => {
      const remote = remoteActivityRef.current;
      if (showingTake) {
        const elapsed =
          remote?.mode === "recording"
            ? remotePosition(remote) - remote.position
            : Math.max(
                0,
                (performance.now() - recordingStartedRef.current) / 1000,
              );
        setRecordingSeconds(elapsed);
      } else {
        const t = transportRef.current;
        if ((t.active && contextRef.current) || remote?.mode === "playing") {
          const position =
            remote?.mode === "playing"
              ? remotePosition(remote)
              : t.offset + contextRef.current!.currentTime - t.at;
          if (position >= MAX_DAW_SECONDS) {
            t.active = false;
            sourcesRef.current.forEach((source) => {
              try {
                source.stop();
              } catch {
                /* Finished. */
              }
            });
            sourcesRef.current = [];
            setPlaying(false);
            setPlayhead(MAX_DAW_SECONDS);
            publishTimelineEnd();
            return;
          }
          setPlayhead(position);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, showingTake, remotePosition]);

  useEffect(() => {
    if (!recording || remoteActivityRef.current?.mode === "recording") return;
    const samples = new Float32Array(analyserRef.current?.fftSize ?? 2048);
    const timer = setInterval(() => {
      if (!localTakeRef.current) return;
      const elapsed = (performance.now() - recordingStartedRef.current) / 1000;
      analyserRef.current?.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      setLivePeaks((points) => [...points, { at: elapsed, peak }]);
    }, 50);
    return () => clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    if ((!recording && !playing) || !timelineRef.current) return;
    const node = timelineRef.current;
    const x = trackHeaderWidth + (cursor / timelineSeconds) * timelineWidth;
    if (
      x > node.scrollLeft + node.clientWidth - 40 ||
      x < node.scrollLeft + trackHeaderWidth
    )
      node.scrollLeft = Math.max(0, x - node.clientWidth + 80);
  }, [recording, playing, cursor, timelineSeconds, timelineWidth, trackHeaderWidth]);

  const revision = () => {
    revisionRef.current =
      Math.max(
        revisionRef.current,
        ...tracksRef.current.flatMap((t) => [
          t.revision,
          ...t.regions.map((r) => r.revision),
        ]),
      ) + 1;
    return { revision: revisionRef.current, editId: crypto.randomUUID() };
  };
  const sendTrack = (track: DawTrack) => {
    tracksRef.current = mergeDawTrack(tracksRef.current, track);
    onTrack(track);
  };
  const publish = (track: DawTrack, patch: Partial<DawTrack> = {}) => {
    const latest = tracksRef.current.find((t) => t.id === track.id) ?? track;
    sendTrack({ ...latest, ...patch, ...revision() });
  };
  const publishRegions = (track: DawTrack, regions: DawRegion[], remember = true, gesture = dragRef.current?.gesture ?? editorGestureRef.current) => {
    const latest = tracksRef.current.find((t) => t.id === track.id) ?? track;
    if (latest.deleted) return [];
    const written = regions.map(region => ({ ...(remember ? region : restoreDawRegion(region, latest.regions.find(r => r.id === region.id))), ...revision() }));
    if (!written.every(isDawRegion)) return [];
    if (remember) historyRef.current.record(track.id, latest.regions, written, gesture);
    sendTrack({ ...latest, regions: mergeDawRegions(latest.regions, written) });
    refreshHistory(value => value + 1);
    return written;
  };
  const replayRegionEdit = (direction: 'undo' | 'redo') => {
    if (busy || recording) return;
    if (!historyRef.current.replay(direction, tracksRef.current, (track, regions) => publishRegions(track, regions, false))) {
      setError("This region changed on another client; its earlier edit cannot be undone or redone.");
    }
    refreshHistory(value => value + 1);
  };
  const reorderTracks = (id: string, target: string, before: boolean) => {
    if (recording || busy) return;
    for (const track of reorderDawTracks(tracksRef.current, id, target, before))
      publish(track, { order: track.order });
  };
  const cancelTrackDrag = () => {
    trackDragRef.current = null;
    setTrackDrag(null);
  };
  const newTrack = (
    name = `Audio ${tracksRef.current.filter((t) => !t.deleted).length + 1}`,
    kind: "audio" | "midi" = "audio",
  ) => {
    const track: DawTrack = {
      id: crypto.randomUUID(),
      name,
      kind,
      order: Math.max(0, ...tracksRef.current.map((t) => t.order ?? 0)) + 1,
      volume: 0.8,
      pan: 0,
      muted: false,
      solo: false,
      regions: [],
      deleted: false,
      ...revision(),
    };
    sendTrack(track);
    setSelected(track.id);
    setSelectedRegionId(null);
    return track;
  };

  const addFiles = async (
    files: File[],
    relink: DawRegion | null = null,
    start = playhead,
    targetId: string | null = null,
  ) => {
    setBusy(true);
    setError("");
    try {
      for (const file of files) {
        if (!file.size || file.size > MAX_DAW_FILE_BYTES)
          throw new Error("Choose recordings smaller than 50 MB.");
        const decoded = await context().decodeAudioData(
          await file.arrayBuffer(),
        );
        if (!aliveRef.current) return;
        if (
          !Number.isFinite(decoded.duration) ||
          decoded.duration <= 0 ||
          decoded.duration + (relink ? 0 : start) > MAX_DAW_SECONDS
        )
          throw new Error("Keep each project within 30 minutes.");
        if (relink && Math.abs(decoded.duration - relink.duration) > 0.1)
          throw new Error(
            "Choose the original recording with the same duration to restore this track.",
          );
        const sourceId = relink?.sourceId ?? crypto.randomUUID();
        buffersRef.current.set(sourceId, decoded);
        filesRef.current.set(sourceId, file);
        setBuffers(new Map(buffersRef.current));
        if (!relink) {
          const target = targetId
            ? tracksRef.current.find((t) => t.id === targetId && !t.deleted)
            : newTrack(file.name.slice(0, 200));
          if (!target)
            throw new Error(
              "The target track was removed. Add a track and import the recording again.",
            );
          const region: DawRegion = {
            id: crypto.randomUUID(),
            sourceId,
            name: file.name.slice(0, 200),
            duration: decoded.duration,
            start,
            trimStart: 0,
            trimEnd: decoded.duration,
            deleted: false,
            revision: 0,
            editId: "",
          };
          publishRegions(target, [region]);
          setSelected(target.id);
          setSelectedRegionId(region.id);
          if (targetId) start += decoded.duration;
        }
        onFile({ id: sourceId, name: file.name, file });
      }
    } catch (cause) {
      if (aliveRef.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load that recording.",
        );
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const currentPosition = () => {
    const transport = transportRef.current;
    if (remoteActivityRef.current?.mode === "playing")
      return remotePosition(remoteActivityRef.current);
    return transport.active && contextRef.current
      ? Math.min(
          MAX_DAW_SECONDS,
          transport.offset + contextRef.current.currentTime - transport.at,
        )
      : playhead;
  };

  const clickPosition = useEffectEvent(() => {
    if (countInEndsAt) return 4 * 60 / tempo - (countInEndsAt - Date.now()) / 1000;
    if (recording) {
      const activity = remoteActivityRef.current;
      return activity?.mode === 'recording' ? remotePosition(activity)
        : (liveTake?.start ?? 0) + (performance.now() - recordingStartedRef.current) / 1000;
    }
    return currentPosition();
  });
  useEffect(() => {
    if (!countInEndsAt && !(click && (playing || recording))) return;
    const nodes = new Set<AudioScheduledSourceNode>();
    let lastBeat = -1;
    const interval = 60 / tempo;
    const tick = () => {
      const ctx = contextRef.current;
      if (!ctx || dawAudioNeedsGesture(ctx)) return;
      if (countInEndsAt && Date.now() >= countInEndsAt) return;
      const position = Math.max(0, clickPosition());
      const beat = Math.ceil((position - 0.02) / interval);
      if (beat <= lastBeat || (countInEndsAt && beat >= 4)) return;
      const delay = beat * interval - position;
      if (delay > 0.12) return;
      lastBeat = beat;
      const node = scheduleDawClick(ctx, ctx.currentTime + Math.max(0, delay), beat);
      nodes.add(node);
      const ended = node.onended;
      node.onended = event => { nodes.delete(node); ended?.call(node, event); };
    };
    tick();
    const timer = setInterval(tick, 25);
    return () => {
      clearInterval(timer);
      for (const node of nodes) { try { node.stop(); } catch { /* Finished. */ } }
    };
  }, [click, tempo, playing, recording, countInEndsAt, clickSchedule]);

  const playFrom = async (position: number, share = true) => {
    if (share && (recording || busy || missing)) return;
    const request = ++transportRequestRef.current;
    if (share) {
      stopSources();
      transportRef.current.active = false;
      setCountInEndsAt(null);
      remoteActivityRef.current = sync.publish("playing", position);
      remoteClockRef.current = { id: remoteActivityRef.current.id, position, at: performance.now() };
      setPlayhead(position);
      setPlaying(true);
    }
    try {
      const ctx = context();
      if (dawAudioNeedsGesture(ctx)) setAudioBlocked(true);
      await resumeDawAudio(ctx, share);
      if (!aliveRef.current || request !== transportRequestRef.current) return;
      if (dawAudioNeedsGesture(ctx)) {
        setAudioBlocked(true);
        return;
      }
      setAudioBlocked(false);
      const current =
        remoteActivityRef.current?.mode === "playing"
          ? remotePosition(remoteActivityRef.current)
          : position;
      const currentTracks = tracksRef.current;
      const offset = Math.max(0, Math.min(MAX_DAW_SECONDS, current));
      stopSources();
      sourcesRef.current = scheduleDaw(
        ctx,
        currentTracks,
        buffersRef.current,
        offset,
        ctx.currentTime,
      );
      transportRef.current = { active: true, at: ctx.currentTime, offset };
      setClickSchedule(previous => previous + 1);
      setError("");
    } catch {
      if (aliveRef.current)
        setError("Audio playback could not start. Try pressing Play again.");
    }
  };

  const recoverAudio = useEffectEvent(() => {
    const ctx = contextRef.current;
    if (!ctx || document.visibilityState === 'hidden') return;
    void resumeDawAudio(ctx).then(() => {
      if (!aliveRef.current || dawAudioNeedsGesture(ctx)) return;
      setAudioBlocked(false);
      const activity = remoteActivityRef.current;
      if (activity?.mode === 'playing') void playFrom(remotePosition(activity), false);
      else if (transportRef.current.active) void playFrom(currentPosition(), false);
    }).catch(() => { if (aliveRef.current) setAudioBlocked(true); });
  });
  useEffect(() => {
    const recover = () => recoverAudio();
    document.addEventListener('visibilitychange', recover);
    window.addEventListener('focus', recover);
    return () => {
      document.removeEventListener('visibilitychange', recover);
      window.removeEventListener('focus', recover);
    };
  }, []);

  const noteOff = (pitch: number) => {
    const node = instrumentNotes.current.get(pitch);
    if (node) {
      try {
        node.stop();
      } catch {
        /* already stopped */
      }
      instrumentNotes.current.delete(pitch);
      sync.publishVoices(
        [...instrumentNotes.current.keys()].map((pitch) => ({
          pitch,
          trackId: midiTake.current?.trackId ?? selected ?? "",
        })),
      );
    }
    const take = midiTake.current;
    const start = take?.held.get(pitch);
    if (take && start !== undefined) {
      take.notes.push({
        pitch,
        start,
        duration: Math.max(
          0.01,
          (performance.now() - recordingStartedRef.current) / 1000 - start,
        ),
        velocity: 0.8,
      });
      take.held.delete(pitch);
    }
  };
  const noteOn = (pitch: number) => {
    if (
      instrumentNotes.current.has(pitch) ||
      selectedTrack?.kind !== "midi" ||
      (midiTake.current && midiTake.current.trackId !== selectedTrack.id)
    )
      return;
    const ctx = context();
    void resumeDawAudio(ctx, true).catch(() => setAudioBlocked(true));
    instrumentNotes.current.set(
      pitch,
      scheduleDawNote(
        ctx,
        pitch,
        audibleTracks(tracksRef.current).some(track => track.id === selectedTrack.id) ? selectedTrack.volume : 0,
        selectedTrack.pan,
        ctx.currentTime,
        MAX_DAW_SECONDS,
      ),
    );
    sync.publishVoices(
      [...instrumentNotes.current.keys()].map((pitch) => ({
        pitch,
        trackId: selectedTrack.id,
      })),
    );
    if (midiTake.current)
      midiTake.current.held.set(
        pitch,
        (performance.now() - recordingStartedRef.current) / 1000,
      );
  };
  const releaseSharedVoices = useEffectEvent(() => sync.publishVoices([]));
  useEffect(() => {
    const voices = instrumentNotes.current;
    const release = () => {
      voices.forEach((node) => {
        try {
          node.stop();
        } catch {
          /* stopped */
        }
      });
      voices.clear();
      releaseSharedVoices();
      const take = midiTake.current;
      if (take) {
        const now = (performance.now() - recordingStartedRef.current) / 1000;
        take.held.forEach((start, pitch) =>
          take.notes.push({
            pitch,
            start,
            duration: Math.max(0.01, now - start),
            velocity: 0.8,
          }),
        );
        take.held.clear();
      }
    };
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("blur", release);
      release();
    };
  }, [selected, minimized]);

  const finishRecording = () => {
    if (remoteActivityRef.current?.mode === "recording") {
      setPeerRecording(false);
      sync.publish("stopped", remotePosition(remoteActivityRef.current));
      remoteActivityRef.current = null;
      setRecording(false);
      setLiveTake(null);
      setPlayhead(cursor);
      return;
    }
    if (midiTake.current) {
      const take = midiTake.current;
      [...take.held.keys()].forEach(noteOff);
      const length = Math.min(
        MAX_DAW_SECONDS - take.start,
        Math.max(
          0.01,
          (performance.now() - recordingStartedRef.current) / 1000,
          ...take.notes.map((n) => n.start + n.duration),
        ),
      );
      const notes = take.notes
        .filter((note) => note.start < length)
        .map((note) => ({
          ...note,
          duration: Math.min(note.duration, length - note.start),
        }));
      midiTake.current = null;
      instrumentNotes.current.forEach((node) => {
        try {
          node.stop();
        } catch {
          /* stopped */
        }
      });
      instrumentNotes.current.clear();
      if (recordTimerRef.current) clearTimeout(recordTimerRef.current);
      const track = tracksRef.current.find(
        (t) => t.id === take.trackId && !t.deleted,
      );
      if (track && notes.length && length > 0) {
        const region: DawRegion = {
          id: crypto.randomUUID(),
          sourceId: "midi",
          name: "MIDI take",
          duration: length,
          start: take.start,
          trimStart: 0,
          trimEnd: length,
          deleted: false,
          notes,
          ...revision(),
        };
        publishRegions(track, [region]);
        setSelectedRegionId(region.id);
      }
      setRecording(false);
      setLiveTake(null);
      setPlayhead(take.start + length);
      if (localTakeRef.current) sync.publish("stopped", take.start + length, undefined, undefined, true);
      localTakeRef.current = false;
      return;
    }
    if (recorderRef.current?.state === "recording") {
      setBusy(true);
      recorderRef.current.stop();
    }
  };

  const togglePlay = () => {
    if (recording) {
      finishRecording();
      return;
    }
    if (busy) return;
    if (playing || remoteActivityRef.current?.mode === "playing" || transportRef.current.active) stop();
    else void playFrom(playhead);
  };

  const stopTransport = () => {
    if (recording || peerRecording) finishRecording();
    else stop();
  };

  // A browser can leave resume() pending indefinitely. Stop must still unlock
  // the controls and let the caller release any granted microphone stream.
  const waitForRecordAudio = async (ready: Promise<void>) => {
    const cancelled = new Promise<void>(resolve => { recordSetupCancelRef.current = resolve; });
    try { await Promise.race([ready, cancelled]); }
    finally { recordSetupCancelRef.current = null; }
  };

  const waitForCountIn = async (ctx: AudioContext, start: number, request: number) => {
    if (!aliveRef.current || request !== transportRequestRef.current) return false;
    if (!countIn) return true;
    const endsAt = Date.now() + 4 * 60000 / tempo;
    setCountInEndsAt(endsAt);
    sync.publish("count-in", start, undefined, endsAt);
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { recordSetupCancelRef.current = null; resolve(); }, endsAt - Date.now());
      recordSetupCancelRef.current = () => { clearTimeout(timer); recordSetupCancelRef.current = null; resolve(); };
    });
    if (!aliveRef.current || request !== transportRequestRef.current) return false;
    setCountInEndsAt(null);
    if (ctx.state !== 'running') {
      sync.publish("stopped", start, undefined, undefined, true);
      setAudioBlocked(true);
      setError("Count-in interrupted. Enable audio and try recording again.");
      return false;
    }
    return true;
  };

  const startRecording = async () => {
    if (recording) {
      finishRecording();
      return;
    }
    if (busy) return;
    const remote = remoteActivityRef.current;
    const start = remote?.mode === "recording" ? remotePosition(remote) : currentPosition();
    if (start >= MAX_DAW_SECONDS - 0.01) {
      setError("Move the playhead before the 30-minute limit to record.");
      return;
    }
    setError("");
    // Joining a take must not publish a Stop to the other recorders.
    stop(false, false);
    remoteActivityRef.current = null;
    setPeerRecording(false);
    preparingTake.current = true;
    try {
      await beginTake(start);
    } finally {
      preparingTake.current = false;
    }
  };

  const beginTake = async (start: number) => {
    if (selectedTrack?.kind === "midi") {
      const request = ++transportRequestRef.current;
      if (countIn || click) {
        setBusy(true);
        try {
          const ctx = context();
          await waitForRecordAudio(resumeDawAudio(ctx, true));
          if (!aliveRef.current || request !== transportRequestRef.current) return;
          if (dawAudioNeedsGesture(ctx)) throw new Error("Audio blocked");
          if (!await waitForCountIn(ctx, start, request)) return;
        } catch { setError("Tap Enable audio, then try recording again."); return; }
        finally { if (aliveRef.current) setBusy(false); }
      }
      recordingStartedRef.current = performance.now();
      midiTake.current = {
        trackId: selectedTrack.id,
        start,
        notes: [],
        held: new Map(),
      };
      setLiveTake({ trackId: selectedTrack.id, start });
      setLivePeaks([]);
      setRecordingSeconds(0);
      setRecording(true);
      localTakeRef.current = true;
      remoteActivityRef.current = null;
      sync.publish("recording", start, selectedTrack.id);
      recordTimerRef.current = setTimeout(
        finishRecording,
        Math.max(100, (MAX_DAW_SECONDS - start - 0.1) * 1000),
      );
      rootRef.current?.focus({ preventScroll: true });
      return;
    }
    const request = ++transportRequestRef.current;
    setBusy(true);
    setError("");
    try {
      if (
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      )
        throw new Error(
          "Microphone recording is not available in this browser. You can still add audio files.",
        );
      const ctx = context();
      const audioReady = resumeDawAudio(ctx, true).catch(() => setAudioBlocked(true));
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (!aliveRef.current || request !== transportRequestRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      micRef.current = stream;
      await waitForRecordAudio(audioReady);
      if (!aliveRef.current || request !== transportRequestRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (dawAudioNeedsGesture(ctx)) throw new Error('Tap Enable audio, then try recording again.');
      const target = selected
        ? tracksRef.current.find((t) => t.id === selected && !t.deleted)
        : newTrack();
      if (!target)
        throw new Error(
          "The selected track was removed. Select another track to record.",
        );
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
      microphoneSourceRef.current = source;
      analyserRef.current = analyser;
      setLiveTake({ trackId: target.id, start });
      setLivePeaks([]);
      setSelected(target.id);
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      const chunks: Blob[] = [];
      let size = 0;
      recorder.ondataavailable = (event) => {
        chunks.push(event.data);
        size += event.data.size;
        if (size >= MAX_DAW_FILE_BYTES && recorder.state === "recording")
          recorder.stop();
      };
      recorder.onerror = () => {
        if (aliveRef.current)
          setError(
            "Microphone recording failed. Try again or add an audio file.",
          );
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        micRef.current = null;
        source.disconnect();
        analyser.disconnect();
        analyserRef.current = null;
        microphoneSourceRef.current = null;
        if (recordTimerRef.current) clearTimeout(recordTimerRef.current);
        if (!aliveRef.current) return;
        const ownsTransport = localTakeRef.current;
        if (ownsTransport)
          sync.publish(
            "stopped",
            start + (performance.now() - recordingStartedRef.current) / 1000,
            undefined, undefined, true,
          );
        localTakeRef.current = false;
        if (ownsTransport) {
          setRecording(false);
          setPlayhead(
            start + (performance.now() - recordingStartedRef.current) / 1000,
          );
          setLiveTake(null);
        }
        const type = recorder.mimeType || chunks[0]?.type || "audio/webm";
        const extension = type.includes("mp4")
          ? "m4a"
          : type.includes("ogg")
            ? "ogg"
            : "webm";
        const file = new File(
          chunks,
          `Take ${new Date().toLocaleTimeString().replaceAll(":", "-")}.${extension}`,
          { type },
        );
        void addFiles([file], null, start, target.id);
      };
      if (!await waitForCountIn(ctx, start, request)) {
        stream.getTracks().forEach(t => t.stop());
        source.disconnect(); analyser.disconnect();
        if (request === transportRequestRef.current) setLiveTake(null);
        return;
      }
      try {
        recorder.start(1000);
      } catch (error) {
        if (countIn) sync.publish("stopped", start, undefined, undefined, true);
        throw error;
      }
      recordingStartedRef.current = performance.now();
      setRecordingSeconds(0);
      setRecording(true);
      localTakeRef.current = true;
      remoteActivityRef.current = null;
      sync.publish("recording", start, target.id);
      // Disabling Record while permission is pending can move focus to the
      // document. Restore the DAW shortcut target once capture starts.
      rootRef.current?.focus({ preventScroll: true });
      recordTimerRef.current = setTimeout(
        () => {
          if (recorder.state === "recording") recorder.stop();
        },
        Math.max(1000, (MAX_DAW_SECONDS - start - 1) * 1000),
      );
    } catch (cause) {
      microphoneSourceRef.current?.disconnect();
      analyserRef.current?.disconnect();
      setLiveTake(null);
      micRef.current?.getTracks().forEach((t) => t.stop());
      setError(
        cause instanceof Error
          ? cause.message
          : "Microphone access was denied.",
      );
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const receiveVoices = (owner: string, voices: DawVoice[]) => {
    if (voices.length) remoteVoiceStateRef.current.set(owner, voices);
    else remoteVoiceStateRef.current.delete(owner);
    const audible = audibleTracks(tracksRef.current);
    const desired = new Set(
      voices.filter(v => audible.some(track => track.id === v.trackId)).map((v) => `${owner}:${v.trackId}:${v.pitch}`),
    );
    for (const [key, node] of remoteVoicesRef.current) {
      if (key.startsWith(`${owner}:`) && !desired.has(key)) {
        try {
          node.stop();
        } catch {
          /* stopped */
        }
        remoteVoicesRef.current.delete(key);
      }
    }
    for (const voice of voices) {
      const key = `${owner}:${voice.trackId}:${voice.pitch}`;
      const track = audible.find((t) => t.id === voice.trackId);
      if (!track || remoteVoicesRef.current.has(key)) continue;
      const ctx = context();
      void resumeDawAudio(ctx).catch(() => setAudioBlocked(true));
      remoteVoicesRef.current.set(
        key,
        scheduleDawNote(
          ctx,
          voice.pitch,
          track.volume,
          track.pan,
          ctx.currentTime,
          MAX_DAW_SECONDS,
        ),
      );
    }
  };

  const refreshVoices = useEffectEvent(() => {
    // Held instrument notes must follow shared mixer edits just like arrangement playback.
    const localPitches = [...instrumentNotes.current.keys()];
    for (const node of instrumentNotes.current.values()) {
      try { node.stop(); } catch { /* Already stopped. */ }
    }
    instrumentNotes.current.clear();
    const track = tracksRef.current.find(track => track.id === selected && !track.deleted);
    if (track && localPitches.length) {
      const ctx = context();
      const volume = audibleTracks(tracksRef.current).some(t => t.id === track.id) ? track.volume : 0;
      for (const pitch of localPitches) instrumentNotes.current.set(pitch, scheduleDawNote(ctx, pitch, volume, track.pan, ctx.currentTime, MAX_DAW_SECONDS));
    }
    for (const node of remoteVoicesRef.current.values()) {
      try { node.stop(); } catch { /* Already stopped. */ }
    }
    remoteVoicesRef.current.clear();
    for (const [owner, voices] of remoteVoiceStateRef.current) receiveVoices(owner, voices);
  });
  useEffect(() => { refreshVoices(); }, [tracks, selected]);

  const sync = useDawSync(
    id,
    dataConnection,
    (activity) => {
      // A take owns its local recorder until it finishes or someone sends an
      // explicit transport Stop. Peer count-ins, takes and finishes are independent.
      if ((localTakeRef.current || preparingTake.current) && (activity.mode !== "stopped" || activity.takeEnded)) return;
      const changed = receivedCommandRef.current !== activity.id;
      receivedCommandRef.current = activity.id;
      if (changed) {
        remoteClockRef.current = {
          id: activity.id,
          position: dawActivityPosition(activity),
          at: performance.now(),
        };
        // A peer's Stop also finalizes the actual recorder, rather than only its UI.
        if (localTakeRef.current) {
          localTakeRef.current = false;
          finishRecording();
        }
        stop(false, false);
      }
      setPeerRecording(activity.mode === "recording");
      remoteActivityRef.current = activity;
      const position = remotePosition(activity);
      if (activity.mode === "count-in") {
        setCountInEndsAt(activity.countInEndsAt!);
        setRecording(false); setLiveTake(null);
        if (changed) {
          try { void resumeDawAudio(context()).catch(() => setAudioBlocked(true)); }
          catch { setAudioBlocked(true); }
        }
        setPlayhead(activity.position);
      } else if (activity.mode === "recording") {
        if (changed && click) {
          try { void resumeDawAudio(context()).catch(() => setAudioBlocked(true)); }
          catch { setAudioBlocked(true); }
        }
        setRecording(false);
        setLiveTake({ trackId: activity.trackId!, start: activity.position });
        if (changed) setRecordingSeconds(position - activity.position);
        setLivePeaks(activity.peaks ?? []);
        setRemoteNotes(activity.notes ?? []);
      } else {
        setRecording(false);
        setLiveTake(null);
        if (activity.mode === "playing") {
          setPlaying(position < MAX_DAW_SECONDS);
          if (changed) setPlayhead(position);
          // Correct drift without restarting audio on every heartbeat.
          if (
            changed ||
            !transportRef.current.active ||
            Math.abs(
              transportRef.current.offset +
                (contextRef.current?.currentTime ?? 0) -
                transportRef.current.at -
                position,
            ) > 0.3
          )
            if (position < MAX_DAW_SECONDS) void playFrom(position, false);
        } else setPlayhead(position);
      }
    },
    () => {
      const stride = Math.max(1, Math.ceil(livePeaks.length / 600));
      const peaks = [];
      for (let i = 0; i < livePeaks.length; i += stride) {
        const group = livePeaks.slice(i, i + stride);
        peaks.push({
          at: group[0].at,
          peak: Math.min(1, Math.max(...group.map((p) => p.peak))),
        });
      }
      return {
        peaks,
        notes: [
          ...(midiTake.current?.notes ?? []),
          ...[...(midiTake.current?.held ?? [])].map(([pitch, start]) => ({
            pitch,
            start,
            duration: Math.max(0.01, recordingSeconds - start),
            velocity: 0.8,
          })),
        ].slice(-1000),
      };
    },
    (view) => {
      // A collaborator choosing an input must not disarm my selected track.
      if ((!pickedTrack.current || view.selected === selected) && !localTakeRef.current && !preparingTake.current) {
        setSelectedLocal(view.selected);
        setSelectedRegionIdLocal(view.region);
      }
      setZoomLocal(view.zoom);
      setTempo(view.tempo ?? 120);
      setClick(view.click ?? false);
      setCountIn(view.countIn ?? false);
      setSnap(view.snap ?? false);
    },
    receiveVoices,
  );

  const exportMix = async () => {
    setBusy(true);
    setError("");
    try {
      const offline = new OfflineAudioContext(
        2,
        Math.ceil(duration * 44100),
        44100,
      );
      scheduleDaw(offline, tracks, buffersRef.current, 0, 0);
      const mixed = await offline.startRendering();
      if (!aliveRef.current) return;
      const url = URL.createObjectURL(encodeWav(mixed));
      const link = document.createElement("a");
      link.href = url;
      link.download = "maketogether-mix.wav";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("Could not export this mix. Try a shorter arrangement.");
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const seek = (position: number) => {
    if (recording || busy) return;
    const next = Math.max(0, Math.min(MAX_DAW_SECONDS, position));
    setPlayhead(next);
    if ((playing || remoteActivityRef.current?.mode === "playing" || transportRef.current.active) && next < MAX_DAW_SECONDS) {
      // Share the seek immediately, even if this browser cannot output audio yet.
      stop(false, false);
      remoteActivityRef.current = null;
      setPlayhead(next);
      setPlaying(true);
      remoteActivityRef.current = sync.publish("playing", next);
      remoteClockRef.current = { id: remoteActivityRef.current.id, position: next, at: performance.now() };
      void playFrom(next, false);
    }
    else {
      stop(false, false);
      setPlayhead(next);
      remoteActivityRef.current = null;
      sync.publish("stopped", next);
    }
  };
  const scrubTo = (clientX: number) => {
    const rect = rulerRef.current?.getBoundingClientRect();
    if (rect) seek(((clientX - rect.left) / rect.width) * timelineSeconds);
  };
  const scrubHandlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || recording || busy) return;
      event.preventDefault();
      event.stopPropagation();
      scrubbingRef.current = event.pointerId;
      event.currentTarget.setPointerCapture(event.pointerId);
      scrubTo(event.clientX);
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (scrubbingRef.current === event.pointerId) scrubTo(event.clientX);
    },
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
      if (scrubbingRef.current !== event.pointerId) return;
      scrubTo(event.clientX);
      scrubbingRef.current = null;
      event.currentTarget.releasePointerCapture(event.pointerId);
    },
    onPointerCancel: () => {
      scrubbingRef.current = null;
    },
    onLostPointerCapture: () => {
      scrubbingRef.current = null;
    },
  };
  const restart = () => seek(0);
  const moveRegion = (track: DawTrack, region: DawRegion, start: number) =>
    publishRegions(track, [
      {
        ...region,
        start: Math.max(
          0,
          Math.min(MAX_DAW_SECONDS - regionDuration(region), snap ? Math.round(start / (60 / tempo)) * 60 / tempo : start),
        ),
      },
    ]);
  const deleteRegion = (track = selectedTrack, region = selectedRegion) => {
    if (!track || !region || recording || busy) return;
    publishRegions(track, [{ ...region, deleted: true }]);
    setSelectedRegionId(null);
  };
  const duplicateRegion = (
    track = selectedTrack,
    region = selectedRegion,
    at?: number,
  ) => {
    if (!track || !region || recording || busy) return;
    const start = at ?? region.start + regionDuration(region);
    if (start + regionDuration(region) > MAX_DAW_SECONDS) return;
    const copy = { ...region, id: crypto.randomUUID(), start, deleted: false };
    publishRegions(track, [copy]);
    setSelected(track.id);
    setSelectedRegionId(copy.id);
  };
  const splitRegion = (track = selectedTrack, region = selectedRegion) => {
    if (!track || !region || recording || busy) return;
    const parts = splitDawRegion(
      region,
      currentPosition(),
      crypto.randomUUID(),
    );
    if (parts) publishRegions(track, parts);
  };
  const editRegion = (track: DawTrack, region: DawRegion, patch: Partial<DawRegion>) => {
    if (busy || recording) return;
    let next = { ...('loopDuration' in patch && patch.loopDuration === undefined ? unloopDawRegion(region) : region), ...patch };
    if ('trimStart' in patch || 'trimEnd' in patch) next = { ...next, loopDuration: undefined, loopOffset: undefined };
    if (patch.speed !== undefined && region.loopDuration !== undefined) next.loopDuration = region.loopDuration * (region.speed ?? 1) / patch.speed;
    if ('speed' in patch && patch.speed === undefined && next.loopDuration !== undefined) next.loopDuration *= region.speed ?? 1;
    if (!isDawRegion(next)) { setError("Keep the region within its recording and the 30-minute timeline."); return; }
    publishRegions(track, [next]);
  };
  const moveRegionToTrack = (track: DawTrack, region: DawRegion, targetId: string) => {
    const target = tracksRef.current.find(t => t.id === targetId && !t.deleted && t.kind !== 'midi');
    if (!target || target.id === track.id || busy || recording) return;
    const gesture = crypto.randomUUID();
    const moved = { ...region, id: crypto.randomUUID(), deleted: false };
    publishRegions(target, [moved], true, gesture);
    publishRegions(track, [{ ...region, deleted: true }], true, gesture);
    setSelected(target.id); setSelectedRegionId(moved.id);
  };
  const nextAudioRegion = (track?: DawTrack, region?: DawRegion) => track && region && !region.notes
    ? visibleRegions(track).filter(r => !r.notes && r.start >= region.start && r.id !== region.id).sort((a, b) => a.start - b.start)[0] : undefined;
  const joinNextRegion = async (track?: DawTrack, region?: DawRegion) => {
    const next = nextAudioRegion(track, region);
    if (!track || !region || !next || busy || recording) return;
    if ([region, next].some(r => !buffersRef.current.has(r.sourceId))) { setError("Restore the audio before joining regions."); return; }
    setBusy(true);
    try {
      const start = Math.min(region.start, next.start);
      const end = Math.max(region.start + regionDuration(region), next.start + regionDuration(next));
      if (Math.ceil((end - start) * 44100) * 4 + 44 > MAX_DAW_FILE_BYTES) throw new Error("These regions are too large to join into one recording.");
      const offline = new OfflineAudioContext(2, Math.ceil((end - start) * 44100), 44100);
      scheduleDaw(offline, [{ ...track, muted: false, solo: false, volume: 1, pan: 0, regions: [region, next].map(r => ({ ...r, start: r.start - start })) }], buffersRef.current, 0, 0);
      const rendered = await offline.startRendering();
      if (!aliveRef.current) return;
      const current = tracksRef.current.find(t => t.id === track.id && !t.deleted);
      if (!current || [region, next].some(r => current.regions.find(candidate => candidate.id === r.id)?.editId !== r.editId)) throw new Error("A region changed while joining; try again.");
      const sourceId = crypto.randomUUID();
      const file = new File([encodeWav(rendered)], `${region.name} joined.wav`, { type: 'audio/wav' });
      if (file.size > MAX_DAW_FILE_BYTES) throw new Error("These regions are too large to join into one recording.");
      buffersRef.current.set(sourceId, rendered); filesRef.current.set(sourceId, file); setBuffers(new Map(buffersRef.current));
      const joined: DawRegion = { id: crypto.randomUUID(), sourceId, name: `${region.name} joined`.slice(0, 200), duration: end - start, start, trimStart: 0, trimEnd: end - start, deleted: false, ...revision() };
      publishRegions(current, [{ ...region, deleted: true }, { ...next, deleted: true }, joined]);
      onFile({ id: sourceId, name: file.name, file }); setSelectedRegionId(joined.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not join these regions."); }
    finally { if (aliveRef.current) setBusy(false); }
  };
  const menuTrack = active.find((t) => t.id === (menu?.trackId ?? selected));
  const menuRegion =
    menuTrack &&
    visibleRegions(menuTrack).find(
      (r) => r.id === (menu?.regionId ?? selectedRegionId),
    );
  const locked = busy || recording;
  const importAudio = () => {
    relinkRef.current = null;
    inputRef.current?.click();
  };
  const trackItems: DawMenuItem[] = [
    {
      label: "New Audio Track",
      shortcut: "⌥⌘N",
      action: () => {
        newTrack();
      },
      disabled: locked,
    },
    { label: "Import Audio…", action: importAudio, disabled: locked },
    {
      label: "Rename Track",
      action: () => setRenaming(menuTrack!.id),
      disabled: !menuTrack || locked,
    },
    {
      label: "Duplicate Track Settings",
      action: () => {
        const t = newTrack(
          `${menuTrack!.name} copy`,
          menuTrack!.kind ?? "audio",
        );
        publish(t, {
          volume: menuTrack!.volume,
          pan: menuTrack!.pan,
          muted: menuTrack!.muted,
        });
      },
      disabled: !menuTrack || locked,
    },
    {
      label: "Center Pan",
      action: () => publish(menuTrack!, { pan: 0 }),
      disabled: !menuTrack,
    },
    {
      label: "Delete Track",
      danger: true,
      action: () => {
        publish(menuTrack!, { deleted: true });
        setSelected(null);
        setSelectedRegionId(null);
      },
      disabled: !menuTrack || locked,
    },
  ];
  const regionItems: DawMenuItem[] = [
    { label: "Region Settings", action: () => { setSelected(menuTrack!.id); setSelectedRegionId(menuRegion!.id); }, disabled: !menuRegion },
    { label: "Loop Region", action: () => editRegion(menuTrack!, menuRegion!, { loopDuration: Math.min(MAX_DAW_SECONDS - menuRegion!.start, regionDuration(menuRegion!) * 2), loopOffset: menuRegion!.loopOffset ?? 0 }), disabled: !menuRegion || !!menuRegion.notes || locked },
    { label: "Remove Loop", action: () => editRegion(menuTrack!, menuRegion!, { loopDuration: undefined, loopOffset: undefined }), disabled: !menuRegion?.loopDuration || locked },
    { label: "Reverse Region", action: () => editRegion(menuTrack!, menuRegion!, { reverse: !menuRegion!.reverse }), disabled: !menuRegion || !!menuRegion.notes || locked },
    { label: "Join with Next Region", action: () => void joinNextRegion(menuTrack, menuRegion), disabled: !nextAudioRegion(menuTrack, menuRegion) || locked },
    {
      label: "Copy Region",
      shortcut: "⌘C",
      action: () => {
        clipboard.current = menuRegion!;
      },
      disabled: !menuRegion,
    },
    {
      label: "Cut Region",
      shortcut: "⌘X",
      action: () => {
        clipboard.current = menuRegion!;
        deleteRegion(menuTrack, menuRegion);
      },
      disabled: !menuRegion || locked,
    },
    {
      label: "Paste at Playhead",
      shortcut: "⌘V",
      action: () =>
        duplicateRegion(
          menuTrack,
          clipboard.current ?? undefined,
          currentPosition(),
        ),
      disabled: !menuTrack || !clipboard.current || locked,
    },
    {
      label: "Duplicate Region",
      shortcut: "⌘D",
      action: () => duplicateRegion(menuTrack, menuRegion),
      disabled: !menuRegion || locked,
    },
    {
      label: "Split at Playhead",
      shortcut: "⌘T",
      action: () => splitRegion(menuTrack, menuRegion),
      disabled:
        !menuRegion ||
        locked ||
        !splitDawRegion(menuRegion, currentPosition(), "preview"),
    },
    {
      label: "Delete Region",
      shortcut: "Delete",
      danger: true,
      action: () => deleteRegion(menuTrack, menuRegion),
      disabled: !menuRegion || locked,
    },
  ];
  const workspaceItems: DawMenuItem[] = [
    { label: "Undo Region Edit", shortcut: "⌘Z", action: () => replayRegionEdit('undo'), disabled: !historyRef.current.canUndo || locked },
    { label: "Redo Region Edit", shortcut: "⇧⌘Z", action: () => replayRegionEdit('redo'), disabled: !historyRef.current.canRedo || locked },
    {
      label: "Add Track",
      shortcut: "⌥⌘N",
      action: () => {
        newTrack();
      },
      disabled: locked,
    },
    { label: "Import Audio…", action: importAudio, disabled: locked },
    {
      label: "Paste at Playhead",
      shortcut: "⌘V",
      action: () => {
        const region = clipboard.current;
        if (!region) return;
        duplicateRegion(selectedTrack ?? newTrack(), region, currentPosition());
      },
      disabled:
        !clipboard.current ||
        locked ||
        !!(
          clipboard.current &&
          currentPosition() +
            regionDuration(clipboard.current) >
            MAX_DAW_SECONDS
        ),
    },
    {
      label: "Go to Beginning",
      shortcut: "Return",
      action: restart,
      disabled: locked,
    },
    {
      label: "Export WAV…",
      action: () => {
        void exportMix();
      },
      disabled: !duration || missing || locked,
    },
    {
      label: "Keyboard Shortcuts",
      action: () => setShowShortcuts((show) => !show),
    },
  ];
  const menuItems =
    menu?.kind === "File"
      ? [
          { label: "Save session…", action: onSave },
          { label: "Import Audio…", action: importAudio, disabled: locked },
          {
            label: "Export WAV…",
            action: () => {
              void exportMix();
            },
            disabled: !duration || missing || locked,
          },
        ]
      : menu?.kind === "View"
        ? [
            { label: "Fit Entire Project", action: () => setZoom(0) },
            {
              label: "Zoom In",
              action: () => setZoom((z) => Math.min(100, z + 5)),
            },
            {
              label: "Zoom Out",
              action: () => setZoom((z) => Math.max(0, z - 5)),
            },
            {
              label: "Keyboard Shortcuts",
              action: () => setShowShortcuts((v) => !v),
            },
          ]
        : menu?.kind === "Track"
          ? trackItems
          : menu?.kind === "DAW"
            ? workspaceItems
            : regionItems;
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (minimized) return;
    // Keep canvas pan/laser shortcuts out of this window, including text inputs.
    event.stopPropagation();
    if (event.key === "Escape" && trackDragRef.current) {
      event.preventDefault();
      cancelTrackDrag();
      return;
    }
    const target = event.target as HTMLElement;
    const editing = !!target.closest(
      'input, textarea, select, [contenteditable="true"]',
    );
    const action = dawShortcut(
      { ...event, isComposing: event.nativeEvent.isComposing },
      editing,
    );
    if (!action) {
      // Swallow repeats of one-shot shortcuts instead of invoking a native
      // button click or browser bookmark action after the first keydown.
      if (
        event.repeat &&
        dawShortcut(
          {
            ...event,
            repeat: false,
            isComposing: event.nativeEvent.isComposing,
          },
          editing,
        )
      )
        event.preventDefault();
      return;
    }
    // Standard keyboard activation still works for window controls and help.
    if (
      !(recording && action === "play") &&
      (action === "play" || action === "restart") &&
      target.closest("[data-native-keys]")
    )
      return;
    event.preventDefault();
    switch (action) {
      case "undo": replayRegionEdit("undo"); break;
      case "redo": replayRegionEdit("redo"); break;
      case "play":
        togglePlay();
        break;
      case "record":
        void startRecording();
        break;
      case "restart":
        restart();
        break;
      case "delete":
        deleteRegion();
        break;
      case "duplicate":
        duplicateRegion();
        break;
      case "new-track":
        if (!locked) newTrack();
        break;
      case "copy":
        clipboard.current = selectedRegion ?? null;
        break;
      case "cut":
        clipboard.current = selectedRegion ?? null;
        deleteRegion();
        break;
      case "paste":
        duplicateRegion(
          selectedTrack,
          clipboard.current ?? undefined,
          currentPosition(),
        );
        break;
      case "split":
        splitRegion();
        break;
      case "mute":
        if (selectedTrack)
          publish(selectedTrack, { muted: !selectedTrack.muted });
        break;
      case "solo":
        if (selectedTrack)
          publish(selectedTrack, { solo: !selectedTrack.solo });
        break;
      case "previous-track":
      case "next-track": {
        const index = active.findIndex((t) => t.id === selected);
        const next =
          index < 0
            ? 0
            : Math.max(
                0,
                Math.min(
                  active.length - 1,
                  index + (action === "next-track" ? 1 : -1),
                ),
              );
        setSelected(active[next]?.id ?? null);
        setSelectedRegionId(null);
        rootRef.current
          ?.querySelector<HTMLElement>(
            `[data-track-row="${CSS.escape(active[next]?.id ?? "")}"]`,
          )
          ?.scrollIntoView({ block: "nearest", inline: "nearest" });
        break;
      }
      case "seek-back":
        seek(currentPosition() - (event.shiftKey ? 5 : 1));
        break;
      case "seek-forward":
        seek(currentPosition() + (event.shiftKey ? 5 : 1));
        break;
      case "nudge-back":
      case "nudge-forward":
        if (selectedTrack && selectedRegion && !locked)
          moveRegion(
            selectedTrack,
            selectedRegion,
            selectedRegion.start +
              (action === "nudge-back" ? -1 : 1) * (event.shiftKey ? 1 : 0.1),
          );
        break;
      case "zoom-in":
        setZoom((z) => Math.min(100, z + 5));
        break;
      case "zoom-out":
        setZoom((z) => Math.max(0, z - 5));
        break;
      case "help":
        setShowShortcuts((show) => !show);
        break;
      case "escape":
        setShowShortcuts(false);
        setSelected(null);
        setSelectedRegionId(null);
        break;
    }
  };

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      role="region"
      aria-label={`${title} multitrack editor`}
      aria-keyshortcuts="Space R Enter Delete Backspace M S Meta+D Control+D"
      data-daw-root
      onTouchStart={event => {
        if (event.touches.length !== 2) return;
        const [a, b] = Array.from(event.touches);
        pinch.current = { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), zoom };
      }}
      onTouchMove={event => {
        if (!pinch.current || event.touches.length !== 2) return;
        const [a, b] = Array.from(event.touches);
        const delta = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) - pinch.current.distance;
        setZoom(Math.max(0, Math.min(100, Math.round(pinch.current.zoom + delta / 4))));
      }}
      onTouchEnd={() => { pinch.current = null; }}
      onTouchCancel={() => { pinch.current = null; }}
      onWheel={event => {
        const timeline = timelineRef.current;
        if (!timeline || (event.target as Element).closest('input, select, [role="menu"]')) return;
        if (event.ctrlKey || event.metaKey) {
          setZoom(previous => Math.max(0, Math.min(100, previous - event.deltaY / 3)));
        } else if (!timeline.contains(event.target as Node)) {
          timeline.scrollTop += event.deltaY;
          timeline.scrollLeft += event.deltaX;
        }
      }}
      onKeyDown={handleKeyDown}
      onKeyUp={(e) => e.stopPropagation()}
      onFocusCapture={() => setKeyboardActive(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setKeyboardActive(false);
      }}
      onPointerDownCapture={(e) => {
        if (
          !(e.target as HTMLElement).closest(
            'input, textarea, select, [contenteditable="true"]',
          )
        )
          rootRef.current?.focus({ preventScroll: true });
      }}
      className="outline-none focus-within:ring-1 focus-within:ring-emerald-500/60 flex h-full flex-col overflow-hidden rounded-xl border border-emerald-900/60 bg-zinc-950 text-zinc-200 shadow-xl"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900 px-3 py-2">
        <span className="truncate text-sm font-semibold">
          <span className="mr-2 text-emerald-400">♫</span>
          {title}
        </span>
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-emerald-400">
            SHARED MULTITRACK
          </span>
          <button
            className={button}
            data-native-keys
            onClick={onSave}
            aria-label="Save session"
          >
            Save
          </button>
          <button
            className={button}
            data-native-keys
            onClick={() => {
              (document.activeElement as HTMLElement | null)?.blur();
              onMinimize();
            }}
            aria-label="Minimize DAW"
          >
            −
          </button>
          <button
            className={button}
            data-native-keys
            onClick={onClose}
            disabled={busy || recording}
            aria-label="Close DAW"
          >
            ×
          </button>
        </div>
      </div>
      <div
        className="no-drag flex min-h-0 flex-1 flex-col"
        onPointerDown={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!busy && !recording)
            void addFiles(Array.from(e.dataTransfer.files));
        }}
      >
        <div
          role="menubar"
          aria-label="DAW menus"
          className="flex shrink-0 gap-1 border-b border-zinc-800 bg-zinc-900/60 px-2 py-1"
        >
          {["File", "Edit", "Track", "View"].map((kind) => (
            <button
              key={kind}
              data-native-keys
              aria-haspopup="menu"
              aria-expanded={menu?.kind === kind}
              className="rounded px-3 py-1 text-xs hover:bg-zinc-700"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setMenu({ kind, x: rect.left, y: rect.bottom });
              }}
            >
              {kind}
            </button>
          ))}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.webm"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            const relink = relinkRef.current;
            relinkRef.current = null;
            e.target.value = "";
            void addFiles(relink ? files.slice(0, 1) : files, relink);
          }}
        />
        <div className="daw-toolbar flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-800 p-2">
          <div
            className="flex items-center gap-0.5 rounded-lg border border-zinc-700 bg-zinc-900 p-1"
            aria-label="Transport controls"
          >
            <button
              className={button}
              aria-label="Go to beginning"
              title="Go to beginning (Return)"
              onClick={restart}
              disabled={recording || busy}
            >
              <DawTransportIcon name="start" />
            </button>
            <button
              className={button}
              aria-label="Rewind"
              title="Rewind 1 second (←); Shift+← for 5 seconds"
              onClick={() => seek(currentPosition() - 1)}
              disabled={recording || busy}
            >
              <DawTransportIcon name="rewind" />
            </button>
            <button
              className={button}
              aria-label="Forward"
              title="Forward 1 second (→); Shift+→ for 5 seconds"
              onClick={() => seek(currentPosition() + 1)}
              disabled={recording || busy}
            >
              <DawTransportIcon name="forward" />
            </button>
            <button
              className={button}
              aria-label="Stop"
              title="Stop playback or finish recording"
              onClick={stopTransport}
            >
              <DawTransportIcon name="stop" />
            </button>
            <button
              className={`${button} ${playing ? "border-emerald-400 bg-emerald-900 text-emerald-200" : "text-emerald-300"}`}
              aria-label={playing ? "Pause" : "Play"}
              aria-pressed={playing}
              title="Play / pause (Space)"
              onClick={togglePlay}
              disabled={
                (!playing && missing) || recording || busy
              }
            >
              <DawTransportIcon name={playing ? "pause" : "play"} />
            </button>
            <button
              className={`${button} ${recording ? "border-red-400 bg-red-950 text-red-400 animate-pulse" : "text-red-400"}`}
              aria-label={recording ? "Finish recording" : "Record"}
              aria-pressed={recording}
              title="Record / finish take (R)"
              onClick={() => void startRecording()}
              disabled={busy}
            >
              <DawTransportIcon name="record" />
            </button>
          </div>
          <div
            className={`min-w-24 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1 text-center ${recording ? "text-red-300" : "text-emerald-300"}`}
          >
            <output
              aria-label={
                recording ? "Recording elapsed time" : "Playhead position"
              }
              className="block font-mono text-sm tabular-nums"
            >
              {time(recording ? recordingSeconds : playhead)}
            </output>
            <span className="block text-[9px] uppercase tracking-widest text-zinc-500">
              {countInEndsAt ? "Count in" : recording ? "Recording" : peerRecording ? "Peer recording" : playing ? "Playing" : "Stopped"}
            </span>
          </div>
          <button className={button} aria-label="Undo region edit" disabled={!historyRef.current.canUndo || busy || recording} onClick={() => replayRegionEdit('undo')}>Undo</button>
          <button className={button} aria-label="Redo region edit" disabled={!historyRef.current.canRedo || busy || recording} onClick={() => replayRegionEdit('redo')}>Redo</button>
          <button className={button} aria-label="Snap to beat" aria-pressed={snap} onClick={() => { setSnap(!snap); sync.publishView({ snap: !snap }); }}>Snap</button>
          <button className={`${button} ${click ? "text-emerald-300 border-emerald-500" : ""}`} aria-label="Click" aria-pressed={click} onClick={() => { setClick(!click); sync.publishView({ click: !click }); }}>Click</button>
          <button className={`${button} ${countIn ? "text-emerald-300 border-emerald-500" : ""}`} aria-label="Count in" aria-pressed={countIn} disabled={busy || recording} onClick={() => { setCountIn(!countIn); sync.publishView({ countIn: !countIn }); }}>Count in</button>
          <label className="flex items-center gap-1 text-xs text-zinc-400">Tempo
            <input aria-label="Tempo" type="number" min="30" max="300" value={tempo} disabled={busy || recording || countInEndsAt !== null} className="w-16 rounded border border-zinc-700 bg-zinc-950 p-1 text-white" onChange={event => {
              const value = Number(event.target.value);
              if (Number.isFinite(value) && value >= 30 && value <= 300) { setTempo(value); sync.publishView({ tempo: value }); }
            }} /> BPM
          </label>
          <button
            className={button}
            onClick={() => setCreateTrackOpen(true)}
            disabled={busy || recording}
          >
            + Add audio
          </button>
          <button
            className={button}
            onClick={() => void exportMix()}
            disabled={!duration || missing || busy || recording}
          >
            Export WAV
          </button>
          <label className="ml-auto flex items-center gap-1 text-[10px] text-zinc-400">
            Zoom
            <input
              aria-label="Timeline zoom"
              type="range"
              min="0"
              max="100"
              value={zoom}
              aria-valuetext={
                zoom === 0
                  ? "Fit entire project"
                  : `${Math.round(2 ** (zoom / 15) * 100)}% of fit`
              }
              title="Zoom all the way out to fit the entire project"
              onChange={(e) => setZoom(+e.target.value)}
              className="w-16 accent-emerald-400"
            />
          </label>
          <button
            className={button}
            data-native-keys
            aria-label="Keyboard shortcuts"
            aria-expanded={showShortcuts}
            title="Keyboard shortcuts (?)"
            onClick={() => setShowShortcuts((show) => !show)}
          >
            ?
          </button>
        </div>
        {showShortcuts && (
          <div
            className="shrink-0 border-b border-zinc-800 bg-zinc-900/80 px-3 py-2 text-xs"
            role="note"
            aria-label="DAW keyboard shortcuts"
          >
            <div className="mb-2 flex items-center justify-between">
              <strong>Keyboard shortcuts</strong>
              <span className="text-zinc-500">
                Active in this window; typing keeps its normal keys.
              </span>
            </div>
            <div className="grid grid-cols-2 gap-x-5 gap-y-1 text-zinc-400">
              {[
                ["Space", "Play / pause; finish recording"],
                ["R", "Record / finish take"],
                ["Return", "Go to beginning"],
                ["Delete / Backspace", "Delete selected region"],
                ["↑ / ↓", "Select previous / next track"],
                ["← / →", "Seek 1s (Shift: 5s)"],
                ["Alt + ← / →", "Nudge clip 0.1s (Shift: 1s)"],
                ["M / S", "Mute / solo selected track"],
                ["⌘ / Ctrl + D", "Duplicate selected region"],
                ["⌘ / Ctrl + T", "Split region at playhead"],
                ["⌘ / Ctrl + C / X / V", "Copy / cut / paste region"],
                ["⌥ + ⌘ / Ctrl + N", "New audio track"],
                ["+ / −", "Zoom timeline"],
                ["Esc", "Deselect / close shortcuts"],
                ["Double-click name", "Rename track"],
              ].map(([key, action]) => (
                <div key={key}>
                  <kbd className="mr-2 text-zinc-200">{key}</kbd>
                  {action}
                </div>
              ))}
            </div>
          </div>
        )}
        <Toast message={error} label="DAW error" onDismiss={() => setError("")} />
        <div
          ref={timelineRef}
          data-daw-timeline
          onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
          className="min-h-0 flex-1 overflow-x-auto overflow-y-scroll overscroll-contain"
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setMenu({ kind: "DAW", x: event.clientX, y: event.clientY });
          }}
        >
            <div className="relative min-h-32" style={{ width: timelineWidth + trackHeaderWidth }}>
              <div className="flex h-5 border-b border-zinc-800 text-[9px] text-zinc-500">
                <div style={{ width: trackHeaderWidth }} className="sticky left-0 z-20 shrink-0 bg-zinc-900 px-3 py-0.5">
                  {active.length} tracks · {time(duration)}
                </div>
                <div
                  ref={rulerRef}
                  data-time-ruler
                  className="relative overflow-hidden touch-none cursor-ew-resize select-none"
                  style={{ width: timelineWidth }}
                  {...scrubHandlers}
                >
                  {Array.from(
                    {
                      length: Math.ceil(timelineSeconds / rulerStep),
                    },
                    (_, i) => {
                      const seconds = i * rulerStep;
                      return (
                        <span
                          key={seconds}
                          className="absolute top-0.5 border-l border-zinc-700 pl-1"
                          style={{
                            left: `${(seconds / timelineSeconds) * 100}%`,
                          }}
                        >
                          {time(seconds)}
                        </span>
                      );
                    },
                  )}
                </div>
              </div>
              {!active.length && <p className="sticky left-0 w-fit max-w-sm px-5 py-8 text-xs text-zinc-500">Seek anywhere on the ruler, then record a take or add audio.</p>}
              {active.map((track, index) => (
                <div
                  key={track.id}
                  data-track-row={track.id}
                  data-reordering={trackDrag?.id === track.id || undefined}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelected(track.id);
                    setSelectedRegionId(null);
                    setMenu({
                      kind: "Track",
                      x: e.clientX,
                      y: e.clientY,
                      trackId: track.id,
                    });
                  }}
                  onClick={() => {
                    setSelected(track.id);
                    setSelectedRegionId(null);
                  }}
                  className={`relative flex h-24 border-b border-zinc-800 ${selected === track.id ? "bg-emerald-950/20" : "bg-zinc-950"}`}
                >
                  {trackDrag?.target === track.id &&
                    trackDrag.id !== track.id && (
                      <div
                        data-track-drop-indicator
                        className={`pointer-events-none absolute inset-x-0 z-30 h-0.5 bg-brand-300 ${trackDrag.before ? "top-0" : "bottom-0"}`}
                      />
                    )}
                  <div
                    style={{ width: trackHeaderWidth }}
                    className={`sticky left-0 z-20 flex shrink-0 flex-col justify-center gap-2 border-r border-zinc-800 px-2 py-1 ${selected === track.id ? "bg-emerald-950 ring-1 ring-inset ring-emerald-500/60" : "bg-zinc-900"}`}
                    onClick={() => {
                      setSelected(track.id);
                      setSelectedRegionId(null);
                    }}
                  >
                    <div className="flex h-5 items-center gap-1">
                      <button
                        aria-label={`Reorder track ${track.name}`}
                        title="Drag to reorder; use ↑ / ↓ when focused"
                        disabled={locked}
                        className="shrink-0 touch-none cursor-grab rounded px-1 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-200 active:cursor-grabbing disabled:opacity-30"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => {
                          if (e.button !== 0 || locked) return;
                          e.preventDefault();
                          e.stopPropagation();
                          e.currentTarget.focus();
                          e.currentTarget.setPointerCapture(e.pointerId);
                          trackDragRef.current = {
                            id: track.id,
                            target: track.id,
                            before: true,
                            y: e.clientY,
                            moved: false,
                          };
                        }}
                        onPointerMove={(e) => {
                          const drag = trackDragRef.current;
                          if (!drag || drag.id !== track.id) return;
                          if (Math.abs(e.clientY - drag.y) < 4 && !drag.moved)
                            return;
                          drag.moved = true;
                          const timeline = timelineRef.current;
                          if (!timeline) return;
                          const bounds = timeline.getBoundingClientRect();
                          const scale =
                            bounds.height / timeline.clientHeight || 1;
                          if (e.clientY < bounds.top + 28)
                            timeline.scrollTop -= 16 / scale;
                          if (e.clientY > bounds.bottom - 28)
                            timeline.scrollTop += 16 / scale;
                          const rows = [
                            ...timeline.querySelectorAll<HTMLElement>(
                              "[data-track-row]",
                            ),
                          ];
                          const target =
                            rows.find((row) => {
                              const r = row.getBoundingClientRect();
                              return e.clientY < r.top + r.height / 2;
                            }) ?? rows.at(-1);
                          if (!target) return;
                          const rect = target.getBoundingClientRect();
                          drag.target = target.dataset.trackRow!;
                          drag.before = e.clientY < rect.top + rect.height / 2;
                          setTrackDrag({
                            id: drag.id,
                            target: drag.target,
                            before: drag.before,
                          });
                        }}
                        onPointerUp={(e) => {
                          const drag = trackDragRef.current;
                          if (drag?.moved)
                            reorderTracks(drag.id, drag.target, drag.before);
                          cancelTrackDrag();
                          if (e.currentTarget.hasPointerCapture(e.pointerId))
                            e.currentTarget.releasePointerCapture(e.pointerId);
                        }}
                        onPointerCancel={cancelTrackDrag}
                        onLostPointerCapture={cancelTrackDrag}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                            e.preventDefault();
                            e.stopPropagation();
                            const target =
                              active[index + (e.key === "ArrowUp" ? -1 : 1)];
                            if (target)
                              reorderTracks(
                                track.id,
                                target.id,
                                e.key === "ArrowUp",
                              );
                          }
                        }}
                      >
                        ⠿
                      </button>
                      {renaming === track.id ? (
                        <input
                          aria-label={`Track name ${index + 1}`}
                          value={track.name}
                          maxLength={200}
                          autoFocus
                          onFocus={(e) => e.target.select()}
                          onChange={(e) =>
                            publish(track, { name: e.target.value })
                          }
                          onBlur={() => setRenaming(null)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              setRenaming(null);
                              rootRef.current?.focus({ preventScroll: true });
                            }
                          }}
                          className="w-full rounded bg-zinc-950 px-1 text-xs outline-none focus:text-emerald-300"
                        />
                      ) : (
                        <button
                          className="flex h-5 w-full items-center gap-2 truncate text-left text-xs"
                          aria-label={`Select track ${track.name}`}
                          aria-pressed={selected === track.id}
                          title="Select track; double-click to rename"
                          onClick={() => {
                            setSelected(track.id);
                            setSelectedRegionId(null);
                          }}
                          onDoubleClick={() => setRenaming(track.id)}
                        >
                          <span className="text-[10px] text-zinc-500">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <span className="truncate">
                            {track.name || "Untitled track"}
                          </span>
                        </button>
                      )}
                    </div>
                    <div className="flex h-10 items-center gap-1.5">
                      <button
                        className={`${button} ${track.muted ? "text-amber-300" : ""}`}
                        aria-pressed={track.muted}
                        aria-label={`Mute ${track.name}`}
                        onClick={() => publish(track, { muted: !track.muted })}
                      >
                        M
                      </button>
                      <button
                        className={`${button} ${track.solo ? "text-emerald-300" : ""}`}
                        aria-pressed={track.solo}
                        aria-label={`Solo ${track.name}`}
                        onClick={() => publish(track, { solo: !track.solo })}
                      >
                        S
                      </button>
                      <input
                        aria-label={`Volume ${track.name}`}
                        type="range"
                        min="0"
                        max="1"
                        step="0.01"
                        value={track.volume}
                        onChange={(e) =>
                          publish(track, { volume: +e.target.value })
                        }
                        className="min-w-0 flex-1 accent-emerald-400"
                      />
                      <DawPanDial
                        name={track.name}
                        value={track.pan}
                        onChange={(pan) => publish(track, { pan })}
                      />
                    </div>
                    {visibleRegions(track).some(
                      (r) => !r.notes && !buffers.has(r.sourceId),
                    ) && (
                      <button
                        className="text-left text-[10px] text-amber-300"
                        disabled={locked}
                        onClick={() => {
                          relinkRef.current = visibleRegions(track).find(
                            (r) => !r.notes && !buffers.has(r.sourceId),
                          )!;
                          inputRef.current?.click();
                        }}
                      >
                        Restore missing audio…
                      </button>
                    )}
                  </div>
                  <div
                    className="relative"
                    style={{
                      width: timelineWidth,
                      backgroundImage:
                        "linear-gradient(to right, #27272a 1px, transparent 1px)",
                      backgroundSize: `${(rulerStep / timelineSeconds) * timelineWidth}px 100%`,
                    }}
                  >
                    {visibleRegions(track).map((region) => (
                      <div
                        key={region.id}
                        role="button"
                        tabIndex={0}
                        data-region-id={region.id}
                        aria-label={`Region ${region.name}`}
                        aria-pressed={selectedRegionId === region.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelected(track.id);
                          setSelectedRegionId(region.id);
                        }}
                        onFocus={() => {
                          setSelected(track.id);
                          setSelectedRegionId(region.id);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelected(track.id);
                          setSelectedRegionId(region.id);
                          setMenu({
                            kind: "Region",
                            x: e.clientX,
                            y: e.clientY,
                            trackId: track.id,
                            regionId: region.id,
                          });
                        }}
                        className={`absolute inset-y-0 min-w-1 touch-pan-y overflow-hidden rounded ${region.loopDuration === undefined ? 'border' : 'border-0'} text-left outline-none focus:ring-1 focus:ring-white`}
                        style={{
                          left: `${(region.start / timelineSeconds) * 100}%`,
                          width: `${(regionDuration(region) / timelineSeconds) * 100}%`,
                          color: colours[index % colours.length],
                          background: region.loopDuration === undefined ? `${colours[index % colours.length]}20` : 'transparent',
                          borderColor:
                            region.loopDuration !== undefined ? 'transparent' : selectedRegionId === region.id
                              ? "white"
                              : colours[index % colours.length],
                          opacity: track.muted ? 0.35 : 1,
                        }}
                        onPointerDown={(e) => {
                          if (e.button !== 0 || locked) return;
                          e.stopPropagation();
                          setSelected(track.id);
                          setSelectedRegionId(region.id);
                          e.currentTarget.setPointerCapture(e.pointerId);
                          dragRef.current = {
                            id: region.id,
                            x: e.clientX,
                            region,
                            gesture: crypto.randomUUID(),
                            scrollLeft: timelineRef.current?.scrollLeft ?? 0,
                            scrollPixelsPerSecond: pixelsPerSecond,
                            edge:
                              (e.target as HTMLElement).dataset.edge ?? "move",
                            pixelsPerSecond:
                              e.currentTarget.parentElement!.getBoundingClientRect()
                                .width / timelineSeconds,
                          };
                        }}
                        onPointerMove={(e) => {
                          const drag = dragRef.current;
                          if (drag?.id !== region.id || !e.buttons) return;
                          const timeline = timelineRef.current;
                          if (drag.edge === "loop" && timeline) {
                            const bounds = timeline.getBoundingClientRect();
                            if (e.clientX > bounds.right - 30) timeline.scrollLeft += 16;
                            else if (e.clientX < bounds.left + 260) timeline.scrollLeft -= 16;
                          }
                          const delta = (e.clientX - drag.x) / drag.pixelsPerSecond
                            + (drag.edge === "loop" ? ((timeline?.scrollLeft ?? drag.scrollLeft) - drag.scrollLeft) / drag.scrollPixelsPerSecond : 0);
                          const r = drag.region;
                          if (drag.edge === "loop") {
                            const period = (r.trimEnd - r.trimStart) / (r.speed ?? 1);
                            const desired = regionDuration(r) + delta;
                            const length = Math.min(MAX_DAW_SECONDS - r.start, Math.max(period, snap ? Math.round(desired / (60 / tempo)) * 60 / tempo : desired));
                            publishRegions(track, [{ ...r, loopDuration: length, loopOffset: r.loopOffset ?? 0 }]);
                          } else if (drag.edge === "left" || drag.edge === "right") {
                            publishRegions(track, [trimDawRegion(r, drag.edge, delta)]);
                          }
                          else moveRegion(track, r, r.start + delta);
                        }}
                        onPointerUp={() => {
                          dragRef.current = null;
                        }}
                        onPointerCancel={() => {
                          dragRef.current = null;
                        }}
                        onLostPointerCapture={() => { dragRef.current = null; }}
                      >
                        {region.loopDuration !== undefined && <DawLoopSections
                          region={region} pixelsPerSecond={pixelsPerSecond}
                          left={scrollLeft - trackHeaderWidth - region.start * pixelsPerSecond} viewport={viewportWidth}
                          selected={selectedRegionId === region.id} colour={colours[index % colours.length]}
                        />}
                        {region.loopDuration === undefined && <span className="pointer-events-none absolute inset-x-0 top-0 h-6 truncate border-b border-current/20 bg-current/10 px-2 py-1 text-[10px]">
                          {region.name}
                        </span>}
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 top-6">
                          {region.notes ? (
                            <svg
                              data-midi-region
                              viewBox={`0 0 ${region.trimEnd - region.trimStart} 128`}
                              preserveAspectRatio="none"
                              className="h-full w-full"
                              aria-hidden="true"
                            >
                              {region.notes.map((note, i) => (
                                <rect
                                  key={i}
                                  x={note.start - region.trimStart}
                                  y={127 - note.pitch}
                                  width={note.duration}
                                  height={3}
                                  fill="currentColor"
                                />
                              ))}
                            </svg>
                          ) : (
                            <DawWaveform
                              buffer={buffers.get(region.sourceId)}
                              region={region}
                              width={
                                regionDuration(region) *
                                pixelsPerSecond
                              }
                              offset={
                                scrollLeft - region.start * pixelsPerSecond
                              }
                              viewport={viewportWidth}
                            />
                          )}
                        </div>
                        <span
                          data-edge="left"
                          title="Trim region start"
                          className="absolute inset-y-0 left-0 w-2 cursor-ew-resize hover:bg-white/30"
                        />
                        <span
                          data-edge="right"
                          title="Trim region end"
                          className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-white/30"
                        />
                        {!region.notes && <span
                          data-edge="loop"
                          role="button"
                          tabIndex={0}
                          aria-label={`Loop ${region.name}`}
                          title="Drag to repeat recording; arrow keys adjust by one repeat"
                          className="daw-loop-handle absolute right-0.5 top-0.5 z-20 flex h-6 w-6 touch-none cursor-ew-resize items-center justify-center rounded-bl bg-zinc-950/60 text-sm hover:bg-white/30 focus:ring-1 focus:ring-white"
                          onKeyDown={event => {
                            if (locked || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                            event.preventDefault(); event.stopPropagation();
                            const period = (region.trimEnd - region.trimStart) / (region.speed ?? 1);
                            const length = Math.min(MAX_DAW_SECONDS - region.start, Math.max(period, regionDuration(region) + (event.key === 'ArrowRight' ? period : -period)));
                            publishRegions(track, [{ ...region, loopDuration: length, loopOffset: region.loopOffset ?? 0 }]);
                          }}
                        >↻</span>}

                      </div>
                    ))}
                    {(recording || peerRecording) && liveTake?.trackId === track.id && (
                      <div
                        data-live-recording
                        aria-label="Live recording waveform"
                        className="pointer-events-none absolute inset-y-0 z-10 min-w-1 overflow-hidden rounded border border-red-300 bg-red-950/90 text-red-300"
                        style={{
                          left: `${(liveTake.start / timelineSeconds) * 100}%`,
                          width: `${(recordingSeconds / timelineSeconds) * 100}%`,
                        }}
                      >
                        <div className="absolute inset-x-0 top-0 h-6 whitespace-nowrap border-b border-red-400/30 bg-red-500/20 px-2 py-1 text-[10px]">
                          ● Recording
                        </div>
                        {track.kind === "midi" ? (
                          <svg
                            data-live-midi
                            viewBox={`0 0 ${Math.max(0.01, recordingSeconds)} 128`}
                            preserveAspectRatio="none"
                            className="absolute bottom-0 top-6 h-[calc(100%-1.5rem)] w-full"
                            aria-hidden="true"
                          >
                            {[
                              ...(remoteActivityRef.current?.mode ===
                              "recording"
                                ? remoteNotes
                                : (midiTake.current?.notes ?? [])),
                              ...[...(midiTake.current?.held ?? [])].map(
                                ([pitch, start]) => ({
                                  pitch,
                                  start,
                                  duration: Math.max(
                                    0.01,
                                    recordingSeconds - start,
                                  ),
                                  velocity: 0.8,
                                }),
                              ),
                            ].map((n, i) => (
                              <rect
                                key={i}
                                x={n.start}
                                y={127 - n.pitch}
                                width={n.duration}
                                height={3}
                                fill="currentColor"
                              />
                            ))}
                          </svg>
                        ) : (
                          <svg
                            className="absolute bottom-0 top-6 h-[calc(100%-1.5rem)] w-full"
                            viewBox={`0 0 ${Math.max(1, recordingSeconds * 20)} 50`}
                            preserveAspectRatio="none"
                            aria-hidden="true"
                          >
                            <path
                              d={`M0 25H${recordingSeconds * 20}`}
                              stroke="currentColor"
                              strokeOpacity=".3"
                            />
                            <path
                              data-live-peaks
                              d={livePeaks
                                .map(
                                  (p) =>
                                    `M${p.at * 20} ${25 - p.peak * 23}v${Math.max(0.4, p.peak * 46)}`,
                                )
                                .join(" ")}
                              stroke="currentColor"
                              strokeWidth=".7"
                            />
                          </svg>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <div
                data-playhead
                className={`pointer-events-none absolute bottom-0 top-1 z-10 w-px ${recording ? "bg-red-300" : "bg-emerald-300"}`}
                style={{
                  left: trackHeaderWidth + (cursor / timelineSeconds) * timelineWidth,
                }}
              >
                <span
                  data-playhead-handle
                  title="Drag to scrub"
                  {...scrubHandlers}
                  className="pointer-events-auto absolute -left-1.5 top-0 h-3 w-3 touch-none cursor-ew-resize rounded-t-sm bg-inherit"
                  style={{
                    clipPath: "polygon(0 0, 100% 0, 100% 60%, 50% 100%, 0 60%)",
                  }}
                />
              </div>
            </div>
        </div>
        {selectedTrack && selectedRegion && !selectedRegion.notes && <DawRegionEditor
          region={selectedRegion} tracks={active} trackId={selectedTrack.id} disabled={locked}
          onPatch={patch => editRegion(selectedTrack, selectedRegion, patch)}
          onGesture={active => { editorGestureRef.current = active ? crypto.randomUUID() : undefined; }}
          onMove={target => moveRegionToTrack(selectedTrack, selectedRegion, target)}
          actions={[
            { label: 'Copy', action: () => { clipboard.current = selectedRegion; } },
            { label: 'Cut', action: () => { clipboard.current = selectedRegion; deleteRegion(); } },
            { label: 'Paste', action: () => duplicateRegion(selectedTrack, clipboard.current ?? undefined, currentPosition()), disabled: !clipboard.current },
            { label: 'Duplicate', action: () => duplicateRegion() },
            { label: 'Split', action: () => splitRegion(), disabled: !splitDawRegion(selectedRegion, currentPosition(), 'preview') },
            { label: 'Join next', action: () => void joinNextRegion(selectedTrack, selectedRegion), disabled: !nextAudioRegion(selectedTrack, selectedRegion) },
            { label: 'Delete', action: () => deleteRegion() },
          ]}
        />}
        {selectedTrack?.kind === "midi" && (
          <DawInstrument
            name={selectedTrack.name}
            onNoteOn={noteOn}
            onNoteOff={noteOff}
          />
        )}
        <div className="daw-status shrink-0 border-t border-zinc-800 px-3 py-1.5 text-[10px] text-zinc-500">
          {audioBlocked && (
              <button
                className={`${button} mr-2`}
                onClick={() => {
                  // Resume inside the gesture, then rebuild from the shared clock.
                  const ctx = context();
                  void resumeDawAudio(ctx, true).then(() => {
                    if (dawAudioNeedsGesture(ctx)) {
                      setAudioBlocked(true);
                      return;
                    }
                    setAudioBlocked(false);
                    const activity = remoteActivityRef.current;
                    if (activity?.mode === "playing")
                      void playFrom(remotePosition(activity), false);
                    else if (transportRef.current.active) void playFrom(currentPosition(), false);
                  }).catch(() => setError("Audio playback could not start. Try enabling audio again."));
                }}
              >
                Enable audio
              </button>
            )}
          <span role="status" className="mr-2 text-emerald-300">
            {busy
              ? "Preparing audio…"
              : transferProgress !== undefined
                ? `Sharing audio: ${Math.round(transferProgress * 100)}%`
                : ""}
          </span>
          <span className="daw-keyboard-hint"><span
            className={keyboardActive && !minimized ? "text-emerald-400" : ""}
          >
            {keyboardActive && !minimized
              ? "Keyboard active"
              : "Click this window to use keys"}
          </span>
          {
            " · Space Play / pause · R Record · Return Start · Delete Region · ? Help"
          }</span>
        </div>
      </div>
      {createTrackOpen && !minimized && (
        <DawCreateTrackDialog
          disabled={locked}
          onClose={() => {
            setCreateTrackOpen(false);
            rootRef.current?.focus({ preventScroll: true });
          }}
          onChoose={(kind) => {
            setCreateTrackOpen(false);
            if (kind === "upload") importAudio();
            else
              newTrack(
                kind === "midi" ? `Instrument ${active.length + 1}` : undefined,
                kind === "midi" ? "midi" : "audio",
              );
            rootRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {menu && (
        <DawMenu
          x={menu.x}
          y={menu.y}
          title={menu.kind}
          items={menuItems}
          onClose={(restore) => {
            setMenu(null);
            if (restore) rootRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

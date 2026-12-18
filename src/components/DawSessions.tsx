import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { listProjects, loadProject, saveProject, type DawSummary, type DawProject } from '../utils/dawLibrary';
import type { DynamicPanel } from '../types/panels';

export function DawAutosave({ room, panel, name }: { room: string; panel: DynamicPanel; name: string }) {
  const written = useRef(new WeakSet<File>());
  const [failed, setFailed] = useState(false);
  const { id, dawId = id, dawTracks, recordings, recordingMetadata } = panel;
  useEffect(() => {
    const files = recordings ?? [];
    const changed = files.filter(clip => !written.current.has(clip.file));
    const clips = new Map(recordingMetadata?.map(clip => [clip.id, clip]));
    for (const clip of files) clips.set(clip.id, { id: clip.id, name: clip.name });
    void saveProject({ room, id: dawId, name, updated: Date.now(), tracks: dawTracks ?? [], recordings: files, clips: [...clips.values()] }, changed)
      .then(() => { changed.forEach(clip => written.current.add(clip.file)); setFailed(false); })
      .catch(() => setFailed(true));
  }, [dawId, room, name, dawTracks, recordings, recordingMetadata]);
  return failed ? <p role="alert" className="absolute bottom-0 z-30 bg-red-950 p-2 text-sm text-white">Autosave failed. Check browser storage before closing.</p> : null;
}

export function DawSessions({ room, name, close, onName, open }: {
  room: string; name?: string; close: () => void; onName: (name: string) => void; open: (project?: DawProject) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [projects, setProjects] = useState<DawSummary[]>();
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const visible = projects?.filter(p => all || p.room === room);
  const choice = "w-full rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-6 text-lg font-semibold hover:border-emerald-400";
  return createPortal(<dialog ref={ref} aria-label="DAW sessions" onCancel={close}
    className="m-auto w-[min(30rem,92vw)] max-h-[85dvh] rounded-2xl border border-zinc-700 bg-zinc-900 p-5 text-white backdrop:bg-black/75"
    onKeyDown={e => e.stopPropagation()}>
    <div className="mb-5 flex items-center justify-between">
      <h2 className="text-lg font-semibold"><span className="mr-2 text-emerald-400">♫</span>{name ? 'Save session' : 'DAW sessions'}</h2>
      <button className="size-8 rounded-lg hover:bg-zinc-700" aria-label="Close sessions" onClick={close}>×</button>
    </div>
    {name ? <form onSubmit={event => {
      event.preventDefault();
      const title = String(new FormData(event.currentTarget).get('name')).trim();
      if (title) onName(title);
    }}>
      <label className="text-sm">Session name<input className="my-3 block w-full rounded-lg border border-zinc-600 bg-zinc-950 p-3" name="name" required pattern=".*\S.*" maxLength={80} defaultValue={name === 'New Session' ? '' : name} /></label>
      <button className="w-full rounded-lg bg-emerald-700 p-3 font-semibold">Save session</button>
    </form> : !projects ? <div className="grid gap-3">
      <button className={choice + ' !border-emerald-500 !bg-emerald-800'} onClick={() => open()}>New Session</button>
      <button className={choice} disabled={loading} onClick={async () => {
        setLoading(true);
        try { setProjects(await listProjects()); }
        catch { setError('Could not read browser storage.'); }
        finally { setLoading(false); }
      }}>{loading ? 'Loading sessions…' : 'Load Existing Session'}</button>
    </div> : <>
      <div role="tablist" className="mb-4 flex rounded-lg bg-zinc-950 p-1">
        {['Current room', 'All rooms'].map((label, i) => <button role="tab" aria-selected={all === !!i} key={label} onClick={() => setAll(!!i)} className="flex-1 rounded-md py-2 text-sm aria-selected:bg-zinc-700">{label}</button>)}
      </div>
      <p className="mb-3 text-xs text-zinc-400">Opening a saved session shares its tracks and recordings with this room. Sessions from other rooms open as copies.</p>
      {!visible?.length && <p className="py-5 text-center text-zinc-400">No saved sessions here yet.</p>}
      {visible?.map(p => <button key={JSON.stringify([p.room,p.id])} className="mb-2 block w-full rounded-lg bg-zinc-800 p-3 text-left hover:bg-zinc-700" disabled={loading} onClick={async () => {
        setLoading(true);
        try { const project = await loadProject(p); if (ref.current?.open) open(project); }
        catch { setError('Could not load this session. A recording may still be transferring.'); }
        finally { setLoading(false); }
      }}>
        <span className="block truncate font-medium">{p.name}</span>
        <span className="text-xs text-zinc-400">{p.room} · {p.tracks.filter(t => !t.deleted).length} tracks · {new Date(p.updated).toLocaleString()}</span>
      </button>)}
      <button className="mt-2 text-sm text-emerald-300" onClick={() => setProjects(undefined)}>Back</button>
    </>}
    <p className="mt-4 text-xs text-zinc-400">Sessions autosave in this browser.</p>
    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
  </dialog>, document.body);
}

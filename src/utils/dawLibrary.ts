import type { DawTrack } from './daw';
import type { RecordingClip } from '../types/panels';

export interface DawSummary {
  room: string;
  id: string;
  name: string;
  updated: number;
  tracks: DawTrack[];
  clips: { id: string; name: string }[];
}
export interface DawProject extends DawSummary {
  recordings: RecordingClip[];
}

// The library outlives canvas panels. Store audio separately so browsing sessions
// and updating mixer settings never require reading every recording.
let database: Promise<IDBDatabase> | undefined;
function open() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('maketogether-daw', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('projects', { keyPath: ['room', 'id'] });
      request.result.createObjectStore('clips');
    };
    request.onerror = () => { database = undefined; reject(request.error); };
    request.onsuccess = () => resolve(request.result);
  });
}

// Keep writes in edit order even when reading a large take takes longer.
let pending = Promise.resolve();
export function saveProject(project: DawProject, changed: RecordingClip[]) {
  const write = pending.then(() => persist(project, changed));
  pending = write.catch(() => {});
  return write;
}

async function persist(project: DawProject, changed: RecordingClip[]) {
  const audio = await Promise.all(changed.map(async ({ id, file }) => ({
    id, bytes: await file.arrayBuffer(), type: file.type, name: file.name, lastModified: file.lastModified,
  })));
  const db = await open();
  const tx = db.transaction(['projects', 'clips'], 'readwrite');
  const { room, id, name, updated, tracks, clips } = project;
  tx.objectStore('projects').put({ room, id, name, updated, tracks, clips });
  for (const clip of audio) tx.objectStore('clips').put(clip, [room, id, clip.id]);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function listProjects(): Promise<DawSummary[]> {
  await pending;
  const db = await open();
  const projects = await read(db.transaction('projects').objectStore('projects').getAll());
  return projects.sort((a, b) => b.updated - a.updated);
}

export async function loadProject(project: DawSummary): Promise<DawProject> {
  const db = await open();
  const store = db.transaction('clips').objectStore('clips');
  const recordings = await Promise.all(project.clips.map(async clip => {
    const stored = await read(store.get([project.room, project.id, clip.id]));
    if (!stored) throw new Error('Missing recording');
    return { ...clip, file: new File([stored.bytes], stored.name, stored) };
  }));
  return { ...project, recordings };
}

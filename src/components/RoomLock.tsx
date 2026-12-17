import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import type { RoomAccess } from "../hooks/usePeer";

export function RoomLock({ access }: { access: RoomAccess }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [show, setShow] = useState(false);
  const [notice, setNotice] = useState("");
  const joining = access.prompt !== null;
  const label = access.locked ? "Room locked" : "Lock room";
  const button = "rounded-lg bg-zinc-800 px-4 py-2 text-sm font-medium hover:bg-zinc-700";
  useEffect(() => {
    const modal = dialog.current;
    if (joining || (access.owner && show)) modal?.showModal();
    else modal?.close();
  }, [joining, show, access.owner]);

  const change = async (key: string | null) => {
    setNotice("");
    try {
      await access.change(key);
      setShow(!!key);
    } catch { setNotice("Could not update the lock. Try again."); setShow(true); }
  };
  return <>
    <button type="button" aria-label={label} title={access.owner ? label : "Only the room owner can change the lock"}
      aria-pressed={access.locked} disabled={!access.owner}
      className={`grid size-8 shrink-0 place-items-center rounded-lg ${access.locked ? 'bg-brand-600 text-white' : 'text-zinc-300 hover:bg-zinc-800'}`}
      onClick={() => {
        setNotice("");
        if (access.locked) setShow(true);
        else void change(crypto.randomUUID());
      }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <rect x="5" y="10" width="14" height="11" rx="2" />
        <path d={access.locked ? "M8 10V7a4 4 0 0 1 8 0v3" : "M8 10V7a4 4 0 0 1 8 0"} />
        <path d="M12 15v2" />
      </svg>
    </button>
    {createPortal(<dialog data-canvas-chrome ref={dialog} aria-labelledby="room-lock-title" onCancel={event => {
      if (joining) event.preventDefault();
      else setShow(false);
    }} onKeyDown={event => event.stopPropagation()} onPaste={event => event.stopPropagation()}
      className="m-auto w-[min(26rem,92vw)] rounded-2xl border border-zinc-700 bg-zinc-900 p-5 text-white shadow-xl backdrop:bg-black/80">
      <h2 id="room-lock-title" className="mb-3 text-lg font-semibold">{joining ? "Enter room key" : label}</h2>
      {joining ? <form onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem("key") as HTMLInputElement;
        setNotice("");
        void access.submit(input.value.trim().toLowerCase()).catch(() => setNotice("Could not verify the key."));
      }}>
        <p className="mb-4 text-sm text-zinc-300">This room is locked. Ask the owner for the key.</p>
        <input name="key" aria-label="Room key" required autoComplete="off" autoCapitalize="none" spellCheck={false}
          className="w-full rounded-lg border border-zinc-600 bg-zinc-950 p-3 font-mono text-sm" placeholder="Paste room key" />
        {access.prompt && <p role="alert" className="mt-2 text-sm text-red-300">{access.prompt}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <a href="/" className={button}>Leave</a>
          <button className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold">Join room</button>
        </div>
      </form> : show && <>
        <p className="text-sm text-zinc-300">Current participants stay connected. Anyone joining or returning needs the key while this room is active.</p>
        {access.key ? <>
          <output aria-label="Room key" className="my-4 block select-all break-all rounded-lg bg-zinc-950 p-3 font-mono text-sm text-brand-300">{access.key}</output>
          <button className={button} onClick={async () => {
            try { await navigator.clipboard.writeText(access.key!); setNotice("Key copied"); }
            catch { setNotice("Select the key above and copy it manually."); }
          }}>Copy key</button>
        </> : <button className={button + " mt-3"} onClick={() => void change(crypto.randomUUID())}>Generate replacement key</button>}
        <div className="mt-5 flex justify-between gap-2">
          <button className={button} onClick={() => void change(null)}>Unlock room</button>
          <button className={button} onClick={() => setShow(false)}>Done</button>
        </div>
      </>}
      <p role="status" className="mt-2 text-xs text-zinc-300 empty:hidden">{notice}</p>
    </dialog>, document.body)}
  </>;
}

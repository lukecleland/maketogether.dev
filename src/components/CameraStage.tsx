import { useEffect, useRef } from "react";

interface CameraStageProps {
  stream: MediaStream;
  local: boolean;
  label: string;
  onClose: () => void;
}

export function CameraStage({ stream, local, label, onClose }: CameraStageProps) {
  const video = useRef<HTMLVideoElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    const element = video.current!;
    // The original camera panel continues to handle audio.
    element.srcObject = stream;
    return () => { element.srcObject = null; };
  }, [stream]);

  return (
    <dialog ref={dialog} aria-label="Camera stage" onCancel={event => {
      event.preventDefault();
      onClose();
    }} className="fixed inset-0 m-0 h-dvh w-screen max-h-none max-w-none bg-black p-0 text-white">
      <video ref={video} muted autoPlay playsInline className={`h-full w-full object-contain ${local ? "scale-x-[-1]" : ""}`} />
      <div className="absolute inset-x-0 top-0 flex items-center gap-3 bg-gradient-to-b from-black/70 to-transparent px-4 pb-8 pt-[max(1rem,env(safe-area-inset-top))] text-sm">
        <span className="h-2 w-2 shrink-0 rounded-full bg-red-500" />
        <span className="truncate">{local ? "You’re on stage" : label}</span>
        <button className="ml-auto flex min-h-11 shrink-0 items-center gap-2 rounded-full bg-zinc-900/85 px-4 hover:bg-zinc-700" onClick={onClose}>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6" /></svg>
          {local ? "Leave stage" : "Back to room"}
        </button>
      </div>
    </dialog>
  );
}

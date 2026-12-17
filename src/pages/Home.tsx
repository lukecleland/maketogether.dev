import { buildBrandWords, brandWordDuration } from '../utils/brandWords';
import { Toast } from '../components/Toast';
import { BrandMark } from "../components/BrandMark";
import { useEffect, useState } from "react";
import { generateCode, getCodeFromURL, setCodeInURL } from "../utils/roomCode";

interface HomeProps {
  onStart: (roomCode: string, isHost: boolean) => void;
}

export function Home({ onStart }: HomeProps) {
  const [visibleHeight, setVisibleHeight] = useState(() => typeof window === "undefined" ? undefined : window.visualViewport?.height ?? window.innerHeight);
  useEffect(() => {
    const viewport = window.visualViewport;
    const resize = () => {
      if (!viewport || viewport.scale === 1) setVisibleHeight(viewport?.height ?? window.innerHeight);
    };
    viewport?.addEventListener('resize', resize);
    window.addEventListener('resize', resize);
    return () => {
      viewport?.removeEventListener('resize', resize);
      window.removeEventListener('resize', resize);
    };
  }, []);
  const [rotation, setRotation] = useState(() => ({
    words: buildBrandWords(),
    index: 0,
  }));
  const word = rotation.words[rotation.index];
  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (motion.matches) return;
    const timer = setTimeout(() => setRotation(previous => ({
      ...previous, index: (previous.index + 1) % previous.words.length,
    })), brandWordDuration(word));
    return () => clearTimeout(timer);
  }, [rotation, word]);
  const prefilled = typeof window === "undefined" ? "" : getCodeFromURL() ?? "";
  const [joinCode, setJoinCode] = useState(prefilled);
  const [joinError, setJoinError] = useState("");

  const handleStart = () => {
    const code = generateCode();
    setCodeInURL(code);
    onStart(code, true);
  };

  const handleJoin = () => {
    const code = joinCode.trim().toUpperCase();
    if (!code) {
      setJoinError("Please enter a session code.");
      return;
    }
    setCodeInURL(code);
    onStart(code, false);
  };

  return (
    <main style={{ height: visibleHeight }} className="home-screen h-full overflow-y-auto bg-zinc-950 flex p-6">
      <div className="w-full max-w-sm m-auto shrink-0">
        {/* Logo / title */}
        <div className="text-center mb-10">
          <BrandMark rounded className="mx-auto mb-5 h-16 w-16" />
          <h1 className="landing-brand brand-wordmark font-semibold text-white tracking-tight">
            <span className="sr-only">Make Together — video chat, online whiteboard and music collaboration</span>
            <span aria-hidden="true" className="grid [grid-template-columns:calc(50%_-_0.5rem)_1fr] items-baseline">
              <span className="brand-words text-brand-300">
                <span className="brand-word-sizer">collaborate</span>
                <span key={word} className="brand-word">{word}</span>
              </span>
              <span className="text-left">together</span>
            </span>
          </h1>
          <p className="text-zinc-400 mt-2 text-sm">
            Encrypted P2P video chat, a shared canvas and music collaboration. No login required.
          </p>
        </div>

        <div className="space-y-4">
          {/* Start Session */}
          <button
            onClick={handleStart}
            className="w-full bg-brand-600 hover:bg-brand-500 active:bg-brand-700 text-white font-semibold py-3.5 px-5 rounded-2xl transition-colors shadow-lg shadow-brand-900/40 text-sm"
          >
            Start Session
          </button>

          <div className="flex items-center gap-3 text-zinc-600 text-xs">
            <div className="flex-1 h-px bg-zinc-800" />
            or join an existing one
            <div className="flex-1 h-px bg-zinc-800" />
          </div>

          {/* Join Session */}
          <div className="space-y-2">
            <input
              type="text"
              value={joinCode}
              onChange={(e) => {
                setJoinCode(e.target.value.toUpperCase());
                setJoinError("");
              }}
              onKeyDown={(e) => e.key === "Enter" && handleJoin()}
              aria-label="Session code"
              placeholder="Enter session code"
              className={`w-full bg-zinc-900 border ${
                joinError
                  ? "border-red-500"
                  : "border-zinc-700 focus:border-brand-500"
              } text-white font-mono placeholder:text-zinc-600 text-sm rounded-xl px-4 py-3 outline-none transition-colors`}
              spellCheck={false}
              autoCapitalize="characters"
            />
            <Toast message={joinError} label="Session code error" onDismiss={() => setJoinError('')} />
            <button
              onClick={handleJoin}
              className="w-full bg-zinc-800 hover:bg-zinc-700 active:bg-zinc-600 border border-zinc-700 text-zinc-200 font-semibold py-3.5 px-5 rounded-2xl transition-colors text-sm"
            >
              Join Session
            </button>
          </div>
        </div>

        <footer className="mt-8 space-y-2 text-center text-xs leading-relaxed text-zinc-400">
          <p>
            WebRTC encrypts video chat, shared content and recordings in transit
            between participants. Make Together doesn’t encrypt copies saved in your browser.
          </p>
          <p>
            PeerJS Cloud helps participants connect. We use Cloudflare Web Analytics
            to measure site traffic.
          </p>
          <details>
            <summary className="cursor-pointer text-brand-300">Other services and room access</summary>
            <p className="mt-2">
              Anyone with the room link or code can join an unlocked room. Locked rooms also require a key.
              PeerJS Cloud handles room codes and connection details.
            </p>
            <p className="mt-2">
              YouTube and Wikipedia receive requests when you use them.
              A shared browser runs on a remote server that receives your input.
              If you enable captions, your browser may send audio to a speech recognition service.
            </p>
          </details>
          <a href="/guide/" className="inline-block text-brand-300 underline underline-offset-4">How to use Make Together</a>
        </footer>
      </div>
    </main>
  );
}

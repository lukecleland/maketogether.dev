import { lazy, Suspense, useState } from "react";
import { Home } from "./pages/Home";
import { getCodeFromURL } from "./utils/roomCode";

const Session = lazy(() => import("./pages/Session").then(module => ({ default: module.Session })));

type AppState =
  | { view: "home" }
  | { view: "session"; roomCode: string; isHost: boolean };

function getInitialState(): AppState {
  const roomCode = getCodeFromURL();
  return roomCode ? { view: "session", roomCode, isHost: false } : { view: "home" };
}

function App() {
  const [state, setState] = useState<AppState>(getInitialState);

  const handleStart = (roomCode: string, isHost: boolean) => {
    setState({ view: "session", roomCode, isHost });
  };

  if (state.view === "session") {
    return <Suspense fallback={<p role="status" className="grid h-full place-items-center text-zinc-300">Opening room…</p>}>
      <Session roomCode={state.roomCode} isHost={state.isHost} />
    </Suspense>;
  }

  return <Home onStart={handleStart} />;
}

export default App;

import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { SoundProvider } from "@rewind-rumble/design-system";
import "@rewind-rumble/design-system/tokens.css";
import "./styles.css";
import "./lobby.css";
import Landing from "./pages/Landing";

const SubmitPortal = lazy(() => import("./pages/SubmitPortal"));
const GmStudio = lazy(() => import("./pages/GmStudio"));
const TvLobby = lazy(() => import("./pages/TvLobby"));
const PlayController = lazy(() => import("./pages/PlayController"));
const GmRemote = lazy(() => import("./pages/GmRemote"));
const Kit3dShowcase = lazy(() => import("./pages/Kit3dShowcase"));

function Loading() {
  return (
    <div className="rr-center-screen" aria-busy="true">
      <div className="rr-spinner" aria-hidden />
    </div>
  );
}

function NotFound() {
  return (
    <div className="rr-center-screen">
      <h1 className="rr-h2">🤔 Nothing here</h1>
      <p className="rr-muted">If someone sent you a link, please open the whole link exactly as it was sent.</p>
    </div>
  );
}

export function App() {
  return (
    <SoundProvider>
      <BrowserRouter>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/submit" element={<SubmitPortal />} />
            <Route path="/gm/studio" element={<GmStudio />} />
            <Route path="/gm" element={<GmRemote />} />
            <Route path="/tv" element={<TvLobby />} />
            <Route path="/play" element={<PlayController />} />
            <Route path="/3d-kit" element={<Kit3dShowcase />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </SoundProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

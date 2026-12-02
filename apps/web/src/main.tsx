import React from "react";
import ReactDOM from "react-dom/client";
import "@rewind-rumble/design-system/tokens.css";

function App() {
  return (
    <main style={{ padding: 32 }}>
      <h1>Rewind Rumble</h1>
      <p>Phase 1 scaffold ready.</p>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

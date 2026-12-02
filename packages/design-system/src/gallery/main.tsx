import React from "react";
import ReactDOM from "react-dom/client";
import { SoundProvider } from "../index";
import { App } from "./App";
import "./gallery.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <SoundProvider>
      <App />
    </SoundProvider>
  </React.StrictMode>,
);

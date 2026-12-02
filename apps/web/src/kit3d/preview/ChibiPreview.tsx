import { Component, lazy, Suspense, useState, type ReactNode } from "react";
import { hasWebGL } from "../../lib/toyFace";
import { ChibiCard2D } from "./ChibiCard2D";
import type { ChibiPreviewProps } from "./types";

const ChibiStage3D = lazy(() => import("./ChibiStage3D"));

class WebGLBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.warn("3D chibi stage failed, using the 2D chibi", err);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The 3D chibi stage when WebGL works; the 2D chibi otherwise (and while three.js loads). */
export function ChibiPreview(props: ChibiPreviewProps) {
  const [use3D] = useState(() => typeof document !== "undefined" && hasWebGL());
  const flat = <ChibiCard2D {...props} />;
  return (
    <div className="rr-chibi-stage" data-renderer={use3D ? "3d" : "2d"} data-selfie={props.selfie ? "stitched" : "drawn"}>
      {use3D ? (
        <WebGLBoundary fallback={flat}>
          <Suspense fallback={flat}>
            <ChibiStage3D {...props} />
          </Suspense>
        </WebGLBoundary>
      ) : (
        flat
      )}
    </div>
  );
}

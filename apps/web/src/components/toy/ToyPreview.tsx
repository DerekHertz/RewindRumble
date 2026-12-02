import { Component, lazy, Suspense, useState, type ReactNode } from "react";
import { hasWebGL } from "../../lib/toyFace";
import Toy2D from "./Toy2D";
import type { ToyRenderProps } from "./Toy3D";

const Toy3D = lazy(() => import("./Toy3D"));

class WebGLBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.warn("3D toy failed, using 2D fallback", err);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** 3D bobblehead when WebGL works, a 2D canvas toy otherwise (and while three.js loads). */
export function ToyPreview(props: ToyRenderProps) {
  const [use3D] = useState(() => typeof document !== "undefined" && hasWebGL());
  const flat = <Toy2D {...props} />;
  if (!use3D) return flat;
  return (
    <WebGLBoundary fallback={flat}>
      <Suspense fallback={flat}>
        <Toy3D {...props} />
      </Suspense>
    </WebGLBoundary>
  );
}

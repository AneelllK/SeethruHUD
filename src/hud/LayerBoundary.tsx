import { Component, type ReactNode } from "react";
import { debugLog } from "../lib/tauri";

/**
 * Keeps one failing visual layer (a lazy chunk that did not load, a render error) from unmounting the whole
 * HUD, lyrics included. The layer is simply not drawn; `resetKey` (the module id) gives it another try when
 * the user picks a different visual / effect.
 */
export class LayerBoundary extends Component<{ resetKey: string; children: ReactNode }, { failed: string | null }> {
  state = { failed: null as string | null };

  static getDerivedStateFromError(err: unknown): { failed: string } {
    return { failed: String(err) };
  }

  componentDidCatch(err: unknown): void {
    debugLog(`layer failed: ${String(err)}`);
  }

  componentDidUpdate(prev: { resetKey: string }): void {
    if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: null });
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

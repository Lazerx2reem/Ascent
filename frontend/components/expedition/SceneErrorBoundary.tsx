"use client";

import { Component, type ReactNode } from "react";

interface Props {
  fallback: ReactNode;
  children: ReactNode;
  /** Changing this (e.g. a new mountain) gives the scene another go. */
  resetKey?: string;
}

interface State {
  failed: boolean;
}

/**
 * Catches a crash inside the WebGL scene so a shader or driver failure
 * degrades to the SVG profile instead of taking the page down with it.
 */
export default class SceneErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

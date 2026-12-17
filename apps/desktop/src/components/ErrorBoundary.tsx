import { Component, type ErrorInfo, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error('ShotCheck renderer failed', error, info.componentStack); }
  render() {
    return this.state.failed ? <main className="shell"><h1>ShotCheck</h1><p role="alert">The interface ran into a problem. Your indexed library is saved.</p><button onClick={() => window.location.reload()}>Reload ShotCheck</button></main> : this.props.children;
  }
}

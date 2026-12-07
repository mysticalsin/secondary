// Graceful degradation: React ErrorBoundary (preserving autosaved drafts) + calm OfflineBanner.

import { AlertTriangle, RefreshCw, WifiOff } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from "react";

interface BoundaryProps {
  children: ReactNode;
}
interface BoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep console diagnostic concise without leaking user content
    console.error("[Secondary UI boundary]", error.message, info.componentStack?.slice(0, 200));
  }

  reset = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page" role="alert" data-testid="error-boundary">
        <div className="card stack err-boundary-card">
          <div className="row err-boundary-head">
            <AlertTriangle size={20} aria-hidden />
            <h2>This view ran into a problem</h2>
          </div>
          <p className="muted">
            Any drafts you were typing have been preserved locally. You can retry this view or
            return to your home workspace.
          </p>
          <div className="row">
            <button type="button" className="btn primary sm" onClick={this.reset}>
              <RefreshCw size={14} aria-hidden /> Retry view
            </button>
            <a href="/" className="btn ghost sm">
              Return home
            </a>
          </div>
        </div>
      </div>
    );
  }
}

export function OfflineBanner() {
  const [offline, setOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );

  useEffect(() => {
    const goOff = () => setOffline(true);
    const goOn = () => setOffline(false);
    window.addEventListener("offline", goOff);
    window.addEventListener("online", goOn);
    return () => {
      window.removeEventListener("offline", goOff);
      window.removeEventListener("online", goOn);
    };
  }, []);

  if (!offline) return null;
  return (
    <div className="offline-banner" role="status" aria-live="polite" data-testid="offline-banner">
      <WifiOff size={14} aria-hidden />
      <span>
        You are offline. Cached pages stay visible and drafts are saved locally until your
        connection returns.
      </span>
    </div>
  );
}

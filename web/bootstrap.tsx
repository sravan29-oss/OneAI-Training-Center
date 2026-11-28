import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { App } from './main';

class ApplicationError extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <main className="loading-shell"><section className="card" role="alert">
        <h1>The portal needs to reload</h1>
        <p>The page encountered an unexpected error. Reload to try again.</p>
        <button className="button primary" onClick={() => window.location.reload()}>Reload portal</button>
      </section></main>;
    }
    return this.props.children;
  }
}

// Keep one root and query client when Vite re-evaluates the entry module.
const container = document.getElementById('root')!;
const host = container as HTMLElement & { oneAiRoot?: Root; oneAiQueries?: QueryClient };
const root = host.oneAiRoot ??= createRoot(container);
const queries = host.oneAiQueries ??= new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
  },
});

root.render(<StrictMode>
  <ApplicationError>
    <QueryClientProvider client={queries}>
      <BrowserRouter><App /></BrowserRouter>
    </QueryClientProvider>
  </ApplicationError>
</StrictMode>);

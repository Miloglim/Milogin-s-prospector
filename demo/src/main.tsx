import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './mock/install';
import '../../src/renderer/global.css';
import { applyWorkspaceDark, workspaceDarkEnabled } from '../../src/renderer/lib/workspace-preferences';
import { SalesWorkbenchDemo } from './SalesWorkbenchDemo';

applyWorkspaceDark(workspaceDarkEnabled());

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 15 * 60_000,
      retry: 0,
      refetchOnWindowFocus: false,
    },
  },
});

async function boot() {
  if (new URLSearchParams(window.location.search).get('surface') === 'workbench') {
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <SalesWorkbenchDemo />
      </React.StrictMode>,
    );
    return;
  }
  const [{ App }, { AppProvider }] = await Promise.all([
    import('../../src/renderer/App'),
    import('../../src/renderer/AppContext'),
  ]);
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <AppProvider>
          <App />
        </AppProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}

void boot();

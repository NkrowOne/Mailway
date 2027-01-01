import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { reintentarLectura } from './lib/api';
import { leerSesionInicial } from './lib/sesioninicial';
import { aplicarTema } from './lib/tema';
import { ToastProvider } from './ui/toast';
import './medidas.css';
import './ficha.css';
import './styles.css';

aplicarTema();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: reintentarLectura,
      refetchOnWindowFocus: false,
      staleTime: 15_000,
    },
  },
});

const sesionInicial = leerSesionInicial();
if (sesionInicial) {
  queryClient.setQueryData(['setup'], sesionInicial.setup);
  queryClient.setQueryData(['me'], sesionInicial.me);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* Sin startTransition, como con la versión 6: al navegar, la vista
          cambia en el acto y, mientras llega su código, se ve «Cargando…».
          Con la transición (lo predeterminado en la 7), la vista anterior se
          quedaría un momento en pantalla bajo la pestaña nueva. */}
      <BrowserRouter useTransitions={false}>
        <ToastProvider>
          <App />
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);

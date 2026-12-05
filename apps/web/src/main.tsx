import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./apresentacao/App.tsx";
import "./estilo.css";

const cliente = new QueryClient({
  defaultOptions: {
    queries: {
      // O polling (refetchInterval) já mantém tudo fresco; não refaz a consulta só por voltar à aba.
      refetchOnWindowFocus: false,
      retry: 2,
    },
  },
});

createRoot(document.getElementById("raiz")!).render(
  <StrictMode>
    <QueryClientProvider client={cliente}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);

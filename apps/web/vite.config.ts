import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// No modo dev, o Vite repassa /api para a API rodando no host.
const portaApi = process.env.PORTA_API ?? "3000";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": `http://localhost:${portaApi}` },
  },
});

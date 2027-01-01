import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Tauri looks for the window's files at exactly this address during development.
  server: { host: "127.0.0.1", port: 5174, strictPort: true },
  worker: { format: "es" },
  // Some parts are the phone app's own, and that has a React of its own.
  resolve: { dedupe: ["react", "react-dom"] },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
});

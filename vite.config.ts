import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import pkg from "./package.json" with { type: "json" };

// Tauri expects a fixed port and drives the dev server itself.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Shown in the Settings header so it is clear which build is running (package.json, tauri.conf.json and
  // Cargo.toml carry the same version).
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/.debug/**"] },
  },
  build: {
    target: "safari15",
    sourcemap: false,
  },
});

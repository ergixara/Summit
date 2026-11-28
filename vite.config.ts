import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Private files must never be served, on Windows' case-insensitive paths either. */
function privateFiles(req: IncomingMessage, res: ServerResponse, next: () => void) {
  let path: string;
  try {
    path = decodeURIComponent((req.url ?? "").split("?")[0]).replaceAll("\\", "/").toLowerCase();
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }
  if (/(^|\/)\.(?:summit|git)(?:\/|$)/.test(path) || /(^|\/)\.env(?:[./]|$)/.test(path) || /^\/server\//.test(path)) {
    res.writeHead(403);
    res.end("Private file");
    return;
  }
  next();
}
const guard: Plugin = {
  name: "summit-private-files",
  configureServer(server) {
    server.middlewares.use(privateFiles);
  },
};
export default defineConfig(({ mode }) => {
  // Same source as the API server: the environment first, then .env (only SUMMIT_ values are read here).
  const port = Number(process.env.SUMMIT_PORT || loadEnv(mode, process.cwd(), "SUMMIT_").SUMMIT_PORT) || 8765;
  // The API server enforces loopback-only, same-origin access itself; Vite only forwards to it.
  const proxy = { "/api": { target: `http://127.0.0.1:${port}`, changeOrigin: false } };
  return {
  plugins: [guard, react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.summit/**", "**/server/**"] },
  },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true, proxy },
  };
});

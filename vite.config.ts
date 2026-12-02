import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// The viewer is served under https://tab.aabder.xyz/view, next to the API on the same origin.
// In development, API and hub calls are proxied to the backend running locally.
const backend = process.env.TAB_BACKEND ?? 'http://localhost:8080';

// The admin area lives at /admin, served by the same index.html as /view (nginx does the same in
// production). Only page requests are rewritten; the page's assets are under /view/ anyway.
const adminRoute: Plugin = {
  name: 'tab-admin-route',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      const path = (req.url ?? '').split('?')[0];
      if (path === '/admin' || (path.startsWith('/admin/') && !/\.[a-z0-9]+$/i.test(path))) req.url = '/view/index.html';
      next();
    });
  },
};

export default defineConfig({
  base: '/view/',
  plugins: [react(), adminRoute],
  // MapLibre alone is ~1 MB; one bundle is fine for a single-page viewer.
  build: { chunkSizeWarningLimit: 1600 },
  server: {
    proxy: {
      '/api': backend,
      '/health': backend,
      '/hubs': { target: backend, ws: true },
    },
  },
});

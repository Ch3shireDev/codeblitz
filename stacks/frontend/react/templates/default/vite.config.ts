import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 4200,
    strictPort: true,
    // The judge and the arena reach the dev server as http://frontend:4200: Vite blocks unknown hosts by default.
    allowedHosts: true,
    // /api/... goes to the backend, so the app uses relative paths (fetch('/api/people')).
    proxy: { '/api': { target: 'http://backend:5000', changeOrigin: true } },
    // Polling: inotify is a host-wide per-uid limit shared with the desktop (see CLAUDE.md).
    watch: { usePolling: true, interval: 400 },
  },
});

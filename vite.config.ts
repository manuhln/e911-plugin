import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';

// Two builds: the tab document, then (`--mode background`) the background
// script the Wazo app loads on its own to raise the "you seem to have moved"
// nudge.
//
// background.js must be ONE self-contained classic script. Built as an entry
// beside the tab, Rollup splits the code they share into a chunk and starts
// background.js with `import ... from "./assets/..."` -- fine where the host
// loads it as a module (web, desktop), a SyntaxError where it doesn't
// (Wazo Mobile), so nothing ran there: no modal, no badge.
const background = {
  lib: {
    entry: path.resolve(__dirname, 'src/background.ts'),
    formats: ['iife' as const],
    name: 'e911Background',
    fileName: () => 'background.js',
  },
  emptyOutDir: false,     // keep the tab build that ran first
  copyPublicDir: false,
};

export default defineConfig(({ mode }) => ({
  plugins: [react()],

  // Dev server settings that installing into Wazo actually requires.
  //
  // Installing the plugin means handing Wazo a manifest URL, which the Wazo web
  // UI then fetches from its own origin. Vite's dev CORS allows only localhost,
  // 127.0.0.1 and ::1 by default, so that fetch is refused with no
  // Access-Control-Allow-Origin and Wazo reports it as "cannot fetch manifest
  // content" -- which reads like the file is missing rather than blocked.
  //
  // strictPort matters more than it looks: without it, a stale dev server still
  // holding 5173 silently pushes the new one to 5174, and the URL pasted into
  // Wazo then points at nothing.
  //
  // Note the browser will still refuse an http:// manifest served to an https://
  // Wazo page as mixed content, unless the host is localhost/127.0.0.1, which
  // browsers exempt. Run the dev server on the same machine as the browser.
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    cors: {
      origin: [
        /\.voxsun\.net$/,
        /\.wazo\.io$/,
        /^https?:\/\/localhost(:\d+)?$/,
        /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
      ],
    },
  },

  build: mode === 'background' ? background : {
    rollupOptions: {
      input: { app: path.resolve(__dirname, 'app.html') },
      // The tab entry must stay hashed: the origin serves assets
      // `Cache-Control: immutable, max-age=31536000`, and a fixed name under
      // that header pins a stale bundle in every browser that ever loaded the
      // plugin. app.html references it, so nothing outside the build cares
      // what it's called. (background.js keeps a fixed name -- manifest.json
      // hardcodes its URL -- and comes from the background build above.)
      output: { entryFileNames: 'assets/[name]-[hash].js' },
    },
  },
}));

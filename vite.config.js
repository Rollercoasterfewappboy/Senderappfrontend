import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'url'
import { loadEnv } from 'vite'
import { PRODUCTION_API_URL } from './src/utils/backendConfig.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const DEV_SERVER_HOST = process.env.VITE_HOST || '127.0.0.1';
const DEV_SERVER_PORT = Number(process.env.VITE_PORT || 5173);

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, 'VITE_');
  const devTarget = (env.VITE_API_URL || PRODUCTION_API_URL).replace(/\/+$/, '');
  const proxyOptions = {
    target: devTarget,
    changeOrigin: true,
    secure: true,
  };
  const apiProxyPaths = [
    '/api',
    '/auth',
    '/global-admin',
    '/global-license',
    '/email',
    '/sms',
    '/composition',
    '/sorter',
    '/email-verifier',
    '/sender-license',
    '/notes',
    '/users',
    '/socket.io',
  ];
  const proxy = Object.fromEntries(apiProxyPaths.map((route) => [
    route,
    route === '/socket.io' ? { ...proxyOptions, ws: true } : { ...proxyOptions },
  ]));

  return {
  root: __dirname,
  publicDir: 'public',
  cacheDir: 'node_modules/.vite',
  base: process.env.VERCEL ? '/' : './', // Keep relative assets for Electron and root-relative assets on Vercel.
  plugins: [react()],
  ssr: {
    noExternal: ['react-quill']
  },
  optimizeDeps: {
    include: ['react-quill']
  },
  server: {
    host: DEV_SERVER_HOST,
    port: DEV_SERVER_PORT,
    strictPort: true,
    headers: {
      'Content-Security-Policy': "default-src *; connect-src * data: blob:; script-src * 'unsafe-inline' 'unsafe-eval'; style-src * 'unsafe-inline'; font-src * data:; img-src * data: blob:; media-src *; frame-src *;"
    },
    proxy,
  },
  preview: {
    headers: {
      'Content-Security-Policy': "default-src *; connect-src * data: blob:; script-src * 'unsafe-inline' 'unsafe-eval'; style-src * 'unsafe-inline'; font-src * data:; img-src * data: blob:; media-src *; frame-src 'none';"
    }
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false, // Disable for production builds
    // Optimize for Electron
    rollupOptions: {
      output: {
        // Prevent code splitting to ensure everything loads correctly
        manualChunks: undefined,
        inlineDynamicImports: false,
      },
    },
  },
  define: {
    // Define environment variables for the app
    '__ELECTRON__': JSON.stringify(true),
    '__DEV__': JSON.stringify(process.env.NODE_ENV === 'development'),
  },
  };
})

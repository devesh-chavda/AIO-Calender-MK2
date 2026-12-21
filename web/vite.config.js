import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  build: {
    rolldownOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        desktopAuth: resolve(__dirname, 'desktop-auth.html'),
      },
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'firebase-core',
              test: /node_modules[\\/](@firebase[\\/](app|component|logger|util)|firebase[\\/]app|tslib)/,
              priority: 40,
            },
            {
              name: 'firebase-firestore-deps',
              test: /node_modules[\\/](@firebase[\\/]webchannel-wrapper|re2js)/,
              priority: 35,
            },
            {
              name: 'firebase-firestore',
              test: /node_modules[\\/](@firebase[\\/]firestore|firebase[\\/]firestore)/,
              priority: 30,
            },
            {
              name: 'firebase-auth',
              test: /node_modules[\\/](@firebase[\\/]auth|firebase[\\/]auth)/,
              priority: 25,
            },
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler)/,
              priority: 15,
            },
            {
              name: 'capacitor-vendor',
              test: /node_modules[\\/](@capacitor|@codetrix-studio)/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
});

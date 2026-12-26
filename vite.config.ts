import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
  base: process.env.VITE_BASE_PATH ?? '/BeijingMetroTravelTimeVisualization/',
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/src/data/')) return 'metro-data';
          if (id.includes('/node_modules/react')) return 'react-vendor';
          if (id.includes('/node_modules/lucide-react')) return 'icons';
        },
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
  },
});

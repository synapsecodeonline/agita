import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // sem isso o plugin injeta /registerSW.js no index.html, que registra o SW
      // em TODA carga — inclusive no APK, onde o SW ficava servindo o precache
      // velho e o app nunca atualizava. O main.jsx registra o SW manualmente.
      injectRegister: false,
      workbox: {
        // SW novo assume na hora e pega os clientes — sem isso o app ficava
        // preso na versão antiga do precache pra sempre
        skipWaiting: true,
        clientsClaim: true,
        // /billing/* são páginas do servidor (retorno do Stripe) — se o SW
        // servir o index.html nelas, o pagamento cai numa tela em branco
        navigateFallbackDenylist: [/^\/Agita\.apk/, /^\/api\//, /^\/auth-popup-done/, /^\/billing\//, /^\/site\//, /^\/$/]
      },
      manifest: {
        name: 'Agita',
        short_name: 'Agita',
        description: 'Descubra festas rolando perto de você',
        theme_color: '#7c3aed',
        background_color: '#1a0b2e',
        display: 'standalone',
        start_url: '/app',
        icons: [
          { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      }
    })
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/socket.io': { target: 'http://localhost:3000', ws: true }
    }
  },
  // es2018: transpila ?. e ?? — Safari/iOS antigo (<13.1) não entende e a tela fica preta
  build: { outDir: 'dist', target: 'es2018' }
});

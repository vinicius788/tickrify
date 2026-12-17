import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Meta do Google Search Console so quando VITE_GOOGLE_SITE_VERIFICATION tem
// valor; vazia, a tag nao existe no HTML.
function googleSiteVerification(code: string): Plugin {
  return {
    name: 'google-site-verification',
    transformIndexHtml(html) {
      if (!/^[A-Za-z0-9_-]+$/.test(code)) return html;
      return html.replace('</head>', () => `    <meta name="google-site-verification" content="${code}" />\n  </head>`);
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), googleSiteVerification(loadEnv(mode, __dirname, 'VITE_').VITE_GOOGLE_SITE_VERIFICATION?.trim() ?? '')],
  
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    // Antes havia um alias apontando 'react' e 'react-dom' para
    // ../../node_modules. Isso só existe no layout do npm workspaces, que
    // içava tudo para a raiz. Este repo é instalado com pnpm, onde o react
    // fica em apps/frontend/node_modules e a raiz não tem react nenhum, então
    // o alias apontava para um caminho inexistente e o esbuild quebrava com
    // "Cannot read file: .../node_modules/react".
    // dedupe resolve o mesmo problema (uma única cópia do React) sem depender
    // de caminho fixo, e funciona nos dois layouts.
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
}));

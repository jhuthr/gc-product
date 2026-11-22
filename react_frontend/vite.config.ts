import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command, mode }) => {
  // The project's .env, unprefixed: the ports aren't VITE_ variables.
  const env = loadEnv(mode, '..', '');
  const backendPort = env.BACKEND_PORT || '8000';

  return {
    plugins: [tailwindcss(), react()],
    envDir: '..',
    // Only the dev server needs the backend's own port; a build calls its origin.
    define: command === 'serve' ? {
      'import.meta.env.VITE_API_URL': JSON.stringify(env.VITE_API_URL || `http://localhost:${backendPort}`),
      'import.meta.env.VITE_WS_URL': JSON.stringify(env.VITE_WS_URL || `localhost:${backendPort}`),
    } : {},
    resolve: {
      // With --local-framework, @graphcore/react is a `file:` link outside
      // this tree, so React and @graphcore/react-kernel imported from it
      // would resolve to the checkout's copies ("Invalid hook call"). Keep
      // one of each, from this project's node_modules.
      dedupe: ['react', 'react-dom', '@graphcore/react-kernel'],
    },
    server: {
      port: Number(env.FRONTEND_PORT || 3000),
      // A taken port is an error, not a silent move to an origin the backend
      // doesn't allow.
      strictPort: true,
    },
  };
});

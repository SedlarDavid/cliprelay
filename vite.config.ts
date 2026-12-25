import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';

type HeaderRule = { source?: string; headers: { key: string; value: string }[] };

/** The database emulator, reached through the page's own origin so that it also works over an HTTPS tunnel. */
const proxy = { '/.ws': { target: 'ws://127.0.0.1:9000', ws: true } };

/** The hosted headers, with the live database host swapped for this origin, so previews run under the real CSP. */
function hostedHeaders(): Record<string, string> {
  const config = JSON.parse(readFileSync(new URL('./firebase.json', import.meta.url), 'utf8')) as {
    hosting: { headers: HeaderRule[] };
  };
  const rule = config.hosting.headers.find(({ source }) => source === '**');
  return Object.fromEntries(
    (rule?.headers ?? []).map(({ key, value }) => [
      key,
      value.replace('wss://*.europe-west1.firebasedatabase.app', "'self'"),
    ]),
  );
}

export default defineConfig(({ command, mode }) => {
  const isLiveBuild = command === 'build' && mode === 'production';
  if (isLiveBuild && !loadEnv(mode, import.meta.dirname).VITE_DATABASE_URL) {
    throw new Error('VITE_DATABASE_URL is not set: a live build would point at the local emulator.');
  }
  return {
    build: { target: 'es2022' },
    server: { proxy },
    preview: { headers: hostedHeaders(), proxy, allowedHosts: ['.ngrok-free.app', '.ngrok-free.dev', '.ngrok.app', '.ngrok.dev'] },
  };
});

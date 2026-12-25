/**
 * Local runs only; a live build drops this. The emulator tells the SDK to reconnect to 127.0.0.1:9000, which
 * another computer cannot reach, so its sockets go through the page's own origin instead (vite.config.ts).
 * Must load before Firebase, which picks up the global WebSocket on import.
 */
if (!import.meta.env.VITE_DATABASE_URL) {
  globalThis.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      const target = new URL(url);
      if (target.pathname === '/.ws') {
        target.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        target.hostname = location.hostname;
        target.port = location.port;
      }
      super(target, protocols);
    }
  };
}

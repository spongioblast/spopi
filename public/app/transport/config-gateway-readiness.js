// ABOUTME: Watches the host socket for the config gateway's callers.
// ABOUTME: A disconnect is reported here; calls wait on the gateway's own ready promise.

/**
 * @param {{
 *   adapter: { setConnectionListener: (listener: (connected: boolean) => void) => void },
 *   onDisconnected?: () => void,
 * }} options
 */
export function createConfigGatewayConnectionListener({ adapter, onDisconnected }) {
  adapter.setConnectionListener((connected) => {
    if (!connected) onDisconnected?.();
  });
}

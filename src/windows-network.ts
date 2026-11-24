import { Environment, Network, UdpSocket } from "@matter/main";

/**
 * Workaround for Windows Winsock SO_REUSEADDR multicast behavior with matter.js UdpMulticastServer:
 *
 * matter.js opens one UDP socket on port 5353 to listen for mDNS and then opens a second UDP socket
 * on port 5353 (via broadcastChannels) purely to send queries. On Windows, binding a second socket
 * to 0.0.0.0:5353 with SO_REUSEADDR breaks multicast/reply delivery to the first listening socket.
 *
 * This wrapper intercepts port-5353 createUdpSocket calls on Windows so broadcast send channels
 * reuse the already-bound listening socket for the same (type, netInterface) pair.
 */
export function installWindowsMdnsFix(env: Environment): void {
  if (process.platform !== "win32") {
    return;
  }

  const network = env.get(Network) as Network & { __winMdnsPatched?: boolean };
  if (network.__winMdnsPatched) {
    return;
  }
  network.__winMdnsPatched = true;

  const originalCreateUdpSocket = network.createUdpSocket.bind(network);
  const sharedMdnsSockets = new Map<string, UdpSocket>();

  network.createUdpSocket = async (options) => {
    if (options.listeningPort !== 5353) {
      return originalCreateUdpSocket(options);
    }

    const key = `${options.type}:${options.netInterface ?? "*"}`;
    const fallbackKey = `${options.type}:*`;
    const existing = sharedMdnsSockets.get(key) ?? sharedMdnsSockets.get(fallbackKey);

    if (existing) {
      // Return a non-closing proxy so evicting UdpMulticastServer.broadcastChannels
      // does not tear down the shared mDNS listener socket.
      return {
        get maxPayloadSize() {
          return existing.maxPayloadSize;
        },
        supports: (type, address) => existing.supports(type, address),
        addMembership: (address) => existing.addMembership(address),
        dropMembership: (address) => existing.dropMembership(address),
        onData: (listener) => existing.onData(listener),
        send: (host, port, data) => existing.send(host, port, data),
        close: async () => {
          // Intentionally a no-op: lifecycle is owned by the primary listener socket.
        },
      } as UdpSocket;
    }

    const socket = await originalCreateUdpSocket(options);
    sharedMdnsSockets.set(key, socket);

    const originalClose = socket.close.bind(socket);
    socket.close = async () => {
      if (sharedMdnsSockets.get(key) === socket) {
        sharedMdnsSockets.delete(key);
      }
      await originalClose();
    };

    return socket;
  };
}

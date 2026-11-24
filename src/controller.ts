import path from "node:path";
import {
  Behavior,
  ClientNode,
  ControllerBehavior,
  Endpoint,
  Environment,
  Logger,
  LogLevel,
  NodeConnectionState,
  ServerNode,
} from "@matter/main";
import { BasicInformationClient } from "@matter/main/behaviors/basic-information";
import { installWindowsMdnsFix } from "./windows-network.js";

export interface ControllerOptions {
  storageDir?: string;
  networkInterface?: string;
  debug?: boolean;
}

export async function createController(options: ControllerOptions = {}): Promise<ServerNode> {
  const storageDir = path.resolve(options.storageDir ?? ".matter-storage");
  const env = Environment.default;

  env.vars.set("storage.path", storageDir);

  if (options.networkInterface) {
    env.vars.set("mdns.networkInterface", options.networkInterface);
  }

  installWindowsMdnsFix(env);

  Logger.level = options.debug ? LogLevel.DEBUG : LogLevel.WARN;

  const controller = await ServerNode.create(
    ServerNode.RootEndpointWithoutGroupcast.with(ControllerBehavior),
    {
      environment: env,
      id: "tapo-controller",
      network: {
        ble: false,
        ipv4: true,
      },
      controller: {
        adminFabricLabel: "Tapo PC Controller",
        ble: false,
      },
      commissioning: {
        enabled: false,
      },
      subscriptions: {
        persistenceEnabled: false,
      },
    },
  );

  await controller.start();
  return controller;
}

export function formatNodeLabel(node: ClientNode): string {
  const basic = node.maybeStateOf(BasicInformationClient);
  const name = basic?.nodeLabel || basic?.productName || "Unknown Device";
  const vendor = basic?.vendorName ? `${basic.vendorName} ` : "";
  const nodeId = node.peerAddress?.nodeId?.toString() ?? "unassigned";
  return `${node.id} (nodeId=${nodeId}, ${vendor}${name})`;
}

export function resolveTargetNode(controller: ServerNode, selector?: string): ClientNode {
  const nodes = controller.peers.commissioned;
  if (nodes.length === 0) {
    throw new Error(
      'No paired Matter devices found. Pair your Tapo P110M first with:\n  npm run pair -- <11-digit-pairing-code>',
    );
  }

  if (!selector) {
    if (nodes.length === 1) {
      return nodes[0];
    }
    const list = nodes.map((n) => `  - ${formatNodeLabel(n)}`).join("\n");
    throw new Error(
      `Multiple paired devices found. Specify one with --node <id>:\n${list}`,
    );
  }

  const match = nodes.find(
    (n) => n.id === selector || n.peerAddress?.nodeId.toString() === selector,
  );
  if (!match) {
    const list = nodes.map((n) => `  - ${formatNodeLabel(n)}`).join("\n");
    throw new Error(`Device "${selector}" not found. Paired devices:\n${list}`);
  }
  return match;
}

export async function waitForNodeReady(
  node: ClientNode,
  timeoutMs = 30_000,
): Promise<void> {
  if (node.lifecycle.isConnected && node.lifecycle.isSeeded) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const check = () => {
      if (node.lifecycle.isConnected && node.lifecycle.isSeeded) {
        cleanup();
        resolve();
      }
    };

    const onStateChange = () => check();
    const onSeeded = () => check();

    const timer = setTimeout(() => {
      cleanup();
      const stateName = NodeConnectionState[node.lifecycle.connectionState] ?? "Unknown";
      reject(
        new Error(
          `Timed out waiting for ${node.id} to connect after ${timeoutMs / 1000}s (state=${stateName}, seeded=${node.lifecycle.isSeeded}).\n` +
            "Check that the plug is powered on, on the same local network, IPv6 is enabled, and try --interface Ethernet if needed.",
        ),
      );
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      node.lifecycle.connectionStateChanged.off(onStateChange);
      node.lifecycle.seeded.off(onSeeded);
    };

    node.lifecycle.connectionStateChanged.on(onStateChange);
    node.lifecycle.seeded.on(onSeeded);
    check();
  });
}

export function getAllEndpoints(node: ClientNode): Endpoint[] {
  const endpoints: Endpoint[] = [node];
  const visit = (ep: Endpoint) => {
    for (const child of ep.parts) {
      endpoints.push(child);
      visit(child);
    }
  };
  visit(node);
  return endpoints;
}

export function findEndpointWithBehavior<T extends Behavior.Type>(
  node: ClientNode,
  behavior: T,
): Endpoint | undefined {
  // Prefer child endpoints (e.g., endpoint 1 or 2) before root endpoint 0.
  const all = getAllEndpoints(node);
  const children = all.filter((ep) => ep !== node);
  for (const ep of children) {
    if (ep.behaviors.has(behavior)) {
      return ep;
    }
  }
  return node.behaviors.has(behavior) ? node : undefined;
}

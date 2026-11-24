import { NodeConnectionState, Seconds, ServerNode, VendorId } from "@matter/main";
import { BasicInformationClient } from "@matter/main/behaviors/basic-information";
import { DescriptorClient } from "@matter/main/behaviors/descriptor";
import { ElectricalEnergyMeasurementClient } from "@matter/main/behaviors/electrical-energy-measurement";
import { ElectricalPowerMeasurementClient } from "@matter/main/behaviors/electrical-power-measurement";
import { OnOffClient } from "@matter/main/behaviors/on-off";
import { ManualPairingCodeCodec, QrPairingCodeCodec } from "@matter/main/types";
import {
  createController,
  findEndpointWithBehavior,
  formatNodeLabel,
  getAllEndpoints,
  resolveTargetNode,
  waitForNodeReady,
} from "./controller.js";
import {
  CsvTelemetryLogger,
  formatTelemetryLine,
  readTelemetrySnapshot,
  subscribeTelemetry,
} from "./telemetry.js";

interface ParsedArgs {
  command: string;
  positional: string[];
  node?: string;
  networkInterface?: string;
  csv?: string;
  force: boolean;
  debug: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  let node: string | undefined;
  let networkInterface: string | undefined = process.env.MATTER_INTERFACE;
  let csv: string | undefined;
  let force = false;
  let debug = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--node" && argv[i + 1]) {
      node = argv[++i];
    } else if (arg.startsWith("--node=") || arg.startsWith("node=")) {
      node = arg.slice(arg.indexOf("=") + 1);
    } else if ((arg === "--interface" || arg === "-i") && argv[i + 1]) {
      networkInterface = argv[++i];
    } else if (arg.startsWith("--interface=") || arg.startsWith("interface=")) {
      networkInterface = arg.slice(arg.indexOf("=") + 1);
    } else if (arg === "--csv" && argv[i + 1]) {
      csv = argv[++i];
    } else if (arg.startsWith("--csv=") || arg.startsWith("csv=")) {
      csv = arg.slice(arg.indexOf("=") + 1);
    } else if (arg === "--force" || arg === "force=true") {
      force = true;
    } else if (arg === "--debug" || arg === "debug=true") {
      debug = true;
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    }
  }

  return {
    command: positional[0] ?? "help",
    positional: positional.slice(1),
    node,
    networkInterface,
    csv,
    force,
    debug,
  };
}

function printUsage(): void {
  console.log(`
Tapo P110M Matter Controller (matter.js)

Commands:
  npm run pair <code>        Commission a plug using its 11-digit code or MT:... QR string
  npm run list               List all paired devices
  npm run inspect            Show endpoints, firmware, and Matter 1.3 energy cluster support
  npm run monitor            Subscribe to live power, energy, and on/off push updates
  npm run on                 Turn the plug ON
  npm run off                Turn the plug OFF
  npm run toggle             Toggle the plug ON/OFF
  npm run unpair             Decommission the plug from this controller

Options (key=value works cleanly in PowerShell and npm; --flag also works with tsx):
  node=<id>                  Select a specific device (optional if only 1 plug is paired)
  interface=<name>           Bind mDNS to a specific network adapter (e.g. interface=Ethernet)
  csv=<path>                 (monitor) Append readings to a CSV file (e.g. csv=readings.csv)
  force=true                 (unpair) Force-delete locally if the plug is unreachable
  debug=true                 Enable verbose Matter protocol logs
`);
}

async function handleDiscover(controller: ServerNode): Promise<void> {
  console.log("Scanning LAN for ANY commissionable Matter devices (_matterc._udp) for 10s...");
  const disc = controller.peers.discover({ timeout: Seconds(10) });
  let found = 0;
  disc.discovered.on((node) => {
    found++;
    const c = node.state.commissioning;
    console.log(
      `  [${found}] ${node.id}: discriminator=${c.discriminator} vendorId=${c.vendorId} productId=${c.productId} name=${c.deviceName ?? "(none)"} mode=${c.commissioningMode} addresses=${JSON.stringify(c.addresses)}`,
    );
  });
  await disc;
  if (found === 0) {
    console.log("\nNo commissionable Matter devices seen via mDNS.");
  }
}

async function handlePair(controller: ServerNode, args: ParsedArgs): Promise<void> {
  const rawCode = args.positional.join("").trim();
  if (!rawCode) {
    throw new Error(
      'Missing pairing code. Usage:\n  npm run pair 1234-567-8901\n  npm run pair "MT:..."',
    );
  }

  let commissionOptions: Parameters<ServerNode["peers"]["commission"]>[0];

  if (rawCode.toUpperCase().startsWith("MT:")) {
    const [decoded] = QrPairingCodeCodec.decode(rawCode);
    console.log(
      `Decoded QR code -> longDiscriminator=${decoded.discriminator}, passcode=${decoded.passcode}`,
    );
    commissionOptions = {
      longDiscriminator: decoded.discriminator,
      passcode: decoded.passcode,
      discriminator: decoded.discriminator,
      vendorId: decoded.vendorId !== undefined ? VendorId(decoded.vendorId) : undefined,
      productId: decoded.productId,
      timeout: Seconds(60),
    };
  } else {
    const cleaned = rawCode.replace(/[\s-]/g, "");
    const decoded = ManualPairingCodeCodec.decode(cleaned);
    console.log(
      `Decoded manual code ${cleaned} -> shortDiscriminator=${decoded.shortDiscriminator}, passcode=${decoded.passcode}`,
    );
    commissionOptions = {
      shortDiscriminator: decoded.shortDiscriminator,
      passcode: decoded.passcode,
      vendorId: decoded.vendorId !== undefined ? VendorId(decoded.vendorId) : undefined,
      productId: decoded.productId,
      timeout: Seconds(60),
    };
  }

  console.log("Discovering and commissioning device over IP (up to 60s)...");
  console.log("(Make sure the 15-minute Matter pairing window is open in the Tapo app.)");

  const node = await controller.peers.commission(commissionOptions);

  console.log(`\nPaired successfully: ${formatNodeLabel(node)}`);
  const basic = node.maybeStateOf(BasicInformationClient);
  if (basic) {
    console.log(
      `  Vendor: ${basic.vendorName} | Product: ${basic.productName} | Firmware: ${basic.softwareVersionString}`,
    );
  }

  const hasPower = Boolean(findEndpointWithBehavior(node, ElectricalPowerMeasurementClient));
  const hasEnergy = Boolean(findEndpointWithBehavior(node, ElectricalEnergyMeasurementClient));
  console.log(`  Matter 1.3 Power Measurement:  ${hasPower ? "YES" : "NO (update Tapo firmware to v1.3.2+)"}`);
  console.log(`  Matter 1.3 Energy Measurement: ${hasEnergy ? "YES" : "NO (update Tapo firmware to v1.3.2+)"}`);
  console.log('\nNext: run "npm run monitor" to stream live power readings!');
}

async function handleList(controller: ServerNode): Promise<void> {
  const nodes = controller.peers.commissioned;
  if (nodes.length === 0) {
    console.log("No paired devices yet. Run: npm run pair -- <11-digit-code>");
    return;
  }

  console.log(`Paired devices (${nodes.length}):`);
  for (const node of nodes) {
    const basic = node.maybeStateOf(BasicInformationClient);
    const state = NodeConnectionState[node.lifecycle.connectionState] ?? "Unknown";
    console.log(`  - ${formatNodeLabel(node)}`);
    console.log(
      `    Firmware: ${basic?.softwareVersionString ?? "unknown"} | State: ${state} | Seeded: ${node.lifecycle.isSeeded}`,
    );
  }
}

async function handleInspect(controller: ServerNode, args: ParsedArgs): Promise<void> {
  const node = resolveTargetNode(controller, args.node);
  console.log(`Connecting to ${formatNodeLabel(node)}...`);
  await waitForNodeReady(node);

  const basic = node.maybeStateOf(BasicInformationClient);
  if (basic) {
    console.log("\nBasic Information:");
    console.log(`  Vendor:           ${basic.vendorName} (0x${basic.vendorId.toString(16)})`);
    console.log(`  Product:          ${basic.productName} (0x${basic.productId.toString(16)})`);
    console.log(`  Hardware Version: ${basic.hardwareVersionString} (${basic.hardwareVersion})`);
    console.log(`  Software Version: ${basic.softwareVersionString} (${basic.softwareVersion})`);
    if (basic.serialNumber) {
      console.log(`  Serial Number:    ${basic.serialNumber}`);
    }
  }

  const jsonSafe = (value: unknown) =>
    JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

  console.log("\nEndpoints & Clusters:");
  for (const ep of getAllEndpoints(node)) {
    const descriptor = ep.maybeStateOf(DescriptorClient);
    const deviceTypes = descriptor?.deviceTypeList
      ?.map((dt) => `0x${dt.deviceType.toString(16)} (rev ${dt.revision})`)
      .join(", ");
    const behaviors = Object.keys(ep.behaviors.supported);
    console.log(`  Endpoint ${ep.number}${deviceTypes ? ` [${deviceTypes}]` : ""}:`);
    console.log(`    Behaviors: ${behaviors.join(", ") || "(none)"}`);

    // For functional endpoints (e.g., Endpoint 1), dump exact device-reported globals, features, and attributes.
    if (ep.number !== 0) {
      for (const name of behaviors) {
        if (name === "descriptor") continue;
        const globals = ep.maybeGlobalsOf(name);
        const features = ep.maybeFeaturesOf(name);
        const state = ep.maybeStateOf(name);
        if (!globals && !state) continue;

        console.log(`\n    Cluster "${name}":`);
        if (globals) {
          console.log(`      revision:            ${globals.clusterRevision}`);
          console.log(`      attributeList (IDs): ${jsonSafe(globals.attributeList)}`);
          console.log(`      acceptedCommands:    ${jsonSafe(globals.acceptedCommandList)}`);
        }
        if (features) {
          const enabled = Object.entries(features)
            .filter(([, on]) => on)
            .map(([k]) => k);
          console.log(`      enabled features:    ${enabled.length ? enabled.join(", ") : "(none)"}`);
        }
        if (state) {
          console.log("      live attributes:");
          for (const [attr, val] of Object.entries(state)) {
            if (val !== undefined) {
              console.log(`        - ${attr}: ${jsonSafe(val)}`);
            }
          }
        }
      }
    }
  }

  const powerEp = findEndpointWithBehavior(node, ElectricalPowerMeasurementClient);
  const energyEp = findEndpointWithBehavior(node, ElectricalEnergyMeasurementClient);
  console.log("\nEnergy Monitoring Check:");
  console.log(
    `  ElectricalPowerMeasurement:  ${powerEp ? `Endpoint ${powerEp.number} (supported)` : "NOT FOUND (check Tapo firmware v1.3.2+)"}`,
  );
  console.log(
    `  ElectricalEnergyMeasurement: ${energyEp ? `Endpoint ${energyEp.number} (supported)` : "NOT FOUND (check Tapo firmware v1.3.2+)"}`,
  );

  const snapshot = readTelemetrySnapshot(node);
  console.log(`\nCurrent Reading:\n  ${formatTelemetryLine(snapshot)}`);
}

async function handleSwitch(
  controller: ServerNode,
  args: ParsedArgs,
  action: "on" | "off" | "toggle",
): Promise<void> {
  const node = resolveTargetNode(controller, args.node);
  console.log(`Connecting to ${formatNodeLabel(node)}...`);
  await waitForNodeReady(node);

  const onOffEp = findEndpointWithBehavior(node, OnOffClient);
  if (!onOffEp) {
    throw new Error(`No OnOff cluster found on ${node.id}.`);
  }

  const commands = onOffEp.commandsOf(OnOffClient);
  if (action === "on") {
    await commands.on();
  } else if (action === "off") {
    await commands.off();
  } else {
    await commands.toggle();
  }

  const state = await onOffEp.getStateOf(OnOffClient, ["onOff"]);
  console.log(`Plug is now: ${state.onOff ? "ON" : "OFF"}`);
}

async function handleMonitor(controller: ServerNode, args: ParsedArgs): Promise<void> {
  const node = resolveTargetNode(controller, args.node);
  console.log(`Connecting to ${formatNodeLabel(node)}...`);
  await waitForNodeReady(node);

  const powerEp = findEndpointWithBehavior(node, ElectricalPowerMeasurementClient);
  const energyEp = findEndpointWithBehavior(node, ElectricalEnergyMeasurementClient);
  if (!powerEp && !energyEp) {
    console.warn(
      "\nWarning: Neither ElectricalPowerMeasurement nor ElectricalEnergyMeasurement was found on this plug.\n" +
        "If you're on older Tapo P110M firmware, update to v1.3.2+ in the Tapo app for Matter 1.3 energy data.\n" +
        "Continuing to monitor On/Off state...\n",
    );
  }

  const csvLogger = args.csv ? new CsvTelemetryLogger(args.csv) : undefined;
  if (csvLogger) {
    console.log(`Logging readings to CSV: ${args.csv}`);
  }

  const initial = readTelemetrySnapshot(node);
  console.log("\nSubscribed! Waiting for push updates from the plug (Ctrl+C to stop):\n");
  console.log(formatTelemetryLine(initial, "initial"));
  csvLogger?.append(initial, "initial");

  const unsubscribe = subscribeTelemetry(node, (snapshot, reason) => {
    console.log(formatTelemetryLine(snapshot, reason));
    csvLogger?.append(snapshot, reason);
  });

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      console.log("\nStopping monitor...");
      unsubscribe();
      resolve();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function handleUnpair(controller: ServerNode, args: ParsedArgs): Promise<void> {
  const node = resolveTargetNode(controller, args.node);
  console.log(`Unpairing ${formatNodeLabel(node)}...`);
  if (args.force) {
    await node.delete();
    console.log("Force-removed node from local storage.");
    return;
  }

  await waitForNodeReady(node, 15_000);
  await node.decommission();
  console.log("Decommissioned cleanly from plug and local storage.");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "help" || args.command === "--help" || args.command === "-h") {
    printUsage();
    return;
  }

  const controller = await createController({
    networkInterface: args.networkInterface,
    debug: args.debug,
  });

  try {
    switch (args.command) {
      case "discover":
        await handleDiscover(controller);
        break;
      case "pair":
        await handlePair(controller, args);
        break;
      case "list":
        await handleList(controller);
        break;
      case "inspect":
        await handleInspect(controller, args);
        break;
      case "monitor":
        await handleMonitor(controller, args);
        break;
      case "on":
      case "off":
      case "toggle":
        await handleSwitch(controller, args, args.command);
        break;
      case "unpair":
        await handleUnpair(controller, args);
        break;
      default:
        console.error(`Unknown command: "${args.command}"`);
        printUsage();
        process.exitCode = 1;
    }
  } finally {
    await controller.close();
  }
}

main().catch((err) => {
  console.error("\nError:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

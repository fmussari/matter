import fs from "node:fs";
import path from "node:path";
import { ClientNode, NodeConnectionState, Observable } from "@matter/main";
import { ElectricalEnergyMeasurementClient } from "@matter/main/behaviors/electrical-energy-measurement";
import { ElectricalPowerMeasurementClient } from "@matter/main/behaviors/electrical-power-measurement";
import { OnOffClient } from "@matter/main/behaviors/on-off";
import { findEndpointWithBehavior } from "./controller.js";

const CARACAS_TIMEZONE = "America/Caracas";
const CARACAS_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: CARACAS_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/**
 * Formats a Date as an ISO-8601 timestamp in Caracas time (America/Caracas, UTC-04:00),
 * e.g. "2026-11-22T19:29:43-04:00". Works regardless of host OS timezone.
 */
export function formatCaracasTimestamp(date = new Date()): string {
  const parts = Object.fromEntries(
    CARACAS_FORMATTER.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}-04:00`;
}

export interface PlugTelemetry {
  timestamp: string;
  onOff?: boolean;
  activePowerW?: number | null;
  voltageV?: number | null;
  currentA?: number | null;
  apparentPowerVA?: number | null;
  reactivePowerVAR?: number | null;
  powerFactor?: number | null;
  cumulativeEnergyKwh?: number | null;
  periodicEnergyWh?: number | null;
}

function toNumber(val: number | bigint | null | undefined): number | null | undefined {
  if (val === undefined || val === null) {
    return val;
  }
  return typeof val === "bigint" ? Number(val) : val;
}

function scale(val: number | bigint | null | undefined, divisor: number): number | null | undefined {
  const num = toNumber(val);
  if (num === undefined || num === null) {
    return num;
  }
  return num / divisor;
}

export function readTelemetrySnapshot(node: ClientNode): PlugTelemetry {
  const snapshot: PlugTelemetry = {
    timestamp: formatCaracasTimestamp(),
  };

  const onOffEp = findEndpointWithBehavior(node, OnOffClient);
  if (onOffEp) {
    const state = onOffEp.maybeStateOf(OnOffClient);
    if (state) {
      snapshot.onOff = state.onOff;
    }
  }

  const powerEp = findEndpointWithBehavior(node, ElectricalPowerMeasurementClient);
  if (powerEp) {
    const state = powerEp.maybeStateOf(ElectricalPowerMeasurementClient);
    if (state) {
      // Matter ElectricalPowerMeasurement units: mW, mV, mA, mVA, mVAR, powerFactor in 1/100 % (-10000..10000)
      snapshot.activePowerW = scale(state.activePower, 1_000);
      snapshot.voltageV = scale(state.rmsVoltage ?? state.voltage, 1_000);
      snapshot.currentA = scale(state.rmsCurrent ?? state.activeCurrent, 1_000);
      snapshot.apparentPowerVA = scale(state.apparentPower, 1_000);
      snapshot.reactivePowerVAR = scale(state.reactivePower, 1_000);
      snapshot.powerFactor = scale(state.powerFactor, 10_000);
    }
  }

  const energyEp = findEndpointWithBehavior(node, ElectricalEnergyMeasurementClient);
  if (energyEp) {
    const state = energyEp.maybeStateOf(ElectricalEnergyMeasurementClient);
    if (state) {
      // Matter ElectricalEnergyMeasurement units: mWh
      snapshot.cumulativeEnergyKwh = scale(state.cumulativeEnergyImported?.energy, 1_000_000);
      snapshot.periodicEnergyWh = scale(state.periodicEnergyImported?.energy, 1_000);
    }
  }

  return snapshot;
}

export function formatTelemetryLine(t: PlugTelemetry, reason?: string): string {
  const displayDatetime = t.timestamp.slice(0, 19).replace("T", " ");
  const parts: string[] = [`[${displayDatetime}]`];

  if (t.onOff !== undefined) {
    parts.push(t.onOff ? "ON " : "OFF");
  }
  if (t.activePowerW !== undefined && t.activePowerW !== null) {
    parts.push(`${t.activePowerW.toFixed(2)} W`);
  }
  if (t.voltageV !== undefined && t.voltageV !== null) {
    parts.push(`${t.voltageV.toFixed(1)} V`);
  }
  if (t.currentA !== undefined && t.currentA !== null) {
    parts.push(`${t.currentA.toFixed(3)} A`);
  }
  if (t.powerFactor !== undefined && t.powerFactor !== null) {
    parts.push(`PF ${t.powerFactor.toFixed(2)}`);
  }
  if (t.cumulativeEnergyKwh !== undefined && t.cumulativeEnergyKwh !== null) {
    parts.push(`Total ${t.cumulativeEnergyKwh.toFixed(4)} kWh`);
  }
  if (t.periodicEnergyWh !== undefined && t.periodicEnergyWh !== null) {
    parts.push(`Period ${t.periodicEnergyWh.toFixed(3)} Wh`);
  }
  if (reason) {
    parts.push(`(${reason})`);
  }
  return parts.join(" | ");
}

const CSV_HEADER =
  "date,ccs_time,event,onOff,activePowerW,voltageV,currentA,cumulativeEnergyKwh,periodicEnergyWh";

export class CsvTelemetryLogger {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    if (!fs.existsSync(this.filePath)) {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, `${CSV_HEADER}\n`, "utf8");
    } else {
      const firstLine = fs.readFileSync(this.filePath, "utf8").split(/\r?\n/, 1)[0];
      if (firstLine && firstLine !== CSV_HEADER) {
        console.warn(
          `Warning: existing CSV "${this.filePath}" has a different header:\n` +
            `  existing: ${firstLine}\n` +
            `  expected: ${CSV_HEADER}\n` +
            "Consider using a new CSV filename so columns stay aligned.",
        );
      }
    }
  }

  append(t: PlugTelemetry, event = ""): void {
    const cell = (v: number | boolean | string | null | undefined) =>
      v === undefined || v === null ? "" : String(v);
    const date = t.timestamp.slice(0, 10);
    const ccsTime = t.timestamp.slice(11, 19);
    const row = [
      date,
      ccsTime,
      cell(event),
      cell(t.onOff),
      cell(t.activePowerW),
      cell(t.voltageV),
      cell(t.currentA),
      cell(t.cumulativeEnergyKwh),
      cell(t.periodicEnergyWh),
    ].join(",");
    fs.appendFileSync(this.filePath, `${row}\n`, "utf8");
  }
}

export function subscribeTelemetry(
  node: ClientNode,
  onUpdate: (snapshot: PlugTelemetry, reason: string) => void,
): () => void {
  const cleanups: Array<() => void> = [];

  const bind = (
    obs: Observable<any[], any> | undefined,
    reason: string,
  ) => {
    if (!obs) return;
    const handler = () => {
      onUpdate(readTelemetrySnapshot(node), reason);
    };
    obs.on(handler);
    cleanups.push(() => obs.off(handler));
  };

  const onOffEp = findEndpointWithBehavior(node, OnOffClient);
  if (onOffEp) {
    const events = onOffEp.eventsOf(OnOffClient);
    bind(events.onOff$Changed, "onOff");
  }

  const powerEp = findEndpointWithBehavior(node, ElectricalPowerMeasurementClient);
  if (powerEp) {
    const events = powerEp.eventsOf(ElectricalPowerMeasurementClient);
    bind(events.activePower$Changed, "activePower");
    bind(events.rmsVoltage$Changed, "rmsVoltage");
    bind(events.voltage$Changed, "voltage");
    bind(events.rmsCurrent$Changed, "rmsCurrent");
    bind(events.activeCurrent$Changed, "activeCurrent");
    bind(events.apparentPower$Changed, "apparentPower");
    bind(events.powerFactor$Changed, "powerFactor");
  }

  const energyEp = findEndpointWithBehavior(node, ElectricalEnergyMeasurementClient);
  if (energyEp) {
    const events = energyEp.eventsOf(ElectricalEnergyMeasurementClient);
    bind(events.cumulativeEnergyImported$Changed, "cumulativeEnergyImported");
    bind(events.periodicEnergyImported$Changed, "periodicEnergyImported");
  }

  const onConnChange = (state: NodeConnectionState) => {
    const label = NodeConnectionState[state] ?? String(state);
    const displayDatetime = formatCaracasTimestamp().slice(0, 19).replace("T", " ");
    console.log(`[${displayDatetime}] Connection state -> ${label}`);
  };
  node.lifecycle.connectionStateChanged.on(onConnChange);
  cleanups.push(() => node.lifecycle.connectionStateChanged.off(onConnChange));

  return () => {
    for (const fn of cleanups) {
      fn();
    }
  };
}

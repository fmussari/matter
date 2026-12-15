# Tapo P110M Matter Controller

A lightweight Node.js / TypeScript Matter controller built on `@matter/main` (`matter.js`) to pair, control, and stream push-based power/energy measurements from a **TP-Link Tapo P110M** smart plug natively on Windows.

## Prerequisites

1. **Tapo P110M on 2.4 GHz Wi-Fi** (set up in the Tapo mobile app).
2. **Firmware v1.3.2+** (in Tapo app: Plug → **Device Settings** → **Firmware Update**) to unlock Matter 1.3 `ElectricalPowerMeasurement` and `ElectricalEnergyMeasurement` clusters.
3. **Same local network with IPv6 enabled** on your Windows PC.

## Quick Start

### 1. Pair your Tapo P110M
In the Tapo app, open your plug → **Device Settings (gear icon)** → **Matter Setup Code** to open a 15-minute pairing window and get an 11-digit code. Then run:

```powershell
npm run pair 1234-567-8901
```

*(Dashes/spaces are stripped automatically. You can also pass a full `MT:...` QR payload. Credentials are persisted in `.matter-storage/`, so you only pair once.)*

### 2. Inspect Supported Clusters & Firmware
Confirm your plug is reachable and exposes Matter 1.3 energy clusters:

```powershell
npm run inspect
```

### 3. Stream Live Power & Energy Readings (Push Subscriptions)
Runs a persistent Matter session and prints updates as the plug pushes them:

```powershell
npm run monitor
```

To also log every reading to a CSV file:

```powershell
npm run monitor csv=readings.csv
```

### 4. Switch Control & Device Management

```powershell
npm run on
npm run off
npm run toggle
npm run list
npm run unpair
```

## Charging Dashboards (D3.js)

The `charts/` folder contains browser-based D3.js dashboards that read the raw smart-plug CSVs (`data/*-readings.csv`) and phone battery app exports (`data/*-battery_history.csv`) directly—no preprocessing or file merging required.

### How to View Them

Browsers block loading local CSV files over `file://`, so start the included zero-dependency local server (`charts/serve.mjs`):

```powershell
npm run charts
```

Then open **http://127.0.0.1:5173** in your browser (it redirects directly to the main dashboard). Press `Ctrl+C` to stop.

*(To use a different port in PowerShell: `$env:PORT = 8080; npm run charts`.)*

### Available Pages

| Page | URL | What It Shows |
|---|---|---|
| **Main Dashboard** (`charts/step3-interactive.html`) | `/charts/step3-interactive.html` | Interactive dual-axis charts (**Active Power (W)** vs. **Battery Level (%)**) for all logged phone charging sessions: **Tecno Spark 40C** (Nov 23, Nov 26), **Poco X6** (Nov 23, Nov 25, Nov 27), and **Xiaomi 12 Pro** (Nov 23, Nov 25). Includes compact KPI cards (**Window**, **Peak**, **Integrated Energy**, **Tapo Shutoff**), Start & 100% milestone lines, rollover crosshair/tooltips, +5 min post-100% tail trimming on long sessions, and live **Tapo auto-off threshold** controls (`< W` for `N min`) showing the shaded confirmation window and predicted shutoff point. |
| **Xiaomi 12 Pro Compare** (`charts/xiaomi-12-pro-compare.html`) | `/charts/xiaomi-12-pro-compare.html` | Multi-day comparison of **Xiaomi 12 Pro** sessions (**Nov 22**, **Nov 23**, and **Nov 25**) aligned to `t = 0 min` when charging starts (idle lead-in trimmed). Shows summary cards, a 3-curve **Power (W)** overlay, and a **Battery Level (%)** comparison for Nov 23 vs. Nov 25 with rollover tooltips. |
| **Step 1: Power Only** (`charts/step1-power.html`) | `/charts/step1-power.html` | Minimal, commented D3.js starter plotting `activePowerW` over time from a single CSV. |
| **Step 2: Power + Battery** (`charts/step2-power-and-battery.html`) | `/charts/step2-power-and-battery.html` | Commented D3.js progression adding a second CSV (`Promise.all`), right-hand Battery % axis, and Start / 100% vertical milestone lines. |

## Windows Networking Tips

* **Bind to a specific network adapter** (helpful if `vEthernet (WSL)` or VPN adapters interfere with mDNS):
  ```powershell
  npm run pair 1234-567-8901 interface=Ethernet
  ```
  Or set it once for your PowerShell session:
  ```powershell
  $env:MATTER_INTERFACE = "Ethernet"
  ```
* **Verbose diagnostics**: Add `debug=true` to any command to inspect Matter discovery and session logs:
  ```powershell
  npm run inspect debug=true
  ```
* **Windows Firewall**: If prompted on first run, allow Node.js on your **Private** network so mDNS (UDP 5353) and Matter UDP traffic can pass.

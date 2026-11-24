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

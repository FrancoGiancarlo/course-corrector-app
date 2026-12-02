# Course Corrector Web App

This repository contains the touchscreen web dashboard for the Course Corrector golf training system.

The product concept combines:

- A motion-sensing golf club
- An embedded computing device with a touchscreen display
- An external high-speed camera with vision processing
- A coaching dashboard for swing feedback, strike location, and session insights

## What this app now emphasizes

- Live session readiness across hardware components
- Club-face impact heatmap visualization
- Swing performance metrics that feel useful at a glance
- Actionable coaching prompts instead of filler UI
- A more polished, premium training-bay presentation

## Development

```bash
npm install
npm run dev
```

Vite serves the app at `https://localhost:5173/` and prints HTTPS network URLs
for access from devices on the same network. If port 5173 is busy, use the port
printed in the terminal. React and Tailwind remain enabled.

The `@vitejs/plugin-basic-ssl` plugin generates a self-signed development
certificate. Your browser will show a certificate warning; proceed only for
your own local development server. See the
[plugin documentation](https://github.com/vitejs/vite-plugin-basic-ssl).

Browser storage is separate for HTTP and HTTPS origins, so recordings saved
under the old HTTP URL will not appear in the HTTPS library. They remain stored
under the original origin.

## Build

```bash
npm run build
```

## ESP32 Bluetooth

The **Smart club** panel targets `CourseCorrector_RTOS_Rebuild` on the ESP32-S3.
Open Chrome or Edge on localhost or HTTPS, start the camera, then connect the
ESP32. The app discovers telemetry, events, archive control and archive data,
recovers any outstanding completed archive, and verifies archive-only mode before
showing Ready. Every reconnect explicitly restores this mode. Initialization
errors offer retry and an explicit legacy-streaming option; fallback is never
silent and cannot bypass an outstanding archive.

SWING_START starts an independent five-second video using the existing camera
stream. The firmware captures two seconds of 200 Hz snapshots locally (400
expected), while idle notifications remain approximately 10 Hz. After END, the
app retrieves and validates the archive in serialized pages, commits raw and
decoded measurements to IndexedDB, and only then acknowledges the archive.
Metadata polling recovers lost events; a missing START produces a sensor-only
session with unknown browser start timing. Overlapping automatic recordings
preserve the earlier video and label the next session sensor-only.

The app opens in **Practice**, with connection controls, live preview, and swing
results. **Swing Library** contains automatic swing recordings and saved session
videos. **Diagnostics** contains Bluetooth telemetry, camera
and tracking metrics, and per-swing acquisition, validity, transfer, and
acknowledgment details. Switching tabs keeps the camera and recording running.
The Automatic swing recording panel retains archive sessions, including
sensor-only sessions and video Blobs, after reload. Export sensor CSV, metadata
JSON, and original 60-byte binary frames from **Diagnostics → Swing capture
diagnostics**; play and download automatic swing videos in **Swing Library**. Archive sessions
use a separate IndexedDB store from the existing ten-slot manual video library.
A 390/400 capture recovered in full is 97.5% acquisition, 100% retrieval and 97.5%
end-to-end completeness. Missing samples are never synthesized.

This checkout has no Node.js backend: Node runs Vite and tests. No server upload,
firmware change, dependency, swing-speed algorithm or impact estimator was added.
Camera preview, MediaPipe and the existing simulated metrics/heatmap remain.
See [Bluetooth integration and hardware validation](docs/bluetooth.md) for the
verified protocol, implementation file list and limitations. Important recordings
should be exported; clearing browser data removes IndexedDB records.

## Accelerometer compatibility

The GUI supports legacy 100 counts/g and v5 50 counts/g telemetry using each
packet's `0x10` scale flag. v5's ±400 g configuration remains BLE protocol v1.
Diagnostics includes live acceleration, magnitude in g/m/s², validity, encoding
and MCU timestamp, plus each swing's peak and valid/unavailable sample counts.
Peaks include gravity and are acceleration, not swing speed. CSV/JSON exports
retain these measurements; legacy and v5 sessions can coexist in saved history.
See [BLE decoding and integrity](docs/bluetooth.md#decoding-and-integrity).

## Strike snapshots

The live Impact map displays only the latest strike. **Recent swings → View all**
shows individual strike snapshot cards, newest first, with the original impact
position, timestamp, club speed, face angle, offset, and consistency for each shot.
These records are saved in browser local storage and survive reloads; later
strikes do not alter older snapshots. Reset session clears this history along
with the video and automatic session libraries.

## Video recording benchmark

Start Camera, then select **Record 8s test**. A three-second countdown lets you get
into position before eight seconds of video are recorded and saved automatically.
**Stop & save** finishes early; stopping the camera also saves an active recording.
Cancelling during the countdown does not create a clip. This test works even when
the pose model is unavailable and does not depend on impact detection.

Open **Recent swings → View all** to play, download, or delete saved videos.
Recordings use IndexedDB and survive reloads in the same browser and site origin.
The library holds up to **10 videos**, with a **25 MB per-clip limit**; when full,
delete a video before recording another. Existing recordings are never automatically
replaced. **Reset session** asks for confirmation, then permanently clears saved
videos, automatic swing sessions (including sensor data and videos), and simulated
metrics for the current browser/site origin. It discards active recordings,
disconnects the camera and smart club, and returns to Practice with a blank slate.
Download anything you want to keep before resetting. This does not erase an
unacknowledged archive still on the ESP32; reconnecting can recover that archive.

The browser chooses a supported WebM or MP4 format. New manual and automatic
recordings save a timestamped MediaPipe pose timeline alongside the camera video.
Library playback draws the skeleton and shows hip drift and shoulder tilt at the
current playback position, including when paused or seeking. These use the same
normalized-image calculations as the live preview: hip midpoint offset from the
image center (%) and shoulder-line angle (degrees). Missing tracking shows no
estimate; older clips without pose data remain playable.
**Download pose data** exports the landmarks and metrics as JSON. **Download video**
exports the original camera video without audio or a burned-in overlay; keep both
downloads to preserve the measurements. Recording tests have no impact measurements;
the separate simulated swing data remains a UI demo.
No server upload is performed. Browser cleanup, clearing site data, and private
browsing can remove local recordings, so download important clips. If a storage
write fails, the current clip remains in memory for download or retry until you
leave the page or discard it.

Run `npm test`, `npm run lint`, and `npm run build` for the standard checks.
The optional Firefox integration check uses a fake camera and verifies actual
recording/playback, download, reload persistence, capacity, deletion, and failed-save
recovery. Install its tools in the ignored local folder (PowerShell):

```powershell
npm install --prefix .camera-check.local --no-save --package-lock=false playwright
$env:PLAYWRIGHT_BROWSERS_PATH = "$PWD/.camera-check.local/browsers"
node .camera-check.local/node_modules/playwright/cli.js install firefox
npm run build
node tests/video-browser.mjs
```

With system Chrome installed, `node tests/pose-video-browser.mjs` checks pose
capture, persistence, playback/seeking, tracking gaps, JSON download, fullscreen,
and mobile layout using deterministic inference and real video recording.
`node tests/bluetooth-browser.mjs` also verifies pose retention through automatic
swing capture, metadata export and library playback after reload with mocked GATT.

# ESP32-S3 automatic swing recording

The GUI targets **CourseCorrector-ESP32** running the updated
`CourseCorrector_Swing_BLE` firmware. No legacy profiles, command writes or
simulated sensor fallback are used.

The protocol was verified directly against these local firmware files:

- `C:/Users/gianf/OneDrive/Documents/CourseCorrectorEmbedded/CourseCorrector_Swing_BLE/TelemetryProtocol.h`
- `SwingDetector.h` and `CourseCorrector_Swing_BLE.ino` in the same directory

The Arduino files were read without modification. No firmware changes are
required by this integration. This repository is a React/Vite frontend with
Node.js development/test tooling; no new backend or dependencies were added.

## Physical PCB validation

1. Run `npm run dev`; open the localhost URL in Chrome or Edge on Windows
   with Bluetooth enabled. Hosted deployments need HTTPS.
2. Power the flashed ESP32-S3 and open Serial Monitor at 115200 baud if desired.
   Keep other BLE clients disconnected.
3. Click **Start Camera** and verify live preview. Pose tracking can continue,
   but recording also works if the pose model is unavailable.
4. Click **Connect ESP32** and select **CourseCorrector-ESP32**. Both telemetry
   and swing-event notifications must subscribe successfully before swinging.
5. Confirm idle telemetry at about 10 Hz. **Measured live ADC rate** is
   independent of the browser's **Received BLE telemetry rate**.
6. Hold the club stationary for at least 0.5 seconds, then perform a swing with
   enough motion to trigger the firmware. The provisional detector is based on
   angular speed/travel, not a validated backswing classifier.
7. Check that the session ID agrees with Serial Monitor's `SWING_START`.
   Sensor collection targets 2 seconds, 200 Hz and 400 snapshots. At
   `SWING_END`, inspect firmware queued/dropped counts.
8. Confirm video continues until approximately 5 seconds after START receipt.
   Play it in the session panel or **Recent swings → View all**. Download
   sensor CSV and metadata JSON.
9. Check 400 received / 400 expected / 0 missing under ideal conditions.
   Lower counts are retained and flagged, not padded or interpolated.
10. Hold still and repeat. The app automatically returns to Ready; the firmware
    independently decides when it is armed. Try another swing while the first
    video is still recording; each gets its own video and data.
11. Test disconnecting during acquisition, a missing camera, and a full video
    library. Partial data must remain exportable and errors must be visible.
12. Reload after a successful save and verify the video's CSV still contains
    its measurements. Browser data is scoped to this origin/profile.

Hardware delivery and sustainable radio throughput must be checked on the PCB.
Browser tests use simulated GATT, not a physical BLE connection.

## Verified GATT and wire layout

| Characteristic | UUID | Property |
| --- | --- | --- |
| Service | `a9081000-17c4-4e70-8c24-174219c76510` | Advertised primary service |
| Telemetry | `a9081001-17c4-4e70-8c24-174219c76510` | Notify |
| Swing events | `a9081002-17c4-4e70-8c24-174219c76510` | Notify |

All notifications are exactly **20 bytes**, little-endian. Telemetry consists
of three notifications sharing a uint16 sequence and validity flags.

| Telemetry offset | Meaning |
| --- | --- |
| 0 | `0x11` ADC, `0x12` motion, `0x13` measured ADC rate (v1 high nibble) |
| 1 | Validity: bit 0 ADC, bit 1 acceleration, bit 2 gyro, bit 3 measured rate; upper bits zero |
| 2–3 | uint16 sequence, wrapping at 65535 |
| ADC: 4–19 | Eight signed int16 raw ADC codes |
| Motion: 4–7 | uint32 MCU uptime milliseconds |
| Motion: 8, 10, 12 | Signed int16 acceleration X/Y/Z, divided by 100 for g |
| Motion: 14, 16, 18 | Signed int16 gyro X/Y/Z, divided by 10 for degrees/second |
| Rate: 4, 8, 12, 16 | uint32 measured SPS/channel, valid frames, failed frames, measurement age ms |

AIN1–AIN8 map to **Strain7, Strain8, Strain5, Strain6, Strain3, Strain4,
Strain1, Strain2**. Approximate voltage is `raw × 5 / 32768` for nominal ±5 V.
It is not calibrated strain or force.

The firmware now updates the rate packet from a live ~1-second acquisition
window. The internal `benchmark` property is retained for decoder compatibility;
the GUI labels it as measured live ADC rate.

| Event offset | SWING_START | SWING_END |
| --- | --- | --- |
| 0 | `0x11` | `0x12` |
| 1–3 | Reserved, must be zero | Reserved, must be zero |
| 4–7 | uint32 swing ID | Same ID |
| 8–11 | uint32 MCU start uptime ms | MCU end uptime ms |
| 12–15 | uint32 sensor duration ms (2000) | Successfully queued snapshots |
| 16–19 | uint32 target snapshot Hz (200) | Missed slots / queue drops |

Events do **not** contain a sequence number. Session IDs are unique only within
a boot; the app adds a UUID and a connection generation for persistent identity.

## Acquisition and session architecture

- `bluetoothService.js` owns sequential GATT subscription, strict decoding,
  complete snapshot assembly, connection cleanup and immediate telemetry/event
  listeners. UI snapshots publish at 10 Hz; every complete sample reaches the
  recorder without waiting for React.
- `src/swingRecorder.js` owns mutable measurement buffers and lifecycle state.
  `src/useSwingRecorder.js` connects it to React and the existing camera/library.
- `src/swingVideoCapture.js` starts MediaRecorder synchronously on START, cloning
  video tracks from the existing preview stream. It never calls getUserMedia,
  stops only its own tracks and runs its own 5000 ms timer.
- `src/SwingRecorderPanel.jsx` shows progress, losses and sessions. The existing
  `SwingVideo` component handles playable object URLs and revokes them on cleanup.
- `src/swingExport.js` provides measurement CSV and metadata JSON. Validity flags,
  raw ADC codes, sensor units, MCU times and browser receipt timestamps are retained.
- Completed videos and full session measurements share one existing IndexedDB
  video-library entry. The library still has 10 slots and a 25 MB video limit.
  If saving fails, or there is no video, data stays in memory for download.
  Export those sessions before leaving; they are not durable until saved.

States are DISCONNECTED, READY, RECORDING_SENSORS_AND_VIDEO, RECORDING_VIDEO,
PROCESSING, COMPLETE and ERROR. Completed session results remain visible after
the overall state returns to Ready. Ready means the app can accept another
event, not that the firmware has confirmed stationary rearming.

Each START creates a separate video, so a subsequent swing can overlap an older
video. A new START while an earlier sensor session has no END marks that earlier
sensor session incomplete while preserving its video. Duplicate START/END
events do not reset recordings. Orphan END events are reported without creating
invented sensor data.

## Integrity, loss and timing

- Three packet parts must match sequence and flags. Wrong size/header/flags are
  rejected; duplicate parts and stale sequences are ignored. uint16 sequence
  and uint32 uptime arithmetic support rollover.
- Telemetry has no swing ID. Membership is inferred from connection generation,
  event boundaries and the half-open MCU time window
  `[start, start + requested sensor duration)`.
- A bounded recent buffer (up to 512 complete snapshots) handles telemetry
  arriving just before START callbacks. END allows 250 ms for late callbacks,
  then freezes sensor data. Video is unaffected.
- Missing END times out after the requested duration plus 5 seconds. A disconnect
  closes sensor collection immediately and lets the independent video finish.
  Reconnect requires a click and resets transport assembly/connection identity.
- Expected count is `durationMs × targetHz / 1000` (400). Final missing count is
  `max(0, expected − received)`; queued-but-not-received is
  `max(0, firmwareQueued − received)`. Firmware missed counts are separate.
  Sequence gaps identify interior loss; without a first-slot sequence in START,
  exact sequence IDs of leading/trailing missing slots cannot be proven.
- Invalid sensor fields remain null/blank according to their validity bits, and
  sessions with unavailable ADC/accel/gyro data are flagged for review.
- Live receive Hz counts complete snapshots arriving in a rolling second.
  Session receive Hz is `(N − 1) / browser arrival span`; effective sensor-window
  Hz is `N / requested MCU duration`. These differ when BLE is backlogged.
- MCU and browser clocks are not synchronized. Store MCU start/end/measurement
  uptime, browser Unix receipt time and monotonic receipt time independently.
  Video metadata stores request time, recorder.start call time, start-event
  delivery time, stop request and encoder completion. Start-event delivery
  is not asserted to be the first encoded frame timestamp.
- Browser timers/encoding are approximate and can be delayed in a background tab.
  The 5-second video is timed from the recording request, not the sensor END.
- Current firmware supports one BLE subscriber and supplies unacknowledged
  notifications. Lost START cannot be reconstructed; lost END is explicitly
  incomplete. No firmware protocol changes were made.
- Session requests over 60 seconds or 20,000 expected snapshots are rejected
  visibly to bound unsupported/malformed requests.
- The 200 Hz diagnostic snapshots are not continuous high-speed ADC waveforms.
  No speed, impact, heatmap or pose synchronization algorithms were added.
  Existing camera, MediaPipe, manual recording and simulated impact UI remain.

## Checks and troubleshooting

`npm test` covers golden event bytes, snapshot parsing/rollover, subscription
cleanup, 400-sample sessions, duplicates, delayed/lost END, overlapping videos,
disconnects, unavailable sensors/camera, full storage, exports and timer cleanup.
`npm run lint` and `npm run build` check integration.

`node tests/bluetooth-browser.mjs` uses the existing ignored local Playwright
installation and system Chrome: simulated GATT plus Chrome's test camera with
real MediaRecorder, playback, downloads and IndexedDB reload checks.
`node tests/video-browser.mjs` exercises the existing manual-recording flow.

An empty chooser usually means the service is not advertising or another client
is connected. Discovery errors require all three current UUIDs/characteristics;
older telemetry-only firmware is intentionally rejected. Clear site Bluetooth
permission and power-cycle after a GATT layout change if discovery remains stale.
If connected but stalled, inspect serial logs and packet counters. No request,
start or stop command exists in this protocol.

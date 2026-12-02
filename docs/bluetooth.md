# FreeRTOS archive integration

## Verified source and architecture

Protocol source: `C:/Users/gianf/OneDrive/Documents/CourseCorrectorEmbedded/CourseCorrector_RTOS_Rebuild/`.
Read `CourseCorrector_RTOS_Rebuild.ino`, `RtosProtocol.h`, `TelemetryProtocol.h`,
`SwingDetector.h`, `AdcTypes.h`, and `README.md`. Arduino sources are unchanged.
No required firmware changes or wire-format incompatibilities were identified.
This repository contains a React/Vite frontend and Node development/test tooling,
not a Node storage backend. The integration uses IndexedDB.

New production files:

- `src/telemetryDecoder.js`: existing 20-byte packet decoder, assembler, strain
  mapping and event decoder extracted from the Bluetooth service.
- `src/archiveService.js`: strict response/frame decoding, serialized GATT queue,
  bounded retries, archive paging and integrity/completeness validation.
- `src/archiveRecorder.js`: archive session lifecycle, recovery polling, independent
  video outcomes, save-before-ACK and session restoration.
- `src/sessionStorage.js`: committed IndexedDB transactions for sensor/video sessions.

Modified production files:

- `bluetoothService.js`: four-characteristic discovery, subscription, connection
  generations, recovery-before-mode initialization, verified mode setting and
  explicit legacy fallback.
- `BluetoothPanel.jsx`: mode, readiness, archive availability and actionable errors.
- `src/useSwingRecorder.js`: archive manager, camera capture and legacy routing.
- `src/swingRecorder.js`: retained explicit legacy path with a 30-second END grace
  period for paced firmware notification drain.
- `src/SwingRecorderPanel.jsx`: acquisition/transfer/video diagnostics, retry,
  playback and persistent sensor-only sessions.
- `src/swingExport.js`: original binary export and raw ADC CSV preservation.

The existing camera/MediaPipe hook, video capture utility, video player, manual
video library, dashboard styles/navigation and simulated impact heatmap are
retained. Automatic video uses cloned tracks from the current preview stream;
there is no second camera permission request. Signal processing is not performed
in notification handlers. All raw measurements remain outside React rendering;
visual state refreshes approximately ten times per second.

## GATT and transactions

| Identifier | UUID | Operation |
| --- | --- | --- |
| Service | `a9081000-17c4-4e70-8c24-174219c76510` | Primary service |
| Telemetry | `a9081001-17c4-4e70-8c24-174219c76510` | Notify |
| Events | `a9081002-17c4-4e70-8c24-174219c76510` | Notify |
| Archive control | `a9081003-17c4-4e70-8c24-174219c76510` | Write with response |
| Archive data | `a9081004-17c4-4e70-8c24-174219c76510` | Read |

All multibyte values are little-endian. Each request owns the queue until its
write, corresponding read and validation (including retries) finish. No polling
or page request can interleave a different write between that write/read pair.

| Control bytes | Response |
| --- | --- |
| `01` | A1 v1, 24 bytes: session u32@4, start u32@8, end u32@12, captured u16@16, expected u16@18, state u8@20 |
| `02` + session u32 + first index u16 | A2 v1, 16+60*N bytes: session u32@4, first u16@8, N u16@10, total u16@12, frame bytes u16@14 |
| `03` + session u32 | A3 v1, 8 bytes, echoed session u32@4 |
| `04 01` (archive) / `04 00` (legacy) | A4 v1, 4 bytes, flag bit 0 confirms current mode |

Every response begins type/version/status/flags. Status 0 is success; 1 malformed,
2 unavailable session/index and 3 busy. AF denotes an error. Metadata flag bit 1
means acknowledged; state 0 none, 1 capturing, 2 complete, 3 aborted.

Page retrieval validates type/version/status, session ID, requested index, count
1..4, unchanged total, 60-byte frame size, exact length and three matching packet
headers. The next index advances only after validation succeeds. Each transaction
has at most four attempts with 100/200/400 ms backoff. Invalid-session and malformed
request statuses stop immediately. Exhaustion exposes a retry action. A manual
retry starts again at index zero, replacing the prior attempt without duplicates.
Validated partial pages remain available in memory on a later-page failure.

A 400-frame archive takes 100 page requests and contains 24,000 payload bytes.
The maximum response is 256 bytes. Truncation is an error with an explicit
browser/OS GATT long-read diagnostic, never a partial successful page. The current
firmware provides no command to negotiate a smaller page or a high-speed waveform.

Connect subscribes first, queries metadata, recovers/saves/ACKs any unacknowledged
complete archive, requests archive mode and validates its confirmation. Firmware
busy/capturing or recovery errors block Ready. Retry initialization after capture
finishes. Explicit legacy mode is available only after outstanding data is safe.
Reconnect repeats initialization because firmware resets to legacy mode.

## Session, storage and video lifecycle

Sensor states include DISCONNECTED, CONNECTING, INITIALIZING,
RECOVERING_PREVIOUS_ARCHIVE, READY, ACQUIRING_SENSOR_DATA, RETRIEVING_ARCHIVE,
VALIDATING_DATA, SAVING_SESSION, ACKNOWLEDGING_SESSION, COMPLETE and ERROR.
Video independently records, finalizes and completes (or reports unavailable/error).
WAITING_FOR_VIDEO keeps the session unfinished after sensor acknowledgment.

START creates an application UUID plus firmware session ID, timestamps and a
synchronous five-second MediaRecorder capture. END closes physical acquisition,
not the video. Background metadata checks run at most once per second, never
overlap a recovery, and defer during the known capture window. Missing END is
recovered from complete metadata. Missing START is recorded explicitly; browser
start time remains null and no retrospective video is fabricated. An overlapping
swing does not replace the earlier recording; its video is explicitly unavailable.

Measurements and raw bytes are committed to `course-corrector-sessions/sessions`
before any ACK. The acknowledgment response is validated and its outcome saved.
Video completion updates the same record through a per-record write queue.
Sensor-only sessions persist independently of the ten-slot manual video library.
A failed sensor save prevents ACK; failed reads, validation and ACKs remain
retryable. If ACK reached firmware but its read failed, metadata confirmation can
complete the local outcome only when this connection already committed validated
sensor data. Reloaded unfinished records retain their measurements and report
uncertain outcomes instead of claiming completion.

The application UUID prevents firmware boot ID collisions. Recovery after a new
connection/reload may create a separate record for the same firmware archive:
there is no firmware boot nonce, so the app avoids unsafe cross-boot deduplication.
Historical entries remain exportable. Browser storage is scoped to origin/profile;
clearing site data, browser eviction or a power/storage failure can remove it.
No server backup is provided. Session storage currently has no automatic eviction
or deletion UI; export important data and monitor browser storage capacity.

## Decoding and integrity

Telemetry remains three 20-byte packets: ADC `0x11`, IMU `0x12`, ADC performance `0x13`.
Each has flags at byte 1 and uint16 sequence at byte 2. ADC has eight signed
int16 values at 4; IMU has u32 timestamp at 4, accelerometer signed int16 at 8/10/12,
gyroscope int16/10 at 14/16/18. Rate packet u32 values at 4/8/12/16 are SPS/channel,
valid ADC frames, invalid ADC frames, and measurement age. Strain order is
Strain7, Strain8, Strain5, Strain6, Strain3, Strain4, Strain1, Strain2.

Firmware `CourseCorrector_RTOS_Accel400_v5` still uses BLE protocol **v1**.
The previous GUI rejected `flags & 0xf0`, incorrectly treating the new `0x10`
acceleration-scale flag as an invalid header. Validation now allows documented
bits 0–4 and still rejects reserved bits 5–7, unknown packet types, wrong versions
and wrong lengths. Version is `(header >> 4) & 0x0f`; type is `header & 0x0f`.
The telemetry characteristic accepts types 1/2/3; the events characteristic has
its own START/END decoder and reserved-byte checks. Archive response headers
remain `[type, 1, status, flags]`, with telemetry decoded only inside the A2 payload
after its 16-byte page header. All three frame packets must agree on sequence and flags.

Acceleration decoding uses **50 counts/g when `flags & 0x10` is set**, otherwise
legacy **100 counts/g**. Validity depends independently on `flags & 0x02`.
The same decoder handles live packets and 60-byte archive frames, accepting
DataView/Uint8Array slices without losing their buffer offset. Raw archive bytes
are preserved. The sensor's 0.195 g/hardware-count conversion is already applied
by firmware; do not apply it again to BLE values. v5 configures H3LIS331DL
`CTRL_REG4=0xB0`, ±400 g per axis and a 400 Hz hardware output rate. Snapshot
acquisition stays at 200 Hz. The GUI labels that range as the v5 configuration;
BLE does not report register readback or a separate sensor-connection bit.

Diagnostics shows live XYZ, magnitude in g and m/s² (`Math.hypot(x,y,z) * 9.80665`),
sensor validity/staleness, BLE scale and MCU snapshot timestamp. Unavailable or
nonfinite acceleration displays `N/A`, while a valid zero remains zero. Old/stale
values are not presented as current measurements.

Each swing has an `accelerationSummary` derived only from its valid recorded
measurements, including peak g/m/s², XYZ at the peak, sequence, MCU timestamp,
session ID, valid/unavailable counts and excluded out-of-session/window counts.
Archive summaries are saved with validated measurements **before ACK**; legacy
streaming summarizes its existing bounded recording window. History derives
missing summaries from already decoded g values without rescaling them. Empty
or entirely unavailable sessions have null peaks. Missing acquisition slots are
reported separately by existing archive completeness metrics.

Magnitude **includes gravity** and is not swing speed or gravity-compensated
linear acceleration. Firmware can hold a fresh reading for up to 15 ms; BLE has
no fresh-versus-held bit. Thus GUI valid-snapshot counts need not match firmware's
fresh-only sample counts, and quantization can slightly change the peak compared
with serial diagnostics. No waveform interpolation or synthetic samples are used.

CSV retains its original columns and appends `accel_valid`, `accel_counts_per_g`,
`accel_magnitude_g`, and `accel_magnitude_mps2`; unavailable values stay blank.
JSON metadata includes the summary and units. Original binary export is unchanged.
Header errors report characteristic, expected/received version and types, flags,
payload length and the first four bytes in hex, without device identifiers.

Invalid decoded sensors are null, never valid zeros. Original bytes and raw ADC
codes remain preserved, including invalid samples. CSV includes validity flags;
raw ADC columns must be interpreted with the ADC validity bit. Sequence and MCU
timestamp rollover use modular unsigned arithmetic. Validation rejects duplicate,
reversed or out-of-window data, and counts sequence gaps without interpolation.
The final sample may round to the 2000 ms boundary in firmware millis().

| Metric | Definition |
| --- | --- |
| Embedded acquisition loss | Expected minus archived snapshots |
| Acquisition completeness | Captured / expected * 100 |
| Archive retrieval completeness | Validated retrieved / captured * 100 |
| End-to-end completeness | Validated retrieved / expected * 100 |
| Sensor validity failure | Captured frames with unavailable/stale sensor flags |
| Archive failures | Failed transactions, separately from acquisition loss |
| Event loss | Missing START/END relative to archive metadata |
| Live notification loss | Legacy queued-minus-received and stream sequence gaps |

390/400 archived frames retrieved in full means 97.5%, 100%, 97.5%, respectively.
It can be acknowledged after durable preservation but remains an incomplete
acquisition. Sensor-invalid frames are structurally retrievable and preserved;
completeness does not imply sensor validity. Missing rate-valid flags and rate
measurements older than 2000 ms are reported separately. That age threshold is an
application diagnostic, not an extra firmware validity rule.

Physical ADC kSPS/channel, target/effective snapshot Hz, live notification Hz and
archive payload kB/s are independent metrics. Archive-only swing slots deliberately
produce no telemetry notifications, so live sequence gaps are not a radio-loss
estimate. END A/B mean captured/uncaptured in archive mode and queued/not-queued
in legacy mode. Ready means application transfer readiness; firmware does not
expose its exact stationary detector/rearm state via this protocol.

MCU uptime, browser Unix/monotonic receipt times and MediaRecorder timing are kept
in separate clock domains. Browser timers can be delayed, especially in background
tabs. Firmware impacts are aligned to the swing by MCU timestamps; video seeking
uses the saved browser receipt/recorder-start offset and remains approximate.
No calibrated sensor-to-video synchronization or swing-speed calculation is claimed.

## Physical hardware validation

1. Run `npm run dev`, use Chrome or Edge at localhost (HTTPS when hosted), enable
   Bluetooth, and start Camera. Confirm preview and MediaPipe continue working.
2. Power the RTOS ESP32 and optionally monitor serial at 115200 baud. Connect the
   advertised CourseCorrector service. Keep the club still during initialization.
   Confirm Archive-only and Ready, including after every disconnect/reconnect.
3. Observe idle telemetry around 10 Hz. Compare measured ADC kSPS/channel and
   valid/invalid counts with firmware diagnostics; do not equate them with 200 Hz.
4. Trigger a controlled swing. Match GUI firmware ID to serial START/SENSOR_END.
   Verify two-second physical acquisition and a five-second video that continues
   after END. Confirm progress can continue after video ends on a slow link.
5. Inspect pages on the target PC: 100 successful pages for 400 frames, maximum
   read length 256 bytes, all frame headers and totals consistent. A persistent
   truncated read must leave an error and an unacknowledged archive. Record the
   Windows/browser/Bluetooth-adapter versions if long-read compatibility fails.
6. Export original binary (24,000 bytes for 400), CSV (400 data rows) and JSON.
   Compare counts, sequence gaps and raw values with firmware diagnostics. For
   incomplete captures check acquisition/retrieval/end-to-end percentages separately.
7. Verify a new swing can rearm only after storage and ACK. Reload and play the
   saved clip, export CSV/binary again, and check raw content remains unchanged.
8. Test camera unavailable, stopping the camera, overlapping swings and recording
   with the pose model unavailable. Sensor data must survive and video failures
   must be visible. Do not expect retrospective video when START was missed.
9. Test a transient page failure, storage failure and lost ACK response. Retry must
   preserve all available frames without duplicate indices or premature ACK. Keep
   the board powered: completed archives live only in RAM.
10. Disconnect during capture (aborted archive cannot be fetched); disconnect after
    capture but before ACK (recover after reconnect); power-cycle (archive gone).
    Firmware resets to legacy on reconnect and can overwrite an outstanding archive
    if another swing occurs before mode is restored, so remain still during recovery.
11. Compare idle and swing ADC performance and repeat controlled swings. Record
    measured timing/throughput and acquisition gaps; mocks do not establish RF or
    embedded real-time performance.

## Automated verification

`npm test`, `npm run lint`, `npm run build` are the standard checks.
`node tests/bluetooth-browser.mjs` uses system Chrome and the existing local
Playwright installation: mocked GATT, fake camera, real MediaRecorder/IndexedDB,
playback, downloads, 400/390 recovery, truncation retry, reconnect and mobile layout.
`node tests/video-browser.mjs` runs the retained Firefox manual-camera/library
regression suite. Installation instructions remain in README.md.

New tests: `tests/archiveFixtures.mjs`, `tests/archiveService.test.mjs`,
`tests/archiveRecorder.test.mjs`. Updated tests: `tests/clubBluetooth.test.mjs`,
`tests/swingRecorder.test.mjs`, `tests/bluetooth-browser.mjs`.

No physical ESP32 or browser/OS long-read validation has been performed by these
mocked tests. Firmware remains a single volatile archive, with no aborted-session
retrieval, reboot recovery, exact sensor sample age fields, or full high-rate ADC
waveform. Swing commands do not expose boot identity; the optional impact metadata
does. None of the absent capabilities is invented by the app.

## Optional firmware impact summaries

The implementation follows the supplied `IMPACT_DETECTION.md` for
`CourseCorrector_RTOS_Accel400_v5`. No firmware changes or high-rate ADC streaming
are required. After initialization, the client polls the optional impact archive
once per second, in both archive and explicitly selected legacy modes:

- Command 5 reads the 64-byte A5 metadata; command 6 plus a little-endian u32 ID
  reads the 64-byte A6 record. Both use the same write/read/retry queue as commands
  1–4. Polls coalesce while a retrieval is pending.
- Unknown-command status 1 disables the extension until reconnect without blocking
  capture. Transport, version, and truncated long-read failures remain visible
  and are retried. Missing-record status 2 refreshes ring bounds, with bounded
  retries if records keep being overwritten.
- Events are keyed by boot ID and event ID. Metadata brackets retrieval to detect
  a reboot during reads. IDs wrap past zero. Already matched session events survive
  firmware ring overwrites; metadata reports the device's cumulative overwrite
  count, so the UI warns that earlier events may be unavailable.
- Exact u64 microseconds are saved/exported as decimal strings. Signed modular u32
  subtraction against the swing start preserves submillisecond precision across
  `millis()` rollover. Matching uses both onset and end, including events beginning
  before the swing. Only overlapping records appear; visible duration bands are
  clipped to the sensor window. Onset and strongest peak have separate markers.
- Configuration thresholds come from metadata, and each event also retains its
  threshold snapshot. Physical AIN ordering and the existing strain labels are
  preserved. Positive peak volts are unsigned counts × 5 / 32768, above baseline.
  Incomplete-data, duration-limit, clipping and diagnostic-interruption flags are
  shown independently. These summaries cannot reconstruct a high-rate waveform
  or turn strain voltage into calibrated force.
- Impacts enrich saved sessions even after sensor ACK/video completion. Known
  boot IDs allow enrichment after reconnect/reload without mixing reboots. Older
  saved sessions with no boot identity are left unassigned. Metadata JSON includes
  events and configuration; sensor CSV and original binary retain their existing
  formats. Legacy saved videos are updated in place without taking another slot.
- Onset/peak video buttons use `relativeMs + startReceivedMonoMs -
  video.recorderStartMonoMs`. Missing timing or a position outside the clip disables
  the button. The UI identifies this as approximate: Bluetooth arrival is never
  used as the impact timestamp, and BLE/encoder latency is not calibrated.

`tests/impactDetection.test.mjs` covers binary fields, u64 precision, malformed
replies, queue serialization, retries, old firmware, overwrites, reboot races,
ID/millisecond rollover, overlap, deduplication and approximate video mapping.
Recorder/client tests cover late persistence, reconnect and legacy compatibility.
The Chrome integration test covers markers, channels, flags, thresholds, video
seeking, exports, reload, mobile layout and the existing capture behavior using
mocked GATT with real browser recording/storage.

Hardware validation still required:

1. Confirm full 64-byte GATT reads in the target Chrome/Edge, Windows and adapter
   combination. Compare boot/event IDs, thresholds and channel peaks with Serial.
2. Apply controlled positive excursions on each enabled channel; check channel
   labels, onset/peak/duration, release/rearm and each quality flag against firmware
   diagnostics. Verify the displayed thresholds reflect the actual board config.
3. Accumulate events while disconnected and overflow the 128-record ring; reconnect,
   confirm retained events/overwrite warnings, then power-cycle and verify isolation.
4. Record controlled swings with video, including an impact near each sensor-window
   boundary. Measure the real video alignment error and BLE/encoder latency.
5. Repeat existing capture/telemetry checks with polling active; compare ADC gaps,
   archive throughput and five-second video behavior. Verify old firmware continues
   capturing after reporting impact commands unsupported.

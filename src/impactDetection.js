// Optional archive extension. All I/O goes through the existing ArchiveService
// queue, including retries. A single refresh may be shared by multiple callers.
export class ImpactArchive {
  constructor(archive) {
    this.archive = archive;
    this.snapshot = { status: 'pending', metadata: null, events: [], error: '' };
    this.cache = new Map();
  }
  refresh() {
    if (this.snapshot.status === 'unsupported') return Promise.resolve(this.snapshot);
    if (this.pending) return this.pending;
    this.pending = this.read().finally(() => { this.pending = null; });
    return this.pending;
  }
  async read() {
    try {
      for (let pass = 0; pass < 3; pass++) {
        const metadata = await this.archive.impactMetadata();
        const staged = new Map();
        let missing = false, id = metadata.oldestId;
        for (let i = 0; i < metadata.count; i++, id = id === 0xffffffff ? 1 : id + 1) {
          const key = `${metadata.bootId}:${id}`;
          try {
            const event = this.cache.get(key) ?? { ...await this.archive.impactEvent(id), bootId: metadata.bootId, key };
            staged.set(key, event);
          } catch (error) {
            if (error.status !== 2) throw error;
            missing = true; break; // Ring advanced: refresh its bounds, never invent a record.
          }
        }
        const after = await this.archive.impactMetadata();
        if (after.bootId !== metadata.bootId) { this.cache.clear(); continue; }
        // Only commit events once the boot identity has been checked again.
        for (const [key, event] of staged) this.cache.set(key, event);
        if (missing) continue;
        // Keep only the current retained range; sessions own any older matches.
        this.cache = staged;
        this.snapshot = { status: 'supported', metadata: after, events: [...staged.values()], error: '' };
        return this.snapshot;
      }
      throw new Error('Impact ring changed during retrieval. Retrying on the next poll.');
    } catch (error) {
      // Old firmware rejects unknown commands as malformed (AF 01 01 00).
      // Transport/truncation/version failures remain visible and are retried.
      this.snapshot = { ...this.snapshot, status: error.status === 1 ? 'unsupported' : 'error', error: error.status === 1 ? '' : error.message };
      return this.snapshot;
    }
  }
}

// Signed modular u32 subtraction, with the fractional microseconds retained.
// Do not convert the full u64 to Number: long uptimes can lose precision.
export function impactOffsetMs(timestampUs, startMs) {
  const us = BigInt(timestampUs);
  const wholeMs = Number((us / 1000n) & 0xffffffffn);
  return ((wholeMs - startMs) | 0) + Number(us % 1000n) / 1000;
}
export function alignImpact(event, session) {
  if (session.impactBootId !== event.bootId) return null;
  const onsetMs = impactOffsetMs(event.onsetUs, session.microcontrollerStartMs);
  const peakMs = onsetMs + Number(BigInt(event.peakUs) - BigInt(event.onsetUs)) / 1000;
  const endMs = onsetMs + Number(BigInt(event.endUs) - BigInt(event.onsetUs)) / 1000;
  const duration = session.sensorDurationMs;
  if (endMs < 0 || onsetMs > duration) return null;
  return { ...event, onsetMs, peakMs, endMs, durationMs: endMs - onsetMs,
    visibleStartMs: Math.max(0, onsetMs), visibleEndMs: Math.min(duration, endMs) };
}
export function applyImpacts(session, snapshot) {
  if (!snapshot || (snapshot.connectionId !== session.connectionId &&
      (session.impactBootId === undefined || session.impactBootId !== snapshot.metadata?.bootId))) return false;
  if (session.impactBootId !== undefined && snapshot.metadata && session.impactBootId !== snapshot.metadata.bootId) return false;
  const before = JSON.stringify([session.impacts, session.impactStatus, session.impactMetadata, session.impactError]);
  session.impactStatus = snapshot.status;
  session.impactError = snapshot.error;
  if (snapshot.metadata) {
    session.impactBootId = snapshot.metadata.bootId;
    // Store configuration/ring diagnostics, not fluctuating one-second ADC stats.
    const metadata = { ...snapshot.metadata };
    for (const key of ['validFrames', 'invalidFrames', 'peakCounts', 'state']) delete metadata[key];
    session.impactMetadata = metadata;
    const events = new Map((session.impacts ?? []).map(event => [event.key, event]));
    for (const event of snapshot.events) {
      const aligned = alignImpact(event, session);
      if (aligned) events.set(event.key, aligned);
    }
    session.impacts = [...events.values()].sort((a, b) => a.onsetMs - b.onsetMs);
  }
  return before !== JSON.stringify([session.impacts, session.impactStatus, session.impactMetadata, session.impactError]);
}

// Same browser monotonic origin as pose capture. BLE latency and encoder start
// latency are unknown; this is an approximate mapping, never an ADC timestamp.
export function impactVideoTimeMs(session, relativeMs) {
  const receipt = session.startReceivedMonoMs, start = session.video?.recorderStartMonoMs;
  if (!Number.isFinite(receipt) || !Number.isFinite(start)) return null;
  const time = relativeMs + receipt - start;
  return time >= 0 && time <= session.videoDurationMs ? time : null;
}

export function impactFlagLabels(flags) {
  return [[1, 'Incomplete data (gap / invalid frame)'], [2, 'Duration limit'], [4, 'Clipped positive peak'], [8, 'Diagnostic interruption']]
    .filter(([bit]) => flags & bit).map(([, label]) => label);
}

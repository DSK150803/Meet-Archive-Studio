// WebM duration repair runs locally. The original file is kept until a fixed copy is ready.
window.meetMediaFix = {
  async duration(blob) {
    const { parseWebm } = await import('./webm-meta-lite.mjs');
    const metadata = await parseWebm(blob);
    return metadata.durationMilliSeconds || 0;
  },
  async repair(blob, knownDurationMs) {
    if (typeof window.ysFixWebmDuration !== 'function') throw new Error('The video repair tool did not load. Refresh and try again.');
    const duration = knownDurationMs || await this.duration(blob);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Could not determine the full length of this WebM file.');
    const fixed = await new Promise((resolve) => {
      window.ysFixWebmDuration(blob, Math.ceil(duration), resolve, {logger:false});
    });
    return {blob:fixed, durationMs:duration, changed:fixed !== blob};
  }
};

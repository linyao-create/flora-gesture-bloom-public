const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

function percentile(values, portion) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * portion;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

// MediaPipe x/y are each normalised by their own image dimension. Measure in
// camera pixels first so turning the hand does not change its apparent gap.
export function measurePinchRatio(points, width, height) {
  if (!points?.[4] || !points[5] || !points[8] || !points[17]
      || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const distance = (a, b) => Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
  const palmWidth = distance(points[5], points[17]);
  const gap = distance(points[4], points[8]);
  return Number.isFinite(palmWidth) && Number.isFinite(gap) && palmWidth >= 12
    ? gap / palmWidth : null;
}

// Capture a short, still pose rather than whichever noisy camera frame happens
// to arrive when the button is clicked.
export function capturePinchPose(samples, now) {
  const recent = samples.filter(sample => now - sample.time <= 700 && now - sample.time >= 0
    && Number.isFinite(sample.ratio));
  if (recent.length < 8 || now - recent[recent.length - 1].time > 150
      || recent[recent.length - 1].time - recent[0].time < 250) {
    throw new Error('请保持手指姿势稳定片刻，再点击记录');
  }
  const ratios = recent.map(sample => sample.ratio);
  const middle = percentile(ratios, .5);
  if (percentile(ratios, .9) - percentile(ratios, .1) > Math.max(.06, middle * .08)) {
    throw new Error('手指仍在移动，请保持稳定片刻再点击记录');
  }
  return ratios;
}

export function buildPinchRange(closedSamples, openedSamples) {
  const closedRatio = percentile(closedSamples, .9);
  const openRatio = percentile(openedSamples, .1);
  if (!Number.isFinite(closedRatio) || !Number.isFinite(openRatio)
      || openRatio - closedRatio < .15) {
    throw new Error('张开幅度还不够，请把两指分开更多后重新记录');
  }
  return { closedRatio, openRatio };
}

// Follow the hand with a short, frame-rate-independent ease. Snap the last
// fraction to the target so a held pinch still reaches the exact first frame.
export function advanceBloomProgress(current, target, elapsedMs) {
  const difference = target - current;
  if (Math.abs(difference) <= .012) return target;
  const portion = 1 - Math.exp(-Math.max(0, elapsedMs) / 85);
  const next = current + difference * portion;
  return Math.abs(target - next) <= .012 ? target : next;
}

// Converts noisy landmark distances into a calm, intentional opening value.
// The endpoint locks are deliberately wider than the raw measurement noise:
// a pinched flower stays closed until the fingers clearly separate, and vice
// versa for a fully open flower.
export function createPinchController() {
  let filtered = null;
  let output = null;
  let endpoint = null;
  let samples = [];
  let lastSampleAt = null;

  return {
    reset() {
      filtered = null;
      output = null;
      endpoint = null;
      samples = [];
      lastSampleAt = null;
    },
    forceOpen() {
      endpoint = 'open';
      filtered = 1;
      output = 1;
      samples = [];
      lastSampleAt = null;
      return 1;
    },
    update(rawRatio, closedRatio, openRatio, now = performance.now()) {
      const span = Math.max(openRatio - closedRatio, .08);
      const raw = clamp((rawRatio - closedRatio) / span);
      // A single mislocated fingertip should not move the flower. The middle
      // of three recent readings removes one-frame spikes while adding at
      // most one camera frame of delay to a real movement.
      if (lastSampleAt !== null && now - lastSampleAt > 150) samples = [];
      const elapsed = lastSampleAt === null ? 33 : Math.max(0, Math.min(100, now - lastSampleAt));
      lastSampleAt = now;
      samples.push(raw);
      if (samples.length > 3) samples.shift();
      const stable = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];

      // Snap to the exact first/last frame after the short spike filter. This
      // keeps a held pinch closed even while the landmark position shimmers.
      if (stable <= .025) {
        endpoint = 'closed';
        filtered = stable;
        output = 0;
        return 0;
      }
      if (stable >= .975) {
        endpoint = 'open';
        filtered = stable;
        output = 1;
        return 1;
      }
      // Filter by elapsed time, not by inference count. Follow purposeful
      // movement quickly and quieten small changes from landmark shimmer.
      const timeConstant = filtered !== null && Math.abs(stable - filtered) > .055 ? 45 : 120;
      const portion = 1 - Math.exp(-elapsed / timeConstant);
      filtered = filtered === null ? stable : filtered + (stable - filtered) * portion;

      if (endpoint === 'closed') {
        if (stable < .04) return 0;
        endpoint = null;
      }
      if (endpoint === 'open') {
        // Keep the open lock only for measurements that are effectively at
        // the physical maximum. This lets the flower react on the first
        // intentional movement toward a pinch.
        if (stable > .96) return 1;
        endpoint = null;
      }
      // A tiny output dead zone stops one-frame slider shimmer; filtered keeps
      // accumulating, so a slow deliberate motion still crosses it.
      if (output !== null && Math.abs(filtered - output) < .012) return output;
      output = filtered;
      return output;
    }
  };
}

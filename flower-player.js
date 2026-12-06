// Each flower keeps its own decoded video. A prepared frame is revealed only
// after seeking finishes; ordinary gesture updates allow one seek at a time.
export function mapTimelineProgress(value, timeline) {
  const progress = Math.min(1, Math.max(0, value));
  if (!timeline?.length) return progress;
  if (progress <= timeline[0][0]) return timeline[0][1];
  for (let index = 1; index < timeline.length; index += 1) {
    const [endProgress, endTime] = timeline[index];
    if (progress <= endProgress) {
      const [startProgress, startTime] = timeline[index - 1];
      const portion = (progress - startProgress) / Math.max(endProgress - startProgress, .001);
      return startTime + (endTime - startTime) * portion;
    }
  }
  return timeline[timeline.length - 1][1];
}

export function createFlowerPlayer({ elements, clips, onBusy, onChange, onError }) {
  const states = elements.map((video, index) => ({
    video, clip: clips[index], ready: false, preparing: null, frame: 0, end: 0
  }));
  let activeIndex = 0;
  let progress = 0;
  let busy = false;
  let disposed = false;

  function targetTime(state, value) {
    const fps = state.clip.fps;
    const timelineProgress = mapTimelineProgress(value, state.clip.timeline);
    return Math.min(state.end, Math.round(timelineProgress * state.end * fps) / fps);
  }

  function waitUntil(video, event, predicate, action = () => {}) {
    return new Promise((resolve, reject) => {
      let timer;
      const clean = () => {
        clearTimeout(timer);
        video.removeEventListener(event, check);
        video.removeEventListener('error', fail);
      };
      const check = () => {
        if (!predicate()) return;
        clean();
        resolve();
      };
      const fail = () => { clean(); reject(new Error('视频画面未能载入')); };
      video.addEventListener(event, check);
      video.addEventListener('error', fail);
      timer = setTimeout(() => {
        console.warn('Video operation timed out', video.id, event, video.readyState, video.currentTime, video.seeking, video.networkState);
        clean();
        reject(new Error('视频载入超时'));
      }, 10000);
      try { action(); check(); } catch (error) { clean(); reject(error); }
    });
  }

  async function prepare(state) {
    if (state.ready) return;
    if (state.preparing) return state.preparing;
    state.preparing = (async () => {
      const video = state.video;
      video.classList.add('is-preparing');
      try {
        // A browser can defer automatic video preload while the tab is away.
        // An explicit load also clears an earlier media error before retrying.
        await waitUntil(video, 'loadeddata', () => video.readyState >= 2,
          () => { if (video.readyState < 2) video.load(); });
        if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('视频时长无效');
        // Prime WebKit's inline video renderer before paused frame scrubbing.
        let timer;
        try {
          await Promise.race([
            video.play(),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('请点击花名或播放按钮重试')), 10000);
            })
          ]);
        } finally {
          clearTimeout(timer);
          video.pause();
        }
        if (disposed) return;
        state.end = Math.max(0, video.duration - 1 / state.clip.fps);
        state.ready = true;
      } finally {
        video.classList.remove('is-preparing');
      }
    })();
    try { await state.preparing; } finally { state.preparing = null; }
  }

  function requestFrame(state) {
    if (disposed || state.frame || busy || !state.ready) return;
    state.frame = requestAnimationFrame(() => {
      state.frame = 0;
      if (busy || disposed || state !== states[activeIndex] || state.video.seeking) return;
      const time = targetTime(state, progress);
      if (Math.abs(state.video.currentTime - time) < .5 / state.clip.fps) return;
      state.video.currentTime = time;
    });
  }

  states.forEach((state) => {
    state.video.addEventListener('seeked', () => {
      if (state === states[activeIndex]) requestFrame(state);
    });
    state.video.addEventListener('error', () => {
      state.ready = false;
      if (!disposed && state === states[activeIndex] && !busy) {
        onError(`${state.clip.name}画面未能载入，请刷新重试。`);
      }
    });
  });

  async function switchTo(index) {
    if (disposed || busy || !states[index]) return false;
    if (index === activeIndex && states[index].ready) return true;
    const next = states[index];
    const previous = states[activeIndex];
    busy = true;
    onBusy(true);
    try {
      await prepare(next);
      if (disposed) return false;
      const time = targetTime(next, progress);
      await waitUntil(next.video, 'seeked',
        () => !next.video.seeking && Math.abs(next.video.currentTime - time) < .5 / next.clip.fps,
        () => { next.video.currentTime = time; });
      // Give the compositor a frame to replace the poster with decoded pixels.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (disposed) return false;
      if (next !== previous) {
        next.video.classList.add('is-active');
        previous.video.classList.remove('is-active');
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
          await new Promise(resolve => {
            const done = () => {
              clearTimeout(timer);
              next.video.removeEventListener('transitionend', done);
              resolve();
            };
            const timer = setTimeout(done, 650);
            next.video.addEventListener('transitionend', done, { once: true });
          });
        }
      }
      activeIndex = index;
      states.forEach((state, i) => state.video.setAttribute('aria-hidden', String(i !== index)));
      onChange(index, next.clip);
      return true;
    } catch (error) {
      if (!disposed) onError(`${next.clip.name}暂时无法显示。${error.message || '请点击花名重试。'}`);
      return false;
    } finally {
      busy = false;
      if (!disposed) {
        onBusy(false);
        requestFrame(states[activeIndex]);
      }
    }
  }

  return {
    get index() { return activeIndex; },
    get busy() { return busy; },
    get ready() { return states[activeIndex].ready && !busy; },
    get duration() { return states[activeIndex].end; },
    setProgress(value) {
      if (busy) return;
      progress = Math.min(1, Math.max(0, value));
      requestFrame(states[activeIndex]);
    },
    switchTo,
    async initialize() {
      const loaded = await switchTo(activeIndex);
      if (loaded && !disposed) {
        // Background preparation never hides the active flower on failure.
        states.forEach(state => {
          if (state !== states[activeIndex]) prepare(state).catch(() => {});
        });
      }
      return loaded;
    },
    destroy() {
      disposed = true;
      states.forEach(state => {
        cancelAnimationFrame(state.frame);
        state.video.pause();
      });
    }
  };
}

// Transfer one camera frame at a time. Slow devices skip stale frames instead
// of queueing them, while the main thread remains free to paint the flower.
export async function createHandTracker({ onResult, onError, signal }) {
  if (!window.Worker || !window.createImageBitmap) {
    throw new Error('当前浏览器不支持手势互动，请使用较新的 Chrome 或 Safari。');
  }
  if (signal?.aborted) throw new DOMException('手势识别启动已取消', 'AbortError');
  const worker = new Worker(new URL('./hand-worker.js?v=20261029-local1', import.meta.url));
  let closed = false;
  let inFlight = false;
  let ready = false;
  let timer;
  let resolveReady, rejectReady;
  const initialized = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });

  function fail(error) {
    if (closed) return;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortInitialization);
    worker.terminate();
    closed = true;
    inFlight = false;
    if (!ready) rejectReady(error);
    else onError(error);
  }

  function abortInitialization() {
    fail(new DOMException('手势识别启动已取消', 'AbortError'));
  }

  worker.onmessage = ({ data }) => {
    if (closed) return;
    clearTimeout(timer);
    if (data.type === 'ready') {
      ready = true;
      signal?.removeEventListener('abort', abortInitialization);
      resolveReady();
    } else if (data.type === 'result') {
      inFlight = false;
      onResult(data.hands || [], data.timestamp, data.inferenceMs);
    } else if (data.type === 'error') {
      fail(new Error(data.message));
    }
  };
  worker.onerror = event => {
    event.preventDefault();
    fail(new Error(event.message || '无法启动手势识别，请检查项目资源是否完整。'));
  };
  timer = setTimeout(() => fail(new Error('手势模型载入超时，请检查项目资源是否完整。')), 30000);
  signal?.addEventListener('abort', abortInitialization, { once: true });
  if (signal?.aborted) abortInitialization();
  else worker.postMessage({ type: 'init' });
  await initialized;

  return {
    detectForVideo(source, timestamp) {
      if (closed || inFlight || (typeof source.readyState === 'number' && source.readyState < 2)) return false;
      inFlight = true;
      (async () => {
        let image;
        try {
          image = await createImageBitmap(source);
          if (closed) { image.close(); return; }
          worker.postMessage({ type: 'frame', image, timestamp }, [image]);
          timer = setTimeout(() => fail(new Error('手势识别响应超时，请重新开启摄像头。')), 5000);
        } catch (error) {
          image?.close();
          fail(error);
        }
      })();
      return true;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortInitialization);
      worker.terminate();
    }
  };
}

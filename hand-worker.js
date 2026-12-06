// Classic worker: MediaPipe's WASM loader uses importScripts internally.
let landmarker = null;
self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    try {
      const base = new URL('./public/vendor/mediapipe-1.1.0', self.location.href).href;
      importScripts(`${base}/vision_bundle.js`);
      const files = await self.Vision.FilesetResolver.forVisionTasks(`${base}/wasm`);
      landmarker = await self.Vision.HandLandmarker.createFromOptions(files, {
        baseOptions: {
          modelAssetPath: `${base}/hand_landmarker.task`,
          delegate: 'CPU'
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: .55,
        minHandPresenceConfidence: .55,
        minTrackingConfidence: .5
      });
      self.postMessage({ type: 'ready' });
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message || '无法载入手势模型' });
    }
    return;
  }
  if (data.type !== 'frame') return;
  const began = performance.now();
  try {
    if (!landmarker) throw new Error('手势模型尚未准备好');
    const result = landmarker.detectForVideo(data.image, data.timestamp);
    const hands = (result.landmarks || []).map((landmarks, index) => ({
      landmarks,
      handedness: result.handedness?.[index]?.[0]?.categoryName || null
    }));
    self.postMessage({ type: 'result', hands,
      timestamp: data.timestamp, inferenceMs: performance.now() - began });
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message || '手势识别失败' });
  } finally {
    data.image.close();
  }
};

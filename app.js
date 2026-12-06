import { createHandTracker } from './hand-tracker.js?v=20261029-local1';
import { createFlowerPlayer } from './flower-player.js?v=20261014-loading1';
import { createTwoHandRouter, isOpenPalm } from './gesture-switch.js?v=20261013-twohands1';
import { advanceBloomProgress, buildPinchRange, capturePinchPose, createPinchController, measurePinchRatio } from './pinch-control.js?v=20261013-smooth2';

const mediaStatus = document.querySelector('#media-status');
const cameraButton = document.querySelector('#camera-button');
const cameraButtonLabel = document.querySelector('#camera-button-label');
const cameraStatusText = document.querySelector('#camera-status-text');
const cameraError = document.querySelector('#camera-error');
const cameraVideo = document.querySelector('#camera-video');
const playButton = document.querySelector('#play-button');
const calibrateButton = document.querySelector('#calibrate-button');
const interactionTitle = document.querySelector('#interaction-title');
const flowerName = document.querySelector('#flower-name');
const studyIndex = document.querySelector('#study-index');
const specimenIndex = document.querySelector('#specimen-index');
const specimenChinese = document.querySelector('#specimen-chinese');
const specimenEnglish = document.querySelector('#specimen-english');
const specimenMeaning = document.querySelector('#specimen-meaning');
const flowerButtons = [...document.querySelectorAll('[data-flower-index]')];
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
let progress = 0;
let smoothedProgress = 0;
let stream = null;
let handLandmarker = null;
let cameraActive = false;
let cameraStarting = false;
let cameraStartGeneration = 0;
let cameraStartupAbort = null;
let mediaFailed = false;
let automaticMediaRetries = 0;
let lastVideoTime = -1;
let lastInferenceAt = 0;
let lastGestureAt = 0;
let gestureTarget = null;
let playbackFrame = 0;
let currentPinchRatio = null;
let currentHandKey = null;
let pinchSamples = [];
let closedSamples = null;
let calibrationStep = 0;
let calibrationMessage = '';
let detectionFrame = 0;
const twoHandRouter = createTwoHandRouter();
const pinchControl = createPinchController();
// The camera has no physical scale. A wider default avoids reaching the end
// frame at a small finger gap; recording a 10 cm pose sets the personal limit.
const calibrationStorageKey = 'flora-pinch-ranges-v2';
const defaultPinchRange = { closedRatio: .31, openRatio: 1.6 };
const calibrationProfiles = (() => {
  try {
    const stored = JSON.parse(localStorage.getItem(calibrationStorageKey) || '{}');
    return Object.fromEntries(Object.entries(stored).filter(([, range]) =>
      Number.isFinite(range?.closedRatio) && Number.isFinite(range?.openRatio)
      && range.openRatio - range.closedRatio >= .15));
  } catch { return {}; }
})();

function saveCalibration() {
  try { localStorage.setItem(calibrationStorageKey, JSON.stringify(calibrationProfiles)); }
  catch { /* Gesture control remains available for this session. */ }
}

function refreshControls() {
  cameraButton.disabled = cameraStarting || !player.ready;
  playButton.disabled = player.busy || (!player.ready && !mediaFailed);
  flowerButtons.forEach(button => { button.disabled = player.busy; });
}

const player = createFlowerPlayer({
  elements: [document.querySelector('#flower-video'), document.querySelector('#iris-video'), document.querySelector('#camellia-video')],
  clips: [
    { id: 'peony', name: '牡丹', englishName: 'Peony · Paeonia', meaning: '富贵 · 圆满', fps: 24, timeline: [[0, 0], [.08, .11], [.88, .56], [1, 1]] },
    // Iris changes form mainly in the early part of its source video. Spread
    // those frames across most of the hand-opening range.
    { id: 'iris', name: '鸢尾', englishName: 'Iris · Iris germanica', meaning: '希望 · 信念', fps: 24, timeline: [[0, 0], [.12, .18], [.88, .60], [1, 1]] },
    { id: 'camellia', name: '山茶', englishName: 'Camellia · Camellia japonica', meaning: '理想之爱 · 谦逊', fps: 24 }
  ],
  onBusy(busy) {
    if (busy) mediaFailed = false;
    refreshControls();
  },
  onChange(index, clip) {
    flowerName.textContent = clip.name;
    const number = String(index + 1).padStart(2, '0');
    studyIndex.textContent = number;
    specimenIndex.textContent = number;
    specimenChinese.textContent = clip.name;
    specimenEnglish.textContent = clip.englishName;
    specimenMeaning.textContent = clip.meaning;
    flowerButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    mediaStatus.hidden = true;
  },
  onError(message) {
    mediaFailed = true;
    stopPlayback();
    mediaStatus.textContent = message;
    mediaStatus.hidden = false;
    if (!player.busy && !player.ready && cameraActive) stopCamera();
    refreshControls();
  }
});

function renderProgress(value) {
  if (player.busy) return;
  progress = clamp(value);
  smoothedProgress = progress;
  document.querySelector('#flower-stage').dataset.bloomProgress = String(Math.round(progress * 100));
  player.setProgress(progress);
}

flowerButtons.forEach(button => button.addEventListener('click', () => {
  stopPlayback();
  player.switchTo(Number(button.dataset.flowerIndex));
}));

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

async function loadHandLandmarker(signal) {
  return createHandTracker({
    signal,
    onResult(hands) {
      if (cameraActive) handleHands(hands, performance.now());
    },
    onError(error) {
      stopCamera();
      cameraError.textContent = `手势识别遇到问题：${error.message || '请重新开启摄像头。'}`;
      cameraError.hidden = false;
    }
  });
}

async function startCamera() {
  stopPlayback();
  const generation = ++cameraStartGeneration;
  const startupAbort = new AbortController();
  cameraStartupAbort = startupAbort;
  cameraStarting = true;
  cameraError.hidden = true;
  cameraButton.disabled = true;
  cameraButtonLabel.textContent = '正在连接…';
  interactionTitle.textContent = '允许摄像头后，用手指控制花朵';

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前页面无法访问摄像头。请在 localhost 或 HTTPS 页面中打开。');
    }

    const acquiredStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 30, max: 30 } }
    });
    if (generation !== cameraStartGeneration) {
      acquiredStream.getTracks().forEach(track => track.stop());
      return;
    }
    stream = acquiredStream;
    cameraVideo.srcObject = stream;
    await cameraVideo.play();
    if (generation !== cameraStartGeneration) return;
    const tracker = await loadHandLandmarker(startupAbort.signal);
    if (generation !== cameraStartGeneration) {
      tracker.close();
      return;
    }
    handLandmarker = tracker;
    cameraStartupAbort = null;
    cameraActive = true;
    lastVideoTime = -1;
    lastInferenceAt = 0;
    lastGestureAt = 0;
    cameraButtonLabel.textContent = '关闭手势互动';
    cameraStatusText.hidden = false;
    cameraStatusText.textContent = '已连接摄像头';
    calibrateButton.hidden = false;
    interactionTitle.textContent = '一只手捏合开花 · 加入另一只手切换';
    detectionFrame = requestAnimationFrame(detectHands);
  } catch (error) {
    if (generation !== cameraStartGeneration) return;
    stopCamera(false);
    const message = error?.name === 'NotAllowedError'
      ? '摄像头权限未开启。你仍可以点击“播放花开”预览。'
      : error?.name === 'NotFoundError'
        ? '没有找到可用摄像头。你仍可以点击“播放花开”预览。'
        : (error?.message || '无法启动手势识别，请检查摄像头设置和项目资源。');
    cameraError.textContent = message;
    cameraError.hidden = false;
    cameraStatusText.textContent = '';
    interactionTitle.textContent = '点击播放花开预览';
  } finally {
    if (generation === cameraStartGeneration) {
      cameraStarting = false;
      cameraStartupAbort = null;
      refreshControls();
    }
  }
}

function stopCamera(updateStatus = true) {
  cameraStartGeneration += 1;
  cameraStartupAbort?.abort();
  cameraStartupAbort = null;
  cameraStarting = false;
  cameraActive = false;
  cancelAnimationFrame(detectionFrame);
  detectionFrame = 0;
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }
  cameraVideo.srcObject = null;
  handLandmarker?.close();
  handLandmarker = null;
  currentPinchRatio = null;
  currentHandKey = null;
  pinchSamples = [];
  closedSamples = null;
  calibrationStep = 0;
  calibrationMessage = '';
  gestureTarget = null;
  lastGestureAt = 0;
  twoHandRouter.reset(performance.now());
  pinchControl.reset();
  cameraButtonLabel.textContent = '开启手势互动';
  cameraStatusText.hidden = true;
  calibrateButton.hidden = true;
  calibrateButton.textContent = '重新校准';
  if (updateStatus) {
    cameraStatusText.textContent = '';
    interactionTitle.textContent = '点击播放花开预览';
  }
  refreshControls();
}

cameraButton.addEventListener('click', () => {
  if (cameraActive) {
    stopCamera();
  } else {
    startCamera();
  }
});

function handleHands(hands, now) {
  const route = twoHandRouter.update(hands, now);
  const controlHand = route.primary;
  if (controlHand) {
    const landmarks = controlHand.landmarks;
    const handKey = controlHand.handedness || 'default';
    if (route.primaryChanged || handKey !== currentHandKey) {
      currentHandKey = handKey;
      pinchSamples = [];
      closedSamples = null;
      pinchControl.reset();
      calibrationStep = 0;
      calibrateButton.textContent = calibrationProfiles[handKey] ? '重新校准' : '校准手势';
      calibrationMessage = '';
    }
    const pinchRatio = measurePinchRatio(landmarks, cameraVideo.videoWidth, cameraVideo.videoHeight);
    currentPinchRatio = pinchRatio;
    if (pinchRatio === null) {
      gestureTarget = null;
      cameraStatusText.textContent = '请把手完整放入画面';
      return;
    }
    pinchSamples.push({ ratio: pinchRatio, time: now });
    pinchSamples = pinchSamples.filter(sample => now - sample.time <= 700);
    if (!player.busy) {
      // The thumb/index distance is the only opening signal. An open palm is
      // reserved for the second hand's flower-switch gesture: using it here
      // would keep the flower forcibly open until the fingers were nearly
      // touching.
      const { closedRatio, openRatio } = calibrationProfiles[handKey] || defaultPinchRange;
      gestureTarget = pinchControl.update(pinchRatio, closedRatio, openRatio, now);
      if (calibrationStep) {
        cameraStatusText.textContent = '控制手已识别';
        interactionTitle.textContent = calibrationMessage;
      } else if (route.direction) {
        gestureTarget = null;
        stopPlayback();
        player.switchTo((player.index + route.direction + flowerButtons.length) % flowerButtons.length);
        cameraStatusText.textContent = '正在切换花朵';
        interactionTitle.textContent = '保持当前开合程度';
      } else if (!route.navigator) {
        cameraStatusText.textContent = '控制手已识别';
        interactionTitle.textContent = calibrationProfiles[handKey]
          ? '捏合开合 · 加入另一只手切换'
          : '捏合手指，控制花朵开合';
      } else if (!isOpenPalm(route.navigator.landmarks)) {
        cameraStatusText.textContent = '另一只手已识别';
        interactionTitle.textContent = '第二只手张掌并停住，即可切换';
      } else if (!route.navigationReady) {
        cameraStatusText.textContent = '第二只手正在准备';
        interactionTitle.textContent = '保持张掌片刻，再左右挥动';
      } else {
        cameraStatusText.textContent = '可切换花朵';
        interactionTitle.textContent = '第二只手左右挥动切换花朵';
      }
    }
  } else {
    currentPinchRatio = null;
    pinchSamples = [];
    gestureTarget = null;
    lastGestureAt = 0;
    if (!hands.length) {
      pinchControl.reset();
      cameraStatusText.textContent = '请把一只手放在摄像头前';
    } else {
      cameraStatusText.textContent = '正在确认控制手';
    }
  }
}

function detectHands(now) {
  if (!cameraActive || !handLandmarker) return;
  // Paint toward the latest target at display cadence, independently of how
  // quickly the next inference arrives. Video seeks remain frame-quantized.
  if (gestureTarget !== null && !player.busy) {
    const elapsed = lastGestureAt ? Math.min(100, now - lastGestureAt) : 16.7;
    lastGestureAt = now;
    if (Math.abs(gestureTarget - smoothedProgress) > .00001) {
      const value = advanceBloomProgress(smoothedProgress, gestureTarget, elapsed);
      renderProgress(value);
    }
  } else lastGestureAt = 0;
  if (cameraVideo.currentTime !== lastVideoTime && now - lastInferenceAt > 32) {
    if (handLandmarker.detectForVideo(cameraVideo, now)) {
      lastVideoTime = cameraVideo.currentTime;
      lastInferenceAt = now;
    }
  }
  detectionFrame = requestAnimationFrame(detectHands);
}

calibrateButton.addEventListener('click', () => {
  if (currentPinchRatio === null || !currentHandKey) {
    interactionTitle.textContent = '先把手放到摄像头前，再校准手势';
    return;
  }
  if (calibrationStep === 0) {
    calibrationStep = 1;
    closedSamples = null;
    pinchSamples = [];
    calibrateButton.textContent = '记录捏合';
    calibrationMessage = '捏紧两指并保持片刻，点击“记录捏合”';
    interactionTitle.textContent = calibrationMessage;
    return;
  }
  let pose;
  try { pose = capturePinchPose(pinchSamples, performance.now()); }
  catch (error) {
    calibrationMessage = error.message;
    interactionTitle.textContent = calibrationMessage;
    return;
  }
  if (calibrationStep === 1) {
    closedSamples = pose;
    calibrationStep = 2;
    pinchSamples = [];
    calibrateButton.textContent = '记录张开';
    calibrationMessage = '将两指张开到约 10 厘米并保持片刻，再点“记录张开”';
    interactionTitle.textContent = calibrationMessage;
    return;
  }
  let range;
  try { range = buildPinchRange(closedSamples, pose); }
  catch (error) {
    calibrationMessage = error.message;
    interactionTitle.textContent = calibrationMessage;
    return;
  }
  calibrationProfiles[currentHandKey] = range;
  saveCalibration();
  calibrationStep = 0;
  closedSamples = null;
  calibrationMessage = '';
  pinchControl.reset();
  gestureTarget = pinchControl.update(currentPinchRatio, range.closedRatio, range.openRatio);
  calibrateButton.textContent = '重新校准';
  interactionTitle.textContent = '两指靠近或分开，控制花朵开合';
});

function stopPlayback() {
  cancelAnimationFrame(playbackFrame);
  playbackFrame = 0;
  playButton.textContent = '播放花开';
}

playButton.addEventListener('click', async () => {
  if (player.busy) return;
  if (!player.ready && !await player.initialize()) return;
  if (playbackFrame) {
    stopPlayback();
    return;
  }

  if (cameraActive) stopCamera();
  playButton.textContent = '暂停';
  const beganAt = performance.now();
  const duration = Math.max(1, player.duration * 1000);
  renderProgress(0);
  const animate = (now) => {
    const t = clamp((now - beganAt) / duration);
    // The generated clip already contains its own motion easing.
    renderProgress(t);
    if (t < 1) playbackFrame = requestAnimationFrame(animate);
    else {
      playbackFrame = 0;
      playButton.textContent = '再看一次';
    }
  };
  playbackFrame = requestAnimationFrame(animate);
});

renderProgress(progress);
player.initialize();

function retryMediaWhenVisible() {
  if (document.hidden || !mediaFailed || player.ready || player.busy || automaticMediaRetries >= 1) return;
  automaticMediaRetries += 1;
  mediaFailed = false;
  mediaStatus.textContent = '正在载入开花画面…';
  mediaStatus.hidden = false;
  player.initialize();
}

document.addEventListener('visibilitychange', retryMediaWhenVisible);
window.addEventListener('focus', retryMediaWhenVisible);

window.addEventListener('pagehide', (event) => {
  stopPlayback();
  stopCamera();
  // The browser can restore this exact document from its back/forward cache.
  // In that case the player is still needed after pageshow.
  if (!event.persisted) player.destroy();
});

window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  refreshControls();
  retryMediaWhenVisible();
});

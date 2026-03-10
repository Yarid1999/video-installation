let webcamCapture = null;
let fileVideo = null;
let activeVideo = null;
let activeSource = "webcam";
let fileObjectUrl = "";

let renderLayer = null;
let echoLayer = null;
let motionBuffer = null;
let prevLumaFrame = null;
let freezePatches = [];

let motionRaw = 0;
let motionIntensity = 0;

let audioContext = null;
let analyser = null;
let micStream = null;
let micSourceNode = null;
let timeDomainData = null;
let frequencyData = null;
let micEnabled = false;
let rmsLevel = 0;
let lowFreqLevel = 0;
let audioIntensity = 0;

let statusUntil = 0;
let started = false;

const MOTION_WIDTH = 160;
const MOTION_HEIGHT = 90;
const MOTION_DIFF_THRESHOLD = 16;
const MOTION_MIN_AREA = 0.02; // percentuale frame che deve muoversi per iniziare il glitch
const MOTION_TARGET_AREA = 0.12; // percentuale frame ~12% (circa una persona a 1m) per massima distorsione

const ui = {
  sourceToggleBtn: null,
  loadFileBtn: null,
  fileInput: null,
  micToggleBtn: null,
  fullscreenBtn: null,
  statusText: null
};

function setup() {
  pixelDensity(1);
  frameRate(60);
  noLoop(); // avvia dopo il tap di start (mobile-friendly)

  const cnv = createCanvas(windowWidth, windowHeight);
  cnv.parent("canvas-container");

  allocateGraphics();
  wireControls();
  updateSourceButton();
  updateMicButton();
  updateFullscreenButton();

  setStatus("Tocca Avvia per consentire webcam/microfono.");
}

function draw() {
  updateAudioAnalysis();
  updateMotionAnalysis();
  drawProcessedFrame();
  composeFrameWithEcho();
  updateLiveStatus();
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  allocateGraphics();
  resetMotionState();
}

function allocateGraphics() {
  renderLayer = createGraphics(windowWidth, windowHeight);
  renderLayer.pixelDensity(1);

  echoLayer = createGraphics(windowWidth, windowHeight);
  echoLayer.pixelDensity(1);

  motionBuffer = createGraphics(MOTION_WIDTH, MOTION_HEIGHT);
  motionBuffer.pixelDensity(1);
}

function wireControls() {
  const startBtn = document.getElementById("startBtn");
  const overlay = document.getElementById("start-overlay");
  startBtn.addEventListener("click", async () => {
    if (started) return;
    started = true;
    overlay.classList.add("hidden");
    setStatus("Richiesta accesso webcam...");
    try {
      await initWebcamSource();
      setActiveSource("webcam");
      setStatus("Webcam attiva. Carica un MP4 per usare la sorgente file.");
      loop();
    } catch (err) {
      console.error(err);
      setStatus("Webcam non disponibile. Carica un video MP4 locale.");
      loop();
    }
  });

  ui.sourceToggleBtn = document.getElementById("sourceToggleBtn");
  ui.loadFileBtn = document.getElementById("loadFileBtn");
  ui.fileInput = document.getElementById("fileInput");
  ui.micToggleBtn = document.getElementById("micToggleBtn");
  ui.fullscreenBtn = document.getElementById("fullscreenBtn");
  ui.statusText = document.getElementById("statusText");

  ui.sourceToggleBtn.addEventListener("click", toggleVideoSource);
  ui.loadFileBtn.addEventListener("click", () => ui.fileInput.click());
  ui.fileInput.addEventListener("change", onFileSelected);
  ui.micToggleBtn.addEventListener("click", toggleMicrophone);
  ui.fullscreenBtn.addEventListener("click", toggleFullscreenMode);
}

function isVideoReady(video) {
  return !!(
    video &&
    video.elt &&
    video.elt.readyState >= 2 &&
    video.elt.videoWidth > 0 &&
    video.elt.videoHeight > 0
  );
}

function initWebcamSource() {
  return new Promise((resolve, reject) => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      reject(new Error("getUserMedia non supportato dal browser."));
      return;
    }

    let settled = false;
    const settle = (ok, value) => {
      if (settled) {
        return;
      }
      settled = true;
      if (ok) {
        resolve(value);
      } else {
        reject(value);
      }
    };

    try {
      const constraints = {
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 60, max: 60 },
          facingMode: { ideal: "user" }
        },
        audio: false
      };

      const capture = createCapture(constraints, () => {
        configureMediaElement(capture, true);
        webcamCapture = capture;
        settle(true, capture);
      });
      configureMediaElement(capture, true);

      capture.elt.addEventListener("error", () => {
        settle(false, new Error("Errore accesso webcam."));
      });
    } catch (err) {
      settle(false, err);
    }
  });
}

function configureMediaElement(mediaElement, isLive) {
  mediaElement.hide();
  mediaElement.elt.muted = true;
  mediaElement.elt.autoplay = true;
  mediaElement.elt.playsInline = true;
  mediaElement.elt.setAttribute("playsinline", "");
  if (!isLive) {
    mediaElement.elt.loop = true;
    mediaElement.elt.preload = "auto";
  }
}

function onFileSelected(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) {
    return;
  }

  const nameLower = file.name.toLowerCase();
  if (!nameLower.endsWith(".mp4") && file.type !== "video/mp4") {
    setStatus("Formato non supportato. Seleziona un file MP4.");
    event.target.value = "";
    return;
  }

  if (fileVideo) {
    fileVideo.stop();
    fileVideo.remove();
    fileVideo = null;
  }

  if (fileObjectUrl) {
    URL.revokeObjectURL(fileObjectUrl);
  }

  fileObjectUrl = URL.createObjectURL(file);

  fileVideo = createVideo([fileObjectUrl], () => {
    configureMediaElement(fileVideo, false);
    fileVideo.volume(0);
    fileVideo.loop();
    fileVideo.play();
    setStatus(`File caricato: ${file.name}`);

    if (!webcamCapture || activeSource === "file") {
      setActiveSource("file");
    }
  });
  configureMediaElement(fileVideo, false);
  fileVideo.volume(0);

  fileVideo.elt.addEventListener("ended", () => fileVideo.loop());
  fileVideo.elt.addEventListener("error", () => {
    setStatus("Errore nel caricamento del video.");
  });
  event.target.value = "";
}

function setActiveSource(source) {
  if (source === "file" && !fileVideo) {
    setStatus("Carica un file MP4 prima di selezionare la sorgente file.");
    return;
  }
  if (source === "webcam" && !webcamCapture) {
    setStatus("Webcam non disponibile.");
    return;
  }

  activeSource = source;
  activeVideo = source === "webcam" ? webcamCapture : fileVideo;

  if (source === "file" && fileVideo) {
    fileVideo.loop();
    fileVideo.play();
  }
  if (source === "webcam" && fileVideo) {
    fileVideo.pause();
  }

  if (activeVideo && activeVideo.elt && activeVideo.elt.play) {
    activeVideo.elt.play().catch(() => {});
  }

  updateSourceButton();
  resetMotionState();
}

function toggleVideoSource() {
  const targetSource = activeSource === "webcam" ? "file" : "webcam";
  if (targetSource === "file" && !fileVideo) {
    setStatus("Nessun file caricato. Usa \"Carica Video MP4\".");
    return;
  }
  if (targetSource === "webcam" && !webcamCapture) {
    setStatus("Webcam non disponibile.");
    return;
  }

  setActiveSource(targetSource);
  setStatus(`Sorgente attiva: ${targetSource === "webcam" ? "Webcam" : "File MP4"}`);
}

async function toggleMicrophone() {
  if (micEnabled) {
    disableMicrophone();
    return;
  }

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Microfono non supportato.");
    }

    if (!audioContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioContext = new AudioCtx();
    }

    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      },
      video: false
    });

    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.75;

    micSourceNode = audioContext.createMediaStreamSource(micStream);
    micSourceNode.connect(analyser);

    timeDomainData = new Uint8Array(analyser.fftSize);
    frequencyData = new Uint8Array(analyser.frequencyBinCount);
    micEnabled = true;
    updateMicButton();
    setStatus("Microfono attivo.");
  } catch (err) {
    console.error(err);
    micEnabled = false;
    updateMicButton();
    setStatus("Impossibile attivare il microfono.");
  }
}

function disableMicrophone() {
  if (micStream) {
    micStream.getTracks().forEach((track) => track.stop());
    micStream = null;
  }
  if (micSourceNode) {
    micSourceNode.disconnect();
    micSourceNode = null;
  }
  if (analyser) {
    analyser.disconnect();
    analyser = null;
  }

  micEnabled = false;
  rmsLevel = 0;
  lowFreqLevel = 0;
  audioIntensity = 0;
  updateMicButton();
  setStatus("Microfono disattivato.");
}

function updateAudioAnalysis() {
  if (!micEnabled || !analyser) {
    rmsLevel = lerp(rmsLevel, 0, 0.1);
    lowFreqLevel = lerp(lowFreqLevel, 0, 0.1);
    audioIntensity = lerp(audioIntensity, 0, 0.1);
    return;
  }

  analyser.getByteTimeDomainData(timeDomainData);
  let sumSquares = 0;
  for (let i = 0; i < timeDomainData.length; i++) {
    const value = (timeDomainData[i] - 128) / 128;
    sumSquares += value * value;
  }
  const rms = Math.sqrt(sumSquares / timeDomainData.length);
  const rmsNormalized = constrain((rms - 0.008) / 0.18, 0, 1);

  analyser.getByteFrequencyData(frequencyData);
  const lowBins = max(8, floor(frequencyData.length * 0.09));
  let lowSum = 0;
  for (let i = 0; i < lowBins; i++) {
    lowSum += frequencyData[i];
  }
  const lowAvg = lowSum / (lowBins * 255);
  const lowNormalized = constrain((lowAvg - 0.03) / 0.55, 0, 1);

  rmsLevel = lerp(rmsLevel, rmsNormalized, 0.2);
  lowFreqLevel = lerp(lowFreqLevel, lowNormalized, 0.18);
  audioIntensity = constrain(rmsLevel * 0.72 + lowFreqLevel * 0.28, 0, 1);
}

function resetMotionState() {
  prevLumaFrame = null;
  freezePatches = [];
  motionRaw = 0;
  motionIntensity = 0;
}

function updateMotionAnalysis() {
  if (!isVideoReady(activeVideo)) {
    motionRaw = 0;
    motionIntensity = lerp(motionIntensity, 0, 0.08);
    return;
  }

  motionBuffer.image(activeVideo, 0, 0, motionBuffer.width, motionBuffer.height);
  motionBuffer.loadPixels();

  const px = motionBuffer.pixels;
  if (!px || px.length === 0) {
    motionRaw = 0;
    return;
  }

  const totalPixels = motionBuffer.width * motionBuffer.height;
  if (!prevLumaFrame || prevLumaFrame.length !== totalPixels) {
    prevLumaFrame = new Uint8Array(totalPixels);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      prevLumaFrame[j] = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
    }
    motionRaw = 0;
    motionIntensity = 0;
    return;
  }

  let diffAccum = 0;
  let changedPixels = 0;

  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const luma = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
    const diff = abs(luma - prevLumaFrame[j]);
    if (diff > MOTION_DIFF_THRESHOLD) {
      diffAccum += diff;
      changedPixels++;
    }
    prevLumaFrame[j] = luma;
  }

  const diffNorm = diffAccum / (totalPixels * 255);
  const changedNorm = changedPixels / totalPixels;

  // Normalizza in modo che la massima distorsione richieda ~12% del frame in movimento (≈ corpo a ~1m dalla webcam)
  const areaFactor = constrain(
    (changedNorm - MOTION_MIN_AREA) / (MOTION_TARGET_AREA - MOTION_MIN_AREA),
    0,
    1
  );
  const energyFactor = constrain(diffNorm * 4.5, 0, 1);
  motionRaw = constrain(areaFactor * 0.8 + energyFactor * 0.2, 0, 1);

  const smoothFactor = motionRaw > motionIntensity ? 0.28 : 0.1;
  motionIntensity = lerp(motionIntensity, motionRaw, smoothFactor);
}

function drawProcessedFrame() {
  renderLayer.push();
  renderLayer.clear();
  renderLayer.background(0);

  if (!isVideoReady(activeVideo)) {
    renderLayer.fill(220);
    renderLayer.noStroke();
    renderLayer.textAlign(CENTER, CENTER);
    renderLayer.textSize(max(16, width * 0.02));
    renderLayer.text("In attesa di una sorgente video...", width * 0.5, height * 0.5);
    renderLayer.pop();
    return;
  }

  const t = millis() * 0.001;
  const videoWidth = activeVideo.elt.videoWidth;
  const videoHeight = activeVideo.elt.videoHeight;
  const crop = computeCoverCrop(videoWidth, videoHeight, width, height);

  const zoom = 1 + audioIntensity * 0.11 + sin(t * 4.4) * audioIntensity * 0.03;
  const zsw = crop.sw / zoom;
  const zsh = crop.sh / zoom;
  const zsx = crop.sx + (crop.sw - zsw) * 0.5;
  const zsy = crop.sy + (crop.sh - zsh) * 0.5;

  const stripeHeight = max(2, floor(5 - audioIntensity * 2.3));
  const waveAmp = audioIntensity * 32 + lowFreqLevel * 16;
  const waveSpeed = 8 + lowFreqLevel * 8;
  const waveFreq = 0.022 + lowFreqLevel * 0.014;

  for (let y = 0; y < height; y += stripeHeight) {
    const phase = y * waveFreq + t * waveSpeed;
    const offset = sin(phase) * waveAmp;
    const srcY = zsy + (y / height) * zsh;
    const srcH = max(1, (stripeHeight / height) * zsh + 1);
    const expand = abs(offset) * 1.5;
    renderLayer.image(
      activeVideo,
      -expand * 0.5 + offset,
      y,
      width + expand,
      stripeHeight + 1,
      zsx,
      srcY,
      zsw,
      srcH
    );
  }

  const rgbSeparation = audioIntensity * 14 + lowFreqLevel * 10;
  if (rgbSeparation > 0.4) {
    const alpha = 25 + audioIntensity * 120;
    renderLayer.push();
    renderLayer.blendMode(ADD);
    renderLayer.tint(255, 30, 30, alpha);
    renderLayer.image(activeVideo, 0, 0, width, height, zsx + rgbSeparation, zsy, zsw, zsh);
    renderLayer.tint(30, 255, 255, alpha * 0.85);
    renderLayer.image(activeVideo, 0, 0, width, height, zsx - rgbSeparation, zsy, zsw, zsh);
    renderLayer.noTint();
    renderLayer.pop();
  }

  applyMotionGlitch(renderLayer, motionIntensity);
  updateFreezePatches(renderLayer, motionIntensity);
  renderLayer.pop();
}

function applyMotionGlitch(layer, intensity) {
  if (intensity < 0.05) {
    return;
  }

  const sliceCount = floor(intensity * 14);
  for (let i = 0; i < sliceCount; i++) {
    const h = floor(random(6, 22 + intensity * 48));
    const y = floor(random(max(1, height - h)));
    const shift = floor((noise(frameCount * 0.08, i * 17) - 0.5) * 2 * intensity * 230);
    layer.copy(layer, 0, y, width, h, shift, y, width, h);
  }

  const blockCount = floor(intensity * 20);
  for (let i = 0; i < blockCount; i++) {
    const bw = floor(random(20, 60 + intensity * 200));
    const bh = floor(random(14, 32 + intensity * 110));
    const sx = floor(random(max(1, width - bw)));
    const sy = floor(random(max(1, height - bh)));
    const dx = sx + random(-1, 1) * intensity * 140;
    const dy = sy + random(-1, 1) * intensity * 90;
    layer.copy(layer, sx, sy, bw, bh, dx, dy, bw, bh);
  }

  if (intensity > 0.15) {
    const fragCount = floor(map(intensity, 0.15, 1, 1, 6, true));
    for (let i = 0; i < fragCount; i++) {
      const fragH = floor(random(26, 78));
      const fragY = floor(random(max(1, height - fragH)));
      const split = floor(random(width * 0.2, width * 0.8));
      const leftShift = random(-1, 1) * intensity * 120;
      const rightShift = random(-1, 1) * intensity * 120;
      const verticalJitter = random(-1, 1) * intensity * 40;
      layer.copy(layer, 0, fragY, split, fragH, leftShift, fragY + verticalJitter, split, fragH);
      layer.copy(
        layer,
        split,
        fragY,
        width - split,
        fragH,
        split + rightShift,
        fragY - verticalJitter,
        width - split,
        fragH
      );
    }
  }
}

function updateFreezePatches(layer, intensity) {
  if (intensity > 0.18 && freezePatches.length < 10 && random() < intensity * 0.28) {
    const w = floor(random(50, 150 + intensity * 180));
    const h = floor(random(30, 110 + intensity * 140));
    const x = floor(random(max(1, width - w)));
    const y = floor(random(max(1, height - h)));

    freezePatches.push({
      img: layer.get(x, y, w, h),
      x: x + random(-28, 28) * intensity,
      y: y + random(-14, 14) * intensity,
      w,
      h,
      ttl: floor(random(4, 12 + intensity * 16)),
      alpha: random(140, 235)
    });
  }

  for (let i = freezePatches.length - 1; i >= 0; i--) {
    const patch = freezePatches[i];
    layer.tint(255, patch.alpha);
    layer.image(patch.img, patch.x, patch.y, patch.w, patch.h);
    layer.noTint();
    patch.ttl -= 1;
    patch.alpha *= 0.9;
    if (patch.ttl <= 0 || patch.alpha < 20) {
      freezePatches.splice(i, 1);
    }
  }
}

function composeFrameWithEcho() {
  background(0);

  const echoAlpha = 50 + motionIntensity * 35 + audioIntensity * 20;
  tint(255, echoAlpha);
  image(echoLayer, 0, 0, width, height);
  noTint();

  image(renderLayer, 0, 0, width, height);

  echoLayer.push();
  echoLayer.noStroke();
  echoLayer.fill(0, 0, 0, 42);
  echoLayer.rect(0, 0, echoLayer.width, echoLayer.height);
  echoLayer.image(renderLayer, 0, 0, echoLayer.width, echoLayer.height);
  echoLayer.pop();
}

function computeCoverCrop(videoW, videoH, canvasW, canvasH) {
  if (!videoW || !videoH) {
    return {
      sx: 0,
      sy: 0,
      sw: canvasW,
      sh: canvasH
    };
  }

  const scale = max(canvasW / videoW, canvasH / videoH);
  const sw = canvasW / scale;
  const sh = canvasH / scale;

  return {
    sx: (videoW - sw) * 0.5,
    sy: (videoH - sh) * 0.5,
    sw,
    sh
  };
}

function toggleFullscreenMode() {
  const target = !fullscreen();
  fullscreen(target);
  updateFullscreenButton();
  setStatus(target ? "Modalita fullscreen attiva." : "Modalita finestra.");
}

function updateSourceButton() {
  if (!ui.sourceToggleBtn) {
    return;
  }
  const label = activeSource === "file" ? "File MP4" : "Webcam";
  ui.sourceToggleBtn.textContent = `Sorgente: ${label}`;
  ui.sourceToggleBtn.classList.toggle("active", activeSource === "file");
}

function updateMicButton() {
  if (!ui.micToggleBtn) {
    return;
  }
  ui.micToggleBtn.textContent = `Microfono: ${micEnabled ? "ON" : "OFF"}`;
  ui.micToggleBtn.classList.toggle("active", micEnabled);
}

function updateFullscreenButton() {
  if (!ui.fullscreenBtn) {
    return;
  }
  ui.fullscreenBtn.textContent = fullscreen() ? "Esci Fullscreen" : "Fullscreen";
}

function setStatus(message, holdMs = 2600) {
  if (!ui.statusText) {
    return;
  }
  ui.statusText.textContent = message;
  statusUntil = millis() + holdMs;
}

function updateLiveStatus() {
  if (!ui.statusText) {
    return;
  }
  if (millis() < statusUntil) {
    return;
  }
  if (frameCount % 8 !== 0) {
    return;
  }

  const sourceLabel = activeSource === "file" ? "File MP4" : "Webcam";
  const micLabel = micEnabled ? "ON" : "OFF";
  ui.statusText.innerHTML =
    `Fonte <strong>${sourceLabel}</strong> | Mic <strong>${micLabel}</strong> | ` +
    `Audio <strong>${audioIntensity.toFixed(2)}</strong> | ` +
    `Basse <strong>${lowFreqLevel.toFixed(2)}</strong> | ` +
    `Movimento <strong>${motionIntensity.toFixed(2)}</strong>`;
}

window.addEventListener("beforeunload", () => {
  if (fileObjectUrl) {
    URL.revokeObjectURL(fileObjectUrl);
    fileObjectUrl = "";
  }

  disableMicrophone();

  if (webcamCapture && webcamCapture.elt && webcamCapture.elt.srcObject) {
    webcamCapture.elt.srcObject.getTracks().forEach((track) => track.stop());
  }
});

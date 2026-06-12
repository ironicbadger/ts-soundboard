const state = {
  audioDir: "",
  sounds: [],
  selectedId: null,
  players: new Map(),
  recent: [],
  metadata: new Map(),
  waveforms: new Map(),
  waveformRequests: new Set(),
  waveformQueue: [],
  activeWaveforms: 0,
  waveObserver: null,
  settings: new Map(),
  masterVolume: Number(localStorage.getItem("masterVolume") || "0.9"),
  audioContext: null,
};

const els = {
  grid: document.getElementById("sound-grid"),
  empty: document.getElementById("empty-state"),
  soundCount: document.getElementById("sound-count"),
  recentCount: document.getElementById("recent-count"),
  libraryPath: document.getElementById("library-path"),
  nowPlaying: document.getElementById("now-playing"),
  masterVolume: document.getElementById("master-volume"),
  pauseAll: document.getElementById("pause-all"),
  stopAll: document.getElementById("stop-all"),
  fadeAll: document.getElementById("fade-all"),
  reloadLibrary: document.getElementById("reload-library"),
  selectedName: document.getElementById("selected-name"),
  selectedFile: document.getElementById("selected-file"),
  selectedVolume: document.getElementById("selected-volume"),
  selectedVolumeLabel: document.getElementById("selected-volume-label"),
  selectedLoop: document.getElementById("selected-loop"),
  selectedHold: document.getElementById("selected-hold"),
  selectedIn: document.getElementById("selected-in"),
  selectedRemaining: document.getElementById("selected-remaining"),
  selectedOut: document.getElementById("selected-out"),
  restartSound: document.getElementById("restart-sound"),
  stopSound: document.getElementById("stop-sound"),
  fadeSound: document.getElementById("fade-sound"),
  largeWave: document.getElementById("large-wave"),
  largePlayhead: document.getElementById("large-playhead"),
};

els.masterVolume.value = String(state.masterVolume);

async function loadLibrary(useReload = false) {
  const endpoint = useReload ? "/api/reload" : "/api/sounds";
  const res = await fetch(endpoint, { method: useReload ? "POST" : "GET" });
  if (!res.ok) {
    throw new Error(`Library request failed: ${res.status}`);
  }
  const payload = await res.json();
  state.audioDir = payload.audioDir || "";
  state.sounds = payload.sounds || [];
  state.metadata.clear();
  state.waveforms.clear();
  state.waveformRequests.clear();
  state.waveformQueue = [];
  state.activeWaveforms = 0;
  const first = state.sounds[0];
  if (!state.selectedId || !state.sounds.some((sound) => sound.id === state.selectedId)) {
    state.selectedId = first ? first.id : null;
  }
  render();
  hydrateMetadata();
}

function render() {
  els.soundCount.textContent = String(state.sounds.length);
  els.recentCount.textContent = String(state.recent.length);
  els.libraryPath.textContent = state.audioDir;
  els.grid.innerHTML = "";
  els.empty.classList.toggle("hidden", state.sounds.length !== 0);

  for (const [index, sound] of state.sounds.entries()) {
    els.grid.appendChild(soundCard(sound, index));
  }

  renderInspector();
}

function soundCard(sound, index) {
  const meta = state.metadata.get(sound.id);
  const player = state.players.get(sound.id);
  const isPlaying = Boolean(player && !player.audio.paused);
  const card = document.createElement("div");
  card.className = "sound-card";
  card.dataset.soundId = sound.id;
  card.style.setProperty("--card-accent", sound.color);
  card.style.setProperty("--card-soft", hexToRGBA(sound.color, 0.16));
  card.style.setProperty("--progress", player ? String(playProgress(player)) : "0");
  card.classList.toggle("is-playing", isPlaying);

  const trigger = document.createElement("button");
  trigger.className = "sound-trigger";
  trigger.type = "button";
  trigger.setAttribute("aria-label", `Play ${sound.name}`);

  const title = document.createElement("div");
  title.className = "sound-title";
  title.textContent = sound.name;

  const canvas = document.createElement("canvas");
  canvas.className = "mini-wave";
  canvas.width = 260;
  canvas.height = 76;
  canvas.dataset.waveId = sound.id;
  observeWaveCanvas(canvas);

  const metaRow = document.createElement("div");
  metaRow.className = "sound-meta";
  const elapsed = document.createElement("span");
  elapsed.className = "elapsed";
  elapsed.textContent = player ? formatTime(player.audio.currentTime) : "0:00.0";
  const key = document.createElement("span");
  key.className = "sound-key";
  key.textContent = String(index + 1);
  const duration = document.createElement("span");
  duration.className = "duration";
  duration.textContent = meta ? formatTime(meta.duration) : "--:--";
  metaRow.append(elapsed, key, duration);

  trigger.append(title, canvas, metaRow);
  trigger.addEventListener("click", () => {
    if (getSettings(sound.id).hold) {
      return;
    }
    selectSound(sound.id);
    playSound(sound.id);
  });
  trigger.addEventListener("pointerdown", () => {
    const settings = getSettings(sound.id);
    if (settings.hold) {
      selectSound(sound.id);
      playSound(sound.id);
    }
  });
  trigger.addEventListener("pointerup", () => {
    const settings = getSettings(sound.id);
    if (settings.hold) {
      stopSound(sound.id);
    }
  });

  const stopButton = document.createElement("button");
  stopButton.className = "card-stop";
  stopButton.type = "button";
  stopButton.hidden = !isPlaying;
  stopButton.title = `Stop ${sound.name}`;
  stopButton.setAttribute("aria-label", `Stop ${sound.name}`);
  stopButton.appendChild(document.createElement("span"));
  stopButton.addEventListener("click", (event) => {
    event.stopPropagation();
    selectSound(sound.id);
    stopSound(sound.id);
  });

  card.append(trigger, stopButton);
  requestAnimationFrame(() => drawWaveFor(sound.id));
  return card;
}

function renderInspector() {
  const sound = selectedSound();
  if (!sound) {
    els.selectedName.value = "";
    els.selectedFile.textContent = "File: none";
    els.selectedVolume.value = "1";
    els.selectedVolumeLabel.textContent = "100%";
    els.selectedLoop.checked = false;
    els.selectedHold.checked = false;
    els.selectedIn.textContent = "In: 0:00.0";
    els.selectedRemaining.textContent = "Left: 0:00.0";
    els.selectedOut.textContent = "Out: 0:00.0";
    drawEmptyWave(els.largeWave, "#7c3aed");
    return;
  }

  const settings = getSettings(sound.id);
  const meta = state.metadata.get(sound.id);
  const player = state.players.get(sound.id);
  const duration = player?.audio.duration || meta?.duration || 0;
  const current = player ? player.audio.currentTime : 0;

  els.selectedName.value = sound.name;
  els.selectedFile.textContent = `File: ${sound.relPath}`;
  els.selectedVolume.value = String(settings.volume);
  els.selectedVolumeLabel.textContent = `${Math.round(settings.volume * 100)}%`;
  els.selectedLoop.checked = settings.loop;
  els.selectedHold.checked = settings.hold;
  els.selectedIn.textContent = `In: ${formatTime(current)}`;
  els.selectedRemaining.textContent = `Left: ${formatTime(Math.max(duration - current, 0))}`;
  els.selectedOut.textContent = `Out: ${formatTime(duration)}`;
  document.querySelector(".inspector-wave").style.setProperty("--selected-accent", sound.color);
  els.largePlayhead.classList.toggle("active", Boolean(player && duration));
  els.largePlayhead.style.transform = `translateX(${Math.max(0, Math.min(1, current / (duration || 1))) * els.largeWave.clientWidth}px)`;
  queueWaveform(sound.id);
  drawWaveFor(sound.id);
}

function selectSound(id) {
  state.selectedId = id;
  renderInspector();
}

function selectedSound() {
  return state.sounds.find((sound) => sound.id === state.selectedId) || null;
}

async function playSound(id) {
  const sound = state.sounds.find((item) => item.id === id);
  if (!sound) {
    return;
  }

  stopSound(id);
  const settings = getSettings(id);
  const audio = new Audio(sound.url);
  audio.preload = "auto";
  audio.volume = state.masterVolume * settings.volume;
  audio.loop = settings.loop;

  const player = {
    audio,
    sound,
    fading: false,
    raf: 0,
  };
  state.players.set(id, player);
  addRecent(id);

  audio.addEventListener("loadedmetadata", () => {
    setDuration(id, audio.duration);
    updatePlayer(id);
  });
  audio.addEventListener("ended", () => {
    stopSound(id, false);
  });
  audio.addEventListener("error", () => {
    stopSound(id, false);
  });

  try {
    await audio.play();
    els.nowPlaying.textContent = sound.name;
    tickPlayer(id);
  } catch (err) {
    state.players.delete(id);
    els.nowPlaying.textContent = err?.name === "NotAllowedError" ? "Click again to play" : "Playback error";
    if (err?.name !== "NotAllowedError") {
      console.error(err);
    }
  }
}

function tickPlayer(id) {
  const player = state.players.get(id);
  if (!player) {
    return;
  }
  updatePlayer(id);
  player.raf = requestAnimationFrame(() => tickPlayer(id));
}

function updatePlayer(id) {
  const player = state.players.get(id);
  const card = document.querySelector(`[data-sound-id="${CSS.escape(id)}"]`);
  if (!player) {
    if (card) {
      card.style.setProperty("--progress", "0");
      card.classList.remove("is-playing");
      const stopButton = card.querySelector(".card-stop");
      if (stopButton) {
        stopButton.hidden = true;
      }
      const elapsed = card.querySelector(".elapsed");
      if (elapsed) {
        elapsed.textContent = "0:00.0";
      }
    }
    renderInspector();
    return;
  }

  if (card) {
    const isPlaying = !player.audio.paused;
    card.style.setProperty("--progress", String(playProgress(player)));
    card.classList.toggle("is-playing", isPlaying);
    const stopButton = card.querySelector(".card-stop");
    if (stopButton) {
      stopButton.hidden = !isPlaying;
    }
    const elapsed = card.querySelector(".elapsed");
    if (elapsed) {
      elapsed.textContent = formatTime(player.audio.currentTime);
    }
  }
  if (state.selectedId === id) {
    renderInspector();
  }
}

function stopSound(id, resetAudio = true) {
  const player = state.players.get(id);
  if (!player) {
    updatePlayer(id);
    return;
  }
  cancelAnimationFrame(player.raf);
  player.audio.pause();
  if (resetAudio) {
    player.audio.currentTime = 0;
  }
  state.players.delete(id);
  updatePlayer(id);
  if (state.players.size === 0) {
    els.nowPlaying.textContent = "Ready";
  }
}

function stopAll() {
  for (const id of [...state.players.keys()]) {
    stopSound(id);
  }
}

function pauseAll() {
  for (const player of state.players.values()) {
    cancelAnimationFrame(player.raf);
    player.audio.pause();
  }
  for (const id of state.players.keys()) {
    updatePlayer(id);
  }
  els.nowPlaying.textContent = "Paused";
}

function fadeSound(id) {
  const player = state.players.get(id);
  if (!player || player.fading) {
    return;
  }
  player.fading = true;
  const startVolume = player.audio.volume;
  const started = performance.now();
  const duration = 800;
  const fade = (now) => {
    const progress = Math.min((now - started) / duration, 1);
    player.audio.volume = startVolume * (1 - progress);
    if (progress < 1 && state.players.has(id)) {
      requestAnimationFrame(fade);
      return;
    }
    stopSound(id);
  };
  requestAnimationFrame(fade);
}

function fadeAll() {
  for (const id of [...state.players.keys()]) {
    fadeSound(id);
  }
}

function restartSound(id) {
  const player = state.players.get(id);
  if (player) {
    player.audio.currentTime = 0;
    updatePlayer(id);
    return;
  }
  playSound(id);
}

function playProgress(player) {
  const duration = player.audio.duration || state.metadata.get(player.sound.id)?.duration || 0;
  if (!duration) {
    return 0;
  }
  return Math.max(0, Math.min(1, player.audio.currentTime / duration));
}

function getSettings(id) {
  if (!state.settings.has(id)) {
    state.settings.set(id, { volume: 1, loop: false, hold: false });
  }
  return state.settings.get(id);
}

function applySelectedSettings() {
  const sound = selectedSound();
  if (!sound) {
    return;
  }
  const settings = getSettings(sound.id);
  settings.volume = Number(els.selectedVolume.value);
  settings.loop = els.selectedLoop.checked;
  settings.hold = els.selectedHold.checked;
  els.selectedVolumeLabel.textContent = `${Math.round(settings.volume * 100)}%`;

  const player = state.players.get(sound.id);
  if (player) {
    player.audio.volume = state.masterVolume * settings.volume;
    player.audio.loop = settings.loop;
  }
}

function setDuration(id, duration) {
  if (!Number.isFinite(duration) || duration <= 0) {
    return;
  }
  const meta = state.metadata.get(id) || {};
  meta.duration = duration;
  state.metadata.set(id, meta);
  const card = document.querySelector(`[data-sound-id="${CSS.escape(id)}"]`);
  const durationEl = card?.querySelector(".duration");
  if (durationEl) {
    durationEl.textContent = formatTime(duration);
  }
}

function addRecent(id) {
  state.recent = [id, ...state.recent.filter((item) => item !== id)].slice(0, 12);
  els.recentCount.textContent = String(state.recent.length);
}

function hydrateMetadata() {
  for (const sound of state.sounds) {
    if (state.metadata.get(sound.id)?.duration) {
      continue;
    }
    const audio = new Audio(sound.url);
    audio.preload = "metadata";
    audio.addEventListener("loadedmetadata", () => setDuration(sound.id, audio.duration), { once: true });
  }
}

function observeWaveCanvas(canvas) {
  if (!("IntersectionObserver" in window)) {
    queueWaveform(canvas.dataset.waveId);
    return;
  }
  if (!state.waveObserver) {
    state.waveObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          queueWaveform(entry.target.dataset.waveId);
          state.waveObserver.unobserve(entry.target);
        }
      },
      { root: document.querySelector(".board"), rootMargin: "180px" },
    );
  }
  state.waveObserver.observe(canvas);
}

function queueWaveform(id) {
  if (!id || state.waveforms.has(id) || state.waveformRequests.has(id)) {
    return;
  }
  state.waveformRequests.add(id);
  state.waveformQueue.push(id);
  pumpWaveformQueue();
}

function pumpWaveformQueue() {
  while (state.activeWaveforms < 2 && state.waveformQueue.length > 0) {
    const id = state.waveformQueue.shift();
    const sound = state.sounds.find((item) => item.id === id);
    if (!sound) {
      state.waveformRequests.delete(id);
      continue;
    }
    state.activeWaveforms += 1;
    decodeWaveform(sound)
      .then(() => drawWaveFor(id))
      .finally(() => {
        state.activeWaveforms -= 1;
        pumpWaveformQueue();
      });
  }
}

async function decodeWaveform(sound) {
  try {
    const ctx = audioContext();
    const res = await fetch(sound.url);
    if (!res.ok) {
      throw new Error(`Audio request failed: ${res.status}`);
    }
    const bytes = await res.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(bytes);
    const data = audioBuffer.getChannelData(0);
    const sampleCount = 96;
    const blockSize = Math.max(1, Math.floor(data.length / sampleCount));
    const peaks = [];
    for (let i = 0; i < sampleCount; i += 1) {
      let peak = 0;
      const start = i * blockSize;
      const end = Math.min(start + blockSize, data.length);
      for (let j = start; j < end; j += 1) {
        peak = Math.max(peak, Math.abs(data[j]));
      }
      peaks.push(peak);
    }
    state.waveforms.set(sound.id, peaks);
    setDuration(sound.id, audioBuffer.duration);
  } catch (err) {
    state.waveforms.set(sound.id, placeholderPeaks(sound.id));
  }
}

function audioContext() {
  if (!state.audioContext) {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    state.audioContext = new AudioContext();
  }
  return state.audioContext;
}

function drawWaveFor(id) {
  const sound = state.sounds.find((item) => item.id === id);
  if (!sound) {
    return;
  }
  const peaks = state.waveforms.get(id) || placeholderPeaks(id);
  document.querySelectorAll(`[data-wave-id="${CSS.escape(id)}"]`).forEach((canvas) => {
    drawWave(canvas, peaks, sound.color);
  });
  if (state.selectedId === id) {
    drawWave(els.largeWave, peaks, sound.color);
  }
}

function drawWave(canvas, peaks, color) {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.floor(canvas.clientWidth || canvas.width));
  const height = Math.max(1, Math.floor(canvas.clientHeight || canvas.height));
  if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
    canvas.width = width * ratio;
    canvas.height = height * ratio;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const mid = height / 2;
  const barWidth = Math.max(1, width / peaks.length - 1);
  ctx.fillStyle = hexToRGBA(color, 0.26);
  for (let i = 0; i < peaks.length; i += 1) {
    const amp = Math.max(0.05, peaks[i]);
    const barHeight = amp * (height - 8);
    const x = i * (width / peaks.length);
    const y = mid - barHeight / 2;
    ctx.fillRect(x, y, barWidth, barHeight);
  }

  ctx.fillStyle = color;
  const player = state.players.get(state.selectedId);
  const selectedProgress = player ? playProgress(player) : 0;
  const clipWidth = width * selectedProgress;
  if (canvas === els.largeWave && clipWidth > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, clipWidth, height);
    ctx.clip();
    for (let i = 0; i < peaks.length; i += 1) {
      const amp = Math.max(0.05, peaks[i]);
      const barHeight = amp * (height - 8);
      const x = i * (width / peaks.length);
      const y = mid - barHeight / 2;
      ctx.fillRect(x, y, barWidth, barHeight);
    }
    ctx.restore();
  }
}

function drawEmptyWave(canvas, color) {
  drawWave(canvas, placeholderPeaks("empty"), color);
}

function placeholderPeaks(id) {
  let seed = 0;
  for (let i = 0; i < id.length; i += 1) {
    seed = (seed * 31 + id.charCodeAt(i)) >>> 0;
  }
  const peaks = [];
  for (let i = 0; i < 96; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    peaks.push(0.12 + (seed / 4294967295) * 0.72);
  }
  return peaks;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "0:00.0";
  }
  const minutes = Math.floor(seconds / 60);
  const whole = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds % 1) * 10);
  return `${minutes}:${String(whole).padStart(2, "0")}.${tenths}`;
}

function hexToRGBA(hex, alpha) {
  const value = hex.replace("#", "");
  const num = Number.parseInt(value, 16);
  const red = (num >> 16) & 255;
  const green = (num >> 8) & 255;
  const blue = num & 255;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

els.masterVolume.addEventListener("input", () => {
  state.masterVolume = Number(els.masterVolume.value);
  localStorage.setItem("masterVolume", String(state.masterVolume));
  for (const [id, player] of state.players) {
    player.audio.volume = state.masterVolume * getSettings(id).volume;
  }
});

els.pauseAll.addEventListener("click", pauseAll);
els.stopAll.addEventListener("click", stopAll);
els.fadeAll.addEventListener("click", fadeAll);
els.reloadLibrary.addEventListener("click", () => loadLibrary(true));
els.selectedVolume.addEventListener("input", applySelectedSettings);
els.selectedLoop.addEventListener("change", applySelectedSettings);
els.selectedHold.addEventListener("change", applySelectedSettings);
els.restartSound.addEventListener("click", () => {
  const sound = selectedSound();
  if (sound) {
    restartSound(sound.id);
  }
});
els.stopSound.addEventListener("click", () => {
  const sound = selectedSound();
  if (sound) {
    stopSound(sound.id);
  }
});
els.fadeSound.addEventListener("click", () => {
  const sound = selectedSound();
  if (sound) {
    fadeSound(sound.id);
  }
});

window.addEventListener("resize", () => {
  for (const sound of state.sounds) {
    drawWaveFor(sound.id);
  }
});

loadLibrary().catch((err) => {
  console.error(err);
  els.empty.classList.remove("hidden");
  els.empty.querySelector("h1").textContent = "Library unavailable";
  els.empty.querySelector("p").textContent = err.message;
});

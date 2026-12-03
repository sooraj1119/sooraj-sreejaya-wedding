// SOORAJ & SREEJAYA WEDDING INVITATION
// Crash-Proof & Butter-Smooth FramePlayer Engine (v8.9)
// Whole-film HTTP warmup, quarter-frame crossfade blending, anti-thrash reverse scroll, & strict VRAM budget

const STATIC_MANIFEST = {
  fps: 24,
  columns: 4,
  rows: 2,
  variants: {
    mobile: { width: 252, height: 448, count: 1210, sheets: 152 },
    desktop: { width: 810, height: 1440, count: 1210, sheets: 152 }
  }
};

const WARM_HORIZON_SHEETS = 24;
const DEBUG = typeof location !== "undefined" && new URLSearchParams(location.search).has("debug");

function closeBitmap(bitmap) {
  if (!bitmap) return;
  try {
    if (typeof bitmap.close === "function") bitmap.close();
  } catch {}
}

class FrameSheets {
  constructor(manifest, variant, framesBase, maxCacheSheets, maxConcurrent, onLoad) {
    this.framesBase = framesBase;
    this.manifest = manifest;
    this.variant = variant;
    this.info = manifest.variants[variant] || manifest.variants["mobile"] || manifest.variants["desktop"];
    this.perSheet = manifest.columns * manifest.rows;
    this.maxCacheSheets = Math.max(4, maxCacheSheets);
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.behindSheets = this.maxCacheSheets >= 10 ? 3 : 2;
    this.prefetchSheets = Math.max(2, this.maxCacheSheets - this.behindSheets - 1);
    this.cache = new Map();
    this.blobs = new Map();
    this.blobBytes = 0;
    const devMem = typeof navigator !== "undefined" ? (navigator.deviceMemory || 4) : 4;
    this.maxBlobBytes = devMem <= 2 ? (28 * 1024 * 1024) : (96 * 1024 * 1024);
    this.loading = new Set();
    this.inFlight = new Map();
    this.abortControllers = new Map();
    this.staleCancelled = new Set();
    this.retryCounts = new Map();
    this.backoffUntil = new Map();
    this.retryTimers = new Set();
    this.wanted = [];
    this.lastFocusSheet = 0;
    this.lastFocusAt = 0;
    this.onLoad = onLoad;
    this.closed = false;
  }

  sheetUrl(index) {
    const ver = this.variant === "mobile" ? "9.5" : "8.7";
    return `${this.framesBase}/${this.variant}/${String(index).padStart(3, "0")}.webp?v=${ver}`;
  }

  async fetchBlob(index, timeoutMs = 12000, controller = new AbortController()) {
    const cachedBlob = this.blobs.get(index);
    if (cachedBlob) return cachedBlob;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(this.sheetUrl(index), { signal: controller.signal });
      if (!response.ok) throw new Error(`Sheet ${index} status ${response.status}`);
      const blob = await response.blob();
      if (!this.closed && !this.blobs.has(index) && (this.blobBytes + blob.size) <= this.maxBlobBytes) {
        this.blobs.set(index, blob);
        this.blobBytes += blob.size;
      }
      return blob;
    } finally {
      clearTimeout(timer);
    }
  }

  storeBitmap(index, bitmap) {
    if (this.closed) {
      closeBitmap(bitmap);
      return null;
    }
    const existing = this.cache.get(index);
    if (existing && existing !== bitmap) {
      closeBitmap(existing);
      this.cache.delete(index);
    } else if (existing === bitmap) {
      this.cache.delete(index);
    }
    this.cache.set(index, bitmap);
    this.evictExcess(this.lastFocusSheet);
    return bitmap;
  }

  invalidate(index) {
    const bmp = this.cache.get(index);
    if (bmp) {
      closeBitmap(bmp);
      this.cache.delete(index);
    }
  }

  fetchAndDecode(index, timeoutMs = 12000) {
    if (this.closed) return Promise.resolve(null);
    if (this.cache.has(index)) {
      const existing = this.cache.get(index);
      this.cache.delete(index);
      this.cache.set(index, existing);
      return Promise.resolve(existing);
    }
    if (this.inFlight.has(index)) {
      return this.inFlight.get(index);
    }

    const controller = new AbortController();
    this.abortControllers.set(index, controller);
    const job = (async () => {
      let bitmap = null;
      try {
        const blob = await this.fetchBlob(index, timeoutMs, controller);
        if (this.closed) return null;

        if ("createImageBitmap" in window) {
          bitmap = await createImageBitmap(blob);
        } else {
          const url = URL.createObjectURL(blob);
          const image = new Image();
          image.src = url;
          try {
            await image.decode();
          } finally {
            URL.revokeObjectURL(url);
          }
          image.close = () => { image.src = ""; };
          bitmap = image;
        }

        this.retryCounts.delete(index);
        this.backoffUntil.delete(index);
        const stored = this.storeBitmap(index, bitmap);
        if (stored) {
          this.onLoad();
        }
        return stored;
      } catch (err) {
        closeBitmap(bitmap);
        throw err;
      } finally {
        this.abortControllers.delete(index);
        this.inFlight.delete(index);
      }
    })();

    this.inFlight.set(index, job);
    return job;
  }

  focus(sheet, direction = 1) {
    const dir = direction || 1;
    this.lastFocusSheet = sheet;
    this.lastFocusAt = Date.now();
    const wanted = [];

    if (sheet >= 0 && sheet < this.info.sheets) {
      wanted.push(sheet);
    }
    for (let i = 1; i <= this.prefetchSheets; i++) {
      const idx = sheet + i * dir;
      if (idx >= 0 && idx < this.info.sheets && !wanted.includes(idx)) {
        wanted.push(idx);
      }
    }
    for (let b = 1; b <= this.behindSheets; b++) {
      const behind = sheet - b * dir;
      if (behind >= 0 && behind < this.info.sheets && !wanted.includes(behind)) {
        wanted.push(behind);
      }
    }

    this.wanted = wanted;
    this.evictExcess(sheet);
    this.pump();
  }

  evictExcess(focusSheet = this.lastFocusSheet) {
    if (this.cache.size <= this.maxCacheSheets) return;
    const ranked = [...this.cache.keys()].sort((a, b) => Math.abs(b - focusSheet) - Math.abs(a - focusSheet));
    for (const index of ranked) {
      if (this.cache.size <= this.maxCacheSheets) break;
      closeBitmap(this.cache.get(index));
      this.cache.delete(index);
    }
  }

  trimToMinimal(keepCount = 3) {
    const focus = this.lastFocusSheet;
    const ranked = [...this.cache.keys()].sort((a, b) => Math.abs(b - focus) - Math.abs(a - focus));
    for (const index of ranked) {
      if (this.cache.size <= keepCount) break;
      closeBitmap(this.cache.get(index));
      this.cache.delete(index);
    }
  }

  abortStaleLoading() {
    let victim = -1;
    let maxDist = -1;
    for (const idx of this.loading) {
      if (this.wanted.includes(idx)) continue;
      const dist = Math.abs(idx - this.lastFocusSheet);
      if (dist > Math.min(this.maxCacheSheets, 6) && dist > maxDist) {
        maxDist = dist;
        victim = idx;
      }
    }
    if (victim === -1) return false;
    this.staleCancelled.add(victim);
    this.loading.delete(victim);
    this.abortControllers.get(victim)?.abort();
    return true;
  }

  pump() {
    if (this.closed) return;
    const now = Date.now();
    for (const index of this.wanted) {
      if (this.cache.has(index) || this.loading.has(index) || this.inFlight.has(index)) {
        continue;
      }
      const retries = this.retryCounts.get(index) || 0;
      if (retries >= 8) continue;
      if (now < (this.backoffUntil.get(index) || 0)) continue;
      if (this.loading.size >= this.maxConcurrent && !this.abortStaleLoading()) {
        break;
      }

      this.loading.add(index);
      this.fetchAndDecode(index)
        .catch((err) => {
          if (this.closed) return;
          if (this.staleCancelled.delete(index) || err?.name === "AbortError") {
            return;
          }
          const n = (this.retryCounts.get(index) || 0) + 1;
          this.retryCounts.set(index, n);
          const delay = Math.min(15000, 1500 * n);
          this.backoffUntil.set(index, Date.now() + delay);
          const timer = setTimeout(() => {
            this.retryTimers.delete(timer);
            if (!this.closed) this.pump();
          }, delay);
          this.retryTimers.add(timer);
        })
        .finally(() => {
          this.staleCancelled.delete(index);
          this.loading.delete(index);
          this.pump();
        });
    }
  }

  getBestAvailableSheet(targetSheet) {
    if (this.cache.has(targetSheet)) return targetSheet;
    for (let s = targetSheet - 1; s >= 0; s--) {
      if (this.cache.has(s)) return s;
    }
    for (let s = targetSheet + 1; s < this.info.sheets; s++) {
      if (this.cache.has(s)) return s;
    }
    return -1;
  }

  dispose() {
    this.closed = true;
    for (const ctrl of this.abortControllers.values()) {
      ctrl.abort();
    }
    this.abortControllers.clear();
    this.staleCancelled.clear();
    for (const timer of this.retryTimers) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    for (const bitmap of this.cache.values()) {
      closeBitmap(bitmap);
    }
    this.cache.clear();
    this.blobs.clear();
    this.blobBytes = 0;
    this.inFlight.clear();
    this.loading.clear();
  }
}

export class FramePlayer {
  constructor({
    canvas,
    status,
    framesBase = "./frames",
    poster,
    onFrame,
    onReady,
    onError,
    onProgress,
  }) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d", { alpha: false });
    this.framesBase = framesBase;
    this.status = status;
    this.onFrame = onFrame;
    this.onReady = onReady;
    this.onError = onError;
    this.onProgress = onProgress;
    this.frame = -1;
    this.lastBlend = 0;
    this.lastTargetIndex = 0;
    this.scrollDir = 1;
    this._focusSheet = -1;
    this._focusDir = 0;
    this.pendingJump = null;
    this.pendingIndex = null;
    this.pendingBlend = 0;
    this.ready = false;
    this.closed = false;
    this.warmedHttp = new Set();
    this.warmFails = new Map();
    this.lastCanvasW = 0;
    this.lastCanvasH = 0;

    this._onContextLost = (e) => {
      e.preventDefault();
    };
    this._onContextRestored = () => {
      if (!this.closed && this.frame >= 0 && this.store) {
        this.drawFrame(this.frame, true, this.lastBlend);
      }
    };
    this.canvas.addEventListener("contextlost", this._onContextLost);
    this.canvas.addEventListener("contextrestored", this._onContextRestored);

    if (poster) {
      this.poster = new Image();
      this.poster.src = poster;
      this.poster.onload = () => {
        if (!this.closed && this.frame < 0) this.drawPoster();
      };
    }
    this.resize();
  }

  async load() {
    try {
      this.fps = STATIC_MANIFEST.fps;
      this.perSheet = STATIC_MANIFEST.columns * STATIC_MANIFEST.rows;
      this.columns = STATIC_MANIFEST.columns;

      const isSmallOrTouch = typeof window !== "undefined" && (matchMedia("(pointer: coarse)").matches || window.innerWidth <= 900 || Math.min(window.innerWidth, window.innerHeight) < 600);
      this.isSmallOrTouch = isSmallOrTouch;
      this.variant = isSmallOrTouch ? "mobile" : "desktop";
      this.info = STATIC_MANIFEST.variants[this.variant] || STATIC_MANIFEST.variants["mobile"];
      this.duration = this.info.count / this.fps;
      this.end = (this.info.count - 1) / this.fps;

      // Keep cache + concurrent in-flight decodes strictly within mobile/desktop VRAM budget
      const activeConcurrency = 3;
      const sheetBytes = Math.max(
        1,
        (this.info.width * STATIC_MANIFEST.columns) * (this.info.height * STATIC_MANIFEST.rows) * 4,
      );
      const vramBudget = isSmallOrTouch ? (136 * 1024 * 1024) : (290 * 1024 * 1024);
      const maxCacheSheets = Math.max(4, Math.min(16, Math.floor(vramBudget / sheetBytes) - activeConcurrency));

      this.store = new FrameSheets(
        STATIC_MANIFEST,
        this.variant,
        this.framesBase,
        maxCacheSheets,
        activeConcurrency,
        () => this.onSheet(),
      );
      if (DEBUG) this.canvas.dataset.maxCacheSheets = String(maxCacheSheets);
      this.resize();

      // Stage 1: Verify and decode initial GPU runway (sheets 0..N-1) so 404/offline fails fast
      const total = this.info.sheets;
      const initialDecodeCount = Math.min(total, Math.min(5, maxCacheSheets));
      let completed = 0;
      this.onProgress?.(0.02, "Preparing your journey...");

      const initialTasks = Array.from({ length: initialDecodeCount }, async (_, i) => {
        try {
          await this.store.fetchAndDecode(i, 9000);
          this.warmedHttp.add(i);
        } catch {}
        completed += 1;
        if (!this.ready && !this.closed) {
          this.onProgress?.(0.02 + (completed / total) * 0.96, "Preparing your journey...");
        }
      });

      await Promise.race([
        Promise.all(initialTasks),
        new Promise((resolve) => setTimeout(resolve, 6000)),
      ]);
      if (this.closed) return;

      if (!this.store.cache.has(0)) {
        await Promise.race([
          this.store.fetchAndDecode(0, 5000).catch(() => null),
          new Promise((r) => setTimeout(r, 5000)),
        ]);
      }
      if (this.closed) return;

      if (!this.store.cache.has(0) && this.store.cache.size === 0) {
        return this.fail(new Error("First frames unavailable"));
      }

      // Stage 2: Preload remaining sprite sheets into memory/HTTP cache before unlocking scroll
      const conn = typeof navigator !== "undefined" ? navigator.connection : null;
      if (!conn?.saveData) {
        let nextToFetch = initialDecodeCount;
        const preloadWorkers = Math.min(total - initialDecodeCount, isSmallOrTouch ? 4 : 6);
        const runPreloadWorker = async () => {
          while (!this.closed) {
            const idx = nextToFetch++;
            if (idx >= total) break;
            if (!this.store.blobs.has(idx) && !this.store.cache.has(idx)) {
              for (let attempt = 1; attempt <= 3 && !this.closed; attempt++) {
                try {
                  await this.store.fetchBlob(idx, 12000);
                  this.warmedHttp.add(idx);
                  break;
                } catch {
                  if (attempt < 3) {
                    await new Promise((r) => setTimeout(r, 400 * attempt));
                  } else {
                    this.warmedHttp.add(idx);
                    this.warmFails.set(idx, attempt);
                  }
                }
              }
            } else {
              this.warmedHttp.add(idx);
            }
            completed += 1;
            if (!this.ready && !this.closed) {
              const ratio = Math.min(0.99, 0.02 + (completed / total) * 0.97);
              this.onProgress?.(ratio, "Loading cinematic scenes...");
            }
          }
        };
        if (preloadWorkers > 0) {
          await Promise.all(Array.from({ length: preloadWorkers }, runPreloadWorker));
        }
      }
      if (this.closed) return;

      // Top up GPU VRAM cache with first sheets from RAM blobs cleanly before reveal
      const gpuPreloadCount = Math.min(total, maxCacheSheets);
      const gpuTopUp = [];
      for (let i = 0; i < gpuPreloadCount; i++) {
        if (!this.store.cache.has(i)) {
          gpuTopUp.push(this.store.fetchAndDecode(i, 6000).catch(() => null));
        }
      }
      if (gpuTopUp.length > 0) await Promise.all(gpuTopUp);
      if (this.closed) return;

      this.lastCanvasW = this.lastCanvasH = 0;
      this.resize();
      this.drawFrame(0, true);
      this.ready = true;
      this.onProgress?.(1, "");
      this.onReady?.({ duration: this.duration, fps: this.fps });

      // Fallback warm stream only activates if saveData skipped full preload
      if (this.warmedHttp.size < total) {
        this.startHttpWarmStream();
      }
    } catch (error) {
      this.fail(error);
    }
  }

  async startHttpWarmStream() {
    const conn = typeof navigator !== "undefined" ? navigator.connection : null;
    if (conn?.saveData || /(^|-)(slow-2g|2g|3g)$/.test(conn?.effectiveType || "")) {
      return;
    }

    const total = this.info.sheets;
    const worker = async () => {
      while (!this.closed) {
        if (document.hidden || (this.store && (this.store.loading.size > 0 || (Date.now() - this.store.lastFocusAt) < 350))) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        const focus = this.store ? this.store.lastFocusSheet : 0;
        const horizonStart = Math.max(0, focus - 6);
        const horizonEnd = Math.min(total - 1, focus + WARM_HORIZON_SHEETS);
        let nextIdx = -1;
        for (let i = Math.max(0, focus); i <= horizonEnd; i++) {
          if (!this.warmedHttp.has(i) && !this.store?.cache.has(i)) {
            nextIdx = i;
            break;
          }
        }
        if (nextIdx === -1) {
          for (let i = Math.max(0, focus - 1); i >= horizonStart; i--) {
            if (!this.warmedHttp.has(i) && !this.store?.cache.has(i)) {
              nextIdx = i;
              break;
            }
          }
        }
        if (nextIdx === -1) {
          if (this.warmedHttp.size >= total) break;
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        this.warmedHttp.add(nextIdx);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12000);
        let ok = false;
        try {
          const resp = await fetch(this.store.sheetUrl(nextIdx), { signal: ctrl.signal });
          if (resp.ok) {
            await resp.arrayBuffer();
            ok = true;
          }
        } catch {} finally {
          clearTimeout(timer);
        }
        if (!ok) {
          const n = (this.warmFails.get(nextIdx) || 0) + 1;
          this.warmFails.set(nextIdx, n);
          if (n < 3) this.warmedHttp.delete(nextIdx);
          await new Promise((r) => setTimeout(r, 1500 * n));
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    worker();
  }

  trimForBackground() {
    this.store?.trimToMinimal(3);
    if (DEBUG && this.store) {
      this.canvas.dataset.cachedSheets = String(this.store.cache.size);
    }
  }

  onSheet() {
    if (this.pendingJump === null && this.frame < 0) {
      this.drawFrame(0);
    }
    if (this.pendingJump !== null) {
      const index = this.pendingIndex ?? Math.round(this.pendingJump * this.fps);
      if (this.drawFrame(index, false, this.pendingBlend || 0)) {
        this.pendingJump = null;
        this.pendingIndex = null;
      }
    }
  }

  drawPoster() {
    if (!this.context || !this.poster?.complete || !this.poster.naturalWidth) return;
    try {
      this.drawImage(
        this.poster,
        0,
        0,
        this.poster.naturalWidth,
        this.poster.naturalHeight,
      );
    } catch {}
  }

  resize() {
    if (!this.context) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);

    if (this.lastCanvasW && this.lastCanvasH) {
      const dw = Math.abs(this.lastCanvasW - w);
      const dh = Math.abs(this.lastCanvasH - h);
      if (dw < 4 && dh < 60) {
        return; // ignore mobile address bar shifts
      }
    }

    this.lastCanvasW = w;
    this.lastCanvasH = h;
    this.width = w;
    this.height = h;

    const nativeDpr = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
    const isMobile = typeof window !== "undefined" && (window.innerWidth <= 900 || matchMedia("(pointer: coarse)").matches);
    const dpr = isMobile ? Math.min(nativeDpr, 1.5) : Math.min(Math.max(nativeDpr, 1.25), 2.0);
    const targetW = Math.round(this.width * dpr);
    const targetH = Math.round(this.height * dpr);

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    this.context.setTransform(1, 0, 0, 1, 0, 0);
    this.context.scale(dpr, dpr);
    this.drawWidth = this.width;
    this.drawHeight = this.height;
    this.context.imageSmoothingEnabled = true;
    this.context.imageSmoothingQuality = isMobile ? "medium" : "high";
    if (this.frame >= 0 && this.store) this.drawFrame(this.frame, true, this.lastBlend);
    else this.drawPoster();
  }

  drawImage(image, sx, sy, width, height) {
    if (!this.context) return;
    const scale = Math.max(this.drawWidth / width, this.drawHeight / height);
    const dw = width * scale;
    const dh = height * scale;
    const dx = (this.drawWidth - dw) / 2;
    const dy = (this.drawHeight - dh) / 2;
    this.context.drawImage(
      image,
      sx,
      sy,
      width,
      height,
      Math.round(dx),
      Math.round(dy),
      Math.round(dw),
      Math.round(dh),
    );
  }

  drawFrame(index, force = false, blend = 0) {
    if (!this.context || !this.store || this.closed) return false;
    if (!force && index === this.frame && blend === this.lastBlend) return true;
    const targetSheet = Math.floor(index / this.perSheet);

    let sheetToDraw = targetSheet;
    let bitmap = this.store.cache.get(sheetToDraw);
    let cell = index % this.perSheet;

    if (!bitmap) {
      const fallbackSheet = this.store.getBestAvailableSheet(targetSheet);
      if (fallbackSheet === -1) return false;
      sheetToDraw = fallbackSheet;
      bitmap = this.store.cache.get(sheetToDraw);
      cell = targetSheet > fallbackSheet ? (this.perSheet - 1) : 0;
    }

    if (!bitmap) return false;

    const actualDrawnFrame = sheetToDraw * this.perSheet + cell;
    if (!force && sheetToDraw !== targetSheet && actualDrawnFrame === this.frame && this.lastBlend === 0) {
      return false;
    }

    try {
      const sw = this.info.width, sh = this.info.height;
      this.drawImage(bitmap, (cell % this.columns) * sw, Math.floor(cell / this.columns) * sh, sw, sh);
      let drawnBlend = 0;
      if (blend > 0 && sheetToDraw === targetSheet && index + 1 < this.info.count) {
        const nBitmap = this.store.cache.get(Math.floor((index + 1) / this.perSheet));
        if (nBitmap) {
          const nCell = (index + 1) % this.perSheet;
          this.context.globalAlpha = blend;
          try {
            this.drawImage(nBitmap, (nCell % this.columns) * sw, Math.floor(nCell / this.columns) * sh, sw, sh);
            drawnBlend = blend;
          } finally {
            this.context.globalAlpha = 1;
          }
        }
      }
      this.lastBlend = drawnBlend;
    } catch {
      this.context.globalAlpha = 1;
      this.store.invalidate(sheetToDraw);
      return false;
    }

    this.frame = actualDrawnFrame;
    if (DEBUG) {
      this.canvas.dataset.frame = String(actualDrawnFrame);
      this.canvas.dataset.time = String(actualDrawnFrame / this.fps);
      this.canvas.dataset.cachedSheets = String(this.store.cache.size);
    }
    if (this.status) this.status.textContent = "";
    this.onFrame?.(actualDrawnFrame / this.fps);

    return (sheetToDraw === targetSheet);
  }

  scrubTo(time) {
    if (!this.store || this.closed) return;
    const target = Math.max(0, Math.min(this.end, time));
    const q = Math.round(target * this.fps * 4);
    const index = Math.min(this.info.count - 1, q >> 2);
    const blend = this.isSmallOrTouch ? 0 : ((q & 3) / 4);
    if (index !== this.lastTargetIndex) {
      this.scrollDir = index > this.lastTargetIndex ? 1 : -1;
      this.lastTargetIndex = index;
    }
    const dir = this.scrollDir || 1;
    const sheet = Math.floor(index / this.perSheet);
    if (sheet !== this._focusSheet || dir !== this._focusDir) {
      this._focusSheet = sheet;
      this._focusDir = dir;
      this.store.focus(sheet, dir);
    } else {
      this.store.pump();
    }
    if (this.drawFrame(index, false, blend)) {
      this.pendingJump = null;
      this.pendingIndex = null;
    } else {
      this.pendingJump = target;
      this.pendingIndex = index;
      this.pendingBlend = blend;
    }
  }

  fail(error) {
    if (this.closed) return;
    this.dispose();
    this.onError?.(error);
  }

  dispose() {
    this.closed = true;
    this.canvas.removeEventListener("contextlost", this._onContextLost);
    this.canvas.removeEventListener("contextrestored", this._onContextRestored);
    this.store?.dispose();
  }
}

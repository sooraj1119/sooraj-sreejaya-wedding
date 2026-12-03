// SOORAJ & SREEJAYA WEDDING INVITATION
// Crash-Proof & Never-Stuck FramePlayer Engine (8.7)
// Strict GPU VRAM budget, deduplicated fetches, HTTP-only background warm, & safe fallback

const STATIC_MANIFEST = {
  fps: 24,
  columns: 4,
  rows: 2,
  variants: {
    mobile: { width: 540, height: 960, count: 1210, sheets: 152 },
    desktop: { width: 810, height: 1440, count: 1210, sheets: 152 }
  }
};

const PREFETCH_BUFFER = 6;
const WARM_CONCURRENCY = 2;
const ACTIVE_CONCURRENCY = 4;

function closeBitmap(bitmap) {
  if (!bitmap) return;
  try {
    if (typeof bitmap.close === "function") bitmap.close();
  } catch {}
}

class FrameSheets {
  constructor(manifest, variant, framesBase, maxCacheSheets, onLoad, onError) {
    this.framesBase = framesBase;
    this.manifest = manifest;
    this.variant = variant;
    this.info = manifest.variants[variant] || manifest.variants["mobile"] || manifest.variants["desktop"];
    this.perSheet = manifest.columns * manifest.rows;
    this.maxCacheSheets = Math.max(4, maxCacheSheets);
    this.behindSheets = this.maxCacheSheets >= 10 ? 3 : 2;
    this.prefetchSheets = Math.max(3, Math.min(PREFETCH_BUFFER, this.maxCacheSheets - this.behindSheets - 1));
    this.cache = new Map();
    this.loading = new Set();
    this.inFlight = new Map();
    this.failures = new Map();
    this.wanted = [];
    this.lastFocusSheet = 0;
    this.onLoad = onLoad;
    this.onError = onError;
    this.closed = false;
  }

  sheetUrl(index) {
    return `${this.framesBase}/${this.variant}/${String(index).padStart(3, "0")}.webp?v=8.7`;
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

  fetchAndDecode(index) {
    if (this.closed) return Promise.resolve(null);
    if (this.cache.has(index)) {
      const existing = this.cache.get(index);
      // Touch LRU position without reallocating
      this.cache.delete(index);
      this.cache.set(index, existing);
      return Promise.resolve(existing);
    }
    if (this.inFlight.has(index)) {
      return this.inFlight.get(index);
    }

    const job = (async () => {
      let bitmap = null;
      try {
        const response = await fetch(this.sheetUrl(index));
        if (!response.ok) throw new Error(`Sheet ${index} status ${response.status}`);
        const blob = await response.blob();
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

        const stored = this.storeBitmap(index, bitmap);
        if (stored) {
          this.onLoad();
        }
        return stored;
      } catch (err) {
        closeBitmap(bitmap);
        throw err;
      } finally {
        this.inFlight.delete(index);
      }
    })();

    this.inFlight.set(index, job);
    return job;
  }

  focus(sheet, direction = 1) {
    const dir = direction || 1;
    this.lastFocusSheet = sheet;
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
    // Evict sheets furthest from current playhead first so scrolling stays smooth and RAM stays flat
    const ranked = [...this.cache.keys()].sort((a, b) => {
      const distA = Math.abs(a - focusSheet);
      const distB = Math.abs(b - focusSheet);
      return distB - distA;
    });
    for (const index of ranked) {
      if (this.cache.size <= this.maxCacheSheets) break;
      const bitmap = this.cache.get(index);
      closeBitmap(bitmap);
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

  pump() {
    if (this.closed) return;
    for (const index of this.wanted) {
      if (this.loading.size >= ACTIVE_CONCURRENCY) break;
      if (this.cache.has(index) || this.loading.has(index) || this.inFlight.has(index) || (this.failures.get(index) || 0) >= 3) {
        continue;
      }
      this.loading.add(index);
      this.fetchAndDecode(index)
        .catch(() => {
          const count = (this.failures.get(index) || 0) + 1;
          this.failures.set(index, count);
        })
        .finally(() => {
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
    for (const bitmap of this.cache.values()) {
      closeBitmap(bitmap);
    }
    this.cache.clear();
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
    this.time = 0;
    this.direction = 0;
    this.coarse = typeof window !== "undefined" && (matchMedia("(pointer: coarse)").matches || innerWidth <= 900);
    this.rate = this.coarse ? 2.5 : 2.2;
    this.boost = 1;
    this.frame = -1;
    this.pendingJump = null;
    this.ready = false;
    this.closed = false;
    this.lastCanvasW = 0;
    this.lastCanvasH = 0;

    this._onContextLost = (e) => {
      e.preventDefault();
    };
    this._onContextRestored = () => {
      if (!this.closed && this.frame >= 0 && this.store) {
        this.drawFrame(this.frame, true);
      }
    };
    this.canvas.addEventListener("webglcontextlost", this._onContextLost);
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
      this.variant = isSmallOrTouch ? "mobile" : "desktop";
      this.info = STATIC_MANIFEST.variants[this.variant] || STATIC_MANIFEST.variants["mobile"];
      this.duration = this.info.count / this.fps;
      this.end = (this.info.count - 1) / this.fps;

      // Calculate exact decoded RGBA pixel footprint per sprite sheet so mobile GPU stays <140 MB
      const sheetBytes = Math.max(
        1,
        (this.info.width * STATIC_MANIFEST.columns) * (this.info.height * STATIC_MANIFEST.rows) * 4,
      );
      const vramBudget = isSmallOrTouch ? (138 * 1024 * 1024) : (290 * 1024 * 1024);
      const maxCacheSheets = Math.max(6, Math.min(18, Math.floor(vramBudget / sheetBytes)));

      this.store = new FrameSheets(
        STATIC_MANIFEST,
        this.variant,
        this.framesBase,
        maxCacheSheets,
        () => this.onSheet(),
        (error) => this.fail(error),
      );
      this.canvas.dataset.maxCacheSheets = String(maxCacheSheets);
      this.resize();

      // Golden Runway Buffer: pre-decode initial sheets fitting safely within GPU budget
      const warmCount = Math.min(this.info.sheets, Math.min(5, maxCacheSheets));
      let warmed = 0;
      this.onProgress?.(0.1, "Preparing your journey...");

      const warmPromises = Array.from({ length: warmCount }, async (_, i) => {
        try {
          await this.store.fetchAndDecode(i);
        } catch {}
        warmed += 1;
        this.onProgress?.(0.1 + (warmed / warmCount) * 0.9, "Preparing your journey...");
      });

      await Promise.race([
        Promise.all(warmPromises),
        new Promise((resolve) => setTimeout(resolve, 3500)),
      ]);
      if (this.closed) return;

      this.drawFrame(0, true);
      this.ready = true;
      this.onProgress?.(1, "");
      this.onReady?.({ duration: this.duration, fps: this.fps });

      // Warm remaining compressed sheets into browser HTTP cache ONLY (zero GPU bitmap decoding!)
      this.startHttpWarmStream(warmCount);
    } catch (error) {
      this.fail(error);
    }
  }

  async startHttpWarmStream(startIndex) {
    let next = startIndex;
    const total = this.info.sheets;
    const worker = async () => {
      while (next < total && !this.closed) {
        // Yield while hidden or while active scroll decoding needs bandwidth
        if (document.hidden || (this.store && this.store.loading.size > 0)) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        const idx = next++;
        if (this.store?.cache.has(idx)) continue;
        try {
          const resp = await fetch(this.store.sheetUrl(idx));
          if (resp.ok) {
            // Read bytes into HTTP disk/memory cache and release JS buffer immediately
            await resp.arrayBuffer();
          }
        } catch {}
        // Gentle pacing prevents network/CPU spikes on mobile WebViews
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    for (let c = 0; c < WARM_CONCURRENCY; c++) {
      worker();
    }
  }

  trimForBackground() {
    this.store?.trimToMinimal(3);
    if (this.store) {
      this.canvas.dataset.cachedSheets = String(this.store.cache.size);
    }
  }

  onSheet() {
    if (this.pendingJump !== null) {
      const index = Math.round(this.pendingJump * this.fps);
      if (this.drawFrame(index)) {
        this.time = this.pendingJump;
        this.pendingJump = null;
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
    if (this.frame >= 0 && this.store) this.drawFrame(this.frame, true);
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

  drawFrame(index, force = false) {
    if (!this.context || !this.store || this.closed) return false;
    if (!force && index === this.frame) return true;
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

    try {
      this.drawImage(
        bitmap,
        (cell % this.columns) * this.info.width,
        Math.floor(cell / this.columns) * this.info.height,
        this.info.width,
        this.info.height,
      );
    } catch {
      // Detached/invalidated bitmap recovered gracefully without crashing loop
      this.store.invalidate(sheetToDraw);
      return false;
    }

    const actualDrawnFrame = sheetToDraw * this.perSheet + cell;
    this.frame = actualDrawnFrame;
    this.canvas.dataset.frame = String(actualDrawnFrame);
    this.canvas.dataset.time = String(actualDrawnFrame / this.fps);
    this.canvas.dataset.cachedSheets = String(this.store.cache.size);
    if (this.status) this.status.textContent = "";
    this.onFrame?.(actualDrawnFrame / this.fps);

    return (sheetToDraw === targetSheet);
  }

  scrubTo(time) {
    if (!this.store || this.closed) return;
    const target = Math.max(0, Math.min(this.end, time));
    const index = Math.round(target * this.fps);
    const sheet = Math.floor(index / this.perSheet);
    const dir = index >= this.frame ? 1 : -1;
    this.store.focus(sheet, dir);
    if (this.drawFrame(index)) {
      this.time = target;
      this.pendingJump = null;
    } else {
      this.pendingJump = target;
    }
  }

  fail(error) {
    if (this.closed) return;
    this.dispose();
    this.onError?.(error);
  }

  dispose() {
    this.closed = true;
    this.canvas.removeEventListener("webglcontextlost", this._onContextLost);
    this.canvas.removeEventListener("contextlost", this._onContextLost);
    this.canvas.removeEventListener("contextrestored", this._onContextRestored);
    this.store?.dispose();
  }
}

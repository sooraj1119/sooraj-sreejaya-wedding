window.__filmBooted = true;
import { events } from "./wedding.js?v=9.3";
import { FRAMES_BASE, POSTER } from "./demo-config.js?v=9.3";
import { FramePlayer } from "./frame-player.js?v=9.3";

const $ = selector => document.querySelector(selector);
const canvas = $("#journey-video");
const journey = $("#journey");
const stage = $(".journey-stage");
const status = $("#media-status");
const loader = $("#film-loader");
const loaderFill = $("#film-loader-fill");
const loaderLabel = $("#film-loader-label");
const loaderPct = $("#film-loader-pct");
const IS_TOUCH = typeof window !== "undefined" && (
  ("ontouchstart" in window) ||
  (navigator.maxTouchPoints > 0) ||
  matchMedia("(pointer: coarse)").matches ||
  window.innerWidth <= 768
);
const copies = [...document.querySelectorAll(".chapter-copy")];
const chapterButtons = [...document.querySelectorAll("[data-chapter]")];
const starts = copies.map(copy => Number(copy.dataset.start));
const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const connection = navigator.connection;
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const FPS = 24;
const FRAME = 1 / FPS;
const heroContent = $(".hero-content");
let stageWidth = 0;
let stageHeight = 0;
let duration = 50.416667;
let presented = 0;
let activeChapter = -1;
let staticMode = false;
let filmReady = false;
let player;
let lastHeroTransform = "";
let lastProgressScale = "";
let safetyTimer = 0;
let lastProgressAt = 0;
let loadStartedAt = 0;
let maxScroll = 1;

function computeMaxScroll() {
  const probe = document.getElementById("lvh-probe");
  const largeVh = (probe && probe.offsetHeight) || innerHeight;
  maxScroll = Math.max(1, journey.offsetHeight - Math.max(largeVh, innerHeight));
}

function updateHeroDepth(time) {
  if (staticMode) {
    if (heroContent && lastHeroTransform !== "none") {
      heroContent.style.transform = "none";
      lastHeroTransform = "none";
    }
    return;
  }
  if (time >= starts[1]) return;
  const depth = clamp(time / 5, 0, 1);
  const nextTransform = `translate3d(0, ${(-depth * 18).toFixed(1)}px, 0) scale(${(1 - depth * 0.06).toFixed(4)})`;
  if (heroContent && nextTransform !== lastHeroTransform) {
    heroContent.style.transform = nextTransform;
    lastHeroTransform = nextTransform;
  }
}

function updateChapter(time) {
  let index = 0;
  if (!staticMode) {
    for (let i = starts.length - 1; i >= 0; i--) {
      if (time >= starts[i]) {
        index = i;
        break;
      }
    }
  }
  if (index !== activeChapter) {
    copies.forEach((copy, i) => {
      copy.classList.toggle("is-active", i === index);
      copy.setAttribute("aria-hidden", String(i !== index));
      copy.inert = i !== index;
      if (i !== index) copy.style.opacity = "0";
    });
    chapterButtons.forEach((button, i) => {
      if (i === index) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    });
    const numEl = $("#chapter-number");
    const nameEl = $("#chapter-name");
    if (numEl) numEl.textContent = String(index + 1).padStart(2, "0");
    if (nameEl && copies[index]) nameEl.textContent = copies[index].dataset.name;
    activeChapter = index;
    const nextChapter = $("#next-chapter");
    if (nextChapter) {
      nextChapter.firstChild.textContent = staticMode
        ? "The celebrations "
        : index === 5
          ? "Back to the beginning "
          : "Scroll to unfold ";
      const arrow = nextChapter.querySelector("span");
      if (arrow) arrow.textContent = index === 5 ? "↑" : "→";
    }
  }

  // Fade around scene boundaries (memoized to avoid redundant style recalculations)
  const fadeIn = index === 0 ? 1 : clamp((time - starts[index]) / 0.65, 0, 1);
  const fadeOut =
    index === copies.length - 1
      ? 1
      : clamp((starts[index + 1] - time) / 0.65, 0, 1);
  const alpha = staticMode ? 1 : Math.min(fadeIn, fadeOut);
  const easedAlpha = (alpha * alpha * (3 - 2 * alpha)).toFixed(3);
  if (copies[index] && copies[index].style.opacity !== easedAlpha) {
    copies[index].style.opacity = easedAlpha;
  }
  updateHeroDepth(time);
  const progressFill = $("#progress-fill");
  if (progressFill) {
    const nextScale = `scaleX(${(staticMode ? 0 : clamp(time / (duration - FRAME), 0, 1)).toFixed(4)})`;
    if (nextScale !== lastProgressScale) {
      progressFill.style.transform = nextScale;
      lastProgressScale = nextScale;
    }
  }
}

function measure() {
  const sw = stage.clientWidth;
  const sh = stage.clientHeight;
  if (stageWidth && stageHeight) {
    const dw = Math.abs(stageWidth - sw);
    const dh = Math.abs(stageHeight - sh);
    if (dw < 4 && dh < 60) return;
  }
  stageWidth = sw;
  stageHeight = sh;
  computeMaxScroll();
  player?.resize();
  updateHeroDepth(presented);
}

function setLoadProgress(ratio, label) {
  const value = clamp(ratio, 0, 1);
  if (loaderFill) loaderFill.style.transform = `scaleX(${value})`;
  if (loaderPct) loaderPct.textContent = `${Math.round(value * 100)}%`;
  if (label && loaderLabel) loaderLabel.textContent = label;
}

function finishLoader() {
  clearTimeout(safetyTimer);
  filmReady = true;
  loader?.classList.add("is-done");
  loader?.setAttribute("aria-busy", "false");
  status.textContent = "";
}

function inputAllowed(event) {
  return !staticMode && filmReady && !document.hidden && !document.querySelector("dialog[open]")
    && !(event?.target instanceof Element && event.target.closest("input, select, textarea, [contenteditable]"));
}

// -------------------------------------------------------------
// HIGH-PERFORMANCE BUTTER-SMOOTH KINETIC SCROLLER (60FPS / 120FPS)
// -------------------------------------------------------------
const SMOOTH_TAU = IS_TOUCH ? 0.035 : 0.085;
let targetTime = 0;
let smoothTime = 0;
let isLoopRunning = false;
let lastTick = 0;
let scrollAudioTried = false;

function updateTargetScroll() {
  const currentScroll = window.scrollY || window.pageYOffset || document.documentElement.scrollTop;
  if (currentScroll > 10 && !scrollAudioTried) {
    scrollAudioTried = true;
    startAudio();
  }
  if (!player?.ready || staticMode) return;

  const progress = Math.min(1, Math.max(0, currentScroll / maxScroll));
  targetTime = progress * (duration - FRAME);

  if (!isLoopRunning) {
    isLoopRunning = true;
    requestAnimationFrame(kineticLoop);
  }
}

function kineticLoop(now) {
  if (!player?.ready || staticMode || document.hidden) {
    isLoopRunning = false;
    lastTick = 0;
    return;
  }

  try {
    const dt = lastTick ? Math.min(0.05, (now - lastTick) / 1000) : 1 / 60;
    lastTick = now;
    const diff = targetTime - smoothTime;
    if (Math.abs(diff) < 0.002) {
      smoothTime = targetTime;
      presented = smoothTime;
      player.scrubTo(smoothTime);
      updateChapter(smoothTime);
      isLoopRunning = false;
      lastTick = 0;
      return;
    }

    smoothTime += diff * (1 - Math.exp(-dt / SMOOTH_TAU));
    presented = smoothTime;
    player.scrubTo(smoothTime);
    updateChapter(smoothTime);
    requestAnimationFrame(kineticLoop);
  } catch {
    isLoopRunning = false;
    lastTick = 0;
  }
}

// Native hardware-accelerated scroll listener
window.addEventListener('scroll', updateTargetScroll, { passive: true });
window.addEventListener('resize', measure, { passive: true });
window.addEventListener('pageshow', measure);
if (typeof ResizeObserver !== "undefined") new ResizeObserver(measure).observe(stage);

function goToChapter(index) {
  if (staticMode) {
    $("#wedding-details").showModal();
    document.body.style.overflow = "hidden";
    return;
  }
  startAudio();
  const targetTime = index >= copies.length || index === 0 ? 0 : starts[index] + 0.1;
  const targetScroll = Math.round((targetTime / (duration - FRAME)) * maxScroll);
  window.scrollTo({ top: targetScroll, behavior: "smooth" });
}

chapterButtons.forEach(button =>
  button.addEventListener("click", () => goToChapter(Number(button.dataset.chapter)))
);
$("#next-chapter")?.addEventListener("click", () => goToChapter(activeChapter >= 5 ? 0 : activeChapter + 1));

// Keyboard smooth navigation
window.addEventListener("keydown", event => {
  if (!inputAllowed(event) || event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.("button, a, summary, input, select, textarea")) return;
  if (["ArrowDown", "PageDown", " "].includes(event.key)) {
    event.preventDefault();
    startAudio();
    window.scrollBy({ top: innerHeight * 0.45, behavior: "smooth" });
  } else if (["ArrowUp", "PageUp"].includes(event.key)) {
    event.preventDefault();
    startAudio();
    window.scrollBy({ top: -innerHeight * 0.45, behavior: "smooth" });
  }
});

function enterStaticMode() {
  staticMode = true;
  filmReady = true;
  document.documentElement.classList.add("static-journey");
  finishLoader();
  if (status) status.textContent = "The film couldn't load. Open the celebrations for details.";
  activeChapter = -1;
  updateChapter(0);
}

function loadFilm() {
  player?.dispose();
  filmReady = false;
  loader?.classList.remove("is-done");
  loader?.setAttribute("aria-busy", "true");
  setLoadProgress(0, "Preparing your journey…");
  staticMode = false;
  document.documentElement.classList.toggle("static-journey", staticMode);
  presented = 0;
  activeChapter = -1;
  updateChapter(0);
  loadStartedAt = Date.now();
  lastProgressAt = loadStartedAt;
  player = new FramePlayer({
    canvas, status,
    framesBase: FRAMES_BASE,
    poster: POSTER,
    onProgress(ratio, label) {
      lastProgressAt = Date.now();
      setLoadProgress(ratio, label);
    },
    onFrame(time) {
      presented = time;
      if (!isLoopRunning) updateChapter(time);
    },
    onReady(film) {
      duration = film.duration;
      finishLoader();
      updateTargetScroll();
      smoothTime = targetTime;
      player.scrubTo(smoothTime);
      updateChapter(smoothTime);
    },
    onError() {
      enterStaticMode();
    },
  });
  measure();
  clearTimeout(safetyTimer);
  const checkWatchdog = () => {
    if (filmReady || player?.closed) return;
    const now = Date.now();
    if (now - lastProgressAt > 20000 || now - loadStartedAt > 120000) {
      if (player?.ready) {
        finishLoader();
        updateTargetScroll();
      } else {
        enterStaticMode();
      }
      return;
    }
    safetyTimer = setTimeout(checkWatchdog, 3000);
  };
  safetyTimer = setTimeout(checkWatchdog, 3000);

  if (!staticMode) {
    status.textContent = "Preparing your journey…";
    player.load();
  } else {
    status.textContent = "";
    finishLoader();
  }
}

motionPreference.addEventListener("change", loadFilm);
connection?.addEventListener("change", () => { if (connection.saveData && !filmReady) loadFilm(); });
try {
  loadFilm();
} catch {
  enterStaticMode();
}

// -------------------------------------------------------------
// EVENT COPY & ICALENDAR (SOORAJ & SREEJAYA)
// -------------------------------------------------------------
const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "Asia/Kolkata",
});
const timeFormat = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h12",
  timeZone: "Asia/Kolkata",
});
const list = $("#events-list");
if (list) {
  list.replaceChildren();
  events.forEach((event, i) => {
    const item = document.createElement("article");
    item.className = "event";
    const number = document.createElement("span");
    number.className = "event-number";
    number.textContent = `${String(i + 1).padStart(2, "0")} /`;
    const copy = document.createElement("div");
    const date = document.createElement("p");
    date.className = "small-label";
    date.textContent = `${dateFormat.format(new Date(event.start))} • ${timeFormat.format(new Date(event.start))}`;
    const title = document.createElement("h3");
    title.textContent = event.title;
    const label = document.createElement("p");
    label.textContent = event.label;
    copy.append(date, title, label);
    const details = document.createElement("div");
    details.className = "event-details";
    const venue = document.createElement("p");
    venue.textContent = event.venue;
    const note = document.createElement("span");
    note.textContent = event.note;
    details.append(venue, note);
    item.append(number, copy, details);
    list.append(item);
  });
}

const escapeICS = (s) =>
  String(s)
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
const utcStamp = (date) =>
  new Date(date)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
const calendar = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Sooraj and Sreejaya//Wedding Invitation//EN",
  "CALSCALE:GREGORIAN",
];
events.forEach((event, i) => {
  calendar.push(
    "BEGIN:VEVENT",
    `UID:sooraj-sreejaya-2026-${i}@wedding.local`,
    "DTSTAMP:20261019T000000Z",
    `DTSTART:${utcStamp(event.start)}`,
    `DTEND:${utcStamp(event.end)}`,
    `SUMMARY:${escapeICS(`Sooraj & Sreejaya - ${event.label}`)}`,
    `LOCATION:${escapeICS(`${event.venue}`)}`,
    "DESCRIPTION:Auspicious wedding ceremony of Sooraj & Sreejaya.",
    "END:VEVENT",
  );
});
calendar.push("END:VCALENDAR");

const encoder = new TextEncoder();
const folded = calendar.map((line) => {
  let result = "", width = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (width + bytes > 73) {
      result += "\r\n ";
      width = 1;
    }
    result += character;
    width += bytes;
  }
  return result;
});
const calendarURL = URL.createObjectURL(
  new Blob([folded.join("\r\n") + "\r\n"], {
    type: "text/calendar;charset=utf-8",
  }),
);
const saveDateBtn = $("#save-date");
if (saveDateBtn) saveDateBtn.href = calendarURL;
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) URL.revokeObjectURL(calendarURL);
});

// -------------------------------------------------------------
// DIALOGS & RSVP PREVIEW
// -------------------------------------------------------------
const dialog = $("#rsvp-dialog");
const detailsDialog = $("#wedding-details");

function safeRestoreScroll() {
  if (!dialog?.open && !detailsDialog?.open) {
    document.body.style.overflow = "";
  }
}

document.querySelectorAll('a[href="#celebrations"]').forEach((link) =>
  link.addEventListener("click", (event) => {
    event.preventDefault();
    startAudio();
    detailsDialog.showModal();
    document.body.style.overflow = "hidden";
  }),
);
$("#close-details")?.addEventListener("click", () => detailsDialog.close());
detailsDialog?.addEventListener("close", safeRestoreScroll);
detailsDialog?.addEventListener("cancel", safeRestoreScroll);
detailsDialog?.addEventListener("click", (event) => {
  if (event.target !== detailsDialog) return;
  const rect = detailsDialog.getBoundingClientRect();
  if (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
    detailsDialog.close();
});
// Google Apps Script Web App URL for Google Sheets RSVP recording
// Paste your deployed Google Apps Script Web App URL here:
const GOOGLE_SHEET_RSVP_URL = "https://script.google.com/macros/s/AKfycbztpBXUAiP9L4NikPp74_-pSsJrxCpnEWjdpIAOA1-aQJKQbm62ZugwBXphbMZcyk_2/exec";

const form = $("#rsvp-form");
const storageKey = "sooraj-sreejaya-rsvp-preview-v1";
function syncGuestField() {
  if (!form) return;
  const attending = form.elements.attendance.value === "yes" || form.elements.attendance.value === "Joyfully accept";
  $("#guest-field").hidden = !attending;
  form.elements.guests.disabled = !attending;
}
document.querySelectorAll("#open-rsvp, [data-open-rsvp]").forEach((button) =>
  button.addEventListener("click", () => {
    startAudio();
    if (detailsDialog.open) detailsDialog.close();
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved)
        for (const name of ["name", "attendance", "guests", "message"]) {
          if (typeof saved[name] === "string" && form.elements[name])
            form.elements[name].value = saved[name];
        }
    } catch {}
    syncGuestField();
    const statusEl = $("#rsvp-status");
    if (statusEl) statusEl.textContent = "";
    dialog.showModal();
    document.body.style.overflow = "hidden";
  }),
);
$("#close-rsvp")?.addEventListener("click", () => dialog.close());
dialog?.addEventListener("close", safeRestoreScroll);
dialog?.addEventListener("cancel", safeRestoreScroll);
dialog?.addEventListener("click", (event) => {
  if (event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
    dialog.close();
});
if (form) {
  form.elements.attendance.addEventListener("change", syncGuestField);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    values.name = values.name ? values.name.trim() : "";
    if (!values.name) {
      form.elements.name.setCustomValidity("Please enter your name.");
      form.elements.name.reportValidity();
      return;
    }

    const submitBtn = $("#rsvp-submit-btn") || form.querySelector("button[type='submit']");
    const statusEl = $("#rsvp-status");
    const originalBtnText = submitBtn ? submitBtn.innerHTML : "Confirm My Attendance &rarr;";

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Sending your RSVP...";
    }
    if (statusEl) {
      statusEl.style.color = "#856b45";
      statusEl.textContent = "Delivering your RSVP to Sreejaya...";
    }

    try {
      localStorage.setItem(storageKey, JSON.stringify(values));
    } catch {}

    const payload = {
      event: "Wedding",
      name: values.name,
      contact: values.contact || "Not provided",
      attendance: values.attendance,
      guests: values.attendance === "Sending love from afar" ? "0" : (values.guests || "1"),
      message: values.message || "With best wishes!",
      _subject: `Wedding RSVP: ${values.name} (${values.attendance})`,
      _template: "table"
    };

    const dispatchPromises = [];

    // 1. Google Sheets Web App Endpoint (Appends directly to private Google Sheet)
    if (GOOGLE_SHEET_RSVP_URL && GOOGLE_SHEET_RSVP_URL.startsWith("https://script.google.com/")) {
      dispatchPromises.push(
        fetch(GOOGLE_SHEET_RSVP_URL, {
          method: "POST",
          mode: "no-cors",
          headers: {
            "Content-Type": "text/plain;charset=utf-8",
          },
          body: JSON.stringify(payload),
        }).then(() => true).catch((err) => {
          console.warn("Google Sheet Webhook error:", err);
          return false;
        })
      );
    }

    // 2. FormSubmit Endpoint (Dual redundancy & instant email dispatch to Sreejaya)
    dispatchPromises.push(
      fetch("https://formsubmit.co/ajax/srijayalaxman@gmail.com", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify(payload),
      }).then((res) => res.ok).catch((err) => {
        console.warn("FormSubmit dispatch error:", err);
        return false;
      })
    );

    const safeName = values.name.replace(/[&<>'"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[c]));
    try {
      const results = await Promise.all(dispatchPromises);
      if (!results.some(Boolean)) {
        throw new Error("All RSVP endpoints failed");
      }

      if (statusEl) {
        statusEl.style.color = "#2d6a4f";
        statusEl.innerHTML = `<strong>Thank you, ${safeName}!</strong><br />Your RSVP has been confirmed and recorded for Sooraj &amp; Sreejaya.`;
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = "RSVP Confirmed &#10003;";
      }
    } catch (err) {
      console.warn("Submission error:", err);
      if (statusEl) {
        const mailtoUrl = `mailto:srijayalaxman@gmail.com?subject=${encodeURIComponent(
          `Wedding RSVP: ${values.name}`
        )}&body=${encodeURIComponent(
          `Name: ${values.name}\nAttendance: ${values.attendance}\nGuests: ${values.guests}\nContact: ${
            values.contact || "N/A"
          }\nBlessings: ${values.message}`
        )}`;
        statusEl.style.color = "#856b45";
        statusEl.innerHTML = `Could not send automatically right now — thank you, ${safeName}! Your note is saved on this device.<br /><a href="${mailtoUrl}" style="color: #8c734b; text-decoration: underline; font-weight: 600;">Click here to send an email to srijayalaxman@gmail.com directly</a>.`;
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalBtnText;
      }
    }
  });
  form.elements.name.addEventListener("input", () =>
    form.elements.name.setCustomValidity(""),
  );
}

// -------------------------------------------------------------
// BACKGROUND MUSIC CONTROLLER
// -------------------------------------------------------------
// -------------------------------------------------------------
// BULLETPROOF AUDIO CONTROLLER WITH AUTO-PAUSE ON MINIMIZE
// -------------------------------------------------------------
// -------------------------------------------------------------
// 100% GUARANTEED SILENCE ON MINIMIZE (PAUSE + HARD MUTE)
// -------------------------------------------------------------
const bgm = document.querySelector("#bgm-audio");
const audioPrompt = document.querySelector("#audio-prompt");
let musicPlaying = false;
let userPaused = false;
let wasPlayingBeforeHidden = false;
let audioStarting = false;
let isAppBackgrounded = false;

function showAudioPrompt() {
  if (audioPrompt && !musicPlaying && !userPaused && !isAppBackgrounded) {
    audioPrompt.classList.add("is-visible");
  }
}

function hideAudioPrompt() {
  if (audioPrompt) {
    audioPrompt.classList.remove("is-visible");
  }
}

let audioFadeTimer = null;
function startAudio() {
  if (isAppBackgrounded || (typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden"))) {
    return;
  }
  if (userPaused) return;
  if (musicPlaying && bgm && !bgm.paused && !bgm.muted) return;
  if (!bgm || audioStarting) return;

  audioStarting = true;
  bgm.muted = false;
  bgm.volume = 0.05;
  const playPromise = bgm.play();
  if (playPromise !== undefined) {
    playPromise
      .then(() => {
        if (isAppBackgrounded || (typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden"))) {
          bgm.pause();
          bgm.muted = true;
          musicPlaying = false;
          audioStarting = false;
          return;
        }
        musicPlaying = true;
        audioStarting = false;
        hideAudioPrompt();
        removeGlobalAudioTriggers();

        // Elegant 1.8s exponential volume swell (0.05 -> 0.75)
        clearInterval(audioFadeTimer);
        const targetVol = 0.75;
        const step = 0.04;
        audioFadeTimer = setInterval(() => {
          if (!bgm || bgm.paused || userPaused) {
            clearInterval(audioFadeTimer);
            return;
          }
          if (bgm.volume + step >= targetVol) {
            bgm.volume = targetVol;
            clearInterval(audioFadeTimer);
          } else {
            bgm.volume += step;
          }
        }, 90);
      })
      .catch(() => {
        audioStarting = false;
        showAudioPrompt();
      });
  }
}

function handlePageHidden() {
  isAppBackgrounded = true;
  clearInterval(audioFadeTimer);
  player?.trimForBackground?.();
  if (!bgm) return;
  if (!bgm.paused || musicPlaying) {
    wasPlayingBeforeHidden = true;
  }
  bgm.pause();
  bgm.muted = true;
  musicPlaying = false;
  audioStarting = false;
}

function handlePageVisible() {
  isAppBackgrounded = false;
  if (!document.hidden && !staticMode) {
    measure();
    updateTargetScroll();
  }
  if (!bgm) return;
  if (wasPlayingBeforeHidden && !userPaused && !document.hidden && document.visibilityState === "visible") {
    bgm.muted = false;
    startAudio();
  }
  wasPlayingBeforeHidden = false;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden || document.visibilityState === "hidden") {
    handlePageHidden();
  } else {
    handlePageVisible();
  }
});

window.addEventListener("pagehide", handlePageHidden);
window.addEventListener("pageshow", () => {
  if (!document.hidden && document.visibilityState === "visible") handlePageVisible();
});

function onFirstInteraction() {
  if (!userPaused && !isAppBackgrounded && !document.hidden) {
    startAudio();
  }
}

window.addEventListener("pointerdown", onFirstInteraction, { passive: true });
window.addEventListener("pointerup", onFirstInteraction, { passive: true });
window.addEventListener("click", onFirstInteraction, { passive: true });
window.addEventListener("touchstart", onFirstInteraction, { passive: true });
window.addEventListener("touchend", onFirstInteraction, { passive: true });

function removeGlobalAudioTriggers() {
  window.removeEventListener("pointerdown", onFirstInteraction);
  window.removeEventListener("pointerup", onFirstInteraction);
  window.removeEventListener("click", onFirstInteraction);
  window.removeEventListener("touchstart", onFirstInteraction);
  window.removeEventListener("touchend", onFirstInteraction);
}

if (audioPrompt) {
  audioPrompt.addEventListener("click", (e) => {
    e.stopPropagation();
    userPaused = false;
    startAudio();
  });
}

if (bgm) {
  bgm.addEventListener("ended", () => {
    if (!document.hidden && !userPaused && !isAppBackgrounded) {
      bgm.currentTime = 0;
      bgm.play().catch(() => {});
    }
  });
}

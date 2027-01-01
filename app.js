import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

/* =========================================================================
   1. FIREBASE CONFIGURATION
   Google Account နဲ့ Cloud Save လုပ်ရန် သင့် Firebase Project Config ထည့်ပါ။
   Config မထည့်သေးပါက Local Mode (Browser localStorage) နဲ့ အလိုအလျောက် အလုပ်လုပ်ပါမည်။
   ========================================================================= */
const firebaseConfig = {
    apiKey: "AIzaSyA2vPpHdaMuqeSgc4uOtINhrZyYd-ZQ2TI",
  authDomain: "mytimetrack-34cd7.firebaseapp.com",
  projectId: "mytimetrack-34cd7",
  storageBucket: "mytimetrack-34cd7.firebasestorage.app",
  messagingSenderId: "402705924840",
  appId: "1:402705924840:web:f374d00f4208e72b093f5d",
  measurementId: "G-X9EJF02L86"
};

const isFirebaseConfigured = !firebaseConfig.apiKey.startsWith("YOUR_");

let auth = null;
let db = null;
let currentUser = null;
let unsubBlocks = null;
let unsubCats = null;

if (isFirebaseConfigured) {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
}

/* =========================================================================
   2. DEFAULT DATA & STATE
   ========================================================================= */
const DEFAULT_CATEGORIES = [
  { id: "study", name: "Study", color: "#6366f1" },
  { id: "work", name: "Work", color: "#0ea5e9" },
  { id: "physical", name: "Physical Activity", color: "#10b981" },
  { id: "reading", name: "Reading / Skill", color: "#f59e0b" },
  { id: "personal", name: "Personal / Rest", color: "#ec4899" }
];

const STORAGE_KEYS = {
  BLOCKS: "timeblock_v1_blocks",
  CATS: "timeblock_v1_categories",
  TIMER: "timeblock_v1_timer"
};

const state = {
  blocks: [],
  categories: [...DEFAULT_CATEGORIES],
  activeView: "daily",
  selectedDate: getTodayStr(),
  selectedMonth: new Date().getMonth(),
  selectedMonthYear: new Date().getFullYear(),
  selectedYear: new Date().getFullYear(),
  yearlyFilter: "all",
  timer: null // { startTs, categoryId, note }
};

/* =========================================================================
   3. DATE & TIME HELPERS (Timezone-safe)
   ========================================================================= */
function pad2(n) {
  return String(n).padStart(2, "0");
}

function getTodayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseDateStr(str) {
  const [y, m, d] = str.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function formatDateStr(dateObj) {
  return `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}`;
}

function addDays(dateStr, delta) {
  const d = parseDateStr(dateStr);
  d.setDate(d.getDate() + delta);
  return formatDateStr(d);
}

function timeToMinutes(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function getBlockMinutes(block) {
  const diff = timeToMinutes(block.endTime) - timeToMinutes(block.startTime);
  return Math.max(0, diff);
}

function formatDuration(totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = Math.round(totalMinutes % 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function getWeekBounds(dateStr) {
  const d = parseDateStr(dateStr);
  const day = d.getDay(); // 0=Sun..6=Sat
  const diffToMon = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diffToMon);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const cur = new Date(mon);
    cur.setDate(mon.getDate() + i);
    days.push(formatDateStr(cur));
  }
  return days;
}

function escapeHtml(str = "") {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function uid() {
  return "blk_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}

/* =========================================================================
   4. STORAGE & CLOUD SYNC LAYER
   ========================================================================= */
function loadLocalData() {
  try {
    const rawCats = localStorage.getItem(STORAGE_KEYS.CATS);
    state.categories = rawCats ? JSON.parse(rawCats) : [...DEFAULT_CATEGORIES];
    const rawBlocks = localStorage.getItem(STORAGE_KEYS.BLOCKS);
    state.blocks = rawBlocks ? JSON.parse(rawBlocks) : [];
  } catch {
    state.categories = [...DEFAULT_CATEGORIES];
    state.blocks = [];
  }
}

function saveLocalData() {
  localStorage.setItem(STORAGE_KEYS.CATS, JSON.stringify(state.categories));
  localStorage.setItem(STORAGE_KEYS.BLOCKS, JSON.stringify(state.blocks));
}

async function saveBlock(block) {
  const idx = state.blocks.findIndex((b) => b.id === block.id);
  if (idx >= 0) state.blocks[idx] = block;
  else state.blocks.push(block);

  if (currentUser && db) {
    await setDoc(doc(db, "users", currentUser.uid, "blocks", block.id), block);
  } else {
    saveLocalData();
    renderAll();
  }
}

async function removeBlock(blockId) {
  state.blocks = state.blocks.filter((b) => b.id !== blockId);
  if (currentUser && db) {
    await deleteDoc(doc(db, "users", currentUser.uid, "blocks", blockId));
  } else {
    saveLocalData();
    renderAll();
  }
}

async function saveCategories(categories) {
  state.categories = categories;
  if (currentUser && db) {
    await setDoc(doc(db, "users", currentUser.uid, "settings", "categories"), {
      items: categories
    });
  } else {
    saveLocalData();
    populateCategorySelects();
    renderAll();
  }
}
/* =========================================================================
   5. AUTHENTICATION SETUP (Google + Email/Password)
   ========================================================================= */
const authStatusBadge = document.getElementById("authStatusBadge");
const loginBtn = document.getElementById("loginBtn");
const emailLoginBtn = document.getElementById("emailLoginBtn");
const logoutBtn = document.getElementById("logoutBtn");
const userProfile = document.getElementById("userProfile");
const userAvatar = document.getElementById("userAvatar");
const userName = document.getElementById("userName");
const openSyncHelpBtn = document.getElementById("openSyncHelpBtn");

// Email Auth Modal Elements
const authModal = document.getElementById("authModal");
const authForm = document.getElementById("authForm");
const authModalTitle = document.getElementById("authModalTitle");
const authEmail = document.getElementById("authEmail");
const authPassword = document.getElementById("authPassword");
const authMessage = document.getElementById("authMessage");
const authSubmitBtn = document.getElementById("authSubmitBtn");
const authSwitchText = document.getElementById("authSwitchText");
const authToggleModeBtn = document.getElementById("authToggleModeBtn");
const forgotPasswordBtn = document.getElementById("forgotPasswordBtn");
let isSignUpMode = false;

function showAuthMessage(msg, type = "error") {
  authMessage.textContent = msg;
  authMessage.className = `auth-msg ${type}`;
}

function clearAuthMessage() {
  authMessage.textContent = "";
  authMessage.className = "auth-msg hidden";
}

function setAuthMode(signUp) {
  isSignUpMode = signUp;
  clearAuthMessage();
  authModalTitle.textContent = signUp ? "Create Account" : "Sign in with Email";
  authSubmitBtn.textContent = signUp ? "Create Account" : "Sign In";
  authSwitchText.textContent = signUp ? "Already have an account?" : "Don't have an account?";
  authToggleModeBtn.textContent = signUp ? "Sign In" : "Create Account";
  forgotPasswordBtn.classList.toggle("hidden", signUp);
}

function friendlyAuthError(err) {
  switch (err.code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Email သို့မဟုတ် Password မှားနေပါသည်။";
    case "auth/email-already-in-use":
      return "ဒီ Email နဲ့ Account ဖွင့်ပြီးသား ဖြစ်နေပါသည်။ Sign In ဝင်ပါ။";
    case "auth/weak-password":
      return "Password သည် အနည်းဆုံး ၆ လုံး ရှိရပါမည်။";
    case "auth/invalid-email":
      return "Email ပုံစံ မမှန်ကန်ပါ။";
    default:
      return err.message;
  }
}

function initAuth() {
  if (!isFirebaseConfigured) {
    openSyncHelpBtn.classList.remove("hidden");
    const openHelp = () => document.getElementById("syncModal").classList.remove("hidden");
    loginBtn.addEventListener("click", openHelp);
    emailLoginBtn.addEventListener("click", openHelp);
    loadLocalData();
    populateCategorySelects();
    renderAll();
    return;
  }

  loginBtn.addEventListener("click", async () => {
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    } catch (err) {
      alert("Sign-in error: " + err.message);
    }
  });

  emailLoginBtn.addEventListener("click", () => {
    setAuthMode(false);
    authForm.reset();
    authModal.classList.remove("hidden");
  });

  document.getElementById("closeAuthModalBtn").addEventListener("click", () => {
    authModal.classList.add("hidden");
  });

  authToggleModeBtn.addEventListener("click", () => {
    setAuthMode(!isSignUpMode);
  });

  authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAuthMessage();
    const email = authEmail.value.trim();
    const password = authPassword.value;

    authSubmitBtn.disabled = true;
    try {
      if (isSignUpMode) {
        await createUserWithEmailAndPassword(auth, email, password);
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
      authModal.classList.add("hidden");
    } catch (err) {
      showAuthMessage(friendlyAuthError(err), "error");
    } finally {
      authSubmitBtn.disabled = false;
    }
  });

  forgotPasswordBtn.addEventListener("click", async () => {
    const email = authEmail.value.trim();
    if (!email) {
      showAuthMessage("Password reset လုပ်ရန် Email အရင်ထည့်ပေးပါ။", "error");
      return;
    }
    try {
      await sendPasswordResetEmail(auth, email);
      showAuthMessage("Password reset link ကို Email ထဲသို့ ပို့ပေးလိုက်ပါပြီ (Spam folder ပါ စစ်ကြည့်ပါ)။", "success");
    } catch (err) {
      showAuthMessage(friendlyAuthError(err), "error");
    }
  });

  logoutBtn.addEventListener("click", async () => {
    await signOut(auth);
  });

  onAuthStateChanged(auth, (user) => {
    if (unsubBlocks) unsubBlocks();
    if (unsubCats) unsubCats();

    if (user) {
      currentUser = user;
      loginBtn.classList.add("hidden");
      emailLoginBtn.classList.add("hidden");
      userProfile.classList.remove("hidden");
      if (user.photoURL) {
        userAvatar.src = user.photoURL;
        userAvatar.classList.remove("hidden");
      } else {
        userAvatar.classList.add("hidden");
      }
      userName.textContent = user.displayName || user.email;
      authStatusBadge.textContent = "Cloud Synced";
      authStatusBadge.className = "status-badge cloud";

      // Subscribe to Categories
      const catDocRef = doc(db, "users", user.uid, "settings", "categories");
      unsubCats = onSnapshot(catDocRef, async (snap) => {
        if (snap.exists() && Array.isArray(snap.data().items)) {
          state.categories = snap.data().items;
        } else {
          state.categories = [...DEFAULT_CATEGORIES];
          await setDoc(catDocRef, { items: state.categories });
        }
        populateCategorySelects();
        renderAll();
      });

      // Subscribe to Blocks
      const blocksColRef = collection(db, "users", user.uid, "blocks");
      unsubBlocks = onSnapshot(blocksColRef, (snapshot) => {
        state.blocks = snapshot.docs.map((d) => d.data());
        renderAll();
      });
    } else {
      currentUser = null;
      loginBtn.classList.remove("hidden");
      emailLoginBtn.classList.remove("hidden");
      userProfile.classList.add("hidden");
      authStatusBadge.textContent = "Local Mode";
      authStatusBadge.className = "status-badge local";
      loadLocalData();
      populateCategorySelects();
      renderAll();
    }
  });
}

/* =========================================================================
   6. CATEGORY HELPERS
   ========================================================================= */
function getCategory(catId) {
  return (
    state.categories.find((c) => c.id === catId) || {
      id: "other",
      name: "Other",
      color: "#94a3b8"
    }
  );
}

function populateCategorySelects() {
  const selects = [
    document.getElementById("blockCategory"),
    document.getElementById("timerCategory")
  ];
  for (const sel of selects) {
    const prev = sel.value;
    sel.innerHTML = state.categories
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
      .join("");
    if (state.categories.some((c) => c.id === prev)) sel.value = prev;
  }

  const yearlySel = document.getElementById("yearlyFilterCategory");
  const prevYearly = yearlySel.value;
  yearlySel.innerHTML =
    `<option value="all">All Categories (Dominant Color)</option>` +
    state.categories
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
      .join("");
  if (prevYearly === "all" || state.categories.some((c) => c.id === prevYearly)) {
    yearlySel.value = prevYearly;
  }
}

/* =========================================================================
   7. ANALYTICS SUMMARY RENDERER (Donut + Bars)
   ========================================================================= */
function computeCategoryTotals(blocks) {
  const map = new Map();
  let totalMinutes = 0;
  for (const b of blocks) {
    const mins = getBlockMinutes(b);
    totalMinutes += mins;
    map.set(b.categoryId, (map.get(b.categoryId) || 0) + mins);
  }
  const items = Array.from(map.entries())
    .map(([categoryId, minutes]) => ({
      category: getCategory(categoryId),
      minutes
    }))
    .sort((a, b) => b.minutes - a.minutes);

  return { totalMinutes, items };
}

function renderSummary(containerEl, blocks) {
  const { totalMinutes, items } = computeCategoryTotals(blocks);

  if (totalMinutes === 0) {
    containerEl.innerHTML = `<p class="muted-text">No time blocks tracked yet for this period.</p>`;
    return;
  }

  // Build conic-gradient for donut
  let accPct = 0;
  const stops = items.map((item) => {
    const pct = (item.minutes / totalMinutes) * 100;
    const start = accPct;
    accPct += pct;
    return `${item.category.color} ${start.toFixed(2)}% ${accPct.toFixed(2)}%`;
  });

  const rowsHtml = items
    .map((item) => {
      const pct = ((item.minutes / totalMinutes) * 100).toFixed(1);
      return `
        <div class="cat-stat-row">
          <div class="cat-stat-top">
            <span><span class="cat-dot" style="background:${item.category.color}"></span>${escapeHtml(item.category.name)}</span>
            <strong>${formatDuration(item.minutes)} (${pct}%)</strong>
          </div>
          <div class="cat-bar-track">
            <div class="cat-bar-fill" style="width:${pct}%;background:${item.category.color}"></div>
          </div>
        </div>
      `;
    })
    .join("");

  containerEl.innerHTML = `
    <div class="summary-total">
      <span>Total Tracked</span>
      <span class="summary-total-val">${formatDuration(totalMinutes)}</span>
    </div>
    <div class="donut-wrap">
      <div class="donut-chart" style="background: conic-gradient(${stops.join(", ")})">
        <div class="donut-hole">
          <span>Total</span>
          <strong>${formatDuration(totalMinutes)}</strong>
        </div>
      </div>
    </div>
    ${rowsHtml}
  `;
}

/* =========================================================================
   8. DAILY VIEW RENDER
   ========================================================================= */
function renderDailyView() {
  const datePicker = document.getElementById("currentDatePicker");
  datePicker.value = state.selectedDate;

  const dObj = parseDateStr(state.selectedDate);
  document.getElementById("dailyDateLabel").textContent = dObj.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "short",
    day: "numeric"
  });

  const timeline = document.getElementById("dailyTimeline");
  let gridHtml = "";
  for (let h = 0; h < 24; h++) {
    gridHtml += `
      <div class="hour-row" data-hour="${h}">
        <div class="hour-label">${pad2(h)}:00</div>
        <div class="hour-slot-area"></div>
      </div>
    `;
  }

  const dayBlocks = state.blocks.filter((b) => b.date === state.selectedDate);
  const pxPerMin = 48 / 60;

  const blocksHtml = dayBlocks
    .map((b) => {
      const cat = getCategory(b.categoryId);
      const startMin = timeToMinutes(b.startTime);
      const durMin = Math.max(18, getBlockMinutes(b));
      const top = startMin * pxPerMin;
      const height = durMin * pxPerMin;

      return `
        <div class="time-block-item" data-id="${b.id}"
          style="top:${top}px; height:${height}px; background:${cat.color}">
          <div class="tb-title">
            <span>${escapeHtml(cat.name)}</span>
            <span>${b.startTime} - ${b.endTime} (${formatDuration(getBlockMinutes(b))})</span>
          </div>
          ${b.note ? `<div class="tb-note">${escapeHtml(b.note)}</div>` : ""}
        </div>
      `;
    })
    .join("");

  timeline.innerHTML = `${gridHtml}<div class="timeline-blocks-layer">${blocksHtml}</div>`;

  // Click hour slot to create block
  timeline.querySelectorAll(".hour-row").forEach((row) => {
    row.addEventListener("click", () => {
      const h = Number(row.dataset.hour);
      const start = `${pad2(h)}:00`;
      const end = h === 23 ? "23:59" : `${pad2(h + 1)}:00`;
      openBlockModal({ date: state.selectedDate, startTime: start, endTime: end });
    });
  });

  // Click existing block to edit
  timeline.querySelectorAll(".time-block-item").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const blk = state.blocks.find((b) => b.id === el.dataset.id);
      if (blk) openBlockModal(blk);
    });
  });

  renderSummary(document.getElementById("dailySummary"), dayBlocks);
}

/* =========================================================================
   9. WEEKLY VIEW RENDER
   ========================================================================= */
function renderWeeklyView() {
  const days = getWeekBounds(state.selectedDate);
  const first = parseDateStr(days[0]);
  const last = parseDateStr(days[6]);
  document.getElementById("weeklyRangeLabel").textContent =
    `${first.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ` +
    `${last.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;

  const today = getTodayStr();
  const grid = document.getElementById("weeklyGrid");

  let headerHtml = `<div class="wg-header">Time</div>`;
  for (const ds of days) {
    const d = parseDateStr(ds);
    const label = d.toLocaleDateString("en-US", { weekday: "short", day: "numeric" });
    headerHtml += `<div class="wg-header ${ds === today ? "is-today" : ""}">${label}</div>`;
  }

  let timeCol = `<div class="wg-time-col">`;
  for (let h = 0; h < 24; h++) {
    timeCol += `<div class="wg-hour-cell">${pad2(h)}:00</div>`;
  }
  timeCol += `</div>`;

  const pxPerMin = 36 / 60;
  let dayCols = "";
  const weekBlocks = [];

  for (const ds of days) {
    const dayBlks = state.blocks.filter((b) => b.date === ds);
    weekBlocks.push(...dayBlks);
    const blocksHtml = dayBlks
      .map((b) => {
        const cat = getCategory(b.categoryId);
        const top = timeToMinutes(b.startTime) * pxPerMin;
        const height = Math.max(14, getBlockMinutes(b) * pxPerMin);
        return `
          <div class="wg-block" data-id="${b.id}"
            title="${escapeHtml(cat.name)} (${b.startTime}-${b.endTime}) ${escapeHtml(b.note || "")}"
            style="top:${top}px; height:${height}px; background:${cat.color}">
            ${escapeHtml(cat.name)}
          </div>
        `;
      })
      .join("");
    dayCols += `<div class="wg-day-col" data-date="${ds}">${blocksHtml}</div>`;
  }

  grid.innerHTML = headerHtml + timeCol + dayCols;

  grid.querySelectorAll(".wg-block").forEach((el) => {
    el.addEventListener("click", () => {
      const blk = state.blocks.find((b) => b.id === el.dataset.id);
      if (blk) openBlockModal(blk);
    });
  });

  renderSummary(document.getElementById("weeklySummary"), weekBlocks);
}

/* =========================================================================
   10. MONTHLY VIEW RENDER
   ========================================================================= */
function renderMonthlyView() {
  const year = state.selectedMonthYear;
  const month = state.selectedMonth;
  const monthDate = new Date(year, month, 1);

  document.getElementById("monthlyLabel").textContent = monthDate.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric"
  });

  const firstDayWeekday = monthDate.getDay(); // 0=Sun..6=Sat
  const offset = firstDayWeekday === 0 ? 6 : firstDayWeekday - 1; // Mon start
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = getTodayStr();
  const monthPrefix = `${year}-${pad2(month + 1)}-`;
  const monthBlocks = state.blocks.filter((b) => b.date.startsWith(monthPrefix));

  let cellsHtml = "";
  for (let i = 0; i < offset; i++) {
    cellsHtml += `<div class="cal-cell empty"></div>`;
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const ds = `${monthPrefix}${pad2(d)}`;
    const dayBlks = monthBlocks.filter((b) => b.date === ds);
    const { totalMinutes, items } = computeCategoryTotals(dayBlks);

    let barHtml = "";
    let pillsHtml = "";
    if (totalMinutes > 0) {
      barHtml = `<div class="cal-stacked-bar">` +
        items
          .map((it) => {
            const pct = (it.minutes / totalMinutes) * 100;
            return `<div style="width:${pct}%; background:${it.category.color}" title="${escapeHtml(it.category.name)}: ${formatDuration(it.minutes)}"></div>`;
          })
          .join("") +
        `</div>`;

      pillsHtml = `<div class="cal-cat-dots">` +
        items
          .slice(0, 3)
          .map(
            (it) =>
              `<span class="cal-cat-pill" style="background:${it.category.color}">${escapeHtml(it.category.name.slice(0, 6))} ${formatDuration(it.minutes)}</span>`
          )
          .join("") +
        `</div>`;
    }

    cellsHtml += `
      <div class="cal-cell ${ds === today ? "is-today" : ""}" data-date="${ds}">
        <div class="cal-cell-top">
          <span>${d}</span>
          <span class="cal-hours">${totalMinutes > 0 ? formatDuration(totalMinutes) : ""}</span>
        </div>
        <div>
          ${pillsHtml}
          ${barHtml}
        </div>
      </div>
    `;
  }

  const calEl = document.getElementById("monthlyCalendar");
  calEl.innerHTML = `
    <div class="cal-weekdays">
      <div>Mon</div><div>Tue</div><div>Wed</div><div>Thu</div><div>Fri</div><div>Sat</div><div>Sun</div>
    </div>
    <div class="cal-days">${cellsHtml}</div>
  `;

  calEl.querySelectorAll(".cal-cell:not(.empty)").forEach((cell) => {
    cell.addEventListener("click", () => {
      state.selectedDate = cell.dataset.date;
      switchView("daily");
    });
  });

  renderSummary(document.getElementById("monthlySummary"), monthBlocks);
}

/* =========================================================================
   11. YEARLY VIEW RENDER
   ========================================================================= */
function renderYearlyView() {
  const year = state.selectedYear;
  document.getElementById("yearlyLabel").textContent = String(year);
  const yearPrefix = `${year}-`;
  const yearBlocks = state.blocks.filter((b) => b.date.startsWith(yearPrefix));

  // Group blocks by date
  const byDate = new Map();
  for (const b of yearBlocks) {
    if (!byDate.has(b.date)) byDate.set(b.date, []);
    byDate.get(b.date).push(b);
  }

  const filterCat = state.yearlyFilter;
  const heatmapEl = document.getElementById("yearlyHeatmap");
  let heatmapHtml = "";

  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  for (let m = 0; m < 12; m++) {
    const firstWeekday = new Date(year, m, 1).getDay();
    const offset = firstWeekday === 0 ? 6 : firstWeekday - 1;
    const daysInMonth = new Date(year, m + 1, 0).getDate();

    let daysHtml = "";
    for (let i = 0; i < offset; i++) {
      daysHtml += `<div class="ym-day empty"></div>`;
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const ds = `${year}-${pad2(m + 1)}-${pad2(d)}`;
      const blks = byDate.get(ds) || [];
      let styleAttr = "";
      let tooltip = `${ds}: No tracked time`;

      if (blks.length > 0) {
        if (filterCat === "all") {
          const { totalMinutes, items } = computeCategoryTotals(blks);
          if (items.length > 0) {
            const top = items[0];
            styleAttr = `style="background:${top.category.color}"`;
            const detail = items.map((i) => `${i.category.name}: ${formatDuration(i.minutes)}`).join(", ");
            tooltip = `${ds} (${formatDuration(totalMinutes)}) — ${detail}`;
          }
        } else {
          const catBlks = blks.filter((b) => b.categoryId === filterCat);
          const mins = catBlks.reduce((acc, b) => acc + getBlockMinutes(b), 0);
          if (mins > 0) {
            const cat = getCategory(filterCat);
            const alpha = Math.min(1, 0.28 + mins / 360);
            styleAttr = `style="background:${cat.color}; opacity:${alpha.toFixed(2)}"`;
            tooltip = `${ds} — ${cat.name}: ${formatDuration(mins)}`;
          }
        }
      }

      daysHtml += `<div class="ym-day" data-date="${ds}" title="${escapeHtml(tooltip)}" ${styleAttr}></div>`;
    }

    heatmapHtml += `
      <div class="ym-month-box">
        <div class="ym-month-title">${monthNames[m]} ${year}</div>
        <div class="ym-days-grid">${daysHtml}</div>
      </div>
    `;
  }

  heatmapEl.innerHTML = heatmapHtml;
  heatmapEl.querySelectorAll(".ym-day:not(.empty)").forEach((el) => {
    el.addEventListener("click", () => {
      state.selectedDate = el.dataset.date;
      switchView("daily");
    });
  });

  // Month-by-month stacked bar chart
  const monthStats = Array.from({ length: 12 }, (_, m) => {
    const prefix = `${year}-${pad2(m + 1)}-`;
    const mBlks = yearBlocks.filter((b) => b.date.startsWith(prefix));
    return computeCategoryTotals(mBlks);
  });
  const maxMonthMins = Math.max(60, ...monthStats.map((s) => s.totalMinutes));

  const chartEl = document.getElementById("yearlyMonthlyChart");
  chartEl.innerHTML = monthStats
    .map((stat, idx) => {
      const heightPct = (stat.totalMinutes / maxMonthMins) * 100;
      const segs = stat.items
        .map((it) => {
          const segPct = stat.totalMinutes > 0 ? (it.minutes / stat.totalMinutes) * 100 : 0;
          return `<div style="height:${segPct}%; background:${it.category.color}" title="${monthNames[idx]} - ${escapeHtml(it.category.name)}: ${formatDuration(it.minutes)}"></div>`;
        })
        .join("");

      return `
        <div class="ym-bar-col">
          <div class="ym-bar-hours">${stat.totalMinutes > 0 ? Math.round(stat.totalMinutes / 60) + "h" : ""}</div>
          <div class="ym-bar-stack" style="height:${Math.max(2, heightPct * 0.78)}%">
            ${segs}
          </div>
          <div class="ym-bar-label">${monthNames[idx]}</div>
        </div>
      `;
    })
    .join("");

  renderSummary(document.getElementById("yearlySummary"), yearBlocks);
}

/* =========================================================================
   12. MODALS (BLOCK & CATEGORY)
   ========================================================================= */
const blockModal = document.getElementById("blockModal");
const blockForm = document.getElementById("blockForm");

function openBlockModal(data = {}) {
  const isEdit = Boolean(data.id);
  document.getElementById("blockModalTitle").textContent = isEdit ? "Edit Time Block" : "Add Time Block";
  document.getElementById("blockId").value = data.id || "";
  document.getElementById("blockDate").value = data.date || state.selectedDate;
  document.getElementById("blockStart").value = data.startTime || "09:00";
  document.getElementById("blockEnd").value = data.endTime || "10:00";
  document.getElementById("blockCategory").value =
    data.categoryId || state.categories[0]?.id || "study";
  document.getElementById("blockNote").value = data.note || "";
  document.getElementById("deleteBlockBtn").classList.toggle("hidden", !isEdit);
  blockModal.classList.remove("hidden");
}

function closeBlockModal() {
  blockModal.classList.add("hidden");
}

blockForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const start = document.getElementById("blockStart").value;
  const end = document.getElementById("blockEnd").value;
  if (timeToMinutes(end) <= timeToMinutes(start)) {
    alert("End Time သည် Start Time ထက် နောက်ကျရပါမည်။");
    return;
  }

  const block = {
    id: document.getElementById("blockId").value || uid(),
    date: document.getElementById("blockDate").value,
    startTime: start,
    endTime: end,
    categoryId: document.getElementById("blockCategory").value,
    note: document.getElementById("blockNote").value.trim()
  };

  await saveBlock(block);
  closeBlockModal();
});

document.getElementById("deleteBlockBtn").addEventListener("click", async () => {
  const id = document.getElementById("blockId").value;
  if (id && confirm("ဒီ Time Block ကို ဖျက်မှာ သေချာပါသလား?")) {
    await removeBlock(id);
    closeBlockModal();
  }
});

document.getElementById("closeBlockModalBtn").addEventListener("click", closeBlockModal);
document.getElementById("cancelBlockModalBtn").addEventListener("click", closeBlockModal);

// Category Modal
const categoryModal = document.getElementById("categoryModal");
function renderCategoryList() {
  const listEl = document.getElementById("categoryList");
  listEl.innerHTML = state.categories
    .map(
      (c) => `
      <div class="category-item" data-id="${c.id}">
        <input type="color" class="cat-edit-color" value="${c.color}" />
        <span class="category-item-name">${escapeHtml(c.name)}</span>
        <button class="btn btn-sm btn-outline cat-del-btn">Delete</button>
      </div>
    `
    )
    .join("");

  listEl.querySelectorAll(".cat-edit-color").forEach((input) => {
    input.addEventListener("change", async (e) => {
      const id = e.target.closest(".category-item").dataset.id;
      const updated = state.categories.map((c) =>
        c.id === id ? { ...c, color: e.target.value } : c
      );
      await saveCategories(updated);
    });
  });

  listEl.querySelectorAll(".cat-del-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      if (state.categories.length <= 1) {
        alert("အနည်းဆုံး Category တစ်ခု ရှိနေရပါမည်။");
        return;
      }
      const id = e.target.closest(".category-item").dataset.id;
      const updated = state.categories.filter((c) => c.id !== id);
      await saveCategories(updated);
      renderCategoryList();
    });
  });
}

document.getElementById("manageCategoriesBtn").addEventListener("click", () => {
  renderCategoryList();
  categoryModal.classList.remove("hidden");
});

document.getElementById("closeCategoryModalBtn").addEventListener("click", () => {
  categoryModal.classList.add("hidden");
});

document.getElementById("categoryForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("catName").value.trim();
  const color = document.getElementById("catColor").value;
  if (!name) return;
  const newCat = {
    id: "cat_" + Date.now().toString(36),
    name,
    color
  };
  await saveCategories([...state.categories, newCat]);
  document.getElementById("catName").value = "";
  renderCategoryList();
});

document.getElementById("openSyncHelpBtn").addEventListener("click", () => {
  document.getElementById("syncModal").classList.remove("hidden");
});
document.getElementById("closeSyncModalBtn").addEventListener("click", () => {
  document.getElementById("syncModal").classList.add("hidden");
});

/* =========================================================================
   13. LIVE FOCUS TIMER
   ========================================================================= */
let timerInterval = null;
const timerDisplay = document.getElementById("timerDisplay");
const timerToggleBtn = document.getElementById("timerToggleBtn");

function updateTimerUI() {
  if (!state.timer) {
    timerDisplay.textContent = "00:00:00";
    timerToggleBtn.textContent = "▶ Start";
    timerToggleBtn.className = "btn btn-primary";
    return;
  }
  const sec = Math.floor((Date.now() - state.timer.startTs) / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  timerDisplay.textContent = `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  timerToggleBtn.textContent = "⏹ Stop & Save";
  timerToggleBtn.className = "btn btn-danger";
}

function loadTimer() {
  const saved = localStorage.getItem(STORAGE_KEYS.TIMER);
  if (saved) {
    state.timer = JSON.parse(saved);
    document.getElementById("timerCategory").value = state.timer.categoryId;
    document.getElementById("timerNote").value = state.timer.note || "";
    timerInterval = setInterval(updateTimerUI, 1000);
  }
  updateTimerUI();
}

timerToggleBtn.addEventListener("click", async () => {
  if (!state.timer) {
    state.timer = {
      startTs: Date.now(),
      categoryId: document.getElementById("timerCategory").value,
      note: document.getElementById("timerNote").value.trim()
    };
    localStorage.setItem(STORAGE_KEYS.TIMER, JSON.stringify(state.timer));
    timerInterval = setInterval(updateTimerUI, 1000);
    updateTimerUI();
  } else {
    clearInterval(timerInterval);
    const startObj = new Date(state.timer.startTs);
    const endObj = new Date();
    const startStr = `${pad2(startObj.getHours())}:${pad2(startObj.getMinutes())}`;
    let endStr = `${pad2(endObj.getHours())}:${pad2(endObj.getMinutes())}`;
    if (timeToMinutes(endStr) <= timeToMinutes(startStr)) {
      const plus1 = new Date(startObj.getTime() + 60000);
      endStr = `${pad2(plus1.getHours())}:${pad2(plus1.getMinutes())}`;
    }

    const block = {
      id: uid(),
      date: formatDateStr(startObj),
      startTime: startStr,
      endTime: endStr,
      categoryId: document.getElementById("timerCategory").value,
      note: document.getElementById("timerNote").value.trim()
    };

    state.timer = null;
    localStorage.removeItem(STORAGE_KEYS.TIMER);
    document.getElementById("timerNote").value = "";
    updateTimerUI();
    await saveBlock(block);
  }
});

/* =========================================================================
   14. NAVIGATION, EXPORT / IMPORT & RENDER ORCHESTRATION
   ========================================================================= */
function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll(".nav-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.view === viewName);
  });
  document.querySelectorAll(".view-section").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `view-${viewName}`);
  });
  renderAll();
}

function renderAll() {
  if (state.activeView === "daily") renderDailyView();
  else if (state.activeView === "weekly") renderWeeklyView();
  else if (state.activeView === "monthly") renderMonthlyView();
  else if (state.activeView === "yearly") renderYearlyView();
}

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});

// Daily controls
document.getElementById("prevDateBtn").addEventListener("click", () => {
  state.selectedDate = addDays(state.selectedDate, -1);
  renderDailyView();
});
document.getElementById("nextDateBtn").addEventListener("click", () => {
  state.selectedDate = addDays(state.selectedDate, 1);
  renderDailyView();
});
document.getElementById("todayBtn").addEventListener("click", () => {
  state.selectedDate = getTodayStr();
  renderDailyView();
});
document.getElementById("currentDatePicker").addEventListener("change", (e) => {
  if (e.target.value) {
    state.selectedDate = e.target.value;
    renderDailyView();
  }
});
document.getElementById("addBlockBtn").addEventListener("click", () => {
  openBlockModal({ date: state.selectedDate });
});

// Weekly controls
document.getElementById("prevWeekBtn").addEventListener("click", () => {
  state.selectedDate = addDays(state.selectedDate, -7);
  renderWeeklyView();
});
document.getElementById("nextWeekBtn").addEventListener("click", () => {
  state.selectedDate = addDays(state.selectedDate, 7);
  renderWeeklyView();
});
document.getElementById("thisWeekBtn").addEventListener("click", () => {
  state.selectedDate = getTodayStr();
  renderWeeklyView();
});

// Monthly controls
document.getElementById("prevMonthBtn").addEventListener("click", () => {
  state.selectedMonth--;
  if (state.selectedMonth < 0) {
    state.selectedMonth = 11;
    state.selectedMonthYear--;
  }
  renderMonthlyView();
});
document.getElementById("nextMonthBtn").addEventListener("click", () => {
  state.selectedMonth++;
  if (state.selectedMonth > 11) {
    state.selectedMonth = 0;
    state.selectedMonthYear++;
  }
  renderMonthlyView();
});
document.getElementById("thisMonthBtn").addEventListener("click", () => {
  const now = new Date();
  state.selectedMonth = now.getMonth();
  state.selectedMonthYear = now.getFullYear();
  renderMonthlyView();
});

// Yearly controls
document.getElementById("prevYearBtn").addEventListener("click", () => {
  state.selectedYear--;
  renderYearlyView();
});
document.getElementById("nextYearBtn").addEventListener("click", () => {
  state.selectedYear++;
  renderYearlyView();
});
document.getElementById("yearlyFilterCategory").addEventListener("change", (e) => {
  state.yearlyFilter = e.target.value;
  renderYearlyView();
});

// Export / Import JSON
document.getElementById("exportBtn").addEventListener("click", () => {
  const payload = {
    exportedAt: new Date().toISOString(),
    categories: state.categories,
    blocks: state.blocks
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `timeblock-backup-${getTodayStr()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

document.getElementById("importInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (Array.isArray(data.categories)) await saveCategories(data.categories);
    if (Array.isArray(data.blocks)) {
      for (const blk of data.blocks) {
        if (blk.id && blk.date && blk.startTime && blk.endTime) {
          await saveBlock(blk);
        }
      }
    }
    alert("Import အောင်မြင်ပါပြီ!");
  } catch {
    alert("JSON ဖိုင် ဖတ်မရပါ။");
  }
  e.target.value = "";
});

// Boot App
initAuth();
loadTimer();

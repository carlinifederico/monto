// MONTO — la cuenta clara entre dos personas.
//
// Sin build step: módulos ES nativos + Firebase desde la CDN.
//
// Ideas que sostienen todo:
//  - La plata se guarda SIEMPRE en centavos enteros (`amountCents`). Nunca floats:
//    sumar 0.1 + 0.2 en binario da 0.30000000000000004, y una cuenta de plata
//    no puede permitirse eso.
//  - Los movimientos NO se borran: se marcan con `deletedAt`. Desaparecen de la
//    lista y del saldo, pero siguen existiendo.
//  - Cada create / update / delete escribe además un renglón en `log`, que es
//    append-only por reglas de Firestore. Ese es el historial que no se pierde.
//  - Movimiento y renglón del log se escriben en un mismo `writeBatch`: o entran
//    los dos o no entra ninguno.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, signOut, onAuthStateChanged,
  setPersistence, browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, query, where, orderBy, limit, onSnapshot, getDocs,
  writeBatch, setDoc, updateDoc, deleteDoc, arrayUnion, arrayRemove,
  serverTimestamp, Timestamp
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

/* ============================================================
   Init
   ============================================================ */

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

// Caché local persistente: la app abre y muestra los datos aunque no haya señal,
// y lo que cargues se encola y sincroniza cuando vuelve.
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

setPersistence(auth, browserLocalPersistence).catch(() => {});

/* ============================================================
   Utilidades chiquitas
   ============================================================ */

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const nf0 = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Centavos → "$ 48.000" (o "$ 48.000,50" si hay centavos). */
function money(cents, { sign = false } = {}) {
  const c = Math.round(cents || 0);
  const abs = Math.abs(c);
  const body = abs % 100 === 0 ? nf0.format(abs / 100) : nf2.format(abs / 100);
  const pre = sign ? (c > 0 ? "+" : c < 0 ? "−" : "") : (c < 0 ? "−" : "");
  return `${pre}$${body}`;
}

/** Centavos → el texto que va dentro de un input: "12.000", "8.450,50", "". */
function moneyInput(cents) {
  const c = Math.round(cents || 0);
  if (!c) return "";
  return c % 100 === 0 ? nf0.format(c / 100) : nf2.format(c / 100);
}

/**
 * Texto → centavos enteros. Pensado para cómo escribe la gente en Argentina:
 *   "12.000"  → 1200000     (el punto agrupa miles)
 *   "12,50"   → 1250        (la coma decimal)
 *   "12.000,50" → 1200050
 *   "1234.5"  → 123450      (punto decimal, por si viene de un teclado numérico)
 * Devuelve null si no se entiende.
 */
function parseMoney(raw) {
  if (raw == null) return null;
  let s = String(raw).trim().replace(/[$\s ]/g, "");
  if (!s) return null;
  if (!/^[0-9.,]+$/.test(s)) return null;

  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let decSep = null;

  if (lastComma >= 0 && lastDot >= 0) {
    decSep = lastComma > lastDot ? "," : ".";
  } else if (lastComma >= 0) {
    decSep = ",";
  } else if (lastDot >= 0) {
    // Un solo punto: "12.000" son doce mil; "12.5" son doce con cincuenta.
    decSep = s.length - lastDot - 1 === 3 ? null : ".";
  }

  let intPart, decPart;
  if (decSep) {
    const i = s.lastIndexOf(decSep);
    intPart = s.slice(0, i).replace(/[.,]/g, "");
    decPart = s.slice(i + 1).replace(/[.,]/g, "");
  } else {
    intPart = s.replace(/[.,]/g, "");
    decPart = "";
  }
  if (intPart === "" && decPart === "") return null;

  const cents = Number(intPart || "0") * 100 + Number((decPart + "00").slice(0, 2) || "0");
  if (!Number.isFinite(cents)) return null;
  return Math.round(cents);
}

/** Texto → horas. Acepta "5", "5,5", "5.5" y "5:30". */
function parseHours(raw) {
  if (raw == null) return null;
  const s = String(raw).trim().replace(/\s|h/gi, "");
  if (!s) return null;
  if (s.includes(":")) {
    const [h, m] = s.split(":");
    const hh = Number(h || 0), mm = Number(m || 0);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
    return hh + mm / 60;
  }
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

const fmtHours = (h) =>
  (Number.isInteger(h) ? nf0.format(h) : new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 }).format(h)) + " h";

/** yyyy-mm-dd (hoy, en hora local). */
function todayISO(d = new Date()) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** "2026-08-08" → Timestamp al mediodía local, así ningún huso corre el día. */
function isoToTimestamp(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Timestamp.fromDate(new Date(y, m - 1, d, 12, 0, 0));
}

const toDate = (ts) => (ts && ts.toDate ? ts.toDate() : ts instanceof Date ? ts : null);

const fmtDay = (ts) => {
  const d = toDate(ts);
  return d ? d.toLocaleDateString("es-AR", { day: "numeric", month: "short" }).replace(".", "") : "";
};
const fmtDayFull = (ts) => {
  const d = toDate(ts);
  return d ? d.toLocaleDateString("es-AR", { day: "numeric", month: "long", year: "numeric" }) : "";
};
const fmtWhen = (ts) => {
  const d = toDate(ts);
  if (!d) return "recién";
  return d.toLocaleDateString("es-AR", { day: "numeric", month: "short" }).replace(".", "") +
    " · " + d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
};
const monthKey = (ts) => {
  const d = toDate(ts);
  return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : "";
};
const monthLabel = (ts) => {
  const d = toDate(ts);
  if (!d) return "";
  const s = d.toLocaleDateString("es-AR", { month: "long", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const KIND_LABEL = { trabajo: "Trabajo", gasto: "Gasto", pago: "Pago" };
const REDIRECT_FLAG = "monto.redirect";

/** Mensajes de error en castellano, nunca un código crudo en pantalla. */
function humanError(e) {
  const code = (e && (e.code || e.message)) || "";
  if (code.includes("permission-denied")) return "No tenés permiso para hacer eso.";
  if (code.includes("unavailable") || code.includes("network")) return "Sin conexión. Se va a guardar solo cuando vuelva.";
  if (code.includes("popup-closed") || code.includes("cancelled-popup")) return "Cerraste la ventana de Google antes de terminar.";
  if (code.includes("unauthorized-domain")) return "Este dominio no está habilitado en Firebase.";
  if (code.includes("invalid-argument")) return "Algún dato quedó mal cargado.";
  return "Algo salió mal. Probá de nuevo.";
}

function showError(node, msg) {
  node.textContent = msg;
  node.hidden = false;
}
const clearError = (node) => { node.hidden = true; node.textContent = ""; };

let toastTimer = null;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  requestAnimationFrame(() => t.classList.add("on"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove("on");
    setTimeout(() => { t.hidden = true; }, 250);
  }, 2600);
}

/* ============================================================
   Navegación entre vistas y hojas
   ============================================================ */

const VIEWS = ["view-loading", "view-login", "view-onboard", "view-main", "view-history", "view-settings"];
let currentView = "view-loading";

function show(id) {
  currentView = id;
  VIEWS.forEach((v) => { $(v).hidden = v !== id; });
  document.querySelector(`#${id} .scroll`)?.scrollTo(0, 0);
}

const openSheet = (id) => { $(id).hidden = false; requestAnimationFrame(() => $(id).classList.add("on")); };
const closeSheet = (id) => {
  const s = $(id);
  s.classList.remove("on");
  setTimeout(() => { s.hidden = true; }, 200);
};
const closeAllSheets = () => document.querySelectorAll(".sheet:not([hidden])").forEach((s) => closeSheet(s.id));

document.querySelectorAll("[data-close]").forEach((n) =>
  n.addEventListener("click", () => closeSheet(n.closest(".sheet").id))
);
document.querySelectorAll("[data-back]").forEach((n) =>
  n.addEventListener("click", () => show(n.dataset.back))
);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeAllSheets();
});

/* ============================================================
   Estado
   ============================================================ */

let me = null;                 // usuario de Firebase Auth
let accounts = [];             // cuentas donde soy member
let accountId = localStorage.getItem("monto.accountId") || null;
let account = null;            // la cuenta abierta
let entries = [];              // movimientos vivos + borrados de la cuenta abierta
let editingId = null;          // id del movimiento que estoy editando (o null)
let kind = "trabajo";
let busy = false;              // evita doble guardado por doble tap

const unsub = { accounts: null, entries: null, log: null };
const stop = (k) => { if (unsub[k]) { unsub[k](); unsub[k] = null; } };

const myProfile = () => ({
  name: me.displayName || (me.email || "").split("@")[0] || "Alguien",
  email: (me.email || "").toLowerCase(),
  photo: me.photoURL || ""
});

const nameOf = (uid) =>
  (account && account.members && account.members[uid] && account.members[uid].name) ||
  (uid === (me && me.uid) ? "vos" : "alguien");

/* ============================================================
   Auth
   ============================================================ */

$("btn-login").addEventListener("click", async () => {
  clearError($("login-error"));
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    console.warn("popup", e);
    // El popup es lo que mejor anda en Safari y en las apps instaladas, pero hay
    // navegadores que directamente no lo dejan abrir. Ahí caemos a redirect.
    // Dejamos una marca para darnos cuenta si el redirect vuelve sin sesión.
    try {
      localStorage.setItem(REDIRECT_FLAG, "1");
      await signInWithRedirect(auth, provider);
    } catch (e2) {
      localStorage.removeItem(REDIRECT_FLAG);
      showError($("login-error"), humanError(e2));
    }
  }
});

const doLogout = () => signOut(auth).catch(() => {});
$("btn-logout").addEventListener("click", doLogout);
$("btn-onboard-logout").addEventListener("click", doLogout);

// Si volvemos de un login por redirect y algo falló, hay que decirlo. Un login
// que rebota en silencio es lo peor que le puede pasar a alguien en el celular.
getRedirectResult(auth)
  .then((res) => {
    if (localStorage.getItem(REDIRECT_FLAG) && !res) {
      localStorage.removeItem(REDIRECT_FLAG);
      showError($("login-error"), "No se pudo completar el ingreso. Probá de nuevo, o abrí el link en Chrome o Safari.");
    } else if (res) {
      localStorage.removeItem(REDIRECT_FLAG);
    }
  })
  .catch((e) => {
    localStorage.removeItem(REDIRECT_FLAG);
    console.error("redirect", e);
    showError($("login-error"), humanError(e));
  });

onAuthStateChanged(auth, async (user) => {
  me = user;
  stop("accounts"); stop("entries"); stop("log");
  accounts = []; account = null; entries = [];

  if (!user) {
    show("view-login");
    return;
  }

  show("view-loading");
  $("me-name").textContent = myProfile().name;
  $("me-email").textContent = myProfile().email;

  // Si alguien me invitó por mail, me sumo solo a esa cuenta.
  await claimInvites().catch(() => {});
  watchAccounts();
});

/**
 * Reclamar invitaciones: busco cuentas donde mi email está en `invitedEmails`
 * y me agrego a `memberUids`. Las reglas solo dejan pasar este movimiento exacto.
 */
async function claimInvites() {
  const email = (me.email || "").toLowerCase();
  if (!email) return;
  const snap = await getDocs(
    query(collection(db, "accounts"), where("invitedEmails", "array-contains", email))
  );
  for (const d of snap.docs) {
    const data = d.data();
    if ((data.memberUids || []).includes(me.uid)) continue;
    await updateDoc(d.ref, {
      memberUids: arrayUnion(me.uid),
      [`members.${me.uid}`]: myProfile()
    }).catch(() => {});
  }
}

/* ============================================================
   Cuentas
   ============================================================ */

function watchAccounts() {
  stop("accounts");
  unsub.accounts = onSnapshot(
    query(collection(db, "accounts"), where("memberUids", "array-contains", me.uid)),
    (snap) => {
      accounts = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.name || "").localeCompare(b.name || "", "es"));

      if (!accounts.length) {
        show("view-onboard");
        $("onboard-name").focus?.();
        return;
      }

      // "Varias cuentas, pero entra directo": si hay una sola, se abre y listo.
      if (!accountId || !accounts.some((a) => a.id === accountId)) {
        accountId = accounts[0].id;
        localStorage.setItem("monto.accountId", accountId);
      }
      openAccount(accountId);
    },
    (e) => {
      console.error("accounts", e);
      show("view-login");
      showError($("login-error"), humanError(e));
    }
  );
}

function openAccount(id) {
  accountId = id;
  localStorage.setItem("monto.accountId", id);
  account = accounts.find((a) => a.id === id) || null;
  if (!account) return;

  $("main-title").textContent = account.name;
  $("btn-switch").classList.toggle("solo", accounts.length < 2);

  // Si mi perfil cambió (nombre, foto), lo dejo al día para que el otro lo vea.
  const mine = (account.members || {})[me.uid];
  const p = myProfile();
  if (!mine || mine.name !== p.name || mine.email !== p.email || mine.photo !== p.photo) {
    updateDoc(doc(db, "accounts", id), { [`members.${me.uid}`]: p }).catch(() => {});
  }

  if (currentView !== "view-history" && currentView !== "view-settings") show("view-main");
  renderSettings();
  watchEntries(id);
  watchLog(id);
}

$("btn-switch").addEventListener("click", () => {
  if (accounts.length < 2) { openSheet("sheet-accounts"); renderAccountRows(); return; }
  renderAccountRows();
  openSheet("sheet-accounts");
});

function renderAccountRows() {
  const list = $("account-rows");
  list.textContent = "";
  accounts.forEach((a) => {
    const row = el("button", "row row-btn" + (a.id === accountId ? " on" : ""));
    const main = el("div", "row-main");
    main.append(el("p", "row-title", a.name));
    main.append(el("p", "row-sub", a.rateCents ? `${money(a.rateCents)} por hora` : "Sin valor hora"));
    row.append(main);
    if (a.id === accountId) row.append(el("span", "row-check", "✓"));
    row.addEventListener("click", () => { closeSheet("sheet-accounts"); openAccount(a.id); });
    list.append(row);
  });
}

$("btn-new-account").addEventListener("click", () => {
  closeSheet("sheet-accounts");
  $("new-account-name").value = "";
  $("new-account-rate").value = "";
  clearError($("new-account-error"));
  openSheet("sheet-new-account");
});

async function createAccount(name, rateCents) {
  const ref = doc(collection(db, "accounts"));

  // Ojo: la cuenta y su primer renglón de historial NO pueden ir en el mismo
  // batch. La regla del `log` pregunta si soy member de la cuenta, y dentro de un
  // batch esa consulta ve el estado ANTERIOR, cuando la cuenta todavía no existe.
  // Primero la cuenta, después el renglón.
  await setDoc(ref, {
    name,
    rateCents,
    currency: "ARS",
    memberUids: [me.uid],
    invitedEmails: [],
    members: { [me.uid]: myProfile() },
    createdBy: me.uid,
    createdAt: serverTimestamp()
  });
  await setDoc(doc(collection(db, "accounts", ref.id, "log")), {
    action: "cuenta-creada",
    detail: name,
    byUid: me.uid,
    byName: myProfile().name,
    at: serverTimestamp()
  }).catch(() => {});   // si esto falla, la cuenta igual quedó bien creada

  accountId = ref.id;
  localStorage.setItem("monto.accountId", ref.id);
}

$("btn-onboard-create").addEventListener("click", async () => {
  const name = $("onboard-name").value.trim();
  const rate = parseMoney($("onboard-rate").value) ?? 0;
  clearError($("onboard-error"));
  if (!name) return showError($("onboard-error"), "Poné un nombre.");
  if (busy) return;
  busy = true;
  try {
    await createAccount(name, rate);
  } catch (e) {
    showError($("onboard-error"), humanError(e));
  } finally {
    busy = false;
  }
});

$("btn-create-account").addEventListener("click", async () => {
  const name = $("new-account-name").value.trim();
  const rate = parseMoney($("new-account-rate").value) ?? 0;
  clearError($("new-account-error"));
  if (!name) return showError($("new-account-error"), "Poné un nombre.");
  if (busy) return;
  busy = true;
  try {
    await createAccount(name, rate);
    closeSheet("sheet-new-account");
  } catch (e) {
    showError($("new-account-error"), humanError(e));
  } finally {
    busy = false;
  }
});

/* ============================================================
   Movimientos
   ============================================================ */

function watchEntries(id) {
  stop("entries");
  unsub.entries = onSnapshot(
    query(collection(db, "accounts", id, "entries"), orderBy("date", "desc")),
    (snap) => {
      entries = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      // Firestore ya los trae por fecha. Dentro de un mismo día desempatamos por
      // orden de carga, así lo último que cargaste aparece arriba.
      // Lo recién cargado todavía no tiene createdAt del servidor: va primero.
      const when = (e) => (e.createdAt ? toDate(e.createdAt).getTime() : Infinity);
      entries.sort((a, b) => {
        const da = toDate(a.date)?.getTime() || 0;
        const dbb = toDate(b.date)?.getTime() || 0;
        return dbb !== da ? dbb - da : when(b) - when(a);
      });
      renderMain();
    },
    (e) => console.error("entries", e)
  );
}

const liveEntries = () => entries.filter((e) => !e.deletedAt);

function renderMain() {
  const live = liveEntries();

  const balance = live.reduce((s, e) => s + (e.amountCents || 0), 0);
  const owed = live.filter((e) => e.amountCents > 0).reduce((s, e) => s + e.amountCents, 0);
  const paid = -live.filter((e) => e.amountCents < 0).reduce((s, e) => s + e.amountCents, 0);

  const amountEl = $("balance-amount");
  amountEl.textContent = money(Math.abs(balance));
  amountEl.className = "balance-amount " + (balance > 0 ? "owe" : balance < 0 ? "credit" : "even");
  $("balance-label").textContent =
    balance > 0 ? "Le debés" : balance < 0 ? "Te debe" : "Están a mano";
  $("balance-sub").textContent =
    live.length ? `Sumado ${money(owed)} · Pagado ${money(paid)}` : "";

  const list = $("entries");
  list.textContent = "";
  $("entries-empty").hidden = live.length > 0;

  let lastMonth = null;
  live.forEach((e) => {
    const mk = monthKey(e.date);
    if (mk !== lastMonth) {
      lastMonth = mk;
      const total = live
        .filter((x) => monthKey(x.date) === mk)
        .reduce((s, x) => s + (x.amountCents || 0), 0);
      const sep = el("li", "sep");
      sep.append(el("span", "sep-name", monthLabel(e.date)));
      sep.append(el("span", "sep-total", money(total, { sign: true })));
      list.append(sep);
    }
    list.append(entryRow(e));
  });
}

function entryRow(e) {
  const li = el("li");
  const btn = el("button", "entry");

  const main = el("div", "entry-main");
  main.append(el("p", "entry-desc", e.description || KIND_LABEL[e.kind] || "Movimiento"));

  const bits = [];
  if (e.kind === "trabajo" && e.hours) {
    bits.push(`${fmtHours(e.hours)}${e.rateCents ? ` × ${money(e.rateCents)}` : ""}`);
  } else {
    bits.push(KIND_LABEL[e.kind] || "");
  }
  if (e.createdBy && e.createdBy !== me.uid) bits.push(nameOf(e.createdBy));
  main.append(el("p", "entry-meta", bits.filter(Boolean).join(" · ")));

  const right = el("div", "entry-right");
  right.append(el("p", "entry-amount " + (e.amountCents < 0 ? "credit" : "owe"),
    money(e.amountCents, { sign: true })));
  right.append(el("p", "entry-date", fmtDay(e.date)));

  btn.append(main, right);
  btn.addEventListener("click", () => openEntrySheet(e));
  li.append(btn);
  return li;
}

/* ---------- Hoja de carga ---------- */

function setKind(k) {
  kind = k;
  document.querySelectorAll("#kind-picker .seg").forEach((b) =>
    b.classList.toggle("on", b.dataset.kind === k)
  );
  $("fields-trabajo").hidden = k !== "trabajo";
  $("fields-monto").hidden = k === "trabajo";
  $("kind-hint").textContent =
    k === "trabajo" ? "Horas trabajadas. Suma a lo que le debés."
    : k === "gasto" ? "Algo que puso ella de su bolsillo. Suma a lo que le debés."
    : "Plata que le diste. Baja lo que le debés.";
  updateComputed();
}

document.querySelectorAll("#kind-picker .seg").forEach((b) =>
  b.addEventListener("click", () => setKind(b.dataset.kind))
);

document.querySelectorAll("#hour-chips .chip").forEach((c) =>
  c.addEventListener("click", () => {
    $("entry-hours").value = c.dataset.hours;
    updateComputed();
  })
);

function computedCents() {
  if (kind !== "trabajo") return parseMoney($("entry-amount").value) ?? 0;
  const h = parseHours($("entry-hours").value);
  const r = parseMoney($("entry-rate").value);
  if (!h || r == null) return 0;
  return Math.round(h * r);
}

function updateComputed() {
  $("entry-computed").textContent = money(computedCents());
}
["entry-hours", "entry-rate", "entry-amount"].forEach((id) =>
  $(id).addEventListener("input", updateComputed)
);

function openEntrySheet(entry) {
  clearError($("entry-error"));
  const rate = account ? account.rateCents || 0 : 0;

  if (entry) {
    editingId = entry.id;
    $("entry-title").textContent = "Editar movimiento";
    $("btn-entry-delete").hidden = false;
    setKind(entry.kind || "gasto");
    $("entry-hours").value = entry.hours ? String(entry.hours).replace(".", ",") : "";
    $("entry-rate").value = moneyInput(entry.rateCents);
    $("entry-amount").value = moneyInput(Math.abs(entry.amountCents || 0));
    $("entry-desc").value = entry.description || "";
    $("entry-date").value = todayISO(toDate(entry.date) || new Date());
  } else {
    editingId = null;
    $("entry-title").textContent = "Nuevo movimiento";
    $("btn-entry-delete").hidden = true;
    setKind(rate > 0 ? "trabajo" : "gasto");
    $("entry-hours").value = "";
    $("entry-rate").value = moneyInput(rate);
    $("entry-amount").value = "";
    $("entry-desc").value = "";
    $("entry-date").value = todayISO();
  }
  updateComputed();
  openSheet("sheet-entry");
}

$("btn-add").addEventListener("click", () => openEntrySheet(null));

$("btn-entry-save").addEventListener("click", async () => {
  if (busy) return;
  clearError($("entry-error"));

  const cents = computedCents();
  if (!cents || cents <= 0) {
    return showError($("entry-error"),
      kind === "trabajo" ? "Poné las horas y el valor de la hora." : "Poné un monto.");
  }
  const iso = $("entry-date").value || todayISO();

  const data = {
    kind,
    amountCents: kind === "pago" ? -cents : cents,
    description: $("entry-desc").value.trim(),
    date: isoToTimestamp(iso),
    deletedAt: null
  };
  if (kind === "trabajo") {
    data.hours = parseHours($("entry-hours").value);
    data.rateCents = parseMoney($("entry-rate").value) ?? 0;
  }

  busy = true;
  $("btn-entry-save").disabled = true;
  try {
    const col = collection(db, "accounts", accountId, "entries");
    const batch = writeBatch(db);

    if (editingId) {
      const prev = entries.find((e) => e.id === editingId);
      batch.update(doc(col, editingId), data);
      batch.set(doc(collection(db, "accounts", accountId, "log")),
        logLine("editado", editingId, data, prev));
    } else {
      const ref = doc(col);
      batch.set(ref, { ...data, createdBy: me.uid, createdAt: serverTimestamp() });
      batch.set(doc(collection(db, "accounts", accountId, "log")),
        logLine("cargado", ref.id, data, null));
    }
    await batch.commit();
    closeSheet("sheet-entry");
    toast(editingId ? "Movimiento editado" : "Movimiento cargado");
  } catch (e) {
    showError($("entry-error"), humanError(e));
  } finally {
    busy = false;
    $("btn-entry-save").disabled = false;
  }
});

$("btn-entry-delete").addEventListener("click", () => {
  const entry = entries.find((e) => e.id === editingId);
  if (!entry) return;
  confirmThen(
    "Borrar movimiento",
    "Deja de contar para el saldo, pero queda registrado en el historial completo.",
    async () => {
      const batch = writeBatch(db);
      batch.update(doc(db, "accounts", accountId, "entries", editingId), { deletedAt: serverTimestamp() });
      batch.set(doc(collection(db, "accounts", accountId, "log")),
        logLine("borrado", editingId, entry, null));
      await batch.commit();
      closeSheet("sheet-entry");
      toast("Movimiento borrado");
    }
  );
});

/** Un renglón del historial: qué pasó, con qué datos, quién y cuándo. */
function logLine(action, entryId, data, prev) {
  const snap = (d) => d && ({
    kind: d.kind || null,
    amountCents: d.amountCents ?? null,
    hours: d.hours ?? null,
    rateCents: d.rateCents ?? null,
    description: d.description || "",
    date: d.date || null
  });
  return {
    action,
    entryId,
    snapshot: snap(data),
    prev: snap(prev),
    byUid: me.uid,
    byName: myProfile().name,
    at: serverTimestamp()
  };
}

/* ============================================================
   Historial completo
   ============================================================ */

$("btn-history").addEventListener("click", () => show("view-history"));

function watchLog(id) {
  stop("log");
  unsub.log = onSnapshot(
    query(collection(db, "accounts", id, "log"), orderBy("at", "desc"), limit(300)),
    (snap) => renderLog(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (e) => console.error("log", e)
  );
}

function renderLog(rows) {
  const list = $("log");
  list.textContent = "";
  $("log-empty").hidden = rows.length > 0;

  rows.forEach((r) => {
    const li = el("li", "log-row");
    const s = r.snapshot || {};

    let title;
    if (r.action === "cuenta-creada") {
      title = `Creó la cuenta "${r.detail || ""}"`;
    } else if (r.action === "ajustes") {
      title = r.detail || "Cambió los ajustes";
    } else {
      const what = KIND_LABEL[s.kind] || "movimiento";
      const amt = s.amountCents != null ? money(Math.abs(s.amountCents)) : "";
      title = `${r.action === "cargado" ? "Cargó" : r.action === "editado" ? "Editó" : "Borró"} ${what.toLowerCase()} de ${amt}`;
    }

    li.append(el("p", "log-title", title));

    const detail = [];
    if (s.description) detail.push(`"${s.description}"`);
    if (s.date) detail.push(fmtDayFull(s.date));
    if (s.kind === "trabajo" && s.hours) detail.push(`${fmtHours(s.hours)} × ${money(s.rateCents || 0)}`);
    if (detail.length) li.append(el("p", "log-detail", detail.join(" · ")));

    if (r.action === "editado" && r.prev && r.prev.amountCents != null && r.prev.amountCents !== s.amountCents) {
      li.append(el("p", "log-detail", `Antes: ${money(Math.abs(r.prev.amountCents))}`));
    }

    li.append(el("p", "log-meta", `${r.byName || "alguien"} · ${fmtWhen(r.at)}`));
    if (r.action === "borrado") li.classList.add("is-deleted");
    list.append(li);
  });
}

/* ============================================================
   Ajustes
   ============================================================ */

$("btn-settings").addEventListener("click", () => { renderSettings(); show("view-settings"); });

function renderSettings() {
  if (!account) return;
  $("set-name").value = account.name || "";
  $("set-rate").value = moneyInput(account.rateCents);
  $("app-link").textContent = location.origin + location.pathname;

  const list = $("members");
  list.textContent = "";

  (account.memberUids || []).forEach((uid) => {
    const p = (account.members || {})[uid] || {};
    const row = el("div", "row");
    const main = el("div", "row-main");
    main.append(el("p", "row-title", (p.name || "Alguien") + (uid === me.uid ? " (vos)" : "")));
    main.append(el("p", "row-sub", p.email || uid));
    row.append(main);
    row.append(el("span", "tag", "entra"));
    list.append(row);
  });

  const claimed = new Set(
    (account.memberUids || []).map((u) => ((account.members || {})[u] || {}).email).filter(Boolean)
  );
  (account.invitedEmails || []).forEach((email) => {
    if (claimed.has(email)) return;
    const row = el("div", "row");
    const main = el("div", "row-main");
    main.append(el("p", "row-title", email));
    main.append(el("p", "row-sub", "Invitada — todavía no entró"));
    row.append(main);
    const rm = el("button", "btn btn-outline btn-sm", "Quitar");
    rm.addEventListener("click", async () => {
      await updateDoc(doc(db, "accounts", accountId), { invitedEmails: arrayRemove(email) }).catch(() => {});
      toast("Invitación cancelada");
    });
    row.append(rm);
    list.append(row);
  });
}

$("btn-save-settings").addEventListener("click", async () => {
  if (busy) return;
  clearError($("settings-error"));
  const name = $("set-name").value.trim();
  const rate = parseMoney($("set-rate").value) ?? 0;
  if (!name) return showError($("settings-error"), "La cuenta necesita un nombre.");

  busy = true;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "accounts", accountId), { name, rateCents: rate });
    batch.set(doc(collection(db, "accounts", accountId, "log")), {
      action: "ajustes",
      detail: `Cambió los ajustes: ${name}, ${rate ? money(rate) + " por hora" : "sin valor hora"}`,
      byUid: me.uid,
      byName: myProfile().name,
      at: serverTimestamp()
    });
    await batch.commit();
    toast("Guardado");
  } catch (e) {
    showError($("settings-error"), humanError(e));
  } finally {
    busy = false;
  }
});

$("btn-invite").addEventListener("click", async () => {
  clearError($("invite-error"));
  const email = $("invite-email").value.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return showError($("invite-error"), "Ese mail no parece válido.");
  }
  if ((account.invitedEmails || []).includes(email)) {
    return showError($("invite-error"), "Ya está invitada.");
  }
  try {
    await updateDoc(doc(db, "accounts", accountId), { invitedEmails: arrayUnion(email) });
    $("invite-email").value = "";
    toast("Invitada. Pasale el link.");
  } catch (e) {
    showError($("invite-error"), humanError(e));
  }
});

$("btn-copy-link").addEventListener("click", async () => {
  const link = location.origin + location.pathname;
  try {
    await navigator.clipboard.writeText(link);
    toast("Link copiado");
  } catch {
    toast(link);
  }
});

$("btn-delete-account").addEventListener("click", () => {
  if (!account) return;
  confirmThen(
    `Borrar "${account.name}"`,
    "Se borra la cuenta y todos sus movimientos, para vos y para quien la comparta. No se puede deshacer.",
    async () => {
      const id = accountId;

      // Cortar los listeners antes de tocar nada: si no, se quedan escuchando
      // una cuenta que está desapareciendo y tiran errores de permisos.
      stop("entries"); stop("log");
      localStorage.removeItem("monto.accountId");
      accountId = null;
      account = null;
      show("view-main");   // salir de Ajustes; el listener decide qué se ve acá

      // Vaciar primero los movimientos y el registro, así no quedan huérfanos
      // colgando de una cuenta que ya no existe. Las reglas solo dejan hacer
      // esto a quien creó la cuenta.
      for (const sub of ["entries", "log"]) {
        const snap = await getDocs(collection(db, "accounts", id, sub));
        for (let i = 0; i < snap.docs.length; i += 400) {
          const batch = writeBatch(db);
          snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      }
      await deleteDoc(doc(db, "accounts", id));

      // De acá en más manda el listener de cuentas: él decide si vamos a otra
      // cuenta o a la pantalla de "creá la primera". Si forzáramos una vista acá
      // le ganaríamos de mano y quedaría pisada.
      toast("Cuenta borrada");
    }
  );
});

/* ---------- Confirmación ---------- */

let confirmAction = null;
function confirmThen(title, text, action) {
  $("confirm-title").textContent = title;
  $("confirm-text").textContent = text;
  confirmAction = action;
  openSheet("sheet-confirm");
}
$("btn-confirm-ok").addEventListener("click", async () => {
  const action = confirmAction;
  confirmAction = null;
  closeSheet("sheet-confirm");
  if (!action) return;
  try {
    await action();
  } catch (e) {
    toast(humanError(e));
  }
});

/* ============================================================
   Conexión
   ============================================================ */

const paintOnline = () => { $("offline-note").hidden = navigator.onLine; };
window.addEventListener("online", paintOnline);
window.addEventListener("offline", paintOnline);
paintOnline();

/* ============================================================
   Service worker (para que ande como app en el celular)
   ============================================================ */

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}

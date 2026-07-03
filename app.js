// MONTO — lógica de la app (Firebase Auth + Firestore, sin build step).
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signOut,
  onAuthStateChanged, setPersistence, browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, addDoc, updateDoc, deleteDoc,
  query, where, orderBy, onSnapshot, serverTimestamp, Timestamp, getDocs
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

// ---------- Init ----------
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
setPersistence(auth, browserLocalPersistence).catch(() => {});

// ---------- Helpers ----------
const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });
const fmt = (n) => money.format(n || 0);

function show(viewId) {
  ["view-login", "view-accounts", "view-detail"].forEach((v) =>
    $(v).classList.toggle("hidden", v !== viewId)
  );
}
function openModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }
function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}
function fmtDate(ts) {
  if (!ts) return "";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString("es-AR", { day: "2-digit", month: "short", year: "numeric" });
}

// ---------- Estado ----------
let currentUser = null;
let accountsUnsub = null;
let entriesUnsub = null;
let currentAccount = null;      // { id, name, ... }
let accountBalances = {};       // id -> balance (para la lista)
let editingEntryId = null;
let selectedType = "gasto";

// ---------- Auth ----------
$("btn-login").addEventListener("click", async () => {
  $("login-error").classList.add("hidden");
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    const el = $("login-error");
    el.textContent = "No se pudo iniciar sesión. " + (e.code || e.message || "");
    el.classList.remove("hidden");
  }
});

$("btn-logout").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, (user) => {
  currentUser = user;
  if (user) {
    show("view-accounts");
    subscribeAccounts();
  } else {
    if (accountsUnsub) accountsUnsub();
    if (entriesUnsub) entriesUnsub();
    show("view-login");
  }
});

// ---------- Cuentas ----------
function subscribeAccounts() {
  if (accountsUnsub) accountsUnsub();
  const q = query(
    collection(db, "accounts"),
    where("members", "array-contains", currentUser.uid)
  );
  accountsUnsub = onSnapshot(q, (snap) => {
    const accounts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    accounts.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    renderAccounts(accounts);
    accounts.forEach(watchAccountBalance);
  }, (err) => console.error("accounts", err));
}

// Escucha el balance de cada cuenta para mostrarlo en la lista.
const balanceUnsubs = {};
function watchAccountBalance(acc) {
  if (balanceUnsubs[acc.id]) return;
  balanceUnsubs[acc.id] = onSnapshot(
    collection(db, "accounts", acc.id, "entries"),
    (snap) => {
      accountBalances[acc.id] = snap.docs.reduce((s, d) => s + (d.data().amount || 0), 0);
      const el = document.querySelector(`.account-card[data-id="${acc.id}"] .bal`);
      if (el) {
        const b = accountBalances[acc.id];
        el.textContent = fmt(b);
        el.className = "bal " + (b > 0 ? "pos" : b < 0 ? "neg" : "");
      }
    }
  );
}

function renderAccounts(accounts) {
  const list = $("accounts-list");
  list.innerHTML = "";
  $("accounts-empty").classList.toggle("hidden", accounts.length > 0);
  accounts.forEach((acc) => {
    const b = accountBalances[acc.id] || 0;
    const card = document.createElement("div");
    card.className = "account-card";
    card.dataset.id = acc.id;
    card.innerHTML = `
      <span class="name"></span>
      <span class="bal ${b > 0 ? "pos" : b < 0 ? "neg" : ""}">${fmt(b)}</span>`;
    card.querySelector(".name").textContent = acc.name;
    card.addEventListener("click", () => openAccount(acc));
    list.appendChild(card);
  });
}

$("btn-new-account").addEventListener("click", () => {
  $("account-name").value = "";
  $("account-error").classList.add("hidden");
  openModal("modal-account");
  $("account-name").focus();
});
$("btn-cancel-account").addEventListener("click", () => closeModal("modal-account"));
$("btn-save-account").addEventListener("click", async () => {
  const name = $("account-name").value.trim();
  if (!name) return;
  try {
    await addDoc(collection(db, "accounts"), {
      name,
      currency: "ARS",
      members: [currentUser.uid],
      createdBy: currentUser.uid,
      createdAt: serverTimestamp()
    });
    closeModal("modal-account");
  } catch (e) {
    const el = $("account-error");
    el.textContent = "No se pudo crear. " + (e.code || e.message || "");
    el.classList.remove("hidden");
  }
});

// ---------- Detalle de cuenta ----------
function openAccount(acc) {
  currentAccount = acc;
  $("detail-name").textContent = acc.name;
  show("view-detail");
  subscribeEntries(acc.id);
}
$("btn-back").addEventListener("click", () => {
  if (entriesUnsub) entriesUnsub();
  currentAccount = null;
  show("view-accounts");
});

function subscribeEntries(accountId) {
  if (entriesUnsub) entriesUnsub();
  const q = query(
    collection(db, "accounts", accountId, "entries"),
    orderBy("date", "desc")
  );
  entriesUnsub = onSnapshot(q, (snap) => {
    const entries = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderEntries(entries);
  }, (err) => console.error("entries", err));
}

function renderEntries(entries) {
  const list = $("entries-list");
  list.innerHTML = "";
  $("entries-empty").classList.toggle("hidden", entries.length > 0);

  const balance = entries.reduce((s, e) => s + (e.amount || 0), 0);
  const balEl = $("balance-amount");
  balEl.textContent = fmt(balance);
  balEl.className = "balance-amount " + (balance > 0 ? "pos" : balance < 0 ? "neg" : "");
  $("balance-hint").textContent =
    balance > 0 ? "Saldo a favor pendiente de cobrar"
    : balance < 0 ? "Tenés pagado de más"
    : "Cuenta saldada 🎉";

  entries.forEach((e) => {
    const li = document.createElement("li");
    li.className = "entry";
    const sign = e.amount > 0 ? "+" : "";
    li.innerHTML = `
      <div class="info">
        <span class="desc"></span>
        <span class="date">${fmtDate(e.date)}</span>
      </div>
      <span class="amt ${e.amount >= 0 ? "gasto" : "pago"}">${sign}${fmt(e.amount)}</span>`;
    li.querySelector(".desc").textContent = e.description || (e.amount >= 0 ? "Gasto" : "Pago");
    li.addEventListener("click", () => openEntryModal(e));
    list.appendChild(li);
  });
}

// ---------- Modal movimiento ----------
function setType(type) {
  selectedType = type;
  document.querySelectorAll("#type-toggle .toggle-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.type === type)
  );
}
document.querySelectorAll("#type-toggle .toggle-btn").forEach((b) =>
  b.addEventListener("click", () => setType(b.dataset.type))
);

function openEntryModal(entry) {
  $("entry-error").classList.add("hidden");
  if (entry) {
    editingEntryId = entry.id;
    $("entry-modal-title").textContent = "Editar movimiento";
    $("entry-amount").value = Math.abs(entry.amount || 0);
    $("entry-description").value = entry.description || "";
    const d = entry.date && entry.date.toDate ? entry.date.toDate() : new Date();
    const off = d.getTimezoneOffset();
    $("entry-date").value = new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
    setType(entry.amount >= 0 ? "gasto" : "pago");
    $("btn-delete-entry").classList.remove("hidden");
  } else {
    editingEntryId = null;
    $("entry-modal-title").textContent = "Nuevo movimiento";
    $("entry-amount").value = "";
    $("entry-description").value = "";
    $("entry-date").value = todayISO();
    setType("gasto");
    $("btn-delete-entry").classList.add("hidden");
  }
  openModal("modal-entry");
}

$("btn-new-entry").addEventListener("click", () => openEntryModal(null));
$("btn-cancel-entry").addEventListener("click", () => closeModal("modal-entry"));

$("btn-save-entry").addEventListener("click", async () => {
  const raw = parseFloat($("entry-amount").value);
  if (!raw || raw <= 0) {
    const el = $("entry-error");
    el.textContent = "Ingresá un monto válido.";
    el.classList.remove("hidden");
    return;
  }
  const amount = selectedType === "gasto" ? Math.abs(raw) : -Math.abs(raw);
  const dateStr = $("entry-date").value || todayISO();
  const date = Timestamp.fromDate(new Date(dateStr + "T12:00:00"));
  const data = {
    description: $("entry-description").value.trim(),
    amount,
    type: selectedType,
    date
  };
  try {
    const col = collection(db, "accounts", currentAccount.id, "entries");
    if (editingEntryId) {
      await updateDoc(doc(col, editingEntryId), data);
    } else {
      await addDoc(col, { ...data, createdBy: currentUser.uid, createdAt: serverTimestamp() });
    }
    closeModal("modal-entry");
  } catch (e) {
    const el = $("entry-error");
    el.textContent = "No se pudo guardar. " + (e.code || e.message || "");
    el.classList.remove("hidden");
  }
});

$("btn-delete-entry").addEventListener("click", async () => {
  if (!editingEntryId) return;
  if (!confirm("¿Borrar este movimiento?")) return;
  try {
    await deleteDoc(doc(db, "accounts", currentAccount.id, "entries", editingEntryId));
    closeModal("modal-entry");
  } catch (e) {
    const el = $("entry-error");
    el.textContent = "No se pudo borrar. " + (e.code || e.message || "");
    el.classList.remove("hidden");
  }
});

// ---------- Opciones de cuenta (borrar) ----------
$("btn-account-menu").addEventListener("click", () => openModal("modal-account-menu"));
$("btn-close-account-menu").addEventListener("click", () => closeModal("modal-account-menu"));
$("btn-delete-account").addEventListener("click", async () => {
  if (!currentAccount) return;
  if (!confirm(`¿Borrar la cuenta "${currentAccount.name}" y todos sus movimientos?`)) return;
  try {
    // Borrar movimientos primero, luego la cuenta.
    const col = collection(db, "accounts", currentAccount.id, "entries");
    const snap = await getDocs(col);
    await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
    await deleteDoc(doc(db, "accounts", currentAccount.id));
    if (balanceUnsubs[currentAccount.id]) { balanceUnsubs[currentAccount.id](); delete balanceUnsubs[currentAccount.id]; }
    closeModal("modal-account-menu");
    if (entriesUnsub) entriesUnsub();
    currentAccount = null;
    show("view-accounts");
  } catch (e) {
    alert("No se pudo borrar la cuenta. " + (e.code || e.message || ""));
  }
});

// Cerrar modales al tocar el fondo.
document.querySelectorAll(".modal").forEach((m) =>
  m.addEventListener("click", (e) => { if (e.target === m) m.classList.add("hidden"); })
);

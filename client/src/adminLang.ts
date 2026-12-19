// Admin language (owner order 2026-12-19): English default,
// Roman Urdu option. Exact dictionary pehle, phir har line ke
// alfaaz Roman Urdu mein badaltay hain (technical naam — Admin,
// Settings, Postback, partner naam — waise hi rehte hain, jaise
// aam Roman Urdu mein bola jata hai). Asli English text yaad
// rakha jata hai, English chunne par wapis aa jata hai.
import { useEffect, useRef, useState } from "react";

export type AdminLang = "en" | "ur-Latn";
const KEY = "tapone3.adminLang";
export function getAdminLang(): AdminLang {
  try { return window.localStorage.getItem(KEY) === "ur-Latn" ? "ur-Latn" : "en"; }
  catch { return "en"; }
}
export function setAdminLang(lang: AdminLang) {
  try { window.localStorage.setItem(KEY, lang); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent("tapone-admin-lang", { detail: lang }));
}
export function useAdminLang(): [AdminLang, (l: AdminLang) => void] {
  const [lang, setLang] = useState<AdminLang>(() => getAdminLang());
  useEffect(() => {
    const on = (e: Event) => setLang((e as CustomEvent).detail as AdminLang);
    window.addEventListener("tapone-admin-lang", on);
    return () => window.removeEventListener("tapone-admin-lang", on);
  }, []);
  return [lang, (l) => { setAdminLang(l); setLang(l); }];
}

const EXACT: Record<string, string> = {
  "Overview": "Overview", "Users": "Users", "Promoter Panels": "Promoter Panels",
  "Click Ads": "Click Ads", "Withdrawals": "Withdrawals", "Withdraw Methods": "Withdraw tareeqay",
  "Offerwalls / Surveys / Games": "Offerwalls / Surveys / Games",
  "Surveys Inventory": "Surveys ki list", "Games Inventory": "Games ki list",
  "Inbox": "Inbox", "Live Chat": "Live Chat", "Notifications": "Khabrein",
  "Announcements": "Aelaan", "Countries": "Mulk", "Postbacks": "Postbacks",
  "Partner Callbacks": "Partner Callbacks", "Settings": "Settings",
  "Site Controls": "Site Controls", "Redeem Codes": "Redeem Codes",
  "Proof Rewards": "Proof Rewards", "Face verification": "Chehray ki tasdeeq",
  "Team": "Team", "Audit Log": "Audit Log", "ADMIN PANEL": "ADMIN PANEL",
  "Admin sign in": "Admin sign in",
  "Sign in with your username and password.": "Apne username aur password se sign in karein.",
  "Username": "Username", "Password": "Password", "Sign in": "Sign in",
  "Sign out": "Sign out", "Back": "Wapis", "Cancel": "Cancel", "Save": "Save karein",
  "Delete": "Delete karein", "Edit": "Badlein", "Add": "Shamil karein",
  "Approve": "Approve karein", "Reject": "Reject karein", "Search": "Dhoondein",
  "Loading…": "Load ho raha hai…", "Previous": "Pichla", "Next": "Agla",
  "No matches — try another word.": "Kuch nahi mila — doosra lafz try karein.",
  "No section ticked yet": "Abhi koi section tick nahi hua",
  "Authenticator code": "Authenticator code",
  "Enter the 6-digit code from your authenticator app.": "Apni authenticator app ka 6-digit code likhein.",
  "Each recovery code works once. Two-factor stays on.": "Har recovery code ek dafa chalta hai. Two-factor ON rahega.",
  "Security question": "Security sawal",
  "Email route": "Email ka rasta", "Second route (fallback)": "Doosra rasta (fallback)",
  "Database backup": "Database backup", "Add a helper": "Helper shamil karein",
  "Helper username": "Helper username", "Helpers": "Helpers",
  "No helpers yet. Add one above when someone starts helping you run the site.": "Abhi koi helper nahi. Jab koi site chalane mein madad shuru kare to upar se shamil karein.",
  "Save ticks": "Ticks save karein", "Delete helper": "Helper delete karein",
  "Change password": "Password badlein", "Helper activity": "Helper ki activity",
  "No helper activity yet.": "Abhi helper ki koi activity nahi.",
  "All Admin changes": "Saari Admin tabdeeliyan",
  "Big server transfer checklist": "Baray server transfer ki checklist",
  "Partner accounts (ledger)": "Partner hisaab (ledger)",
  "How much earned, how much received, how much remaining. When partner money arrives, write the received amount.": "Kitna kamaya, kitna mila, kitna baaki. Partner se paisa mile to received amount likh dein.",
  "Earned": "Kamaya", "Received": "Mila", "Remaining": "Baaki", "Held": "Ruka hua",
  "Save received": "Received save karein",
  "Partner receipt saved — remaining accounts updated.": "Partner receipt save ho gayi — baaki hisaab update ho gaya.",
  "Receipt could not be saved.": "Receipt save nahi hui.",
  "Settings saved — they apply across the whole site right away.": "Settings save ho gayin — poori website par foran lag gayin.",
  "Maintenance mode": "Maintenance mode",
  "Post to all users": "Saaray users ko bhejein",
  "Show for how many days?": "Kitne din dikhayein?",
  "Credit manually": "Khud credit karein", "Yes, credit": "Haan, credit karein",
  "Reverse — take money back": "Wapis lein — paisa wapis",
  "Bulk approve selected": "Chunay hue bulk approve karein",
  "I have sent the money": "Maine paisa bhej diya hai",
  "Copy payout details": "Payout details copy karein",
  "Open Face verification": "Face verification kholein",
  "Reject & refund": "Reject aur refund",
  "Payment reference": "Payment reference", "Your note:": "Aap ka note:",
  "Email sent": "Email gayi", "In queue": "Queue mein hai",
  "Email did not go": "Email nahi gayi", "Send again (Resend)": "Dobara bhejo (Resend)",
  "Sending…": "Bhej raha hai…",
  "Network accounts (reconcile)": "Network hisaab (reconcile)",
  "Save accounts": "Hisaab save karein", "Saved. Accounts updated.": "Save ho gaya. Hisaab update ho gaya.",
  "Global daily cap (0 = off)": "Global daily cap (0 = band)",
  "Language": "Zubaan", "English": "English", "Roman Urdu": "Roman Urdu",
};

// Alfaaz wala map: jo line exact na mile, us ke alfaaz badal jate hain.
const WORDS: Record<string, string> = {
  tapone: "TapOne", adsterra: "Adsterra", theoremreach: "TheoremReach", gemiad: "GemiAd", pubscale: "PubScale", easypaisa: "Easypaisa", jazzcash: "JazzCash", paypal: "PayPal", google: "Google", facebook: "Facebook", trustpilot: "Trustpilot", android: "Android", iphone: "iPhone", ios: "iOS",
  the: "", a: "ek", an: "ek", and: "aur", or: "ya", to: "ko", of: "ka", in: "mein",
  on: "par", for: "ke liye", with: "ke saath", from: "se", by: "se", is: "hai",
  are: "hain", was: "tha", were: "thay", be: "ho", will: "hoga", would: "hota",
  can: "sakta hai", cannot: "nahi sakta", not: "nahi", no: "koi nahi", yes: "haan",
  you: "aap", your: "aap ka", yours: "aap ka", user: "user", users: "users",
  this: "ye", that: "wo", it: "ye", its: "is ka", when: "jab", if: "agar",
  then: "phir", now: "ab", again: "dobara", later: "baad mein", today: "aaj",
  day: "din", days: "din", week: "hafta", month: "mahina", time: "waqt",
  money: "paisa", amount: "raqam", balance: "balance", earned: "kamaya",
  received: "mila", remaining: "baaki", total: "kul", new: "naya", old: "purana",
  first: "pehla", last: "aakhri", all: "saaray", every: "har", each: "har",
  only: "sirf", also: "bhi", more: "zyada", less: "kam", before: "pehle",
  after: "baad", until: "tak", while: "jab tak", because: "kyun ke",
  please: "baraye meharbani", try: "try karein", check: "check karein",
  write: "likhein", enter: "likhein", choose: "chunein", pick: "chunein",
  add: "shamil karein", remove: "hatayein", delete: "delete karein",
  save: "save karein", saved: "save ho gaya", change: "badlein", changed: "badal gaya",
  show: "dikhayein", shown: "dikhaya gaya", hide: "chhupayein", open: "kholein",
  close: "band karein", send: "bhejein", sent: "bhej diya", receive: "milein",
  approve: "approve karein", approved: "approve ho gaya", reject: "reject karein",
  rejected: "reject ho gaya", pending: "intezaar mein", waiting: "intezaar",
  failed: "fail ho gaya", error: "ghalti", warning: "warning", note: "note",
  name: "naam", email: "email", password: "password", username: "username",
  country: "mulk", countries: "mulk", language: "zubaan", settings: "settings",
  account: "account", accounts: "accounts", history: "tareekh", list: "list",
  search: "dhoondein", message: "message", messages: "messages", reply: "jawab",
  help: "madad", support: "support", partner: "partner", partners: "partners",
  game: "game", games: "games", survey: "survey", surveys: "surveys",
  offer: "offer", offers: "offers", reward: "inaam", rewards: "inaam",
  withdrawal: "withdrawal", withdrawals: "withdrawals", payout: "payout",
  payment: "adaigi", method: "tareeqa", methods: "tareeqay", code: "code",
  codes: "codes", link: "link", links: "links", picture: "tasveer",
  photo: "tasveer", photos: "tasveerein", face: "chehra", verification: "tasdeeq",
  verified: "tasdeeq shuda", blocked: "blocked", block: "block karein",
  unblock: "unblock karein", suspended: "suspend", suspend: "suspend karein",
  active: "active", inactive: "inactive", live: "live", website: "website",
  site: "site", page: "page", section: "section", sections: "sections",
  button: "button", field: "jagah", fields: "jaghein", required: "lazmi",
  optional: "ikhtiyari", empty: "khaali", blank: "khaali", keep: "rakhein",
  current: "maujooda", available: "maujood", ready: "tayyar", done: "ho gaya",
  working: "chal raha hai", works: "chalta hai", work: "kaam", make: "banayein",
  made: "banaya", create: "banayein", created: "ban gaya", update: "update karein",
  updated: "update ho gaya", download: "download karein", upload: "upload karein",
  copy: "copy karein", paste: "paste karein", click: "click karein",
  tap: "tap karein", turn: "karein", off: "band", on2: "ON",
  must: "lazmi hai", should: "chahiye", need: "zaroorat", needs: "zaroorat hai",
  never: "kabhi nahi", always: "hamesha", once: "ek dafa", twice: "do dafa",
  here: "yahan", there: "wahan", above: "upar", below: "neeche",
  back: "wapis", next: "agla", previous: "pichla", other: "doosra",
  another: "doosra", same: "waisa hi", different: "alag", real: "asal",
  full: "poora", whole: "poora", small: "chhota", large: "bara", big: "bara",
  free: "muft", paid: "ada shuda", price: "qeemat", rate: "rate",
  limit: "limit", maximum: "zyada se zyada", minimum: "kam se kam",
  example: "misaal", reason: "wajah", details: "tafseel", status: "haalat",
  date: "tareekh", number: "number", count: "tadaad", level: "level",
  title: "title", description: "tafseel", image: "tasveer", logo: "logo",
  home: "home", dashboard: "dashboard", overview: "overview", admin: "Admin",
  helper: "helper", helpers: "helpers", team: "team", owner: "owner",
  promoter: "promoter", panel: "panel", invite: "dawat", invites: "dawatein",
  commission: "commission", bonus: "bonus", contest: "contest", prize: "inaam",
  daily: "rozana", weekly: "hafta waar", announcement: "aelaan",
  announcements: "aelaan", notification: "khabar", notifications: "khabrein",
  bell: "bell", chat: "chat", public: "public", private: "private",
  personal: "personal", secret: "secret", key: "key", token: "token",
  session: "session", login: "login", logout: "logout", sign: "sign",
  in2: "in", out: "out", register: "register", signup: "signup",
  forgot: "bhool gaye", reset: "reset karein", recovery: "recovery",
  question: "sawal", answer: "jawab", wrong: "ghalat", right: "sahi",
  correct: "sahi", invalid: "ghalat", valid: "sahi", expired: "khatam ho gaya",
  expires: "khatam hota hai", expiry: "khatam honay ka waqt",
  forever: "hamesha ke liye", delete2: "delete", permanently: "hamesha ke liye",
  safe: "mehfooz", safety: "hifazat", backup: "backup", restore: "restore karein",
  server: "server", domain: "domain", health: "health", check2: "check",
  transfer: "transfer", maintenance: "maintenance", running: "chal raha hai",
  stopped: "ruk gaya", stop: "rokein", start: "shuru karein", started: "shuru ho gaya",
  finished: "khatam ho gaya", complete: "mukammal", completed: "mukammal ho gaya",
  remaining2: "baaki", left: "baaki", gone: "gaya", lost: "gum", lose: "gum",
  found: "mila", missing: "ghayab", unknown: "na-maloom", known: "maloom",
  sure: "pakka", confirm: "confirm karein", sure2: "pakka",
  really: "waqai", actually: "asal mein", just: "sirf", already: "pehle hi",
  still: "abhi bhi", yet: "abhi tak", soon: "jald", quickly: "jaldi",
  slowly: "aaram se", carefully: "dhyaan se", exactly: "bilkul",
  about: "ke baray mein", into: "mein", onto: "par", over: "upar",
  under: "neeche", between: "darmiyan", through: "se", without: "baghair",
  within: "ke andar", against: "ke khilaf", per: "har", via: "se",
  get: "lein", got: "mila", give: "dein", given: "diya gaya", take: "lein",
  taken: "liya gaya", put: "rakhein", set: "lagayein", setting: "setting",
  go: "jayein", goes: "jata hai", come: "aayein", came: "aaya",
  see: "dekhein", seen: "dekha gaya", look: "dekhein", read: "parhein",
  tell: "batayein", told: "bataya", ask: "poochein", asked: "poocha",
  wait: "intezaar karein", hold: "rokein", held: "ruka hua", release: "chhodein",
  credit: "credit karein", credited: "credit ho gaya", refund: "refund",
  refunded: "refund ho gaya", reverse: "wapis lein", reversed: "wapis liya gaya",
  chargeback: "chargeback", gross: "gross", share: "hissa", percent: "percent",
};

export function translateAdminText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (EXACT[trimmed]) return text.replace(trimmed, EXACT[trimmed]);
  if (/^[\d\s$€£.,:%+\-/()]+$/.test(trimmed)) return text;
  if (/^\S+@\S+$/.test(trimmed) || /^https?:\/\//.test(trimmed)) return text;
  const out = trimmed.replace(/[A-Za-z']+/g, (w) => {
    const lower = w.toLowerCase();
    const mapped = WORDS[lower];
    if (mapped === undefined) return w;
    if (mapped === "") return "";
    return /^[A-Z]/.test(w) ? mapped.charAt(0).toUpperCase() + mapped.slice(1) : mapped;
  }).replace(/\s{2,}/g, " ").replace(/\s+([.,:;!?])/g, "$1").trim();
  return text.replace(trimmed, out || trimmed);
}

const originals = new WeakMap<Node, string>();
const attrOriginals = new WeakMap<Element, Map<string, string>>();

function applyLang(root: HTMLElement, lang: AdminLang) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) nodes.push(n as Text);
  for (const node of nodes) {
    const parent = node.parentElement;
    if (!parent || ["SCRIPT", "STYLE", "CODE", "PRE", "TEXTAREA"].includes(parent.tagName)) continue;
    if (parent.closest(".font-mono,[data-no-translate]")) continue;
    if (!originals.has(node)) originals.set(node, node.data);
    const orig = originals.get(node)!;
    const next = lang === "en" ? orig : translateAdminText(orig);
    // Sirf tab badlo jab asal mein farq ho — warna MutationObserver
    // apni hi tabdeeli par dobara chal kar page hang kar deta hai
    // (Admin login Sign in click ruk gaya tha, 2026-12-19).
    if (node.data !== next) node.data = next;
  }
  for (const el of Array.from(root.querySelectorAll("[placeholder],[aria-label],[title]"))) {
    let map = attrOriginals.get(el);
    if (!map) { map = new Map(); attrOriginals.set(el, map); }
    for (const attr of ["placeholder", "aria-label", "title"]) {
      const val = el.getAttribute(attr);
      if (val === null) continue;
      if (!map.has(attr)) map.set(attr, val);
      const orig = map.get(attr)!;
      const next = lang === "en" ? orig : translateAdminText(orig);
      if (val !== next) el.setAttribute(attr, next);
    }
  }
}

/** Root element par Admin language lagata hai; naye render par bhi. */
export function useAdminLangDom(lang: AdminLang) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    let applying = false;
    const run = () => {
      if (applying) return;
      applying = true;
      try { applyLang(root, lang); } finally { applying = false; }
    };
    run();
    const obs = new MutationObserver(() => run());
    obs.observe(root, { childList: true, subtree: true, characterData: true });
    return () => obs.disconnect();
  }, [lang]);
  return ref;
}

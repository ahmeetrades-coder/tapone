// Pre-login language (owner order 2026-12-18): English first, plus
// the IP country's main language when a dictionary exists. Small
// dictionary only for the sign-in page so the homepage bundle stays
// light (full app dictionaries load with the Dashboard).
import { WORLD_LANG_NAMES, type WorldLang } from "./worldDict";
export type PreLoginLang = WorldLang;
export const PRE_LOGIN_LANG_KEY = "tapone.preLoginLanguage";
export const PRE_LOGIN_LANG_NAMES: Record<PreLoginLang, string> = WORLD_LANG_NAMES;
export function normalizePreLoginLang(v: string | null | undefined): PreLoginLang {
  return v && v in WORLD_LANG_NAMES ? (v as PreLoginLang) : "en";
}
const DICT: Partial<Record<Exclude<PreLoginLang, "en">, Record<string, string>>> = {
  "ur-Latn": {
    "Sign in": "Sign in karein",
    "Start earning": "Kamai shuru karein",
    "Start earning now": "Abhi kamai shuru karein",
    "Earn Smarter": "Samajhdari se kamayein",
    "Earn more with high-paying games, apps, and surveys — built for real users":
      "Zyada paisay walay games, apps aur surveys se kamayein — asal users ke liye",
    "Sign up / Log in": "Sign up / Log in",
    "Email address": "Email address",
    "Please wait…": "Thora intezaar karein…",
    or: "ya",
    "Continue with Google": "Google se jaari rakhein",
    "← Back": "← Wapis",
    "Forgot password": "Password bhool gaye",
    "Log in": "Log in karein",
    "Sign up": "Sign up karein",
    Username: "Username",
    Email: "Email",
    Password: "Password",
    "(at least 8 characters)": "(kam se kam 8 characters)",
    "Your password": "Aap ka password",
    "Sign up with email": "Email se sign up karein",
    "Log in with email": "Email se log in karein",
    "Forgot password?": "Password bhool gaye?",
    "6-digit code": "6 number wala code",
    "Verify and continue": "Verify karke aagay barhein",
    "Send a new code": "Naya code bhejein",
    Back: "Wapis",
    "Send reset code": "Reset code bhejein",
    "Back to log in": "Log in par wapis",
    Language: "Language",
    "Open dashboard": "Dashboard kholein",
  },
  hi: {
    "Sign in": "साइन इन करें",
    "Start earning": "कमाई शुरू करें",
    "Start earning now": "अभी कमाई शुरू करें",
    "Earn Smarter": "समझदारी से कमाएँ",
    "Earn more with high-paying games, apps, and surveys — built for real users":
      "ज़्यादा पैसे वाले गेम, ऐप और सर्वे से कमाएँ — असली यूज़र के लिए",
    "Sign up / Log in": "साइन अप / लॉग इन",
    "Email address": "ईमेल पता",
    "Please wait…": "कृपया प्रतीक्षा करें…",
    or: "या",
    "Continue with Google": "Google से जारी रखें",
    "← Back": "← वापस",
    "Forgot password": "पासवर्ड भूल गए",
    "Log in": "लॉग इन करें",
    "Sign up": "साइन अप करें",
    Username: "यूज़रनेम",
    Email: "ईमेल",
    Password: "पासवर्ड",
    "(at least 8 characters)": "(कम से कम 8 अक्षर)",
    "Your password": "आपका पासवर्ड",
    "Sign up with email": "ईमेल से साइन अप करें",
    "Log in with email": "ईमेल से लॉग इन करें",
    "Forgot password?": "पासवर्ड भूल गए?",
    "6-digit code": "6 अंकों का कोड",
    "Verify and continue": "जाँच करके आगे बढ़ें",
    "Send a new code": "नया कोड भेजें",
    Back: "वापस",
    "Send reset code": "रीसेट कोड भेजें",
    "Back to log in": "लॉग इन पर वापस",
    Language: "भाषा",
    "Open dashboard": "डैशबोर्ड खोलें",
  },
  ne: {
    "Sign in": "साइन इन गर्नुहोस्",
    "Start earning": "कमाइ सुरु गर्नुहोस्",
    "Start earning now": "अहिले कमाइ सुरु गर्नुहोस्",
    "Earn Smarter": "बुद्धिमानीले कमाउनुहोस्",
    "Earn more with high-paying games, apps, and surveys — built for real users":
      "बढी पैसा दिने गेम, एप र सर्वेबाट कमाउनुहोस् — वास्तविक प्रयोगकर्ताका लागि",
    "Sign up / Log in": "साइन अप / लग इन",
    "Email address": "इमेल ठेगाना",
    "Please wait…": "कृपया पर्खनुहोस्…",
    or: "वा",
    "Continue with Google": "Google बाट जारी राख्नुहोस्",
    "← Back": "← फर्कनुहोस्",
    "Forgot password": "पासवर्ड बिर्सनुभयो",
    "Log in": "लग इन गर्नुहोस्",
    "Sign up": "साइन अप गर्नुहोस्",
    Username: "प्रयोगकर्ता नाम",
    Email: "इमेल",
    Password: "पासवर्ड",
    "(at least 8 characters)": "(कम्तीमा 8 अक्षर)",
    "Your password": "तपाईंको पासवर्ड",
    "Sign up with email": "इमेलबाट साइन अप गर्नुहोस्",
    "Log in with email": "इमेलबाट लग इन गर्नुहोस्",
    "Forgot password?": "पासवर्ड बिर्सनुभयो?",
    "6-digit code": "6 अंकको कोड",
    "Verify and continue": "जाँच गरेर अगाडि बढ्नुहोस्",
    "Send a new code": "नयाँ कोड पठाउनुहोस्",
    Back: "फर्कनुहोस्",
    "Send reset code": "रिसेट कोड पठाउनुहोस्",
    "Back to log in": "लग इनमा फर्कनुहोस्",
    Language: "भाषा",
    "Open dashboard": "ड्यासबोर्ड खोल्नुहोस्",
  },
  bn: {
    "Sign in": "সাইন ইন করুন",
    "Start earning": "আয় শুরু করুন",
    "Start earning now": "এখনই আয় শুরু করুন",
    "Earn Smarter": "বুদ্ধিমত্তায় আয় করুন",
    "Earn more with high-paying games, apps, and surveys — built for real users":
      "বেশি টাকার গেম, অ্যাপ ও সার্ভে থেকে আয় করুন — আসল ব্যবহারকারীদের জন্য",
    "Sign up / Log in": "সাইন আপ / লগ ইন",
    "Email address": "ইমেল ঠিকানা",
    "Please wait…": "অপেক্ষা করুন…",
    or: "অথবা",
    "Continue with Google": "Google দিয়ে চালিয়ে যান",
    "← Back": "← ফিরে যান",
    "Forgot password": "পাসওয়ার্ড ভুলে গেছেন",
    "Log in": "লগ ইন করুন",
    "Sign up": "সাইন আপ করুন",
    Username: "ব্যবহারকারীর নাম",
    Email: "ইমেল",
    Password: "পাসওয়ার্ড",
    "(at least 8 characters)": "(কমপক্ষে 8 অক্ষর)",
    "Your password": "আপনার পাসওয়ার্ড",
    "Sign up with email": "ইমেল দিয়ে সাইন আপ করুন",
    "Log in with email": "ইমেল দিয়ে লগ ইন করুন",
    "Forgot password?": "পাসওয়ার্ড ভুলে গেছেন?",
    "6-digit code": "6 সংখ্যার কোড",
    "Verify and continue": "যাচাই করে এগিয়ে যান",
    "Send a new code": "নতুন কোড পাঠান",
    Back: "ফিরে যান",
    "Send reset code": "রিসেট কোড পাঠান",
    "Back to log in": "লগ ইনে ফিরে যান",
    Language: "ভাষা",
    "Open dashboard": "ড্যাশবোর্ড খুলুন",
  },
};
// Full pre-login dictionary (owner order 2026-12-18): the whole
// signup/login page incl. footer + static pages in the chosen
// language. Loaded lazily per language so the homepage stays light.
const loadedFull: Partial<Record<string, Record<string, string>>> = {};
export function setPreLoginFullDict(lang: string, dict: Record<string, string>): void {
  loadedFull[lang] = dict;
}
export function tp(lang: PreLoginLang, s: string): string {
  // Fix 31: the 74-language core dictionary no longer ships in the
  // homepage chunk. The chosen language's full pre-login dictionary
  // lazy-loads (preLoginFull/, contains every core string the
  // sign-in page uses); until it lands, English shows briefly.
  // ur-Latn/hi/ne/bn keep their small inline core above.
  return lang === "en" ? s : (loadedFull[lang]?.[s] ?? DICT[lang]?.[s] ?? s);
}

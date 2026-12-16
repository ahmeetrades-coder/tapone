// App language (owner order 2026-11-30 — reverses the 2026-11-28
// cancellation of the language option).
//
// How it works:
// - The website ALWAYS opens in English. Sign-in/login pages stay
//   English (App.tsx never reads this module).
// - The signed-in Dashboard reads the user's saved language from
//   `user.language` (server/src/actions.ts → publicUser) and puts it
//   in LangContext. Every signed-in component translates its chrome
//   with t() / tf() from this module.
// - Dictionaries are keyed by the ENGLISH string. English needs no
//   dictionary — t("en", s) returns s itself — and any key missing
//   from a language falls back to English, so a half-finished
//   dictionary can never show a blank or a key.
// - Roman Urdu ("ur-Latn") is Urdu written in LATIN letters — never
//   Urdu script anywhere. Hindi ("hi") is Devanagari, Nepali ("ne")
//   is Devanagari, Bengali ("bn") is Bengali script.
// - What is translated: the signed-in app chrome — menu/section
//   labels, headings, buttons, form labels, empty states, status
//   words and the main messages (see PATCH.md for the exact list).
//   What stays English: partner content (offer/survey/game names and
//   descriptions from feeds), user-generated content (usernames, chat
//   messages, Help message bodies), server notification texts (bell),
//   amounts, dates, the Admin panel and the sign-in/login pages.
// - Adding a language later = one dictionary here + one entry in
//   SUPPORTED_LANGUAGES in server/src/languages.ts. The server only
//   ever offers a language that has a dictionary.
import { createContext, useContext } from "react";

export type Lang = "en" | "ur-Latn" | "hi" | "ne" | "bn";

export const LANGUAGE_META: Record<Lang, { name: string; flag: string }> = {
  en: { name: "English", flag: "🇺🇸" },
  "ur-Latn": { name: "Roman Urdu", flag: "🇵🇰" },
  hi: { name: "Hindi", flag: "🇮🇳" },
  ne: { name: "Nepali", flag: "🇳🇵" },
  bn: { name: "Bengali", flag: "🇧🇩" },
};

export function normalizeLang(code: string | null | undefined): Lang {
  return code === "ur-Latn" || code === "hi" || code === "ne" || code === "bn"
    ? code
    : "en";
}

// Dictionaries keyed by the English string. "en" has no dictionary:
// t("en", s) returns s, and a missing key falls back to English.
// Exported so the i18n unit test can check key coverage across
// languages (every key must exist in every dictionary).
export const DICT: Record<Exclude<Lang, "en">, Record<string, string>> = {
  "ur-Latn": {
    // ---- shell / navigation ----
    Dashboard: "Dashboard",
    Offers: "Offers",
    Surveys: "Surveys",
    "Surveys partners": "Survey Partners",
    "Level & Privileges": "Level aur Inaamaat",
    "Live Cashout": "Live Cashout",
    "Daily Contest": "Rozana Muqabla",
    "Affiliate Contest": "Affiliate Muqabla",
    Withdraw: "Paise Nikalein",
    "Invite Friends": "Doston ko Bulayein",
    History: "History",
    "Welcome bonus": "Welcome bonus",
    "Stay on the ad for 10 seconds": "Ad par 10 second rukein",
    "{0} clicks left today": "Aaj {0} clicks baaki hain",
    "No clicks left today": "Aaj ke clicks khatam ho gaye",
    "Click the ad and stay there for 10 seconds": "Ad par click karein aur wahan 10 second rukein",
    "You came back too early. Click again and stay 10 seconds.": "Aap jaldi wapis aa gaye. Dobara click karein aur 10 second rukein.",
    "Click Ad · wait 10s": "Ad click karein · 10s rukein",
    "Click next ad · wait 10s": "Agla ad click karein · 10s rukein",
    "For creating your account": "Account banane par mila",
    "Two quick tasks": "Do chhote tasks",
    "Complete both tasks": "Dono tasks mukammal karein",
    Profile: "Profile",
    Help: "Madad",
    "Redeem Code": "Code Redeem Karein",
    Offerwalls: "Offerwalls",
    Games: "Games",
    Balance: "Balance",
    "Sign out": "Sign out karein",
    Account: "Account",
    Currency: "Currency",
    "Follow us": "Humein follow karein",
    More: "Aur",
    Notifications: "Notifications",
    "Mark all as read": "Sab parha hua karein",
    "Close notifications": "Notifications band karein",
    "Loading your account…": "Aap ka account load ho raha hai…",
    "Loading…": "Load ho raha hai…",
    "Couldn't load your dashboard":
      "Aap ka dashboard load nahi ho saka",
    "The connection hiccuped while loading your account. Your sign-in is still saved — try again.":
      "Account load hote hue connection mein masla aaya. Aap ka sign-in mehfooz hai — dobara koshish karein.",
    "Try again": "Dobara koshish karein",
    "Trying again…": "Dobara koshish ho rahi hai…",
    Language: "Language",
    // ---- dashboard home ----
    Welcome: "Khush aamdeed",
    "Hi, {0}": "Hi, {0}",
    "Available balance": "Available balance",
    "Total earned:": "Total kamai:",
    "Earn more": "Aur kamayein",
    "Pending withdrawals": "Pending withdrawals",
    // ---- weekly check-in ----
    "Weekly Check-in": "Haftawar Check-in",
    "Next day in {0}": "Agla din {0} mein milega",
    "Finish today in {0}": "Aaj ka din {0} mein khatam hoga",
    "earn up to {0} per 7-day streak":
      "7 din ki streak par {0} tak kamayein",
    "Day {0} of 7": "Din {0} / 7",
    "✓ Done": "✓ Mukammal",
    Missed: "Chhoot gaya",
    Today: "Aaj",
    Next: "Agla",
    "Loading your streak…": "Aap ki streak load ho rahi hai…",
    // ---- offerwalls / surveys / games sections ----
    "No offerwalls are live yet. Our partners are reviewing TapOne — as soon as one approves us, its offers will appear here for you.":
      "Abhi koi offerwall live nahi hai. Hamare partners TapOne ko dekh rahe hain — jaise hi koi approve karega, us ki offers yahan aap ko nazar aayengi.",
    "No survey partners are live yet. When a survey network approves TapOne, surveys for you will appear here.":
      "Abhi koi survey partner live nahi hai. Jab koi survey network TapOne ko approve karega, aap ke liye surveys yahan aayengi.",
    "No games are live yet. Game partners are reviewing TapOne — approved games will appear here, with the best ones featured on the home page.":
      "Abhi koi game live nahi hai. Game partners TapOne ko dekh rahe hain — approve hone wale games yahan aayenge, behtareen games home page par dikhaye jayenge.",
    "Loading surveys…": "Surveys load ho rahe hain…",
    "Loading games…": "Games load ho rahe hain…",
    "Choose your device platform": "Apne device ka platform chunein",
    Android: "Android",
    iOS: "iOS",
    "Gaming Partners": "Gaming Partners",
    "Play and Earn": "Khelein aur Kamayein",
    // ---- withdraw ----
    "Payment methods available for your account.":
      "Aap ke account ke liye payment methods.",
    "Payment method": "Payment method",
    "Sending…": "Bheja ja raha hai…",
    "You will receive your withdrawal within 5 days.": "Aap ko aap ki withdrawal 5 din ke andar mil jayegi.",
    "Request sent. You will receive your withdrawal within 5 days.":
      "Darkhwast bhej di gayi. Aap ko aap ki withdrawal 5 din ke andar mil jayegi.",
    "No payment method is available.":
      "Koi payment method maujood nahi hai.",
    "No payment method is available for your account yet.":
      "Aap ke account ke liye abhi koi payment method maujood nahi hai.",
    "Enter a valid amount.": "Sahi raqam likhein.",
    Pending: "Pending",
    Approved: "Approved",
    Rejected: "Rejected",
    // ---- history ----
    "Every dollar in and out of your account.":
      "Aap ke account mein aane aur jaane wala har dollar.",
    "No history yet — your earnings and withdrawals will appear here.":
      "Abhi koi history nahi hai — aap ki kamai aur withdrawals yahan nazar aayengi.",
    "Offer earning": "Offer kamai",
    "Affiliate commission": "Affiliate commission",
    "Affiliate spending commission": "Affiliate spending commission",
    "Withdrawal requested": "Withdrawal mangi gayi",
    "Withdrawal refund": "Withdrawal wapas",
    "Withdrawal approved": "Withdrawal approve ho gayi",
    Adjustment: "Adjustment",
    "Check-in bonus": "Check-in bonus",
    "Level reward": "Level inaam",
    "Redeem code reward": "Redeem code inaam",
    "Proof reward": "Proof inaam",
    "Daily contest prize": "Rozana muqabla inaam",
    "Affiliate Contest prize": "Affiliate muqabla inaam",
    Withdrawal: "Withdrawal",
    // ---- contests ----
    "Could not load the contest — pull to retry.":
      "Muqabla load nahi ho saka — dobara koshish karein.",
    "Earn {0} to unlock": "{0} kama kar unlock karein",
    "{0} earned — {1} left": "{0} kamaya — {1} baaki hai",
    "Earn {0} in total from offers, surveys and games to open the {1}. Your earnings count toward it no matter how long they take — a minute or ten days.":
      "{1} kholne ke liye offers, surveys aur games se kul {0} kamayein. Aap ki kamai is mein gini jayegi chahe jitna waqt lage — ek minute ya das din.",
    // ---- level ----
    "Your level": "Aap ka level",
    "Your title": "Aap ka title",
    "✓ Paid": "✓ Mil gaya",
    "Together the {0} titles pay {1}.":
      "{0} titles mil kar {1} dete hain.",
    "Chargebacks can reduce your level and title, but a reward already paid is never taken back.":
      "Chargebacks se aap ka level aur title kam ho sakta hai, lekin jo inaam mil chuka wo wapas nahi liya jayega.",
    "Level Rewards you received": "Aap ko mile Level Inaam",
    "No Level Rewards yet — rewards are credited the moment you reach a title.":
      "Abhi koi Level Inaam nahi mila — inaam usi waqt milta hai jab aap kisi title par pahuncheinge.",
    "No Level Rewards yet — your first one, {0}, is credited the moment you reach {1} at Level {2}.":
      "Abhi koi Level Inaam nahi mila — aap ka pehla inaam, {0}, usi waqt milega jab aap {1} par Level {2} par pahuncheinge.",
    "Highest title reached": "Sab se bara title hasil kar liya",
    "Loading your progress…": "Aap ki progress load ho rahi hai…",
    // ---- invite friends / affiliate ----
    Affiliate: "Affiliate",
    "Invite friends with your link. When someone you invite takes their first withdrawal (minimum $5), you earn {0}% of that withdrawal — once per friend. After that, you earn {1}% of every withdrawal they take — for life, paid in dollars.":
      "Apne link se doston ko bulayein. Jab aap ka bulaya hua koi apni pehli withdrawal le (kam se kam $5), to aap ko us withdrawal ka {0}% milega — har dost par ek dafa. Us ke baad, un ki har withdrawal ka {1}% aap ko milega — zindagi bhar, dollars mein.",
    "Your referral link": "Aap ka referral link",
    "Copy link": "Link copy karein",
    "Copied!": "Copy ho gaya!",
    "Copy failed": "Copy nahi hua",
    "Your code:": "Aap ka code:",
    "Total referrals": "Kul referrals",
    "Lifetime commission earned": "Zindagi bhar ki commission kamai",
    "My referrals": "Mere referrals",
    "Everyone who signed up with your link — every signup, what each of them has earned, and the commission they made for you.":
      "Wo sab jin hon ne aap ke link se signup kiya — har signup, un mein se har ek ne kitna kamaya, aur un se aap ko kitni commission mili.",
    Joined: "Shamil hue",
    "They earned": "Unhon ne kamaya",
    "Your commission": "Aap ki commission",
    "First withdrawal:": "Pehli withdrawal:",
    "Done ✓": "Ho gaya ✓",
    "No referrals yet. Share your link and start earning commission.":
      "Abhi koi referral nahi hai. Apna link share karein aur commission kamana shuru karein.",
    // ---- profile ----
    "Good morning": "Subah bakhair",
    "Good afternoon": "Dopahar bakhair",
    "Good evening": "Shaam bakhair",
    "Choose File": "File chunein",
    "Uploading…": "Upload ho rahi hai…",
    Username: "Username",
    "Change username": "Username badlein",
    "Username locked": "Username lock hai",
    "Save username": "Username save karein",
    "Saving…": "Save ho raha hai…",
    Cancel: "Cancel karein",
    "Type a username.": "Username likhein.",
    change: "dafa",
    changes: "dafa",
    left: "baaki hain",
    ", so your username is now locked.":
      ", is liye aap ka username ab lock hai.",
    "Main Balance": "Main Balance",
    Cashout: "Cashout",
    "Total Cashout": "Kul Cashout",
    "Privilege →": "Privilege →",
    Copy: "Copy",
    Email: "Email",
    "Offer Token": "Offer Token",
    "Member since": "Member kab se",
    Settings: "Settings",
    Open: "Kholein",
    "Your Offer Token ID is in your Profile.":
      "Aap ke Offer Token ki ID aap ki Profile mein hai.",
    // ---- redeem code ----
    "Daily redeem codes are shared on our social channels — join them so you never miss a code. Enter a code below and its full reward goes straight into your balance. For account questions, you can also use Help.":
      "Rozana redeem codes hamare social channels par share kiye jate hain — un se jurein taake koi code miss na ho. Neeche code likhein aur us ka poora inaam foran aap ke balance mein aa jayega. Account ke sawalon ke liye aap Help bhi use kar sakte hain.",
    "Enter your code": "Apna code likhein",
    Redeem: "Redeem karein",
    "Redeeming…": "Redeem ho raha hai…",
    "Enter a code first.": "Pehle code likhein.",
    "One-time rewards": "Ek dafa ke inaam",
    "Complete a task once and get its reward in your balance after the TapOne team checks your screenshot. Each task pays only once per user, and it disappears here once it is approved.":
      "Ek kaam ek dafa karein aur us ka inaam aap ke balance mein aa jayega jab TapOne team aap ka screenshot check kar le. Har kaam ek user ko sirf ek dafa inaam deta hai, aur approve hone ke baad ye yahan se ghayab ho jata hai.",
    "Follow us on Facebook — Get {0}":
      "Facebook par humein follow karein — {0} payein",
    "Open our Facebook Page": "Hamara Facebook Page kholein",
    "and follow it, then send your Facebook username and a screenshot as proof.":
      "aur use follow karein, phir apna Facebook username aur screenshot saboot ke taur par bhejein.",
    "Follow our Facebook Page, then send your Facebook username and a screenshot as proof.":
      "Hamara Facebook Page follow karein, phir apna Facebook username aur screenshot saboot ke taur par bhejein.",
    "Pending review — your proof is waiting for review.":
      "Review pending hai — aap ka saboot review ka intezar kar raha hai.",
    "Your last proof was not accepted — you can send a new one.":
      "Aap ka pichla saboot qabool nahi hua — aap naya bhej sakte hain.",
    "Your Facebook username": "Aap ka Facebook username",
    "Choose screenshot": "Screenshot chunein",
    "Send proof": "Saboot bhejein",
    "Review us on Trustpilot — Get {0}":
      "Trustpilot par hamara review likhein — {0} payein",
    "Open our Trustpilot page": "Hamara Trustpilot page kholein",
    "and write a review, then send a screenshot of it as proof. No username needed — just the screenshot.":
      "aur review likhein, phir us ka screenshot saboot ke taur par bhejein. Username ki zaroorat nahi — sirf screenshot.",
    "Facebook proof sent — waiting for review.":
      "Facebook saboot bhej diya gaya — review ka intezar hai.",
    "Trustpilot proof sent — waiting for review.":
      "Trustpilot saboot bhej diya gaya — review ka intezar hai.",
    "Please choose a PNG, JPG or WebP image.":
      "PNG, JPG ya WebP tasveer chunein.",
    "That image is too large — please pick one under 2 MB.":
      "Ye tasveer bohat bari hai — 2 MB se chhoti tasveer chunein.",
    "Attach a screenshot first.": "Pehle screenshot lagayein.",
    "Enter your Facebook username first.":
      "Pehle apna Facebook username likhein.",
    // ---- help ----
    "Messages go straight to the TapOne team. Your reply will be sent to your email by TapOne.":
      "Paigham seedha TapOne team tak jata hai. Aap ka jawab TapOne ki taraf se aap ke email par bhej diya jayega.",
    "✉️ Help — send a message": "✉️ Madad — paigham bhejein",
    Subject: "Mauzoo",
    "Choose a subject…": "Mauzoo chunein…",
    "Withdrawal not received": "Withdrawal nahi mili",
    "Withdrawal issue": "Withdrawal ka masla",
    "Withdrawal method": "Withdrawal method",
    "Reward not received": "Inaam nahi mila",
    "Offer or survey not credited":
      "Offer ya survey ka inaam nahi mila",
    "Account or login issue": "Account ya login ka masla",
    "Game not working": "Game kaam nahi kar rahi",
    "Offerwall not working": "Offerwall kaam nahi kar raha",
    "Other question": "Koi aur sawal",
    Photo: "Photo",
    "Send message": "Paigham bhejein",
    "Please choose a subject.": "Mauzoo chunein.",
    "Please enter your Offer Token.":
      "Apna Offer Token likhein.",
    "Please write your message first.":
      "Pehle apna paigham likhein.",
    "Please add a photo.": "Photo lagayein.",
    Message: "Paigham",
    "How can we help?": "Hum aap ki kaise madad kar sakte hain?",
    // ---- live chat ----
    "Live Chat": "Live Chat",
    "Chat with TapOne team — tap to open.":
      "TapOne team se chat karein — kholne ke liye tap karein.",
    "Close ▲": "Band karein ▲",
    "Open ▼": "Kholein ▼",
    "No messages yet — say hello!":
      "Abhi koi paigham nahi hai — hello kahein!",
    "Write a message…": "Paigham likhein…",
    "Unblock user": "User ko unblock karein",
    "Block user": "User ko block karein",
    Delete: "Delete karein",
    Permanent: "Hamesha ke liye",
    "1 day": "1 din",
    "7 days": "7 din",
    "30 days": "30 din",
    "Block length": "Block ki muddat",
    Manager: "Manager",
    "Official TapOne": "Official TapOne",
    // ---- bell kinds ----
    Announcement: "Announcement",
    Event: "Event",
    Contest: "Muqabla",
    // ---- live cashout ----
    "Latest completed": "Haal hi mein mukammal",
    "The newest offers, surveys and games completed by TapOne users — live for everyone to see.":
      "TapOne users ki taraf se haal hi mein mukammal ki gayi offers, surveys aur games — sab ke liye live.",
    "Nothing completed yet — the latest completions will show up here.":
      "Abhi kuch mukammal nahi hua — haal ki completions yahan nazar aayengi.",
    "Top 100 earners": "Top 100 kamane wale",
    "The users who earned the most on TapOne — total earning and total cashout for each.":
      "Wo users jin hon ne TapOne par sab se zyada kamaya — har ek ki kul kamai aur kul cashout.",
    "No earners yet — complete offers, surveys and games to get on this list.":
      "Abhi koi kamane wala nahi hai — is list mein aane ke liye offers, surveys aur games mukammal karein.",
    "See what other TapOne users are completing and cashing out, live.":
      "Dekhein ke doosre TapOne users kya mukammal kar rahe hain aur cashout le rahe hain, live.",
    Survey: "Survey",
    Offer: "Offer",
    "{0} completed {1}": "{0} ne {1} mukammal kiya",
    "Country": "Country",
    "Theme": "Theme",
    "All sections": "Saare sections",
    "Privileges →": "Privileges →",
    "Progress to {0} — {1}%": "{0} ki taraf progress — {1}%",
    "{0} earned · Progress to {1} — {2}%": "{0} kamaya · {1} ki taraf progress — {2}%",
    "{0} earned · Highest title reached": "{0} kamaya · Sab se bara title hasil kar liya",
    "winner": "winner",
    "winners": "winners",
    "(you)": "(aap)",
    "invite": "invite",
    "invites": "invites",
    "No earnings yet today — complete an offer, survey or game to join the contest.": "Aaj abhi koi kamai nahi hui — muqable mein shamil hone ke liye koi offer, survey ya game mukammal karein.",
    "No valid invites yet this week — invite friends and help them take their first withdrawal to join the contest.": "Is hafte abhi koi valid invite nahi hai — doston ko bulayein aur un ki pehli withdrawal mein madad karein taake muqable mein shamil hon.",
    "Last settled day ({0}): {1} {2} paid {3} from a {4} pool.": "Pichla tay shuda din ({0}): {1} {2} ko {3} diye gaye {4} ke pool se.",
    "Last settled week (week of {0}): {1} {2} paid {3} from a {4} pool.": "Pichla tay shuda hafta (hafta {0}): {1} {2} ko {3} diye gaye {4} ke pool se.",
    "Your username": "Aap ka username",
    "Please fill in: {0}": "Barah-e-karam bharein: {0}.",
    "Surveys Completed": "Surveys mukammal",
    "Survey Earnings": "Survey kamai",
    "Pending Earnings": "Pending kamai",
    "Challenges Completed": "Challenges mukammal",
    "Challenge Earnings": "Challenge kamai",
    "Offers Completed": "Offers mukammal",
    "Offer Earnings": "Offer kamai",
    "The latest surveys matched to your account from every survey partner — tap a survey to start it.": "Har survey partner ki taraf se aap ke account se match ki gayi haal ki surveys — shuru karne ke liye kisi survey par tap karein.",
    "Surveys could not be loaded just now.": "Surveys abhi load nahi ho sake.",
    "This could not be loaded just now.": "Ye abhi load nahi ho saka.",
    "Games could not be loaded just now.": "Games abhi load nahi ho sake.",
    "History could not be loaded just now.": "History abhi load nahi ho saki.",
    "Your referrals could not be loaded just now.": "Aap ke referrals abhi load nahi ho sake.",
    "No surveys are available for your account right now. Survey partners match new surveys to accounts through the day — check back soon.": "Aap ke account ke liye abhi koi survey maujood nahi hai. Survey partners din bhar naye surveys accounts se match karte hain — jald dobara dekhein.",
    "{0} Available Surveys": "{0} Available Surveys",
    "Total Potential Earnings": "Kul Potential Kamai",
    "No games are live yet. Game partners are reviewing TapOne — as soon as one approves us and its games are added, they will appear here for your device.": "Abhi koi game live nahi hai. Game partners TapOne ko dekh rahe hain — jaise hi koi approve karega aur us ke games shamil honge, wo yahan aap ke device ke liye nazar aayenge.",
    "No {0} games right now — try the other platform.": "Abhi koi {0} game nahi hai — doosra platform aazmayein.",
    "Bonus": "Bonus",
    "Complete this game to earn {0}.": "Ye game mukammal karein aur {0} kamayein.",
    "This game is not open for play yet.": "Ye game abhi khelne ke liye nahi khula.",
    "Redeemed! {0} from code {1} was added to your balance.": "Redeem ho gaya! Code {1} se {0} aap ke balance mein shamil ho gaya.",
    "Watch our videos and updates": "Hamari videos aur updates dekhein",
    "Short videos and announcements": "Chhoti videos aur announcements",
    "Follow our page and message us": "Hamara page follow karein aur paigham bhejein",
    "Follow us on X (Twitter)": "X (Twitter) par humein follow karein",
    "Photos and updates": "Photos aur updates",
    "Join our community": "Hamari community se jurein",
    "Announcements and updates": "Announcements aur updates",
    "Message sent. Your reply will be sent to your email by TapOne.": "Paigham bhej diya gaya. Aap ka jawab TapOne ki taraf se aap ke email par bhej diya jayega.",
    "Remove photo": "Photo hatayein",
    "No announcements yet. New events and updates from TapOne will appear here.": "Abhi koi announcement nahi hai. TapOne ki taraf se naye events aur updates yahan nazar aayenge.",
    "Send": "Bhejein",
    "You are blocked from sending messages in Live Chat {0}. You can still read the chat.": "Aap ko Live Chat mein paigham bhejne se block kar diya gaya hai {0}. Aap phir bhi chat parh sakte hain.",
    "until {0}": "{0} tak",
    "permanently": "hamesha ke liye",
    "{0} earned · {1} cashed out": "{0} kamaya · {1} cashout liya",
    // ---- common ----
    Close: "Band karein",
    // ---- face verification / remaining chrome (#17) ----
    "Verification sent": "Tasdeeq bhej di gayi",
    "The TapOne team will review it within 24 hours. Your withdrawal will proceed once approved.": "TapOne team 24 ghante mein check karegi. Manzoor hote hi aap ki withdrawal aage barhegi.",
    "Done": "Ho gaya",
    "Verify your identity": "Apni pehchan ki tasdeeq karein",
    "A quick face scan is needed before your withdrawal can be sent.": "Withdrawal bhejne se pehle ek chhota sa face scan zaroori hai.",
    "Start face scan": "Face scan shuru karein",
    "Loading face detection…": "Face detection load ho raha hai…",
    "Face detection could not load.": "Face detection load nahi ho saka.",
    "Step {0} of 4 — centre your face in the circle.": "Step {0} / 4 — apna chehra gol dairay ke beech mein rakhein.",
    "Face not found — centre your face in the circle.": "Chehra nahi mila — apna chehra gol dairay ke beech mein rakhein.",
    "Please move to a brighter place so your face is clearly visible.": "Baraye meharbani roshni wali jagah par jayein taake chehra saaf nazar aaye.",
    "Do each movement fully — the scan waits for it. The four photos are taken automatically as you finish each step.": "Har harkat poori karein — scan us ka intezar karta hai. Har step mukammal hote hi chaar photos khud ba khud le li jati hain.",
    "Try sending again": "Dobara bhejne ki koshish karein",
    "Not now": "Abhi nahi",
    "{0} of {1} earned": "{1} mein se {0} kamaya",
    "Click Ads": "Click Ads",
    "Total earning": "Kul kamai",
    "Come back in": "Wapis aayein",
    "You won": "Aap jeet gaye",
    "No ads right now": "Abhi koi ad nahi hai",
    "Wait": "Intezar karein",
    "Provider:": "Provider:",
    "Category:": "Qisam:",
    "Game": "Game",
    "Rewards": "Inaamaat",
    "Start Offer": "Offer shuru karein",
    "Your withdrawal is waiting for face verification. Please complete the scan.": "Aap ki withdrawal face tasdeeq ke intezar mein hai. Baraye meharbani scan mukammal karein.",
    "Minimum withdrawal {0}.": "Kam se kam withdrawal {0} hai.",
    "Your withdrawal needs a quick face scan before it can be sent. It only takes a moment.": "Withdrawal bhejne se pehle chhota sa face scan zaroori hai. Sirf ek lamha lagega.",
    "Verify now": "Abhi tasdeeq karein",
    "Verification under review": "Tasdeeq check ho rahi hai",
    "Your face scan is with the TapOne team. Your withdrawal will proceed once it is approved, usually within 24 hours.": "Aap ka face scan TapOne team ke paas hai. Manzoor hote hi withdrawal aage barhegi, aam tor par 24 ghante mein.",
    "Amount": "Raqam",
    "Every $1 you earn raises you one level. Reach a new title and its Level Reward is paid to your balance automatically.": "Har $1 kamane par aap ek level upar jate hain. Naye title par pahunchein to us ka Level Reward khud ba khud balance mein aa jata hai.",
    "You can change your username 3 times in total —": "Aap apna username kul 3 baar badal sakte hain —",
    "Type the code exactly as it was shared.": "Code bilkul waisa hi likhein jaisa share kiya gaya tha.",
    "PNG / JPG / WebP, under 2 MB": "PNG / JPG / WebP, 2 MB se kam",
    "Bring your face closer": "Apna chehra qareeb layein",
    "Slowly turn your head left": "Aahista se sar bayein ghumayein",
    "Slowly turn your head right": "Aahista se sar dayein ghumayein",
    "Slowly tilt your head up": "Aahista se sar upar uthayein",
    "Slowly tilt your head down": "Aahista se sar neeche jhukayein",
    "Move a little closer.": "Thoda aur qareeb aayein.",
    "Withdrawal rejected": "Withdrawal reject ho gayi",
    "Proof rejected": "Proof reject ho gaya",
    "Identity verified": "Pehchan ki tasdeeq ho gayi",
    "Identity verification rejected": "Pehchan ki tasdeeq reject ho gayi",
  },
  hi: {
    // ---- shell / navigation ----
    Dashboard: "डैशबोर्ड",
    Offers: "ऑफर",
    Surveys: "सर्वे",
    "Surveys partners": "सर्वे पार्टनर",
    "Level & Privileges": "लेवल और इनाम",
    "Live Cashout": "लाइव कैशआउट",
    "Daily Contest": "रोज़ाना प्रतियोगिता",
    "Affiliate Contest": "एफिलिएट प्रतियोगिता",
    Withdraw: "पैसे निकालें",
    "Invite Friends": "दोस्तों को बुलाएँ",
    History: "हिस्ट्री",
    "Welcome bonus": "वेलकम बोनस",
    "Stay on the ad for 10 seconds": "विज्ञापन पर 10 सेकंड रुकें",
    "{0} clicks left today": "आज {0} क्लिक बाकी हैं",
    "No clicks left today": "आज के क्लिक खत्म हो गए",
    "Click the ad and stay there for 10 seconds": "विज्ञापन पर क्लिक करें और वहां 10 सेकंड रुकें",
    "You came back too early. Click again and stay 10 seconds.": "आप जल्दी वापस आ गए। फिर क्लिक करें और 10 सेकंड रुकें।",
    "Click Ad · wait 10s": "विज्ञापन क्लिक करें · 10s रुकें",
    "Click next ad · wait 10s": "अगला विज्ञापन क्लिक करें · 10s रुकें",
    "For creating your account": "अकाउंट बनाने के लिए",
    "Two quick tasks": "दो छोटे टास्क",
    "Complete both tasks": "दोनों टास्क पूरे करें",
    Profile: "प्रोफ़ाइल",
    Help: "मदद",
    "Redeem Code": "कोड रिडीम करें",
    Offerwalls: "ऑफर वॉल",
    Games: "गेम्स",
    Balance: "बैलेंस",
    "Sign out": "साइन आउट करें",
    Account: "अकाउंट",
    Currency: "करेंसी",
    "Follow us": "हमें फॉलो करें",
    More: "और",
    Notifications: "नोटिफिकेशन",
    "Mark all as read": "सभी को पढ़ा हुआ करें",
    "Close notifications": "नोटिफिकेशन बंद करें",
    "Loading your account…": "आपका अकाउंट लोड हो रहा है…",
    "Loading…": "लोड हो रहा है…",
    "Couldn't load your dashboard": "आपका डैशबोर्ड लोड नहीं हो सका",
    "The connection hiccuped while loading your account. Your sign-in is still saved — try again.":
      "अकाउंट लोड होते समय कनेक्शन में दिक्कत आई। आपका साइन-इन सुरक्षित है — फिर से कोशिश करें।",
    "Try again": "फिर से कोशिश करें",
    "Trying again…": "फिर से कोशिश हो रही है…",
    Language: "भाषा",
    // ---- dashboard home ----
    Welcome: "स्वागत है",
    "Hi, {0}": "नमस्ते, {0}",
    "Available balance": "उपलब्ध बैलेंस",
    "Total earned:": "कुल कमाई:",
    "Earn more": "और कमाएँ",
    "Pending withdrawals": "लंबित निकासी",
    // ---- weekly check-in ----
    "Weekly Check-in": "साप्ताहिक चेक-इन",
    "Next day in {0}": "अगला दिन {0} में मिलेगा",
    "Finish today in {0}": "आज का दिन {0} में खत्म होगा",
    "earn up to {0} per 7-day streak":
      "7 दिन की स्ट्रीक पर {0} तक कमाएँ",
    "Day {0} of 7": "दिन {0} / 7",
    "✓ Done": "✓ पूरा",
    Missed: "छूट गया",
    Today: "आज",
    Next: "अगला",
    "Loading your streak…": "आपकी स्ट्रीक लोड हो रही है…",
    // ---- offerwalls / surveys / games sections ----
    "No offerwalls are live yet. Our partners are reviewing TapOne — as soon as one approves us, its offers will appear here for you.":
      "अभी कोई ऑफर वॉल लाइव नहीं है। हमारे पार्टनर TapOne की समीक्षा कर रहे हैं — जैसे ही कोई अप्रूव करेगा, उसके ऑफर यहाँ आपके लिए दिखेंगे।",
    "No survey partners are live yet. When a survey network approves TapOne, surveys for you will appear here.":
      "अभी कोई सर्वे पार्टनर लाइव नहीं है। जब कोई सर्वे नेटवर्क TapOne को अप्रूव करेगा, आपके लिए सर्वे यहाँ दिखेंगे।",
    "No games are live yet. Game partners are reviewing TapOne — approved games will appear here, with the best ones featured on the home page.":
      "अभी कोई गेम लाइव नहीं है। गेम पार्टनर TapOne की समीक्षा कर रहे हैं — अप्रूव किए गए गेम यहाँ दिखेंगे, और बेहतरीन गेम होम पेज पर दिखाए जाएँगे।",
    "Loading surveys…": "सर्वे लोड हो रहे हैं…",
    "Loading games…": "गेम्स लोड हो रहे हैं…",
    "Choose your device platform": "अपने डिवाइस का प्लेटफ़ॉर्म चुनें",
    Android: "एंड्रॉयड",
    iOS: "iOS",
    "Gaming Partners": "गेमिंग पार्टनर",
    "Play and Earn": "खेलें और कमाएँ",
    // ---- withdraw ----
    "Payment methods available for your account.":
      "आपके अकाउंट के लिए भुगतान के तरीके।",
    "Payment method": "भुगतान का तरीका",
    "Sending…": "भेजा जा रहा है…",
    "You will receive your withdrawal within 5 days.": "आपको आपकी निकासी 5 दिनों के भीतर मिल जाएगी।",
    "Request sent. You will receive your withdrawal within 5 days.":
      "अनुरोध भेज दिया गया। आपको आपकी निकासी 5 दिनों के भीतर मिल जाएगी।",
    "No payment method is available.":
      "कोई भुगतान का तरीका उपलब्ध नहीं है।",
    "No payment method is available for your account yet.":
      "आपके अकाउंट के लिए अभी कोई भुगतान का तरीका उपलब्ध नहीं है।",
    "Enter a valid amount.": "सही राशि लिखें।",
    Pending: "लंबित",
    Approved: "स्वीकृत",
    Rejected: "अस्वीकृत",
    // ---- history ----
    "Every dollar in and out of your account.":
      "आपके अकाउंट में आने-जाने वाला हर डॉलर।",
    "No history yet — your earnings and withdrawals will appear here.":
      "अभी कोई हिस्ट्री नहीं है — आपकी कमाई और निकासी यहाँ दिखेगी।",
    "Offer earning": "ऑफर कमाई",
    "Affiliate commission": "एफिलिएट कमीशन",
    "Affiliate spending commission": "एफिलिएट खर्च कमीशन",
    "Withdrawal requested": "निकासी का अनुरोध किया गया",
    "Withdrawal refund": "निकासी वापस",
    "Withdrawal approved": "निकासी स्वीकृत",
    Adjustment: "समायोजन",
    "Check-in bonus": "चेक-इन बोनस",
    "Level reward": "लेवल इनाम",
    "Redeem code reward": "रिडीम कोड इनाम",
    "Proof reward": "प्रूफ़ इनाम",
    "Daily contest prize": "रोज़ाना प्रतियोगिता इनाम",
    "Affiliate Contest prize": "एफिलिएट प्रतियोगिता इनाम",
    Withdrawal: "निकासी",
    // ---- contests ----
    "Could not load the contest — pull to retry.":
      "प्रतियोगिता लोड नहीं हो सकी — फिर से कोशिश करें।",
    "Earn {0} to unlock": "{0} कमा कर अनलॉक करें",
    "{0} earned — {1} left": "{0} कमाया — {1} बाकी है",
    "Earn {0} in total from offers, surveys and games to open the {1}. Your earnings count toward it no matter how long they take — a minute or ten days.":
      "{1} खोलने के लिए ऑफर, सर्वे और गेम्स से कुल {0} कमाएँ। आपकी कमाई इसमें गिनी जाएगी चाहे कितना भी समय लगे — एक मिनट या दस दिन।",
    // ---- level ----
    "Your level": "आपका लेवल",
    "Your title": "आपका टाइटल",
    "✓ Paid": "✓ मिल गया",
    "Together the {0} titles pay {1}.":
      "{0} टाइटल मिलकर {1} देते हैं।",
    "Chargebacks can reduce your level and title, but a reward already paid is never taken back.":
      "चार्जबैक से आपका लेवल और टाइटल कम हो सकता है, लेकिन जो इनाम मिल चुका वह वापस नहीं लिया जाएगा।",
    "Level Rewards you received": "आपको मिले लेवल इनाम",
    "No Level Rewards yet — rewards are credited the moment you reach a title.":
      "अभी कोई लेवल इनाम नहीं मिला — इनाम उसी समय मिलता है जब आप किसी टाइटल पर पहुँचते हैं।",
    "No Level Rewards yet — your first one, {0}, is credited the moment you reach {1} at Level {2}.":
      "अभी कोई लेवल इनाम नहीं मिला — आपका पहला इनाम, {0}, उसी समय मिलेगा जब आप {1} पर लेवल {2} पर पहुँचेंगे।",
    "Highest title reached": "सबसे बड़ा टाइटल मिल गया",
    "Loading your progress…": "आपकी प्रगति लोड हो रही है…",
    // ---- invite friends / affiliate ----
    Affiliate: "एफिलिएट",
    "Invite friends with your link. When someone you invite takes their first withdrawal (minimum $5), you earn {0}% of that withdrawal — once per friend. After that, you earn {1}% of every withdrawal they take — for life, paid in dollars.":
      "अपने लिंक से दोस्तों को बुलाएँ। जब आपका बुलाया कोई अपनी पहली निकासी ले (कम से कम $5), तो आपको उस निकासी का {0}% मिलेगा — हर दोस्त पर एक बार। उसके बाद, उनकी हर निकासी का {1}% आपको मिलेगा — जीवन भर, डॉलर में।",
    "Your referral link": "आपका रेफ़रल लिंक",
    "Copy link": "लिंक कॉपी करें",
    "Copied!": "कॉपी हो गया!",
    "Copy failed": "कॉपी नहीं हुआ",
    "Your code:": "आपका कोड:",
    "Total referrals": "कुल रेफ़रल",
    "Lifetime commission earned": "जीवन भर की कमीशन कमाई",
    "My referrals": "मेरे रेफ़रल",
    "Everyone who signed up with your link — every signup, what each of them has earned, and the commission they made for you.":
      "वे सभी जिन्होंने आपके लिंक से साइनअप किया — हर साइनअप, उनमें से हर एक ने कितना कमाया, और उनसे आपको कितनी कमीशन मिली।",
    Joined: "शामिल हुए",
    "They earned": "उन्होंने कमाया",
    "Your commission": "आपकी कमीशन",
    "First withdrawal:": "पहली निकासी:",
    "Done ✓": "हो गया ✓",
    "No referrals yet. Share your link and start earning commission.":
      "अभी कोई रेफ़रल नहीं है। अपना लिंक शेयर करें और कमीशन कमाना शुरू करें।",
    // ---- profile ----
    "Good morning": "सुप्रभात",
    "Good afternoon": "नमस्ते",
    "Good evening": "शुभ संध्या",
    "Choose File": "फ़ाइल चुनें",
    "Uploading…": "अपलोड हो रहा है…",
    Username: "उपयोगकर्ता नाम",
    "Change username": "उपयोगकर्ता नाम बदलें",
    "Username locked": "उपयोगकर्ता नाम लॉक है",
    "Save username": "उपयोगकर्ता नाम सहेजें",
    "Saving…": "सहेजा जा रहा है…",
    Cancel: "रद्द करें",
    "Type a username.": "उपयोगकर्ता नाम लिखें।",
    change: "बार",
    changes: "बार",
    left: "बाकी हैं",
    ", so your username is now locked.":
      ", इसलिए आपका उपयोगकर्ता नाम अब लॉक है।",
    "Main Balance": "मुख्य बैलेंस",
    Cashout: "कैशआउट",
    "Total Cashout": "कुल कैशआउट",
    "Privilege →": "विशेषाधिकार →",
    Copy: "कॉपी",
    Email: "ईमेल",
    "Offer Token": "ऑफर टोकन",
    "Member since": "सदस्य कब से",
    Settings: "सेटिंग्स",
    Open: "खोलें",
    "Your Offer Token ID is in your Profile.":
      "आपके ऑफर टोकन की ID आपकी प्रोफ़ाइल में है।",
    // ---- redeem code ----
    "Daily redeem codes are shared on our social channels — join them so you never miss a code. Enter a code below and its full reward goes straight into your balance. For account questions, you can also use Help.":
      "रोज़ाना रिडीम कोड हमारे सोशल चैनल पर शेयर किए जाते हैं — उनसे जुड़ें ताकि कोई कोड छूटे नहीं। नीचे कोड लिखें और उसका पूरा इनाम सीधे आपके बैलेंस में आ जाएगा। अकाउंट के सवालों के लिए आप मदद भी ले सकते हैं।",
    "Enter your code": "अपना कोड लिखें",
    Redeem: "रिडीम करें",
    "Redeeming…": "रिडीम हो रहा है…",
    "Enter a code first.": "पहले कोड लिखें।",
    "One-time rewards": "एक बार के इनाम",
    "Complete a task once and get its reward in your balance after the TapOne team checks your screenshot. Each task pays only once per user, and it disappears here once it is approved.":
      "एक काम एक बार करें और उसका इनाम आपके बैलेंस में आ जाएगा जब TapOne टीम आपका स्क्रीनशॉट जाँच ले। हर काम एक उपयोगकर्ता को सिर्फ़ एक बार इनाम देता है, और स्वीकृत होने के बाद यह यहाँ से गायब हो जाता है।",
    "Follow us on Facebook — Get {0}":
      "फेसबुक पर हमें फॉलो करें — {0} पाएँ",
    "Open our Facebook Page": "हमारा फेसबुक पेज खोलें",
    "and follow it, then send your Facebook username and a screenshot as proof.":
      "और उसे फॉलो करें, फिर अपना फेसबुक उपयोगकर्ता नाम और स्क्रीनशॉट सबूत के तौर पर भेजें।",
    "Follow our Facebook Page, then send your Facebook username and a screenshot as proof.":
      "हमारा फेसबुक पेज फॉलो करें, फिर अपना फेसबुक उपयोगकर्ता नाम और स्क्रीनशॉट सबूत के तौर पर भेजें।",
    "Pending review — your proof is waiting for review.":
      "समीक्षा लंबित है — आपका सबूत समीक्षा की प्रतीक्षा कर रहा है।",
    "Your last proof was not accepted — you can send a new one.":
      "आपका पिछला सबूत स्वीकार नहीं हुआ — आप नया भेज सकते हैं।",
    "Your Facebook username": "आपका फेसबुक उपयोगकर्ता नाम",
    "Choose screenshot": "स्क्रीनशॉट चुनें",
    "Send proof": "सबूत भेजें",
    "Review us on Trustpilot — Get {0}":
      "ट्रस्टपायलट पर हमारी समीक्षा लिखें — {0} पाएँ",
    "Open our Trustpilot page": "हमारा ट्रस्टपायलट पेज खोलें",
    "and write a review, then send a screenshot of it as proof. No username needed — just the screenshot.":
      "और समीक्षा लिखें, फिर उसका स्क्रीनशॉट सबूत के तौर पर भेजें। उपयोगकर्ता नाम की ज़रूरत नहीं — सिर्फ़ स्क्रीनशॉट।",
    "Facebook proof sent — waiting for review.":
      "फेसबुक सबूत भेज दिया गया — समीक्षा की प्रतीक्षा है।",
    "Trustpilot proof sent — waiting for review.":
      "ट्रस्टपायलट सबूत भेज दिया गया — समीक्षा की प्रतीक्षा है।",
    "Please choose a PNG, JPG or WebP image.":
      "PNG, JPG या WebP छवि चुनें।",
    "That image is too large — please pick one under 2 MB.":
      "यह छवि बहुत बड़ी है — 2 MB से छोटी छवि चुनें।",
    "Attach a screenshot first.": "पहले स्क्रीनशॉट लगाएँ।",
    "Enter your Facebook username first.":
      "पहले अपना फेसबुक उपयोगकर्ता नाम लिखें।",
    // ---- help ----
    "Messages go straight to the TapOne team. Your reply will be sent to your email by TapOne.":
      "संदेश सीधे TapOne टीम तक जाता है। आपका उत्तर TapOne की ओर से आपके ईमेल पर भेज दिया जाएगा।",
    "✉️ Help — send a message": "✉️ मदद — संदेश भेजें",
    Subject: "विषय",
    "Choose a subject…": "विषय चुनें…",
    "Withdrawal not received": "निकासी नहीं मिली",
    "Withdrawal issue": "निकासी की समस्या",
    "Withdrawal method": "निकासी का तरीका",
    "Reward not received": "इनाम नहीं मिला",
    "Offer or survey not credited":
      "ऑफर या सर्वे का इनाम नहीं मिला",
    "Account or login issue": "अकाउंट या लॉगिन की समस्या",
    "Game not working": "गेम काम नहीं कर रहा",
    "Offerwall not working": "ऑफर वॉल काम नहीं कर रहा",
    "Other question": "कोई और सवाल",
    Photo: "फ़ोटो",
    "Send message": "संदेश भेजें",
    "Please choose a subject.": "विषय चुनें।",
    "Please enter your Offer Token.":
      "अपना ऑफर टोकन लिखें।",
    "Please write your message first.":
      "पहले अपना संदेश लिखें।",
    "Please add a photo.": "फ़ोटो लगाएँ।",
    Message: "संदेश",
    "How can we help?": "हम आपकी कैसे मदद कर सकते हैं?",
    // ---- live chat ----
    "Live Chat": "लाइव चैट",
    "Chat with TapOne team — tap to open.":
      "TapOne टीम से चैट करें — खोलने के लिए टैप करें।",
    "Close ▲": "बंद करें ▲",
    "Open ▼": "खोलें ▼",
    "No messages yet — say hello!":
      "अभी कोई संदेश नहीं है — नमस्ते कहें!",
    "Write a message…": "संदेश लिखें…",
    "Unblock user": "उपयोगकर्ता को अनब्लॉक करें",
    "Block user": "उपयोगकर्ता को ब्लॉक करें",
    Delete: "हटाएँ",
    Permanent: "हमेशा के लिए",
    "1 day": "1 दिन",
    "7 days": "7 दिन",
    "30 days": "30 दिन",
    "Block length": "ब्लॉक की अवधि",
    Manager: "मैनेजर",
    "Official TapOne": "आधिकारिक TapOne",
    // ---- bell kinds ----
    Announcement: "घोषणा",
    Event: "इवेंट",
    Contest: "प्रतियोगिता",
    // ---- live cashout ----
    "Latest completed": "हाल ही में पूरे हुए",
    "The newest offers, surveys and games completed by TapOne users — live for everyone to see.":
      "TapOne उपयोगकर्ताओं द्वारा हाल ही में पूरे किए गए ऑफर, सर्वे और गेम्स — सभी के लिए लाइव।",
    "Nothing completed yet — the latest completions will show up here.":
      "अभी कुछ पूरा नहीं हुआ — हाल की पूर्णताएँ यहाँ दिखेंगी।",
    "Top 100 earners": "शीर्ष 100 कमाने वाले",
    "The users who earned the most on TapOne — total earning and total cashout for each.":
      "वे उपयोगकर्ता जिन्होंने TapOne पर सबसे ज़्यादा कमाया — हर एक की कुल कमाई और कुल कैशआउट।",
    "No earners yet — complete offers, surveys and games to get on this list.":
      "अभी कोई कमाने वाला नहीं है — इस सूची में आने के लिए ऑफर, सर्वे और गेम्स पूरे करें।",
    "See what other TapOne users are completing and cashing out, live.":
      "देखें कि अन्य TapOne उपयोगकर्ता क्या पूरा कर रहे हैं और कैशआउट ले रहे हैं, लाइव।",
    Survey: "सर्वे",
    Offer: "ऑफर",
    "{0} completed {1}": "{0} ने {1} पूरा किया",
    "Country": "देश",
    "Theme": "थीम",
    "All sections": "सभी सेक्शन",
    "Privileges →": "विशेषाधिकार →",
    "Progress to {0} — {1}%": "{0} की ओर प्रगति — {1}%",
    "{0} earned · Progress to {1} — {2}%": "{0} कमाया · {1} की ओर प्रगति — {2}%",
    "{0} earned · Highest title reached": "{0} कमाया · सबसे बड़ा टाइटल मिल गया",
    "winner": "विजेता",
    "winners": "विजेता",
    "(you)": "(आप)",
    "invite": "इन्वाइट",
    "invites": "इन्वाइट",
    "No earnings yet today — complete an offer, survey or game to join the contest.": "आज अभी कोई कमाई नहीं हुई — प्रतियोगिता में शामिल होने के लिए कोई ऑफर, सर्वे या गेम पूरा करें।",
    "No valid invites yet this week — invite friends and help them take their first withdrawal to join the contest.": "इस सप्ताह अभी कोई मान्य इन्वाइट नहीं है — दोस्तों को बुलाएँ और उनकी पहली निकासी में मदद करें ताकि वे प्रतियोगिता में शामिल हो सकें।",
    "Last settled day ({0}): {1} {2} paid {3} from a {4} pool.": "पिछला तय दिन ({0}): {1} {2} को {3} दिए गए {4} के पूल से।",
    "Last settled week (week of {0}): {1} {2} paid {3} from a {4} pool.": "पिछला तय सप्ताह (सप्ताह {0}): {1} {2} को {3} दिए गए {4} के पूल से।",
    "Your username": "आपका उपयोगकर्ता नाम",
    "Please fill in: {0}": "कृपया भरें: {0}।",
    "Surveys Completed": "सर्वे पूरे हुए",
    "Survey Earnings": "सर्वे कमाई",
    "Pending Earnings": "लंबित कमाई",
    "Challenges Completed": "चुनौतियाँ पूरी हुईं",
    "Challenge Earnings": "चुनौती कमाई",
    "Offers Completed": "ऑफर पूरे हुए",
    "Offer Earnings": "ऑफर कमाई",
    "The latest surveys matched to your account from every survey partner — tap a survey to start it.": "हर सर्वे पार्टनर की ओर से आपके अकाउंट से मेल खाते नवीनतम सर्वे — शुरू करने के लिए किसी सर्वे पर टैप करें।",
    "Surveys could not be loaded just now.": "सर्वे अभी लोड नहीं हो सके।",
    "This could not be loaded just now.": "यह अभी लोड नहीं हो सका।",
    "Games could not be loaded just now.": "गेम्स अभी लोड नहीं हो सके।",
    "History could not be loaded just now.": "हिस्ट्री अभी लोड नहीं हो सकी।",
    "Your referrals could not be loaded just now.": "आपके रेफरल अभी लोड नहीं हो सके।",
    "No surveys are available for your account right now. Survey partners match new surveys to accounts through the day — check back soon.": "आपके अकाउंट के लिए अभी कोई सर्वे उपलब्ध नहीं है। सर्वे पार्टनर दिन भर नए सर्वे अकाउंट से मिलाते हैं — जल्द ही फिर देखें।",
    "{0} Available Surveys": "{0} उपलब्ध सर्वे",
    "Total Potential Earnings": "कुल संभावित कमाई",
    "No games are live yet. Game partners are reviewing TapOne — as soon as one approves us and its games are added, they will appear here for your device.": "अभी कोई गेम लाइव नहीं है। गेम पार्टनर TapOne की समीक्षा कर रहे हैं — जैसे ही कोई अप्रूव करेगा और उसके गेम्स जुड़ेंगे, वे यहाँ आपके डिवाइस के लिए दिखेंगे।",
    "No {0} games right now — try the other platform.": "अभी कोई {0} गेम नहीं है — दूसरा प्लेटफ़ॉर्म आज़माएँ।",
    "Bonus": "बोनस",
    "Complete this game to earn {0}.": "यह गेम पूरा करें और {0} कमाएँ।",
    "This game is not open for play yet.": "यह गेम अभी खेलने के लिए नहीं खुला है।",
    "Redeemed! {0} from code {1} was added to your balance.": "रिडीम हो गया! कोड {1} से {0} आपके बैलेंस में जुड़ गया।",
    "Watch our videos and updates": "हमारे वीडियो और अपडेट देखें",
    "Short videos and announcements": "छोटे वीडियो और घोषणाएँ",
    "Follow our page and message us": "हमारा पेज फॉलो करें और संदेश भेजें",
    "Follow us on X (Twitter)": "X (ट्विटर) पर हमें फॉलो करें",
    "Photos and updates": "फ़ोटो और अपडेट",
    "Join our community": "हमारे समुदाय से जुड़ें",
    "Announcements and updates": "घोषणाएँ और अपडेट",
    "Message sent. Your reply will be sent to your email by TapOne.": "संदेश भेज दिया गया। आपका उत्तर TapOne की ओर से आपके ईमेल पर भेज दिया जाएगा।",
    "Remove photo": "फ़ोटो हटाएँ",
    "No announcements yet. New events and updates from TapOne will appear here.": "अभी कोई घोषणा नहीं है। TapOne की ओर से नए इवेंट और अपडेट यहाँ दिखेंगे।",
    "Send": "भेजें",
    "You are blocked from sending messages in Live Chat {0}. You can still read the chat.": "आपको लाइव चैट में संदेश भेजने से ब्लॉक कर दिया गया है {0}। आप फिर भी चैट पढ़ सकते हैं।",
    "until {0}": "{0} तक",
    "permanently": "हमेशा के लिए",
    "{0} earned · {1} cashed out": "{0} कमाया · {1} कैशआउट लिया",
    // ---- common ----
    Close: "बंद करें",
    // ---- face verification / remaining chrome (#17) ----
    "Verification sent": "सत्यापन भेज दिया गया",
    "The TapOne team will review it within 24 hours. Your withdrawal will proceed once approved.": "TapOne टीम 24 घंटे के अंदर इसकी जांच करेगी। मंज़ूर होते ही आपकी निकासी आगे बढ़ेगी।",
    "Done": "हो गया",
    "Verify your identity": "अपनी पहचान का सत्यापन करें",
    "A quick face scan is needed before your withdrawal can be sent.": "निकासी भेजने से पहले एक छोटा फेस स्कैन ज़रूरी है।",
    "Start face scan": "फेस स्कैन शुरू करें",
    "Loading face detection…": "फेस डिटेक्शन लोड हो रहा है…",
    "Face detection could not load.": "फेस डिटेक्शन लोड नहीं हो सका।",
    "Step {0} of 4 — centre your face in the circle.": "चरण {0} / 4 — अपना चेहरा गोले के बीच में रखें।",
    "Face not found — centre your face in the circle.": "चेहरा नहीं मिला — अपना चेहरा गोले के बीच में रखें।",
    "Please move to a brighter place so your face is clearly visible.": "कृपया रोशनी वाली जगह पर जाएँ ताकि चेहरा साफ़ दिखाई दे।",
    "Do each movement fully — the scan waits for it. The four photos are taken automatically as you finish each step.": "हर हरकत पूरी करें — स्कैन उसका इंतज़ार करता है। हर चरण पूरा होते ही चार फ़ोटो अपने आप ले ली जाती हैं।",
    "Try sending again": "फिर से भेजने की कोशिश करें",
    "Not now": "अभी नहीं",
    "{0} of {1} earned": "{1} में से {0} कमाया",
    "Click Ads": "क्लिक विज्ञापन",
    "Total earning": "कुल कमाई",
    "Come back in": "वापस आएँ",
    "You won": "आप जीत गए",
    "No ads right now": "अभी कोई विज्ञापन नहीं है",
    "Wait": "इंतज़ार करें",
    "Provider:": "प्रोवाइडर:",
    "Category:": "श्रेणी:",
    "Game": "गेम",
    "Rewards": "इनाम",
    "Start Offer": "ऑफ़र शुरू करें",
    "Your withdrawal is waiting for face verification. Please complete the scan.": "आपकी निकासी फेस सत्यापन के इंतज़ार में है। कृपया स्कैन पूरा करें।",
    "Minimum withdrawal {0}.": "न्यूनतम निकासी {0} है।",
    "Your withdrawal needs a quick face scan before it can be sent. It only takes a moment.": "निकासी भेजने से पहले छोटा फेस स्कैन ज़रूरी है। बस एक पल लगेगा।",
    "Verify now": "अभी सत्यापन करें",
    "Verification under review": "सत्यापन की जांच हो रही है",
    "Your face scan is with the TapOne team. Your withdrawal will proceed once it is approved, usually within 24 hours.": "आपका फेस स्कैन TapOne टीम के पास है। मंज़ूर होते ही निकासी आगे बढ़ेगी, आमतौर पर 24 घंटे में।",
    "Amount": "राशि",
    "Every $1 you earn raises you one level. Reach a new title and its Level Reward is paid to your balance automatically.": "हर $1 कमाने पर आप एक लेवल ऊपर जाते हैं। नए टाइटल पर पहुँचें तो उसका लेवल इनाम अपने आप बैलेंस में आ जाता है।",
    "You can change your username 3 times in total —": "आप अपना यूज़रनेम कुल 3 बार बदल सकते हैं —",
    "Type the code exactly as it was shared.": "कोड बिल्कुल वैसा ही लिखें जैसा साझा किया गया था।",
    "PNG / JPG / WebP, under 2 MB": "PNG / JPG / WebP, 2 MB से कम",
    "Bring your face closer": "अपना चेहरा करीब लाएँ",
    "Slowly turn your head left": "धीरे से सिर बाईं ओर घुमाएँ",
    "Slowly turn your head right": "धीरे से सिर दाईं ओर घुमाएँ",
    "Slowly tilt your head up": "धीरे से सिर ऊपर उठाएँ",
    "Slowly tilt your head down": "धीरे से सिर नीचे झुकाएँ",
    "Move a little closer.": "थोड़ा और करीब आएँ।",
    "Withdrawal rejected": "निकासी अस्वीकार हो गई",
    "Proof rejected": "प्रमाण अस्वीकार हो गया",
    "Identity verified": "पहचान का सत्यापन हो गया",
    "Identity verification rejected": "पहचान का सत्यापन अस्वीकार हो गया",
  },
  ne: {
    // ---- shell / navigation ----
    Dashboard: "ड्यासबोर्ड",
    Offers: "अफरहरू",
    Surveys: "सर्वेहरू",
    "Surveys partners": "सर्वे पार्टनरहरू",
    "Level & Privileges": "लेभल र इनामहरू",
    "Live Cashout": "लाइभ क्यासआउट",
    "Daily Contest": "दैनिक प्रतियोगिता",
    "Affiliate Contest": "एफिलिएट प्रतियोगिता",
    Withdraw: "पैसा निकाल्नुहोस्",
    "Invite Friends": "साथीहरूलाई बोलाउनुहोस्",
    History: "इतिहास",
    "Welcome bonus": "स्वागत बोनस",
    "Stay on the ad for 10 seconds": "विज्ञापनमा 10 सेकेन्ड बस्नुहोस्",
    "{0} clicks left today": "आज {0} क्लिक बाँकी छन्",
    "No clicks left today": "आजका क्लिक सकिए",
    "Click the ad and stay there for 10 seconds": "विज्ञापन क्लिक गर्नुहोस् र त्यहाँ 10 सेकेन्ड बस्नुहोस्",
    "You came back too early. Click again and stay 10 seconds.": "तपाईं छिटो फर्कनुभयो। फेरि क्लिक गर्नुहोस् र 10 सेकेन्ड बस्नुहोस्।",
    "Click Ad · wait 10s": "विज्ञापन क्लिक गर्नुहोस् · 10s बस्नुहोस्",
    "Click next ad · wait 10s": "अर्को विज्ञापन क्लिक गर्नुहोस् · 10s बस्नुहोस्",
    "For creating your account": "खाता बनाएको लागि",
    "Two quick tasks": "दुई साना कार्यहरू",
    "Complete both tasks": "दुवै कार्यहरू पूरा गर्नुहोस्",
    Profile: "प्रोफाइल",
    Help: "मद्दत",
    "Redeem Code": "कोड रिडिम गर्नुहोस्",
    Offerwalls: "अफरवालहरू",
    Games: "खेलहरू",
    Balance: "ब्यालेन्स",
    "Sign out": "साइन आउट गर्नुहोस्",
    Account: "खाता",
    Currency: "मुद्रा",
    "Follow us": "हामीलाई फलो गर्नुहोस्",
    More: "थप",
    Notifications: "सूचनाहरू",
    "Mark all as read": "सबै पढेको बनाउनुहोस्",
    "Close notifications": "सूचनाहरू बन्द गर्नुहोस्",
    "Loading your account…": "तपाईंको खाता लोड हुँदैछ…",
    "Loading…": "लोड हुँदैछ…",
    "Couldn't load your dashboard": "तपाईंको ड्यासबोर्ड लोड हुन सकेन",
    "The connection hiccuped while loading your account. Your sign-in is still saved — try again.":
      "खाता लोड हुँदा जडानमा समस्या आयो। तपाईंको साइन-इन सुरक्षित छ — फेरि प्रयास गर्नुहोस्।",
    "Try again": "फेरि प्रयास गर्नुहोस्",
    "Trying again…": "फेरि प्रयास हुँदैछ…",
    Language: "भाषा",
    // ---- dashboard home ----
    Welcome: "स्वागतम्",
    "Hi, {0}": "नमस्ते, {0}",
    "Available balance": "उपलब्ध ब्यालेन्स",
    "Total earned:": "कुल कमाइ:",
    "Earn more": "थप कमाउनुहोस्",
    "Pending withdrawals": "बाँकी रहेका निकासीहरू",
    // ---- weekly check-in ----
    "Weekly Check-in": "साप्ताहिक चेक-इन",
    "Next day in {0}": "अर्को दिन {0} मा मिल्नेछ",
    "Finish today in {0}": "आजको दिन {0} मा सकिन्छ",
    "earn up to {0} per 7-day streak":
      "७ दिनको स्ट्रिकमा {0} सम्म कमाउनुहोस्",
    "Day {0} of 7": "दिन {0} / ७",
    "✓ Done": "✓ पूरा",
    Missed: "छुट्यो",
    Today: "आज",
    Next: "अर्को",
    "Loading your streak…": "तपाईंको स्ट्रिक लोड हुँदैछ…",
    // ---- offerwalls / surveys / games sections ----
    "No offerwalls are live yet. Our partners are reviewing TapOne — as soon as one approves us, its offers will appear here for you.":
      "अहिले कुनै अफरवाल लाइभ छैन। हाम्रा पार्टनरहरू TapOne को समीक्षा गर्दैछन् — कुनैले स्वीकृत गरेपछि त्यसका अफरहरू यहाँ तपाईंका लागि देखिनेछन्।",
    "No survey partners are live yet. When a survey network approves TapOne, surveys for you will appear here.":
      "अहिले कुनै सर्वे पार्टनर लाइभ छैन। कुनै सर्वे नेटवर्कले TapOne लाई स्वीकृत गरेपछि तपाईंका लागि सर्वेहरू यहाँ देखिनेछन्।",
    "No games are live yet. Game partners are reviewing TapOne — approved games will appear here, with the best ones featured on the home page.":
      "अहिले कुनै खेल लाइभ छैन। खेल पार्टनरहरू TapOne को समीक्षा गर्दैछन् — स्वीकृत खेलहरू यहाँ देखिनेछन्, र उत्कृष्ट खेलहरू होम पेजमा देखाइनेछन्।",
    "Loading surveys…": "सर्वेहरू लोड हुँदैछन्…",
    "Loading games…": "खेलहरू लोड हुँदैछन्…",
    "Choose your device platform": "तपाईंको डिभाइसको प्लेटफर्म छान्नुहोस्",
    Android: "एन्ड्रोइड",
    iOS: "iOS",
    "Gaming Partners": "गेमिङ पार्टनरहरू",
    "Play and Earn": "खेल्नुहोस् र कमाउनुहोस्",
    // ---- withdraw ----
    "Payment methods available for your account.":
      "तपाईंको खाताका लागि उपलब्ध भुक्तानी विधिहरू।",
    "Payment method": "भुक्तानी विधि",
    "Sending…": "पठाइँदैछ…",
    "You will receive your withdrawal within 5 days.": "तपाईंले आफ्नो निकासी ५ दिनभित्र पाउनुहुनेछ।",
    "Request sent. You will receive your withdrawal within 5 days.":
      "अनुरोध पठाइयो। तपाईंले आफ्नो निकासी ५ दिनभित्र पाउनुहुनेछ।",
    "No payment method is available.":
      "कुनै भुक्तानी विधि उपलब्ध छैन।",
    "No payment method is available for your account yet.":
      "तपाईंको खाताका लागि अहिले कुनै भुक्तानी विधि उपलब्ध छैन।",
    "Enter a valid amount.": "मान्य रकम लेख्नुहोस्।",
    Pending: "बाँकी",
    Approved: "स्वीकृत",
    Rejected: "अस्वीकृत",
    // ---- history ----
    "Every dollar in and out of your account.":
      "तपाईंको खातामा आउने-जाने हरेक डलर।",
    "No history yet — your earnings and withdrawals will appear here.":
      "अहिले कुनै इतिहास छैन — तपाईंको कमाइ र निकासीहरू यहाँ देखिनेछन्।",
    "Offer earning": "अफर कमाइ",
    "Affiliate commission": "एफिलिएट कमिसन",
    "Affiliate spending commission": "एफिलिएट खर्च कमिसन",
    "Withdrawal requested": "निकासी अनुरोध गरियो",
    "Withdrawal refund": "निकासी फिर्ता",
    "Withdrawal approved": "निकासी स्वीकृत गरियो",
    Adjustment: "समायोजन",
    "Check-in bonus": "चेक-इन बोनस",
    "Level reward": "लेभल इनाम",
    "Redeem code reward": "रिडिम कोड इनाम",
    "Proof reward": "प्रमाण इनाम",
    "Daily contest prize": "दैनिक प्रतियोगिता पुरस्कार",
    "Affiliate Contest prize": "एफिलिएट प्रतियोगिता पुरस्कार",
    Withdrawal: "निकासी",
    // ---- contests ----
    "Could not load the contest — pull to retry.":
      "प्रतियोगिता लोड हुन सकेन — फेरि प्रयास गर्नुहोस्।",
    "Earn {0} to unlock": "{0} कमाएर अनलक गर्नुहोस्",
    "{0} earned — {1} left": "{0} कमाइयो — {1} बाँकी छ",
    "Earn {0} in total from offers, surveys and games to open the {1}. Your earnings count toward it no matter how long they take — a minute or ten days.":
      "{1} खोल्न अफर, सर्वे र खेलहरूबाट कुल {0} कमाउनुहोस्। तपाईंको कमाइ त्यसमा गनिनेछ जति समय लागे पनि — एक मिनेट वा दस दिन।",
    // ---- level ----
    "Your level": "तपाईंको लेभल",
    "Your title": "तपाईंको टाइटल",
    "✓ Paid": "✓ पाइयो",
    "Together the {0} titles pay {1}.":
      "{0} टाइटलहरू मिलेर {1} दिन्छन्।",
    "Chargebacks can reduce your level and title, but a reward already paid is never taken back.":
      "चार्जब्याकले तपाईंको लेभल र टाइटल घटाउन सक्छ, तर दिइसकेको इनाम कहिल्यै फिर्ता लिइँदैन।",
    "Level Rewards you received": "तपाईंले पाउनुभएका लेभल इनामहरू",
    "No Level Rewards yet — rewards are credited the moment you reach a title.":
      "अहिले कुनै लेभल इनाम छैन — इनाम तपाईं कुनै टाइटलमा पुग्नेबित्तिकै दिइन्छ।",
    "No Level Rewards yet — your first one, {0}, is credited the moment you reach {1} at Level {2}.":
      "अहिले कुनै लेभल इनाम छैन — तपाईंको पहिलो इनाम, {0}, तपाईं {1} मा लेभल {2} मा पुग्नेबित्तिकै दिइनेछ।",
    "Highest title reached": "उच्चतम टाइटल प्राप्त भयो",
    "Loading your progress…": "तपाईंको प्रगति लोड हुँदैछ…",
    // ---- invite friends / affiliate ----
    Affiliate: "एफिलिएट",
    "Invite friends with your link. When someone you invite takes their first withdrawal (minimum $5), you earn {0}% of that withdrawal — once per friend. After that, you earn {1}% of every withdrawal they take — for life, paid in dollars.":
      "आफ्नो लिङ्कबाट साथीहरूलाई बोलाउनुहोस्। तपाईंले बोलाउनुभएको कसैले आफ्नो पहिलो निकासी लिँदा (न्यूनतम $५), तपाईंले त्यस निकासीको {0}% पाउनुहुनेछ — हरेक साथीमा एक पटक। त्यसपछि, उनीहरूले लिने हरेक निकासीको {1}% तपाईंले पाउनुहुनेछ — जीवनभर, डलरमा।",
    "Your referral link": "तपाईंको रेफरल लिङ्क",
    "Copy link": "लिङ्क कपी गर्नुहोस्",
    "Copied!": "कपी भयो!",
    "Copy failed": "कपी भएन",
    "Your code:": "तपाईंको कोड:",
    "Total referrals": "कुल रेफरलहरू",
    "Lifetime commission earned": "जीवनभर कमाएको कमिसन",
    "My referrals": "मेरा रेफरलहरू",
    "Everyone who signed up with your link — every signup, what each of them has earned, and the commission they made for you.":
      "तपाईंको लिङ्कबाट साइन अप गर्ने सबै — हरेक साइनअप, उनीहरूमध्ये हरेकले कति कमाए, र उनीहरूबाट तपाईंले कति कमिसन पाउनुभयो।",
    Joined: "जोडिनुभयो",
    "They earned": "उनीहरूले कमाए",
    "Your commission": "तपाईंको कमिसन",
    "First withdrawal:": "पहिलो निकासी:",
    "Done ✓": "भयो ✓",
    "No referrals yet. Share your link and start earning commission.":
      "अहिले कुनै रेफरल छैन। आफ्नो लिङ्क सेयर गर्नुहोस् र कमिसन कमाउन सुरु गर्नुहोस्।",
    // ---- profile ----
    "Good morning": "शुभ बिहानी",
    "Good afternoon": "शुभ दिउँसो",
    "Good evening": "शुभ साँझ",
    "Choose File": "फाइल छान्नुहोस्",
    "Uploading…": "अपलोड हुँदैछ…",
    Username: "प्रयोगकर्ता नाम",
    "Change username": "प्रयोगकर्ता नाम बदल्नुहोस्",
    "Username locked": "प्रयोगकर्ता नाम लक छ",
    "Save username": "प्रयोगकर्ता नाम सेभ गर्नुहोस्",
    "Saving…": "सेभ हुँदैछ…",
    Cancel: "रद्द गर्नुहोस्",
    "Type a username.": "प्रयोगकर्ता नाम लेख्नुहोस्।",
    change: "पटक",
    changes: "पटक",
    left: "बाँकी छन्",
    ", so your username is now locked.":
      ", त्यसैले तपाईंको प्रयोगकर्ता नाम अहिले लक छ।",
    "Main Balance": "मुख्य ब्यालेन्स",
    Cashout: "क्यासआउट",
    "Total Cashout": "कुल क्यासआउट",
    "Privilege →": "विशेषाधिकार →",
    Copy: "कपी गर्नुहोस्",
    Email: "इमेल",
    "Offer Token": "अफर टोकन",
    "Member since": "कहिलेदेखि सदस्य",
    Settings: "सेटिङहरू",
    Open: "खोल्नुहोस्",
    "Your Offer Token ID is in your Profile.":
      "तपाईंको अफर टोकन ID तपाईंको प्रोफाइलमा छ।",
    // ---- redeem code ----
    "Daily redeem codes are shared on our social channels — join them so you never miss a code. Enter a code below and its full reward goes straight into your balance. For account questions, you can also use Help.":
      "दैनिक रिडिम कोडहरू हाम्रा सामाजिक च्यानलहरूमा सेयर गरिन्छन् — तिनीहरूसँग जोडिनुहोस् ताकि कुनै कोड नछुटोस्। तल कोड लेख्नुहोस् र त्यसको पूरा इनाम सिधै तपाईंको ब्यालेन्समा आउनेछ। खाताका प्रश्नहरूका लागि तपाईं मद्दत पनि प्रयोग गर्न सक्नुहुन्छ।",
    "Enter your code": "आफ्नो कोड लेख्नुहोस्",
    Redeem: "रिडिम गर्नुहोस्",
    "Redeeming…": "रिडिम हुँदैछ…",
    "Enter a code first.": "पहिले कोड लेख्नुहोस्।",
    "One-time rewards": "एक पटकका इनामहरू",
    "Complete a task once and get its reward in your balance after the TapOne team checks your screenshot. Each task pays only once per user, and it disappears here once it is approved.":
      "एउटा काम एक पटक गर्नुहोस् र TapOne टोलीले तपाईंको स्क्रिनसट जाँच गरेपछि त्यसको इनाम तपाईंको ब्यालेन्समा आउनेछ। हरेक कामले एक प्रयोगकर्तालाई एक पटक मात्र इनाम दिन्छ, र स्वीकृत भएपछि यो यहाँबाट हराउँछ।",
    "Follow us on Facebook — Get {0}":
      "फेसबुकमा हामीलाई फलो गर्नुहोस् — {0} पाउनुहोस्",
    "Open our Facebook Page": "हाम्रो फेसबुक पेज खोल्नुहोस्",
    "and follow it, then send your Facebook username and a screenshot as proof.":
      "र त्यसलाई फलो गर्नुहोस्, त्यसपछि आफ्नो फेसबुक प्रयोगकर्ता नाम र स्क्रिनसट प्रमाणका रूपमा पठाउनुहोस्।",
    "Follow our Facebook Page, then send your Facebook username and a screenshot as proof.":
      "हाम्रो फेसबुक पेज फलो गर्नुहोस्, त्यसपछि आफ्नो फेसबुक प्रयोगकर्ता नाम र स्क्रिनसट प्रमाणका रूपमा पठाउनुहोस्।",
    "Pending review — your proof is waiting for review.":
      "समीक्षा बाँकी छ — तपाईंको प्रमाण समीक्षाको पर्खाइमा छ।",
    "Your last proof was not accepted — you can send a new one.":
      "तपाईंको पछिल्लो प्रमाण स्वीकार भएन — तपाईं नयाँ पठाउन सक्नुहुन्छ।",
    "Your Facebook username": "तपाईंको फेसबुक प्रयोगकर्ता नाम",
    "Choose screenshot": "स्क्रिनसट छान्नुहोस्",
    "Send proof": "प्रमाण पठाउनुहोस्",
    "Review us on Trustpilot — Get {0}":
      "ट्रस्टपाइलटमा हाम्रो समीक्षा लेख्नुहोस् — {0} पाउनुहोस्",
    "Open our Trustpilot page": "हाम्रो ट्रस्टपाइलट पेज खोल्नुहोस्",
    "and write a review, then send a screenshot of it as proof. No username needed — just the screenshot.":
      "र समीक्षा लेख्नुहोस्, त्यसपछि त्यसको स्क्रिनसट प्रमाणका रूपमा पठाउनुहोस्। प्रयोगकर्ता नाम चाहिँदैन — स्क्रिनसट मात्र।",
    "Facebook proof sent — waiting for review.":
      "फेसबुक प्रमाण पठाइयो — समीक्षाको पर्खाइ छ।",
    "Trustpilot proof sent — waiting for review.":
      "ट्रस्टपाइलट प्रमाण पठाइयो — समीक्षाको पर्खाइ छ।",
    "Please choose a PNG, JPG or WebP image.":
      "PNG, JPG वा WebP तस्बिर छान्नुहोस्।",
    "That image is too large — please pick one under 2 MB.":
      "त्यो तस्बिर धेरै ठूलो छ — २ MB भन्दा सानो तस्बिर छान्नुहोस्।",
    "Attach a screenshot first.": "पहिले स्क्रिनसट जोड्नुहोस्।",
    "Enter your Facebook username first.":
      "पहिले आफ्नो फेसबुक प्रयोगकर्ता नाम लेख्नुहोस्।",
    // ---- help ----
    "Messages go straight to the TapOne team. Your reply will be sent to your email by TapOne.":
      "सन्देश सिधै TapOne टोलीसम्म जान्छ। तपाईंको जवाफ TapOne बाट तपाईंको इमेलमा पठाइनेछ।",
    "✉️ Help — send a message": "✉️ मद्दत — सन्देश पठाउनुहोस्",
    Subject: "विषय",
    "Choose a subject…": "विषय छान्नुहोस्…",
    "Withdrawal not received": "निकासी पाइएन",
    "Withdrawal issue": "निकासीको समस्या",
    "Withdrawal method": "निकासी विधि",
    "Reward not received": "इनाम पाइएन",
    "Offer or survey not credited":
      "अफर वा सर्वेको इनाम पाइएन",
    "Account or login issue": "खाता वा लगइन समस्या",
    "Game not working": "खेल काम गरिरहेको छैन",
    "Offerwall not working": "अफरवाल काम गरिरहेको छैन",
    "Other question": "अन्य प्रश्न",
    Photo: "फोटो",
    "Send message": "सन्देश पठाउनुहोस्",
    "Please choose a subject.": "विषय छान्नुहोस्।",
    "Please enter your Offer Token.":
      "आफ्नो अफर टोकन लेख्नुहोस्।",
    "Please write your message first.":
      "पहिले आफ्नो सन्देश लेख्नुहोस्।",
    "Please add a photo.": "फोटो जोड्नुहोस्।",
    Message: "सन्देश",
    "How can we help?": "हामी तपाईंलाई कसरी मद्दत गर्न सक्छौँ?",
    // ---- live chat ----
    "Live Chat": "लाइभ च्याट",
    "Chat with TapOne team — tap to open.":
      "TapOne टोलीसँग च्याट गर्नुहोस् — खोल्न ट्याप गर्नुहोस्।",
    "Close ▲": "बन्द गर्नुहोस् ▲",
    "Open ▼": "खोल्नुहोस् ▼",
    "No messages yet — say hello!":
      "अहिले कुनै सन्देश छैन — नमस्ते भन्नुहोस्!",
    "Write a message…": "सन्देश लेख्नुहोस्…",
    "Unblock user": "प्रयोगकर्तालाई अनब्लक गर्नुहोस्",
    "Block user": "प्रयोगकर्तालाई ब्लक गर्नुहोस्",
    Delete: "मेटाउनुहोस्",
    Permanent: "सधैँका लागि",
    "1 day": "१ दिन",
    "7 days": "७ दिन",
    "30 days": "३० दिन",
    "Block length": "ब्लक अवधि",
    Manager: "प्रबन्धक",
    "Official TapOne": "आधिकारिक TapOne",
    // ---- bell kinds ----
    Announcement: "घोषणा",
    Event: "कार्यक्रम",
    Contest: "प्रतियोगिता",
    // ---- live cashout ----
    "Latest completed": "हालै पूरा भएका",
    "The newest offers, surveys and games completed by TapOne users — live for everyone to see.":
      "TapOne प्रयोगकर्ताहरूले हालै पूरा गरेका अफर, सर्वे र खेलहरू — सबैका लागि लाइभ।",
    "Nothing completed yet — the latest completions will show up here.":
      "अहिले केही पूरा भएको छैन — हालका पूरा भएकाहरू यहाँ देखिनेछन्।",
    "Top 100 earners": "शीर्ष १०० कमाउनेहरू",
    "The users who earned the most on TapOne — total earning and total cashout for each.":
      "TapOne मा सबैभन्दा बढी कमाउने प्रयोगकर्ताहरू — हरेकको कुल कमाइ र कुल क्यासआउट।",
    "No earners yet — complete offers, surveys and games to get on this list.":
      "अहिले कुनै कमाउने छैन — यस सूचीमा आउन अफर, सर्वे र खेलहरू पूरा गर्नुहोस्।",
    "See what other TapOne users are completing and cashing out, live.":
      "अन्य TapOne प्रयोगकर्ताहरू के पूरा गर्दैछन् र क्यासआउट लिइरहेका छन् हेर्नुहोस्, लाइभ।",
    Survey: "सर्वे",
    Offer: "अफर",
    "{0} completed {1}": "{0} ले {1} पूरा गर्‍यो",
    "Country": "देश",
    "Theme": "थिम",
    "All sections": "सबै सेक्सनहरू",
    "Privileges →": "विशेषाधिकार →",
    "Progress to {0} — {1}%": "{0} तर्फ प्रगति — {1}%",
    "{0} earned · Progress to {1} — {2}%": "{0} कमाइयो · {1} तर्फ प्रगति — {2}%",
    "{0} earned · Highest title reached": "{0} कमाइयो · उच्चतम टाइटल प्राप्त भयो",
    "winner": "विजेता",
    "winners": "विजेताहरू",
    "(you)": "(तपाईं)",
    "invite": "निम्तो",
    "invites": "निम्तोहरू",
    "No earnings yet today — complete an offer, survey or game to join the contest.": "आज अहिलेसम्म कुनै कमाइ भएन — प्रतियोगितामा सामेल हुन कुनै अफर, सर्वे वा खेल पूरा गर्नुहोस्।",
    "No valid invites yet this week — invite friends and help them take their first withdrawal to join the contest.": "यस हप्ता अहिलेसम्म कुनै मान्य निम्तो छैन — साथीहरूलाई बोलाउनुहोस् र उनीहरूको पहिलो निकासीमा मद्दत गर्नुहोस् ताकि प्रतियोगितामा सामेल हुन सकून्।",
    "Last settled day ({0}): {1} {2} paid {3} from a {4} pool.": "अघिल्लो तय दिन ({0}): {1} {2} लाई {3} दिइयो {4} को कोषबाट।",
    "Last settled week (week of {0}): {1} {2} paid {3} from a {4} pool.": "अघिल्लो तय हप्ता (हप्ता {0}): {1} {2} लाई {3} दिइयो {4} को कोषबाट।",
    "Your username": "तपाईंको प्रयोगकर्ता नाम",
    "Please fill in: {0}": "कृपया भर्नुहोस्: {0}।",
    "Surveys Completed": "सर्वेहरू पूरा भए",
    "Survey Earnings": "सर्वे कमाइ",
    "Pending Earnings": "बाँकी कमाइ",
    "Challenges Completed": "चुनौतीहरू पूरा भए",
    "Challenge Earnings": "चुनौती कमाइ",
    "Offers Completed": "अफरहरू पूरा भए",
    "Offer Earnings": "अफर कमाइ",
    "The latest surveys matched to your account from every survey partner — tap a survey to start it.": "हरेक सर्वे पार्टनरबाट तपाईंको खातासँग मिलेका नवीनतम सर्वेहरू — सुरु गर्न कुनै सर्वेमा ट्याप गर्नुहोस्।",
    "Surveys could not be loaded just now.": "सर्वेहरू अहिले लोड हुन सकेनन्।",
    "This could not be loaded just now.": "यो अहिले लोड हुन सकेन।",
    "Games could not be loaded just now.": "गेमहरू अहिले लोड हुन सकेनन्।",
    "History could not be loaded just now.": "हिस्ट्री अहिले लोड हुन सकेन।",
    "Your referrals could not be loaded just now.": "तपाईंका रेफरलहरू अहिले लोड हुन सकेनन्।",
    "No surveys are available for your account right now. Survey partners match new surveys to accounts through the day — check back soon.": "तपाईंको खाताका लागि अहिले कुनै सर्वे उपलब्ध छैन। सर्वे पार्टनरहरू दिनभरि नयाँ सर्वेहरू खाताहरूसँग मिलाउँछन् — छिट्टै फेरि हेर्नुहोस्।",
    "{0} Available Surveys": "{0} उपलब्ध सर्वेहरू",
    "Total Potential Earnings": "कुल सम्भावित कमाइ",
    "No games are live yet. Game partners are reviewing TapOne — as soon as one approves us and its games are added, they will appear here for your device.": "अहिले कुनै खेल लाइभ छैन। खेल पार्टनरहरू TapOne को समीक्षा गर्दैछन् — कुनैले स्वीकृत गरेर त्यसका खेलहरू थप्नेबित्तिकै ती यहाँ तपाईंको डिभाइसका लागि देखिनेछन्।",
    "No {0} games right now — try the other platform.": "अहिले कुनै {0} खेल छैन — अर्को प्लेटफर्म प्रयास गर्नुहोस्।",
    "Bonus": "बोनस",
    "Complete this game to earn {0}.": "यो खेल पूरा गर्नुहोस् र {0} कमाउनुहोस्।",
    "This game is not open for play yet.": "यो खेल अहिले खेल्नका लागि खुला छैन।",
    "Redeemed! {0} from code {1} was added to your balance.": "रिडिम भयो! कोड {1} बाट {0} तपाईंको ब्यालेन्समा थपियो।",
    "Watch our videos and updates": "हाम्रा भिडियो र अपडेटहरू हेर्नुहोस्",
    "Short videos and announcements": "छोटा भिडियो र घोषणाहरू",
    "Follow our page and message us": "हाम्रो पेज फलो गर्नुहोस् र सन्देश पठाउनुहोस्",
    "Follow us on X (Twitter)": "X (ट्विटर) मा हामीलाई फलो गर्नुहोस्",
    "Photos and updates": "फोटो र अपडेटहरू",
    "Join our community": "हाम्रो समुदायमा जोडिनुहोस्",
    "Announcements and updates": "घोषणाहरू र अपडेटहरू",
    "Message sent. Your reply will be sent to your email by TapOne.": "सन्देश पठाइयो। तपाईंको जवाफ TapOne बाट तपाईंको इमेलमा पठाइनेछ।",
    "Remove photo": "फोटो हटाउनुहोस्",
    "No announcements yet. New events and updates from TapOne will appear here.": "अहिले कुनै घोषणा छैन। TapOne बाट नयाँ कार्यक्रम र अपडेटहरू यहाँ देखिनेछन्।",
    "Send": "पठाउनुहोस्",
    "You are blocked from sending messages in Live Chat {0}. You can still read the chat.": "तपाईंलाई लाइभ च्याटमा सन्देश पठाउनबाट ब्लक गरिएको छ {0}। तपाईं अझै च्याट पढ्न सक्नुहुन्छ।",
    "until {0}": "{0} सम्म",
    "permanently": "सधैँका लागि",
    "{0} earned · {1} cashed out": "{0} कमाइयो · {1} क्यासआउट लिइयो",
    // ---- common ----
    Close: "बन्द गर्नुहोस्",
    // ---- face verification / remaining chrome (#17) ----
    "Verification sent": "प्रमाणीकरण पठाइयो",
    "The TapOne team will review it within 24 hours. Your withdrawal will proceed once approved.": "TapOne टोलीले २४ घण्टाभित्र जाँच गर्नेछ। स्वीकृत भएपछि तपाईंको निकासी अगाडि बढ्नेछ।",
    "Done": "भयो",
    "Verify your identity": "आफ्नो पहिचान प्रमाणित गर्नुहोस्",
    "A quick face scan is needed before your withdrawal can be sent.": "निकासी पठाउनुअघि सानो फेस स्क्यान आवश्यक छ।",
    "Start face scan": "फेस स्क्यान सुरु गर्नुहोस्",
    "Loading face detection…": "फेस डिटेक्सन लोड हुँदैछ…",
    "Face detection could not load.": "फेस डिटेक्सन लोड हुन सकेन।",
    "Step {0} of 4 — centre your face in the circle.": "चरण {0} / 4 — आफ्नो अनुहार गोलो घेराको बीचमा राख्नुहोस्।",
    "Face not found — centre your face in the circle.": "अनुहार भेटिएन — आफ्नो अनुहार गोलो घेराको बीचमा राख्नुहोस्।",
    "Please move to a brighter place so your face is clearly visible.": "कृपया उज्यालो ठाउँमा जानुहोस् ताकि अनुहार स्पष्ट देखियोस्।",
    "Do each movement fully — the scan waits for it. The four photos are taken automatically as you finish each step.": "हरेक चाल पूरा गर्नुहोस् — स्क्यानले त्यसको प्रतीक्षा गर्छ। हरेक चरण सकिनासाथ चार फोटो आफैँ खिचिन्छन्।",
    "Try sending again": "फेरि पठाउने प्रयास गर्नुहोस्",
    "Not now": "अहिले होइन",
    "{0} of {1} earned": "{1} मध्ये {0} कमाइयो",
    "Click Ads": "क्लिक विज्ञापन",
    "Total earning": "कुल कमाइ",
    "Come back in": "फर्केर आउनुहोस्",
    "You won": "तपाईं जित्नुभयो",
    "No ads right now": "अहिले कुनै विज्ञापन छैन",
    "Wait": "प्रतीक्षा गर्नुहोस्",
    "Provider:": "प्रदायक:",
    "Category:": "श्रेणी:",
    "Game": "गेम",
    "Rewards": "पुरस्कार",
    "Start Offer": "अफर सुरु गर्नुहोस्",
    "Your withdrawal is waiting for face verification. Please complete the scan.": "तपाईंको निकासी फेस प्रमाणीकरणको प्रतीक्षामा छ। कृपया स्क्यान पूरा गर्नुहोस्।",
    "Minimum withdrawal {0}.": "न्यूनतम निकासी {0} हो।",
    "Your withdrawal needs a quick face scan before it can be sent. It only takes a moment.": "निकासी पठाउनुअघि सानो फेस स्क्यान आवश्यक छ। एकैछिन लाग्छ।",
    "Verify now": "अहिले प्रमाणित गर्नुहोस्",
    "Verification under review": "प्रमाणीकरण जाँच हुँदैछ",
    "Your face scan is with the TapOne team. Your withdrawal will proceed once it is approved, usually within 24 hours.": "तपाईंको फेस स्क्यान TapOne टोलीसँग छ। स्वीकृत भएपछि निकासी अगाडि बढ्नेछ, सामान्यतया २४ घण्टामा।",
    "Amount": "रकम",
    "Every $1 you earn raises you one level. Reach a new title and its Level Reward is paid to your balance automatically.": "हरेक $1 कमाउँदा तपाईं एक लेभल माथि जानुहुन्छ। नयाँ उपाधिमा पुग्नुहोस् र त्यसको लेभल पुरस्कार आफैँ ब्यालेन्समा आउँछ।",
    "You can change your username 3 times in total —": "तपाईं आफ्नो प्रयोगकर्ता नाम जम्मा ३ पटक बदल्न सक्नुहुन्छ —",
    "Type the code exactly as it was shared.": "कोड ठ्याक्कै साझा गरिएको जस्तै लेख्नुहोस्।",
    "PNG / JPG / WebP, under 2 MB": "PNG / JPG / WebP, 2 MB भन्दा कम",
    "Bring your face closer": "आफ्नो अनुहार नजिक ल्याउनुहोस्",
    "Slowly turn your head left": "बिस्तारै टाउको बायाँ घुमाउनुहोस्",
    "Slowly turn your head right": "बिस्तारै टाउको दायाँ घुमाउनुहोस्",
    "Slowly tilt your head up": "बिस्तारै टाउको माथि उठाउनुहोस्",
    "Slowly tilt your head down": "बिस्तारै टाउको तल झुकाउनुहोस्",
    "Move a little closer.": "अलि नजिक आउनुहोस्।",
    "Withdrawal rejected": "निकासी अस्वीकृत भयो",
    "Proof rejected": "प्रमाण अस्वीकृत भयो",
    "Identity verified": "पहिचान प्रमाणित भयो",
    "Identity verification rejected": "पहिचान प्रमाणीकरण अस्वीकृत भयो",
  },
  bn: {
    // ---- shell / navigation ----
    Dashboard: "ড্যাশবোর্ড",
    Offers: "অফার",
    Surveys: "সার্ভে",
    "Surveys partners": "সার্ভে পার্টনার",
    "Level & Privileges": "লেভেল ও পুরস্কার",
    "Live Cashout": "লাইভ ক্যাশআউট",
    "Daily Contest": "দৈনিক প্রতিযোগিতা",
    "Affiliate Contest": "অ্যাফিলিয়েট প্রতিযোগিতা",
    Withdraw: "টাকা তুলুন",
    "Invite Friends": "বন্ধুদের আমন্ত্রণ জানান",
    History: "ইতিহাস",
    "Welcome bonus": "স্বাগতম বোনাস",
    "Stay on the ad for 10 seconds": "বিজ্ঞাপনে 10 সেকেন্ড থাকুন",
    "{0} clicks left today": "আজ {0}টি ক্লিক বাকি আছে",
    "No clicks left today": "আজকের ক্লিক শেষ",
    "Click the ad and stay there for 10 seconds": "বিজ্ঞাপনে ক্লিক করুন এবং সেখানে 10 সেকেন্ড থাকুন",
    "You came back too early. Click again and stay 10 seconds.": "আপনি তাড়াতাড়ি ফিরে এসেছেন। আবার ক্লিক করুন এবং 10 সেকেন্ড থাকুন।",
    "Click Ad · wait 10s": "বিজ্ঞাপনে ক্লিক করুন · 10s থাকুন",
    "Click next ad · wait 10s": "পরের বিজ্ঞাপনে ক্লিক করুন · 10s থাকুন",
    "For creating your account": "অ্যাকাউন্ট তৈরির জন্য",
    "Two quick tasks": "দুটি ছোট কাজ",
    "Complete both tasks": "দুটি কাজই সম্পূর্ণ করুন",
    Profile: "প্রোফাইল",
    Help: "সাহায্য",
    "Redeem Code": "কোড রিডিম করুন",
    Offerwalls: "অফারওয়াল",
    Games: "গেমস",
    Balance: "ব্যালেন্স",
    "Sign out": "সাইন আউট করুন",
    Account: "অ্যাকাউন্ট",
    Currency: "মুদ্রা",
    "Follow us": "আমাদের ফলো করুন",
    More: "আরও",
    Notifications: "নোটিফিকেশন",
    "Mark all as read": "সব পড়া হিসেবে চিহ্নিত করুন",
    "Close notifications": "নোটিফিকেশন বন্ধ করুন",
    "Loading your account…": "আপনার অ্যাকাউন্ট লোড হচ্ছে…",
    "Loading…": "লোড হচ্ছে…",
    "Couldn't load your dashboard": "আপনার ড্যাশবোর্ড লোড করা যায়নি",
    "The connection hiccuped while loading your account. Your sign-in is still saved — try again.":
      "অ্যাকাউন্ট লোড হওয়ার সময় সংযোগে সমস্যা হয়েছে। আপনার সাইন-ইন সংরক্ষিত আছে — আবার চেষ্টা করুন।",
    "Try again": "আবার চেষ্টা করুন",
    "Trying again…": "আবার চেষ্টা চলছে…",
    Language: "ভাষা",
    // ---- dashboard home ----
    Welcome: "স্বাগতম",
    "Hi, {0}": "হাই, {0}",
    "Available balance": "উপলভ্য ব্যালেন্স",
    "Total earned:": "মোট আয়:",
    "Earn more": "আরও আয় করুন",
    "Pending withdrawals": "মুলতুবি উত্তোলন",
    // ---- weekly check-in ----
    "Weekly Check-in": "সাপ্তাহিক চেক-ইন",
    "Next day in {0}": "পরের দিন {0} এ পাবেন",
    "Finish today in {0}": "আজকের দিন {0} এ শেষ হবে",
    "earn up to {0} per 7-day streak":
      "৭ দিনের স্ট্রিকে {0} পর্যন্ত আয় করুন",
    "Day {0} of 7": "দিন {0} / ৭",
    "✓ Done": "✓ সম্পন্ন",
    Missed: "মিস হয়েছে",
    Today: "আজ",
    Next: "পরের",
    "Loading your streak…": "আপনার স্ট্রিক লোড হচ্ছে…",
    // ---- offerwalls / surveys / games sections ----
    "No offerwalls are live yet. Our partners are reviewing TapOne — as soon as one approves us, its offers will appear here for you.":
      "এখনো কোনো অফারওয়াল লাইভ নেই। আমাদের পার্টনাররা TapOne পর্যালোচনা করছেন — কেউ অনুমোদন করলেই তার অফার এখানে আপনার জন্য দেখা যাবে।",
    "No survey partners are live yet. When a survey network approves TapOne, surveys for you will appear here.":
      "এখনো কোনো সার্ভে পার্টনার লাইভ নেই। কোনো সার্ভে নেটওয়ার্ক TapOne অনুমোদন করলে আপনার জন্য সার্ভে এখানে দেখা যাবে।",
    "No games are live yet. Game partners are reviewing TapOne — approved games will appear here, with the best ones featured on the home page.":
      "এখনো কোনো গেম লাইভ নেই। গেম পার্টনাররা TapOne পর্যালোচনা করছেন — অনুমোদিত গেম এখানে দেখা যাবে, সেরা গেমগুলো হোম পেজে দেখানো হবে।",
    "Loading surveys…": "সার্ভে লোড হচ্ছে…",
    "Loading games…": "গেমস লোড হচ্ছে…",
    "Choose your device platform": "আপনার ডিভাইসের প্ল্যাটফর্ম বেছে নিন",
    Android: "অ্যান্ড্রয়েড",
    iOS: "iOS",
    "Gaming Partners": "গেমিং পার্টনার",
    "Play and Earn": "খেলুন এবং আয় করুন",
    // ---- withdraw ----
    "Payment methods available for your account.":
      "আপনার অ্যাকাউন্টের জন্য উপলভ্য পেমেন্ট পদ্ধতি।",
    "Payment method": "পেমেন্ট পদ্ধতি",
    "Sending…": "পাঠানো হচ্ছে…",
    "You will receive your withdrawal within 5 days.": "আপনি ৫ দিনের মধ্যে আপনার উত্তোলন পাবেন।",
    "Request sent. You will receive your withdrawal within 5 days.":
      "অনুরোধ পাঠানো হয়েছে। আপনি ৫ দিনের মধ্যে আপনার উত্তোলন পাবেন।",
    "No payment method is available.":
      "কোনো পেমেন্ট পদ্ধতি উপলভ্য নেই।",
    "No payment method is available for your account yet.":
      "আপনার অ্যাকাউন্টের জন্য এখনো কোনো পেমেন্ট পদ্ধতি উপলভ্য নেই।",
    "Enter a valid amount.": "সঠিক পরিমাণ লিখুন।",
    Pending: "মুলতুবি",
    Approved: "অনুমোদিত",
    Rejected: "প্রত্যাখ্যাত",
    // ---- history ----
    "Every dollar in and out of your account.":
      "আপনার অ্যাকাউন্টে আসা-যাওয়া প্রতিটি ডলার।",
    "No history yet — your earnings and withdrawals will appear here.":
      "এখনো কোনো ইতিহাস নেই — আপনার আয় ও উত্তোলন এখানে দেখা যাবে।",
    "Offer earning": "অফার আয়",
    "Affiliate commission": "অ্যাফিলিয়েট কমিশন",
    "Affiliate spending commission": "অ্যাফিলিয়েট ব্যয় কমিশন",
    "Withdrawal requested": "উত্তোলনের অনুরোধ করা হয়েছে",
    "Withdrawal refund": "উত্তোলন ফেরত",
    "Withdrawal approved": "উত্তোলন অনুমোদিত",
    Adjustment: "সমন্বয়",
    "Check-in bonus": "চেক-ইন বোনাস",
    "Level reward": "লেভেল পুরস্কার",
    "Redeem code reward": "রিডিম কোড পুরস্কার",
    "Proof reward": "প্রুফ পুরস্কার",
    "Daily contest prize": "দৈনিক প্রতিযোগিতা পুরস্কার",
    "Affiliate Contest prize": "অ্যাফিলিয়েট প্রতিযোগিতা পুরস্কার",
    Withdrawal: "উত্তোলন",
    // ---- contests ----
    "Could not load the contest — pull to retry.":
      "প্রতিযোগিতা লোড করা যায়নি — আবার চেষ্টা করুন।",
    "Earn {0} to unlock": "{0} আয় করে আনলক করুন",
    "{0} earned — {1} left": "{0} আয় হয়েছে — {1} বাকি",
    "Earn {0} in total from offers, surveys and games to open the {1}. Your earnings count toward it no matter how long they take — a minute or ten days.":
      "{1} খুলতে অফার, সার্ভে ও গেমস থেকে মোট {0} আয় করুন। আপনার আয় এতে গণনা হবে যত সময়ই লাগুক না কেন — এক মিনিট বা দশ দিন।",
    // ---- level ----
    "Your level": "আপনার লেভেল",
    "Your title": "আপনার টাইটেল",
    "✓ Paid": "✓ পাওয়া গেছে",
    "Together the {0} titles pay {1}.":
      "{0}টি টাইটেল মিলে {1} দেয়।",
    "Chargebacks can reduce your level and title, but a reward already paid is never taken back.":
      "চার্জব্যাক আপনার লেভেল ও টাইটেল কমাতে পারে, কিন্তু ইতিমধ্যে দেওয়া পুরস্কার কখনো ফেরত নেওয়া হয় না।",
    "Level Rewards you received": "আপনি যে লেভেল পুরস্কার পেয়েছেন",
    "No Level Rewards yet — rewards are credited the moment you reach a title.":
      "এখনো কোনো লেভেল পুরস্কার নেই — টাইটেলে পৌঁছানোর মুহূর্তেই পুরস্কার দেওয়া হয়।",
    "No Level Rewards yet — your first one, {0}, is credited the moment you reach {1} at Level {2}.":
      "এখনো কোনো লেভেল পুরস্কার নেই — আপনার প্রথম পুরস্কার, {0}, আপনি {1}-এ লেভেল {2}-এ পৌঁছানোর মুহূর্তেই দেওয়া হবে।",
    "Highest title reached": "সর্বোচ্চ টাইটেল পৌঁছে গেছে",
    "Loading your progress…": "আপনার অগ্রগতি লোড হচ্ছে…",
    // ---- invite friends / affiliate ----
    Affiliate: "অ্যাফিলিয়েট",
    "Invite friends with your link. When someone you invite takes their first withdrawal (minimum $5), you earn {0}% of that withdrawal — once per friend. After that, you earn {1}% of every withdrawal they take — for life, paid in dollars.":
      "আপনার লিঙ্ক দিয়ে বন্ধুদের আমন্ত্রণ জানান। আপনার আমন্ত্রিত কেউ তার প্রথম উত্তোলন নিলে (সর্বনিম্ন $৫), আপনি সেই উত্তোলনের {0}% পাবেন — প্রত্যেক বন্ধুর জন্য একবার। তারপর, তারা প্রতিবার উত্তোলন নিলে তার {1}% আপনি পাবেন — আজীবন, ডলারে।",
    "Your referral link": "আপনার রেফারেল লিঙ্ক",
    "Copy link": "লিঙ্ক কপি করুন",
    "Copied!": "কপি হয়েছে!",
    "Copy failed": "কপি হয়নি",
    "Your code:": "আপনার কোড:",
    "Total referrals": "মোট রেফারেল",
    "Lifetime commission earned": "আজীবন কমিশন আয়",
    "My referrals": "আমার রেফারেল",
    "Everyone who signed up with your link — every signup, what each of them has earned, and the commission they made for you.":
      "যারা আপনার লিঙ্ক দিয়ে সাইন আপ করেছে — প্রতিটি সাইনআপ, তাদের প্রত্যেকে কত আয় করেছে, এবং তাদের থেকে আপনি কত কমিশন পেয়েছেন।",
    Joined: "যোগ দিয়েছে",
    "They earned": "তারা আয় করেছে",
    "Your commission": "আপনার কমিশন",
    "First withdrawal:": "প্রথম উত্তোলন:",
    "Done ✓": "হয়েছে ✓",
    "No referrals yet. Share your link and start earning commission.":
      "এখনো কোনো রেফারেল নেই। আপনার লিঙ্ক শেয়ার করুন এবং কমিশন আয় শুরু করুন।",
    // ---- profile ----
    "Good morning": "সুপ্রভাত",
    "Good afternoon": "শুভ অপরাহ্ন",
    "Good evening": "শুভ সন্ধ্যা",
    "Choose File": "ফাইল বেছে নিন",
    "Uploading…": "আপলোড হচ্ছে…",
    Username: "ব্যবহারকারীর নাম",
    "Change username": "ব্যবহারকারীর নাম পরিবর্তন করুন",
    "Username locked": "ব্যবহারকারীর নাম লক আছে",
    "Save username": "ব্যবহারকারীর নাম সংরক্ষণ করুন",
    "Saving…": "সংরক্ষণ হচ্ছে…",
    Cancel: "বাতিল করুন",
    "Type a username.": "ব্যবহারকারীর নাম লিখুন।",
    change: "বার",
    changes: "বার",
    left: "বাকি আছে",
    ", so your username is now locked.":
      ", তাই আপনার ব্যবহারকারীর নাম এখন লক আছে।",
    "Main Balance": "প্রধান ব্যালেন্স",
    Cashout: "ক্যাশআউট",
    "Total Cashout": "মোট ক্যাশআউট",
    "Privilege →": "সুবিধা →",
    Copy: "কপি",
    Email: "ইমেল",
    "Offer Token": "অফার টোকেন",
    "Member since": "কবে থেকে সদস্য",
    Settings: "সেটিংস",
    Open: "খুলুন",
    "Your Offer Token ID is in your Profile.":
      "আপনার অফার টোকেন ID আপনার প্রোফাইলে আছে।",
    // ---- redeem code ----
    "Daily redeem codes are shared on our social channels — join them so you never miss a code. Enter a code below and its full reward goes straight into your balance. For account questions, you can also use Help.":
      "দৈনিক রিডিম কোড আমাদের সোশ্যাল চ্যানেলে শেয়ার করা হয় — সেগুলোতে যোগ দিন যাতে কোনো কোড মিস না হয়। নিচে কোড লিখুন এবং তার পুরো পুরস্কার সরাসরি আপনার ব্যালেন্সে চলে যাবে। অ্যাকাউন্টের প্রশ্নের জন্য আপনি সাহায্যও ব্যবহার করতে পারেন।",
    "Enter your code": "আপনার কোড লিখুন",
    Redeem: "রিডিম করুন",
    "Redeeming…": "রিডিম হচ্ছে…",
    "Enter a code first.": "প্রথমে কোড লিখুন।",
    "One-time rewards": "এককালীন পুরস্কার",
    "Complete a task once and get its reward in your balance after the TapOne team checks your screenshot. Each task pays only once per user, and it disappears here once it is approved.":
      "একটি কাজ একবার সম্পূর্ণ করুন এবং TapOne দল আপনার স্ক্রিনশট যাচাই করার পর তার পুরস্কার আপনার ব্যালেন্সে আসবে। প্রতিটি কাজ একজন ব্যবহারকারীকে শুধু একবার পুরস্কার দেয়, এবং অনুমোদিত হলে এটি এখান থেকে চলে যায়।",
    "Follow us on Facebook — Get {0}":
      "ফেসবুকে আমাদের ফলো করুন — {0} পান",
    "Open our Facebook Page": "আমাদের ফেসবুক পেজ খুলুন",
    "and follow it, then send your Facebook username and a screenshot as proof.":
      "এবং তা ফলো করুন, তারপর আপনার ফেসবুক ব্যবহারকারীর নাম ও স্ক্রিনশট প্রমাণ হিসেবে পাঠান।",
    "Follow our Facebook Page, then send your Facebook username and a screenshot as proof.":
      "আমাদের ফেসবুক পেজ ফলো করুন, তারপর আপনার ফেসবুক ব্যবহারকারীর নাম ও স্ক্রিনশট প্রমাণ হিসেবে পাঠান।",
    "Pending review — your proof is waiting for review.":
      "পর্যালোচনা মুলতুবি — আপনার প্রুফ পর্যালোচনার অপেক্ষায় আছে।",
    "Your last proof was not accepted — you can send a new one.":
      "আপনার শেষ প্রুফ গৃহীত হয়নি — আপনি নতুন পাঠাতে পারেন।",
    "Your Facebook username": "আপনার ফেসবুক ব্যবহারকারীর নাম",
    "Choose screenshot": "স্ক্রিনশট বেছে নিন",
    "Send proof": "প্রুফ পাঠান",
    "Review us on Trustpilot — Get {0}":
      "ট্রাস্টপাইলটে আমাদের পর্যালোচনা লিখুন — {0} পান",
    "Open our Trustpilot page": "আমাদের ট্রাস্টপাইলট পেজ খুলুন",
    "and write a review, then send a screenshot of it as proof. No username needed — just the screenshot.":
      "এবং পর্যালোচনা লিখুন, তারপর তার স্ক্রিনশট প্রমাণ হিসেবে পাঠান। ব্যবহারকারীর নাম দরকার নেই — শুধু স্ক্রিনশট।",
    "Facebook proof sent — waiting for review.":
      "ফেসবুক প্রুফ পাঠানো হয়েছে — পর্যালোচনার অপেক্ষায়।",
    "Trustpilot proof sent — waiting for review.":
      "ট্রাস্টপাইলট প্রুফ পাঠানো হয়েছে — পর্যালোচনার অপেক্ষায়।",
    "Please choose a PNG, JPG or WebP image.":
      "PNG, JPG বা WebP ছবি বেছে নিন।",
    "That image is too large — please pick one under 2 MB.":
      "ছবিটি খুব বড় — ২ MB-এর নিচের ছবি বেছে নিন।",
    "Attach a screenshot first.": "প্রথমে স্ক্রিনশট সংযুক্ত করুন।",
    "Enter your Facebook username first.":
      "প্রথমে আপনার ফেসবুক ব্যবহারকারীর নাম লিখুন।",
    // ---- help ----
    "Messages go straight to the TapOne team. Your reply will be sent to your email by TapOne.":
      "বার্তা সরাসরি TapOne দলের কাছে যায়। আপনার উত্তর TapOne-এর পক্ষ থেকে আপনার ইমেলে পাঠানো হবে।",
    "✉️ Help — send a message": "✉️ সাহায্য — বার্তা পাঠান",
    Subject: "বিষয়",
    "Choose a subject…": "বিষয় বেছে নিন…",
    "Withdrawal not received": "উত্তোলন পাওয়া যায়নি",
    "Withdrawal issue": "উত্তোলন সমস্যা",
    "Withdrawal method": "উত্তোলন পদ্ধতি",
    "Reward not received": "পুরস্কার পাওয়া যায়নি",
    "Offer or survey not credited":
      "অফার বা সার্ভের পুরস্কার পাওয়া যায়নি",
    "Account or login issue": "অ্যাকাউন্ট বা লগইন সমস্যা",
    "Game not working": "গেম কাজ করছে না",
    "Offerwall not working": "অফারওয়াল কাজ করছে না",
    "Other question": "অন্য প্রশ্ন",
    Photo: "ছবি",
    "Send message": "বার্তা পাঠান",
    "Please choose a subject.": "বিষয় বেছে নিন।",
    "Please enter your Offer Token.":
      "আপনার অফার টোকেন লিখুন।",
    "Please write your message first.":
      "প্রথমে আপনার বার্তা লিখুন।",
    "Please add a photo.": "ছবি যোগ করুন।",
    Message: "বার্তা",
    "How can we help?": "আমরা কীভাবে আপনাকে সাহায্য করতে পারি?",
    // ---- live chat ----
    "Live Chat": "লাইভ চ্যাট",
    "Chat with TapOne team — tap to open.":
      "TapOne দলের সঙ্গে চ্যাট করুন — খুলতে ট্যাপ করুন।",
    "Close ▲": "বন্ধ করুন ▲",
    "Open ▼": "খুলুন ▼",
    "No messages yet — say hello!":
      "এখনো কোনো বার্তা নেই — হ্যালো বলুন!",
    "Write a message…": "বার্তা লিখুন…",
    "Unblock user": "ব্যবহারকারীকে আনব্লক করুন",
    "Block user": "ব্যবহারকারীকে ব্লক করুন",
    Delete: "মুছুন",
    Permanent: "স্থায়ীভাবে",
    "1 day": "১ দিন",
    "7 days": "৭ দিন",
    "30 days": "৩০ দিন",
    "Block length": "ব্লকের মেয়াদ",
    Manager: "ম্যানেজার",
    "Official TapOne": "অফিসিয়াল TapOne",
    // ---- bell kinds ----
    Announcement: "ঘোষণা",
    Event: "ইভেন্ট",
    Contest: "প্রতিযোগিতা",
    // ---- live cashout ----
    "Latest completed": "সাম্প্রতিক সম্পন্ন",
    "The newest offers, surveys and games completed by TapOne users — live for everyone to see.":
      "TapOne ব্যবহারকারীদের সাম্প্রতিক সম্পন্ন অফার, সার্ভে ও গেমস — সবার জন্য লাইভ।",
    "Nothing completed yet — the latest completions will show up here.":
      "এখনো কিছু সম্পন্ন হয়নি — সাম্প্রতিক সম্পন্নগুলো এখানে দেখা যাবে।",
    "Top 100 earners": "শীর্ষ ১০০ আয়কারী",
    "The users who earned the most on TapOne — total earning and total cashout for each.":
      "যে ব্যবহারকারীরা TapOne-এ সবচেয়ে বেশি আয় করেছে — প্রত্যেকের মোট আয় ও মোট ক্যাশআউট।",
    "No earners yet — complete offers, surveys and games to get on this list.":
      "এখনো কোনো আয়কারী নেই — এই তালিকায় আসতে অফার, সার্ভে ও গেমস সম্পূর্ণ করুন।",
    "See what other TapOne users are completing and cashing out, live.":
      "অন্য TapOne ব্যবহারকারীরা কী সম্পূর্ণ করছে ও ক্যাশআউট নিচ্ছে দেখুন, লাইভ।",
    Survey: "সার্ভে",
    Offer: "অফার",
    "{0} completed {1}": "{0} {1} সম্পূর্ণ করেছে",
    "Country": "দেশ",
    "Theme": "থিম",
    "All sections": "সব সেকশন",
    "Privileges →": "সুবিধা →",
    "Progress to {0} — {1}%": "{0}-এর দিকে অগ্রগতি — {1}%",
    "{0} earned · Progress to {1} — {2}%": "{0} আয় হয়েছে · {1}-এর দিকে অগ্রগতি — {2}%",
    "{0} earned · Highest title reached": "{0} আয় হয়েছে · সর্বোচ্চ টাইটেল পৌঁছে গেছে",
    "winner": "বিজয়ী",
    "winners": "বিজয়ী",
    "(you)": "(আপনি)",
    "invite": "আমন্ত্রণ",
    "invites": "আমন্ত্রণ",
    "No earnings yet today — complete an offer, survey or game to join the contest.": "আজ এখনো কোনো আয় হয়নি — প্রতিযোগিতায় যোগ দিতে কোনো অফার, সার্ভে বা গেম সম্পূর্ণ করুন।",
    "No valid invites yet this week — invite friends and help them take their first withdrawal to join the contest.": "এই সপ্তাহে এখনো কোনো বৈধ আমন্ত্রণ নেই — বন্ধুদের আমন্ত্রণ জানান এবং তাদের প্রথম উত্তোলনে সাহায্য করুন যাতে তারা প্রতিযোগিতায় যোগ দিতে পারে।",
    "Last settled day ({0}): {1} {2} paid {3} from a {4} pool.": "গত নির্ধারিত দিন ({0}): {1} {2}-কে {3} দেওয়া হয়েছে {4}-এর পুল থেকে।",
    "Last settled week (week of {0}): {1} {2} paid {3} from a {4} pool.": "গত নির্ধারিত সপ্তাহ (সপ্তাহ {0}): {1} {2}-কে {3} দেওয়া হয়েছে {4}-এর পুল থেকে।",
    "Your username": "আপনার ব্যবহারকারীর নাম",
    "Please fill in: {0}": "অনুগ্রহ করে পূরণ করুন: {0}।",
    "Surveys Completed": "সার্ভে সম্পন্ন",
    "Survey Earnings": "সার্ভে আয়",
    "Pending Earnings": "মুলতুবি আয়",
    "Challenges Completed": "চ্যালেঞ্জ সম্পন্ন",
    "Challenge Earnings": "চ্যালেঞ্জ আয়",
    "Offers Completed": "অফার সম্পন্ন",
    "Offer Earnings": "অফার আয়",
    "The latest surveys matched to your account from every survey partner — tap a survey to start it.": "প্রতিটি সার্ভে পার্টনারের কাছ থেকে আপনার অ্যাকাউন্টের সঙ্গে মিলে যাওয়া সর্বশেষ সার্ভে — শুরু করতে কোনো সার্ভেতে ট্যাপ করুন।",
    "Surveys could not be loaded just now.": "সার্ভে এখন লোড করা যায়নি।",
    "This could not be loaded just now.": "এটি এখন লোড করা যায়নি।",
    "Games could not be loaded just now.": "গেম এখন লোড করা যায়নি।",
    "History could not be loaded just now.": "হিস্ট্রি এখন লোড করা যায়নি।",
    "Your referrals could not be loaded just now.": "আপনার রেফারেল এখন লোড করা যায়নি।",
    "No surveys are available for your account right now. Survey partners match new surveys to accounts through the day — check back soon.": "আপনার অ্যাকাউন্টের জন্য এখন কোনো সার্ভে উপলভ্য নেই। সার্ভে পার্টনাররা দিনভর নতুন সার্ভে অ্যাকাউন্টের সঙ্গে মেলায় — শীঘ্রই আবার দেখুন।",
    "{0} Available Surveys": "{0}টি উপলভ্য সার্ভে",
    "Total Potential Earnings": "মোট সম্ভাব্য আয়",
    "No games are live yet. Game partners are reviewing TapOne — as soon as one approves us and its games are added, they will appear here for your device.": "এখনো কোনো গেম লাইভ নেই। গেম পার্টনাররা TapOne পর্যালোচনা করছেন — কেউ অনুমোদন করলেই এবং তার গেম যোগ হলেই সেগুলো এখানে আপনার ডিভাইসের জন্য দেখা যাবে।",
    "No {0} games right now — try the other platform.": "এখন কোনো {0} গেম নেই — অন্য প্ল্যাটফর্ম চেষ্টা করুন।",
    "Bonus": "বোনাস",
    "Complete this game to earn {0}.": "এই গেমটি সম্পূর্ণ করুন এবং {0} আয় করুন।",
    "This game is not open for play yet.": "এই গেমটি এখনো খেলার জন্য খোলা হয়নি।",
    "Redeemed! {0} from code {1} was added to your balance.": "রিডিম হয়েছে! কোড {1} থেকে {0} আপনার ব্যালেন্সে যোগ হয়েছে।",
    "Watch our videos and updates": "আমাদের ভিডিও ও আপডেট দেখুন",
    "Short videos and announcements": "ছোট ভিডিও ও ঘোষণা",
    "Follow our page and message us": "আমাদের পেজ ফলো করুন ও বার্তা পাঠান",
    "Follow us on X (Twitter)": "X (টুইটার)-এ আমাদের ফলো করুন",
    "Photos and updates": "ছবি ও আপডেট",
    "Join our community": "আমাদের কমিউনিটিতে যোগ দিন",
    "Announcements and updates": "ঘোষণা ও আপডেট",
    "Message sent. Your reply will be sent to your email by TapOne.": "বার্তা পাঠানো হয়েছে। আপনার উত্তর TapOne-এর পক্ষ থেকে আপনার ইমেলে পাঠানো হবে।",
    "Remove photo": "ছবি সরান",
    "No announcements yet. New events and updates from TapOne will appear here.": "এখনো কোনো ঘোষণা নেই। TapOne-এর নতুন ইভেন্ট ও আপডেট এখানে দেখা যাবে।",
    "Send": "পাঠান",
    "You are blocked from sending messages in Live Chat {0}. You can still read the chat.": "আপনাকে লাইভ চ্যাটে বার্তা পাঠানো থেকে ব্লক করা হয়েছে {0}। আপনি এখনো চ্যাট পড়তে পারবেন।",
    "until {0}": "{0} পর্যন্ত",
    "permanently": "স্থায়ীভাবে",
    "{0} earned · {1} cashed out": "{0} আয় হয়েছে · {1} ক্যাশআউট নিয়েছে",
    // ---- common ----
    Close: "বন্ধ করুন",
    // ---- face verification / remaining chrome (#17) ----
    "Verification sent": "যাচাইকরণ পাঠানো হয়েছে",
    "The TapOne team will review it within 24 hours. Your withdrawal will proceed once approved.": "TapOne টিম ২৪ ঘণ্টার মধ্যে এটি পর্যালোচনা করবে। অনুমোদিত হলেই আপনার উত্তোলন এগিয়ে যাবে।",
    "Done": "হয়ে গেছে",
    "Verify your identity": "আপনার পরিচয় যাচাই করুন",
    "A quick face scan is needed before your withdrawal can be sent.": "উত্তোলন পাঠানোর আগে একটি ছোট ফেস স্ক্যান প্রয়োজন।",
    "Start face scan": "ফেস স্ক্যান শুরু করুন",
    "Loading face detection…": "ফেস ডিটেকশন লোড হচ্ছে…",
    "Face detection could not load.": "ফেস ডিটেকশন লোড করা যায়নি।",
    "Step {0} of 4 — centre your face in the circle.": "ধাপ {0} / 4 — আপনার মুখ বৃত্তের মাঝখানে রাখুন।",
    "Face not found — centre your face in the circle.": "মুখ পাওয়া যায়নি — আপনার মুখ বৃত্তের মাঝখানে রাখুন।",
    "Please move to a brighter place so your face is clearly visible.": "অনুগ্রহ করে উজ্জ্বল জায়গায় যান যাতে মুখ স্পষ্ট দেখা যায়।",
    "Do each movement fully — the scan waits for it. The four photos are taken automatically as you finish each step.": "প্রতিটি নড়াচড়া পুরোপুরি করুন — স্ক্যান তার জন্য অপেক্ষা করে। প্রতিটি ধাপ শেষ হলেই চারটি ছবি স্বয়ংক্রিয়ভাবে তোলা হয়।",
    "Try sending again": "আবার পাঠানোর চেষ্টা করুন",
    "Not now": "এখন নয়",
    "{0} of {1} earned": "{1}-এর মধ্যে {0} আয় হয়েছে",
    "Click Ads": "ক্লিক বিজ্ঞাপন",
    "Total earning": "মোট আয়",
    "Come back in": "ফিরে আসুন",
    "You won": "আপনি জিতেছেন",
    "No ads right now": "এখন কোনো বিজ্ঞাপন নেই",
    "Wait": "অপেক্ষা করুন",
    "Provider:": "প্রোভাইডার:",
    "Category:": "বিভাগ:",
    "Game": "গেম",
    "Rewards": "পুরস্কার",
    "Start Offer": "অফার শুরু করুন",
    "Your withdrawal is waiting for face verification. Please complete the scan.": "আপনার উত্তোলন ফেস যাচাইকরণের অপেক্ষায় আছে। অনুগ্রহ করে স্ক্যান সম্পূর্ণ করুন।",
    "Minimum withdrawal {0}.": "সর্বনিম্ন উত্তোলন {0}।",
    "Your withdrawal needs a quick face scan before it can be sent. It only takes a moment.": "উত্তোলন পাঠানোর আগে ছোট ফেস স্ক্যান প্রয়োজন। মাত্র এক মুহূর্ত লাগবে।",
    "Verify now": "এখনই যাচাই করুন",
    "Verification under review": "যাচাইকরণ পর্যালোচনাধীন",
    "Your face scan is with the TapOne team. Your withdrawal will proceed once it is approved, usually within 24 hours.": "আপনার ফেস স্ক্যান TapOne টিমের কাছে আছে। অনুমোদিত হলেই উত্তোলন এগিয়ে যাবে, সাধারণত ২৪ ঘণ্টার মধ্যে।",
    "Amount": "পরিমাণ",
    "Every $1 you earn raises you one level. Reach a new title and its Level Reward is paid to your balance automatically.": "প্রতি $1 আয় করলে আপনি এক লেভেল উপরে যান। নতুন উপাধিতে পৌঁছালে তার লেভেল পুরস্কার স্বয়ংক্রিয়ভাবে ব্যালেন্সে যোগ হয়।",
    "You can change your username 3 times in total —": "আপনি মোট ৩ বার আপনার ব্যবহারকারীর নাম বদলাতে পারবেন —",
    "Type the code exactly as it was shared.": "কোডটি ঠিক যেভাবে শেয়ার করা হয়েছিল সেভাবেই লিখুন।",
    "PNG / JPG / WebP, under 2 MB": "PNG / JPG / WebP, 2 MB-এর কম",
    "Bring your face closer": "আপনার মুখ কাছে আনুন",
    "Slowly turn your head left": "ধীরে ধীরে মাথা বামে ঘোরান",
    "Slowly turn your head right": "ধীরে ধীরে মাথা ডানে ঘোরান",
    "Slowly tilt your head up": "ধীরে ধীরে মাথা উপরে তুলুন",
    "Slowly tilt your head down": "ধীরে ধীরে মাথা নিচে নামান",
    "Move a little closer.": "আরেকটু কাছে আসুন।",
    "Withdrawal rejected": "উত্তোলন প্রত্যাখ্যান হয়েছে",
    "Proof rejected": "প্রমাণ প্রত্যাখ্যান হয়েছে",
    "Identity verified": "পরিচয় যাচাই হয়েছে",
    "Identity verification rejected": "পরিচয় যাচাইকরণ প্রত্যাখ্যান হয়েছে",
  },
};

/** Translate one English string into `lang`. English returns the
 *  string itself; a key missing from a language falls back to
 *  English, so a dictionary gap can never blank the UI. */
export function t(lang: Lang, s: string): string {
  if (lang === "en") return s;
  return DICT[lang]?.[s] ?? s;
}

/** Translate a template with {0}, {1}… placeholders. */
export function tf(
  lang: Lang,
  template: string,
  ...args: Array<string | number>
): string {
  let out = t(lang, template);
  args.forEach((a, i) => {
    out = out.split(`{${i}}`).join(String(a));
  });
  return out;
}

/** The language of the signed-in app. The Dashboard provides it
 *  from user.language; the default is "en" so anything rendered
 *  outside the provider (the pre-login homepage, LiveFeed there)
 *  stays English. */
export const LangContext = createContext<Lang>("en");

export function useLang(): Lang {
  return useContext(LangContext);
}

/** Translate with the current language: t("Dashboard") etc. */
export function useT(): (s: string) => string {
  const lang = useLang();
  return (s: string) => t(lang, s);
}

/** Translate a {0}/{1} template with the current language. */
export function useTf(): (
  template: string,
  ...args: Array<string | number>
) => string {
  const lang = useLang();
  return (template: string, ...args: Array<string | number>) =>
    tf(lang, template, ...args);
}

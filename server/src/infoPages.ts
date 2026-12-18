// Server-rendered info pages (owner order 2026-12-18 #15): real
// /privacy /terms /faq ... pages Google can read, with clean
// title/meta/canonical. Content mirrors the footer pages in
// client/src/App.tsx (STATIC_PAGES) — keep the two in step.
// Hash routes (#/privacy etc.) keep working in the app unchanged.
export type InfoPage = { title: string; description: string; body: string[]; sections?: { heading: string; body: string[] }[] };
export const INFO_PAGES: Record<string, InfoPage> = {
 "about": {
  "title": "About Us",
  "body": [
   "TapOne is a rewards website. Members play games, complete offers and answer surveys from our partner networks, and earn real money for every completed task.",
   "Earnings are shown in your own currency, and you can cash out to the payment methods shown in your account once you reach the minimum withdrawal.",
   "New offerwalls, surveys and games are added as our partners approve them, so the catalogue keeps growing over time."
  ],
  "description": "About TapOne — a rewards website where members earn real money completing surveys, offers and games from partner networks."
 },
 "privacy": {
  "title": "Privacy Policy",
  "body": [
   "Last updated: 23 November 2026. TapOne launched on 19 November 2026. TapOne is available to users worldwide, including users in the European Union and in California, USA. This policy explains what personal data we collect, why we collect it, who we share it with, how long we keep it, and the rights you have over your data under the EU General Data Protection Regulation (GDPR) and the California Consumer Privacy Act (CCPA), as amended by the California Privacy Rights Act (CPRA). If you have any question about this policy, contact us at info@tapone.store or through Help inside your account."
  ],
  "sections": [
   {
    "heading": "1. Who we are",
    "body": [
     "TapOne is a rewards website. You can contact us about privacy at info@tapone.store or through Help inside your account.",
     "TapOne is the data controller for the personal data described in this policy. Our partner offerwalls and survey providers are separate controllers for the data they collect on their own pages, and their own privacy policies apply there."
    ]
   },
   {
    "heading": "2. What we collect",
    "body": [
     "When you sign in we store your username, email address and profile picture so we can run your account. If you sign up with email and a password, we store a scrambled (hashed) copy of your password — never the password itself. We also give you a unique Offer Token (your TapOne user ID), which is shown in your Profile.",
     "We record the IP address of your sign-in connection, and the country derived from it. Your country decides which offers, surveys, games and payment methods you see, and it cannot be changed manually.",
     "We keep a record of your earnings, withdrawals, level and check-in progress, referrals, and the messages you send us through Help, so payments can be reviewed and paid correctly.",
     "We store only the settings needed to run the site: your dark/light choice and your referral code when you arrive from an invite link.",
     "We do not collect sensitive personal information such as your precise location, health information, or government ID numbers. We do not knowingly collect personal data from children under 16; if we learn that we have, we will delete it."
    ]
   },
   {
    "heading": "3. How we use your information",
    "body": [
     "To run your account, match offers and payment methods to your country, credit your earnings, and review and pay your withdrawals.",
     "To prevent fraud: VPN and proxy connections are not allowed, and accounts using fake details, emulators or location-spoofing can be blocked.",
     "To reply to the messages you send us through Help, and to tell the TapOne team when a new user registers.",
     "To improve TapOne and to meet our payment and record-keeping duties."
    ]
   },
   {
    "heading": "4. Lawful basis for processing (GDPR)",
    "body": [
     "Consent: when you create your account you agree to this Privacy Policy and our Terms of Service, and you consent to us processing your data as described here. You can withdraw your consent at any time (see section 11).",
     "Contract: we process your account, earnings and withdrawal data because it is needed to provide the TapOne service you signed up for.",
     "Legitimate interests: we process IP address, country and completion records to prevent fraud, to pay the right person, and to keep TapOne secure.",
     "Legal obligation: we keep withdrawal and payment records for as long as needed for accounting and payment review."
    ]
   },
   {
    "heading": "5. What we share",
    "body": [
     "We do not sell your personal information, and we do not share your personal information for cross-context behavioural advertising.",
     "Partner offerwalls and survey providers receive only your TapOne user ID (your Offer Token) so that a completed offer or survey can be credited to your account. They do not receive your email address, IP address or payment details from us.",
     "When you open a partner offerwall or survey, that partner may collect data directly from you on its own pages under its own privacy policy. TapOne does not control that collection.",
     "Your payment details are shared only with the payment method you choose when you request a withdrawal, so that the payment can be sent to you.",
     "We share data with Google only to sign you in with your Google account. Your password is never shared with anyone — it is stored scrambled on our server. We do not share your data with anyone else except when the law requires it."
    ]
   },
   {
    "heading": "6. Cookies",
    "body": [
     "TapOne uses only the cookies and local storage needed to keep you signed in, remember your dark/light choice and keep your referral code when you arrive from an invite link.",
     "Partner offerwalls may set their own cookies when you open them, so completed offers can be credited to your account through the postback system.",
     "You can clear cookies in your browser at any time; you will simply need to sign in again."
    ]
   },
   {
    "heading": "7. Data retention",
    "body": [
     "We keep your account data for as long as your account is active and you keep using TapOne.",
     "Earnings and withdrawal records are kept for as long as needed to review and pay withdrawals and to keep payment records, even after an account is closed.",
     "When you ask us to delete your data, we will delete what we can and tell you about anything we must keep for payment, fraud or legal reasons."
    ]
   },
   {
    "heading": "8. Data safety",
    "body": [
     "Your data is stored on TapOne's server and is used only to run the site. Only the TapOne team can see users' full details, including IP address and country, so that payments and fraud can be checked.",
     "We take reasonable steps to protect your data, but no website can guarantee complete security. If you think your account has been misused, contact us through Help inside your account."
    ]
   },
   {
    "heading": "9. Your rights under the GDPR (EU users)",
    "body": [
     "If you are in the European Union or the United Kingdom, you have the right to ask us for a copy of your personal data, to correct data that is wrong, and to ask us to delete your data or to limit how we use it.",
     "You also have the right to receive your data in a portable form, to object to processing based on legitimate interests, and to withdraw your consent at any time. Withdrawing consent does not make past processing unlawful.",
     "You have the right to complain to your local data protection authority if you think we have handled your data unfairly.",
     "To exercise any of these rights, email info@tapone.store or send a message through Help inside your account. We will answer within one month, and we may ask you to confirm your identity from your signed-in account so we do not give your data to someone else."
    ]
   },
   {
    "heading": "10. Your rights under the CCPA and CPRA (California users)",
    "body": [
     "If you are a California resident, you have the right to know what personal information we collect about you, the categories and sources of that information, why we collect it, and who we share it with. This policy gives you that information in sections 2, 3 and 5.",
     "You have the right to ask us to delete your personal information and to correct information that is wrong, subject to the payment and fraud records described in section 7.",
     "You have the right to opt out of the sale or sharing of your personal information. TapOne does not sell your personal information and does not share it for cross-context behavioural advertising, so there is nothing to opt out of, but you can still send us an opt-out request and we will confirm it.",
     "We do not collect sensitive personal information, and we do not use or disclose sensitive personal information, so the CCPA right to limit the use of sensitive personal information does not apply.",
     "We will not discriminate against you for exercising any CCPA right. We will not charge you a different price, give you a different quality of service, or deny you TapOne because you exercised a right.",
     "To exercise any of these rights, email info@tapone.store or send a message through Help inside your account. We will verify your request from your signed-in account and answer within 45 days, as the CCPA requires. You may also use an authorised agent, who must show written permission from you."
    ]
   },
   {
    "heading": "11. Your choices and withdrawing consent",
    "body": [
     "You can change your profile picture from your Profile, and you can change your username up to 3 times in a year. Your country, flag and IP address are detected automatically from your sign-in connection and cannot be changed by you — they are visible only to the TapOne team.",
     "You can sign out at any time. If you want your account and data reviewed or deleted, contact us through Help inside your account or at info@tapone.store.",
     "You can withdraw your consent at any time by asking us to close your account. TapOne needs the data in section 2 to run your account, credit earnings and pay withdrawals, so closing your account ends the service."
    ]
   },
   {
    "heading": "12. Changes to this policy",
    "body": [
     "We may update this policy when TapOne changes or when privacy law changes. The date at the top of this page shows the latest version.",
     "If you keep using TapOne after a change, you accept the updated policy. If a change affects your rights, we will point it out on the site."
    ]
   },
   {
    "heading": "13. Contact",
    "body": [
     "For any privacy question, or to exercise any right in sections 9, 10 or 11, email info@tapone.store or send a message through Help inside your account."
    ]
   }
  ],
  "description": "TapOne Privacy Policy — what personal data we collect, why, who we share it with, and your GDPR and CCPA rights."
 },
 "terms": {
  "title": "Terms of Service",
  "body": [
   "Last updated: 23 November 2026. TapOne launched on 19 November 2026. By signing in to TapOne you agree to these terms. If you have any question, contact us at info@tapone.store or through Help inside your account."
  ],
  "sections": [
   {
    "heading": "1. What TapOne is",
    "body": [
     "TapOne is a rewards website. Members complete surveys, offers and games from our partner networks (offerwalls), and earn real money for every completed task. All amounts are shown in your own currency — there are no coins, points or other currencies.",
     "TapOne has no deposits and no gambling. You can only withdraw money you earned. There are no gift cards."
    ]
   },
   {
    "heading": "2. Your account",
    "body": [
     "One person, one account. You sign up and log in with Google, or with your email and a password. Email accounts are verified with a code sent to your email.",
     "You must give accurate details. Using an emulator or fake details to fake your location or complete offers is not allowed and leads to a blocked account.",
     "You can change your username up to 3 times in a year. Your country is detected automatically from your sign-in connection and cannot be changed."
    ]
   },
   {
    "heading": "3. How earnings work",
    "body": [
     "Offer, survey and game payouts are paid to you in your own currency.",
     "Offer payouts are credited only when our partner confirms the completion through the postback system. Reversed or fraudulent completions are removed from your balance.",
     "Level rewards and the weekly check-in bonus are credited automatically as shown in your account. When someone signs up with your invite code, you earn 8% of their first withdrawal, then 5% of every later withdrawal for life."
    ]
   },
   {
    "heading": "4. Withdrawals",
    "body": [
     "The minimum withdrawal is $5.00. Withdrawals are reviewed and paid manually by the TapOne team.",
     "Payment methods are matched to your account from your sign-in connection, so the methods you see depend on your country — for example Airtm, UPI in India, and PayPal, bank transfer, Wise, Payoneer or Binance USDT in other countries. Every method is shown with its logo.",
     "Make sure your payment details are correct — payments sent to wrong details entered by you cannot be recovered."
    ]
   },
   {
    "heading": "5. Fair use",
    "body": [
     "Do not create multiple accounts, do not complete offers for other people, and do not use bots, scripts or any other trick to fake completions. Accounts that break these rules can be blocked by the TapOne team, and unpaid earnings on a blocked account are not paid out.",
     "The TapOne team can also ban a country, in which case no account can be created from that country at all."
    ]
   },
   {
    "heading": "6. Content and availability",
    "body": [
     "Offers, surveys and games come from our partners, so availability, payouts and payment methods can change at any time. A partner may stop an offer or reverse a completion, and TapOne cannot pay for completions a partner does not confirm.",
     "TapOne is provided as-is. We do our best to keep the site running, but we are not responsible for partner offers that change or disappear."
    ]
   },
   {
    "heading": "7. Changes to these terms",
    "body": [
     "We may update these terms when TapOne changes. The date at the top of this page shows the latest version. If you keep using TapOne after a change, you accept the updated terms."
    ]
   }
  ],
  "description": "TapOne Terms of Service — how earnings, withdrawals and fair use work on TapOne."
 },
 "faq": {
  "title": "FAQ",
  "body": [
   "How do I earn?|Sign in, complete offers, surveys and games from our partners, and your earnings land in your TapOne balance in your own currency.",
   "How do I withdraw?|Reach the minimum withdrawal and request a payout to one of the payment methods shown in your account. Requests are reviewed and paid manually.",
   "Why do I see these payment methods?|Offers and payment methods are matched to your account from your sign-in connection, so what you see is picked for you automatically."
  ],
  "description": "TapOne FAQ — how to earn, how to withdraw, and why payment methods are matched to your country."
 },
 "cookies": {
  "title": "Cookie Policy",
  "body": [
   "TapOne uses only the cookies and local storage needed to keep you signed in, remember your dark/light choice and keep your referral code when you arrive from an invite link.",
   "Partner offerwalls may set their own cookies when you open them, so completed offers can be credited to your account through the postback system.",
   "We do not sell cookie data. You can clear cookies in your browser at any time; you will simply need to sign in again."
  ],
  "description": "TapOne Cookie Policy — the cookies and local storage TapOne uses and why."
 },
 "forum": {
  "title": "Forum",
  "body": [
   "TapOne members help each other every day — which surveys credit fast, which games are worth your time, and how withdrawals work in your country. This page explains where that conversation happens and how to join it."
  ],
  "sections": [
   {
    "heading": "Live Chat — talk with members",
    "body": [
     "Sign in, open Help, and tap Live Chat at the top. It is a shared room where members ask questions, share tips and celebrate withdrawals together. Be kind, keep it clean, and never share your password, payment details or Offer Token with anyone in chat — the TapOne team will never ask for them there."
    ]
   },
   {
    "heading": "Help — talk with the TapOne team",
    "body": [
     "For anything about your own account — a missing credit, a withdrawal question, a blocked offer — use Help inside your account. Send your message with a screenshot and your Offer Token (it is in your Profile), and the team replies to your email.",
     "No account yet? Use the Support link in the footer of this page — anyone can write to us there, no sign-in needed."
    ]
   },
   {
    "heading": "Community rules",
    "body": [
     "One person, one account. No spam, no referral links in chat, no fake screenshots, and no asking other members for money. Members who break these rules can be removed from chat or blocked, so the room stays useful for everyone."
    ]
   }
  ],
  "description": "TapOne Forum — Live Chat with members, Help from the TapOne team, and community rules."
 },
 "testimonials": {
  "title": "Testimonials",
  "body": [
   "We do not publish made-up reviews. TapOne launched on 19 November 2026, and real member stories will appear here only when members share them with us and agree to be named. Until then, this page explains how proof works on TapOne — and how you can share yours."
  ],
  "sections": [
   {
    "heading": "Proof Rewards — get rewarded for real proof",
    "body": [
     "Inside your account, the Redeem Code section has Proof Rewards: follow TapOne on Facebook, or leave an honest review of TapOne on Trustpilot, then send a screenshot as proof. The team checks every screenshot by hand, and approved proof is rewarded straight into your balance.",
     "Only honest reviews count. Write what your real experience was — good or bad. Fake, copied or paid-for praise is rejected, because trust is worth more than a star rating."
    ]
   },
   {
    "heading": "How to share your story",
    "body": [
     "Received your first withdrawal? Send us a message through Help inside your account with a screenshot of the payment and one or two lines about your experience. If we publish it here, we will use only your username and country — never your email or payment details — and only with your permission."
    ]
   },
   {
    "heading": "Check us yourself",
    "body": [
     "You do not have to take our word for anything: the Live Cashout section shows recent real withdrawals, the minimum withdrawal is {0}, and every earning lands in your balance where you can see it in History before you ever cash out."
    ]
   }
  ],
  "description": "TapOne Testimonials — how real member proof works on TapOne. No made-up reviews."
 },
 "careers": {
  "title": "Careers",
  "body": [
   "TapOne is a small, founder-run team, and there are no open jobs right now. This page is honest about that — and about the kind of people we will look for when roles open."
  ],
  "sections": [
   {
    "heading": "No open roles today",
    "body": [
     "We are not hiring at the moment, and we never charge anyone a fee to apply for a job. If someone offers you a TapOne job for money, it is not us — report it through Support."
    ]
   },
   {
    "heading": "Roles we expect to open first",
    "body": [
     "As TapOne grows, the first roles will be a logo and brand designer, a video editor for short social videos, and support help for member messages. Good work, honesty with members, and fast replies matter more to us than a long CV."
    ]
   },
   {
    "heading": "Introduce yourself anyway",
    "body": [
     "If you design logos or edit videos and want to be considered when a role opens, write to info@tapone.store with two or three samples of your real work. We read every message, and we will reply when there is a real opening that fits."
    ]
   }
  ],
  "description": "TapOne Careers — no open roles today, and the roles we expect to open first."
 },
 "contact": {
  "title": "Contact Us",
  "body": [
   "The fastest way to reach us is the Help option inside your account — messages go straight to the TapOne team and your reply will be sent to your email by TapOne.",
   "Sign in, open Help from the menu, and send your message. We usually reply within a couple of days."
  ],
  "description": "Contact TapOne — reach the team through Help inside your account or the public Support form."
 }
};

const esc = (s: string) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const para = (s: string) => {
  const text = s.replace("{0}", "$5.00");
  const bar = text.indexOf("|");
  if (bar > 0 && bar < 80) return `<h2>${esc(text.slice(0, bar))}</h2><p>${esc(text.slice(bar + 1))}</p>`;
  return `<p>${esc(text)}</p>`;
};
export function renderInfoPage(slug: string): string | null {
  const page = INFO_PAGES[slug];
  if (!page) return null;
  const url = `https://www.tapone.store/${slug}`;
  const links = Object.entries(INFO_PAGES).map(([s, p]) => `<a href="/${s}">${esc(p.title)}</a>`).join(" · ");
  const sections = (page.sections ?? []).map((sec) => `<h2>${esc(sec.heading)}</h2>` + sec.body.map(para).join("")).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(page.title)} — TapOne</title><meta name="description" content="${esc(page.description)}"><link rel="canonical" href="${url}"><meta property="og:type" content="website"><meta property="og:site_name" content="TapOne"><meta property="og:title" content="${esc(page.title)} — TapOne"><meta property="og:description" content="${esc(page.description)}"><meta property="og:url" content="${url}"><meta property="og:image" content="https://www.tapone.store/og-image.png?v=2"><link rel="icon" type="image/x-icon" href="/favicon.ico"><style>body{font-family:system-ui,Arial,sans-serif;color:#1a1a1a;background:#fffbf8;margin:0;line-height:1.65}main{max-width:760px;margin:0 auto;padding:24px 20px 48px}h1{font-size:32px;line-height:1.2}h2{font-size:20px;margin-top:28px}a{color:#e8761a}header,footer{max-width:760px;margin:0 auto;padding:16px 20px}.brand{font-weight:800;font-size:22px;color:#1a1a1a;text-decoration:none}.brand span{color:#ff8d32}footer{font-size:14px;color:#666}</style></head><body><header><a class="brand" href="/">Tap<span>One</span></a></header><main><h1>${esc(page.title)}</h1>${page.body.map(para).join("")}${sections}<p><a href="/">Open TapOne</a></p></main><footer>${links}<p>© TapOne · info@tapone.store</p></footer></body></html>`;
}

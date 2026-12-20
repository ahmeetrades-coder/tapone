// Server-rendered info pages (owner order 2026-12-18 #15): real
// /privacy /terms /faq ... pages Google can read, with clean
// title/meta/canonical. Page text ek hi jagah hai —
// ./staticContent.ts (Nayi17), jo client ke footer pages bhi
// parhtay hain; yahan sirf har page ki meta description apni hai.
// Hash routes (#/privacy etc.) keep working in the app unchanged.
import { STATIC_PAGES } from "./staticContent";
export type InfoPage = { title: string; description: string; body: string[]; sections?: { heading: string; body: string[] }[] };
const INFO_PAGE_DESCRIPTIONS: Record<string, string> = {
  about: "About TapOne — a rewards website where members earn real money completing surveys, offers and games from partner networks.",
  privacy: "TapOne Privacy Policy — what personal data we collect, why, who we share it with, and your GDPR and CCPA rights.",
  terms: "TapOne Terms of Service — how earnings, withdrawals and fair use work on TapOne.",
  faq: "TapOne FAQ — how to earn, how to withdraw, and why payment methods are matched to your country.",
  cookies: "TapOne Cookie Policy — the cookies and local storage TapOne uses and why.",
  forum: "TapOne Forum — Live Chat with members, Help from the TapOne team, and community rules.",
  testimonials: "TapOne Testimonials — how real member proof works on TapOne. No made-up reviews.",
  careers: "TapOne Careers — no open roles today, and the roles we expect to open first.",
  contact: "Contact TapOne — reach the team through Help inside your account or the public Support form.",
};
export const INFO_PAGES: Record<string, InfoPage> = Object.fromEntries(
  Object.entries(STATIC_PAGES).map(([slug, page]) => [
    slug,
    { ...page, description: INFO_PAGE_DESCRIPTIONS[slug] ?? "" },
  ]),
);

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
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(page.title)} — TapOne</title><meta name="description" content="${esc(page.description)}"><link rel="canonical" href="${url}"><meta property="og:type" content="website"><meta property="og:site_name" content="TapOne"><meta property="og:title" content="${esc(page.title)} — TapOne"><meta property="og:description" content="${esc(page.description)}"><meta property="og:url" content="${url}"><meta property="og:image" content="https://www.tapone.store/og-image.png?v=2"><link rel="icon" type="image/x-icon" href="/favicon.ico"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&family=Sora:wght@600;700;800&display=swap"><style>body{font-family:Manrope,system-ui,Arial,sans-serif;color:#1a1a1a;background:#fffbf8;margin:0;line-height:1.65}main{max-width:760px;margin:0 auto;padding:24px 20px 48px}h1{font-size:32px;line-height:1.2}h2{font-size:20px;margin-top:28px}a{color:#e8761a}header,footer{max-width:760px;margin:0 auto;padding:16px 20px}.brand{font-weight:800;font-size:22px;color:#1a1a1a;text-decoration:none}.brand span{color:#ff8d32}footer{font-size:14px;color:#666}</style></head><body><header><a class="brand" href="/">Tap<span>One</span></a></header><main><h1>${esc(page.title)}</h1>${page.body.map(para).join("")}${sections}<p><a href="/">Open TapOne</a></p></main><footer>${links}<p>© TapOne · info@tapone.store</p></footer></body></html>`;
}

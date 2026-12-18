// Fix1031 #20: Live Chat polling halka — look bilkul same.
// Chat khula + baat chal rahi ho to base interval (user 5s,
// Admin 15s) waisa hi; nayi message na aaye to interval barhta
// jata hai (base -> 2x -> 4x -> 6x, zyada se zyada 30s/90s cap
// base ke hisaab se), error par 30s, aur band/hidden tab par
// polling bilkul nahi (false). Message bhejne par client pehle
// ki tarah foran invalidate karta hai, aur tab wapis dikhne par
// React Query khud refetch karta hai — is liye susti mehsoos
// nahi hoti, sirf khaali polls kam hote hain.
export function chatPollIntervalMs(args: {
  open: boolean;
  hidden: boolean;
  error: boolean;
  /** Aakhri nayi message aaye kitni dair hui (ms). */
  idleMs: number;
  baseMs: number;
}): number | false {
  if (!args.open || args.hidden) return false;
  if (args.error) return 30_000;
  const idle = Math.max(0, args.idleMs);
  if (idle < 30_000) return args.baseMs;
  if (idle < 120_000) return args.baseMs * 2;
  if (idle < 300_000) return args.baseMs * 4;
  return args.baseMs * 6;
}

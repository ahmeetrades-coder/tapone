# TapOne — Server Transfer / Bara Server Checklist

Owner ke liye plain checklist (2026-12-18). Poori website + saara
data (users, paisa, history, photos, Admin settings, helper team)
ek hi encrypted backup file mein aata hai. Naye server par wahi
file restore karne se sab waisa ka waisa wapis aa jata hai —
kuch haath se dobara nahi banana padta.

## Sab se zaroori cheez pehle

- **TAPONE_SECRET_ENCRYPTION_KEY ki safe copy** apne paas alag
  rakhein (password manager / kagaz par ghar mein). Backup file
  isi key se khulti hai. Key kho gayi to backup nahi khulega,
  aur partner secrets bhi nahi khulenge. Key kabhi chat/email
  mein na bhejein.

## Transfer ke steps (naya server)

1. Purane server par Admin → Settings → **Download backup**
   (`.zip.enc` file). Ye file apne paas safe rakhein.
2. Naye server par yehi code lagayein (GitHub repo se), Bun
   install, phir server start karein. Pehli dafa khaali database
   khud ban jata hai.
3. Naye server par ye env vars lagayein. **Yahan sirf naam
   hain, value kabhi is file/chat mein nahi** — values purane
   server ke env se seedha naye server ke env mein copy karein.
   Jo naam purane server par set hi nahi tha, woh naye par bhi
   na lagayein (default chalega):
   - Lazmi / host walay: `DATABASE_PATH` (persistent disk par),
     `PORT`, `HOST`, `CLIENT_DIR` (sirf agar client build ki
     jagah aam se alag ho)
   - Secret walay (value kabhi kahin likh kar na bhejein):
     `TAPONE_SECRET_ENCRYPTION_KEY` (**wahi purani key**, upar
     dekhein), `TAPONE_SECRET_ENCRYPTION_KEY_OLD` (sirf key
     badli ho to purani key, purana backup kholne ke liye),
     `RESEND_API_KEY`, `EMAIL_FALLBACK_API_URL`,
     `EMAIL_FALLBACK_API_KEY`, `CLOUDFLARE_ORIGIN_SECRET`,
     `PROXYCHECK_API_KEY` (optional, VPN check ki free limit
     barhata hai)
   - `ADMIN_PASSWORD` — sirf pehli setup/restore login ke liye;
     asal Admin password database mein hai aur backup ke saath
     aata hai. **Restore ho jaye to ye env hata dein**, server
     par para na rahe.
   - Site/email pehchan (domain ya inbox badla ho tabhi):
     `TAPONE_SITE_URL`, `TAPONE_EMAIL_LOGO_URL`,
     `TAPONE_MAIL_FROM_NAME`, `TAPONE_MAIL_FROM_EMAIL`,
     `HELP_EMAIL`, `RESEND_API_URL`
   - Bahar ki service ke pate (koi service apna pata badle
     tabhi): `FX_RATES_URL`, `GEO_IP_URL_BASE`,
     `SOCIAL_ICON_CDN_BASE`, `GEMIAD_OFFERS_URL`,
     `PUBSCALE_OFFERS_URL`, `THEOREMREACH_API_BASE`,
     `CPX_OFFERS_URL`, `PROXYCHECK_API_BASE`
   - Chalane ki settings (optional): `TAPONE_BACKUP_DIR`
     (rozana backup ki jagah), `TAPONE_BACKUP_MIRROR_DIR`
     (backup ki doosri copy ki jagah — asal offsite tabhi jab ye
     folder alag disk/service par ho), `TAPONE_DISK_QUOTA_BYTES` (host
     disk quota de to uski hadd, usage warning usi se sach
     bolegi), `TAPONE_EMAIL_DAILY_QUOTA`,
     `TRUST_CLOUDFLARE_HEADERS` (sirf khaas host surat mein)
   - Safai ki muddat, dinon mein (optional, default theek hain):
     `TAPONE_EMAIL_CODE_RETENTION_DAYS`,
     `TAPONE_ADMIN_NOTICE_RETENTION_DAYS`,
     `TAPONE_BELL_RETENTION_DAYS`, `TAPONE_HELP_RETENTION_DAYS`,
     `TAPONE_EMAIL_RECORD_RETENTION_DAYS`,
     `TAPONE_CHAT_REPORT_RETENTION_DAYS`,
     `TAPONE_FACE_PHOTO_RETENTION_DAYS` (decided face scan ki
     photo kitne din baad auto-delete, default 90)
4. Naye server ke Admin mein login karke **Restore backup** se
   wahi `.zip.enc` file dein, phir ek dafa restart/redeploy
   karein. Users, balance, history, photos, settings, helper
   team — sab wapis.
5. Domain/Cloudflare: DNS naye server ki taraf karein.
   Cloudflare mein origin-secret Transform Rule dobara check
   karein (header `x-tapone-origin-secret`, value wahi jo
   `CLOUDFLARE_ORIGIN_SECRET` mein hai). Root → www redirect
   rule bhi check karein.
6. Email: Resend mein domain verified rakhein (SPF/DKIM DNS
   records Cloudflare mein), ImprovMX ke MX records bhi waisay
   hi rakhein taake info@tapone.store par mail aati rahe.
7. Offerwalls (GemiAd, PubScale, TheoremReach, aage jo bhi):
   har partner panel mein postback/callback URL check karein —
   domain wahi raha to kuch badalna nahi; domain badla to naya
   URL har panel mein lagayein. Secrets Admin mein hi rehte
   hain, backup ke saath aa jate hain.
8. Adsterra: smartlink Admin → Click Ads mein saved hai, backup
   ke saath aata hai. Domain badla ho to Adsterra panel mein
   site dobara verify karein.
9. Keep-alive: free server sota hai to 5-minute wala visit
   naye address par lagayein. Bara (paid) server sota nahi,
   phir iski zaroorat nahi.
10. Aakhir mein khud check karein: homepage, apna login, Admin
    login + authenticator, ek test user ka balance/history,
    ek photo/avatar, withdrawal list. Sab theek ho tab purana
    server band karein.

## Bara backup (512MB se bara) — parts

- Backup 512MB se bara ho to Admin Backup mein parts ki list
  aati hai (har part ~128MB). Saaray parts download karein,
  ek bhi reh gaya to restore nahi hoga.
- Restore mein saaray part files ek saath select karein;
  order ki fikar nahi, system khud jod leta hai.
- Transfer se pehle Admin Overview ki checklist parhein aur
  Maintenance mode ON karein: paisa wala kaam line mein
  rukega (user ko saaf message), gum nahi hoga. Transfer
  ke baad Maintenance OFF karna na bhoolein.
- Encryption key wahi purani wali naye server par lazmi hai;
  key badli ho to purani key TAPONE_SECRET_ENCRYPTION_KEY_OLD
  mein rakhein taake purana backup khul jaye.

## App (Play Store / App Store / Microsoft Store) baad mein

- Website ka backend pehle se app-ready hai: saari actions ek
  hi API (`POST /actions`, action ka naam + args) se chalti
  hain aur login token se hota hai — app wahi API istemal
  karegi, naya backend nahi banana padega.
- PWA manifest complete hai (#74): 192 + 512 + maskable 512
  icons, id/lang/categories — phone par "Install app" /
  home-screen icon chal sakta hai.
- Store tayyari: account delete Profile mein hai (ek mahina
  wala owner-control flow), privacy policy alag asal page par
  hai (/privacy), terms/FAQ bhi. Asli app abhi nahi banana —
  jab banayein to pehle store ki rewards-app policy dobara
  parhein, kyunke paisa dene wali apps par sakht check hota hai.
- Store app jab banayenge to yehi website/API wrap hogi;
  data aur users ek hi rahenge, alag copy nahi hogi.

## Scale ki sachhi hadd

- Bari list page-by-page aati hai aur paisa/history/search
  indexed hain, lekin koi pakki user-taadad ki guarantee nahi
  hai — asal hadd server ki taqat aur ek waqt mein online log
  hain, registered taadad akeli kuch nahi kehti.
- **Free server ki CPU/RAM asal hadd hai**, code nahi. Users
  aur earning barhne par bara server lena hoga — upar wale
  steps se transfer asaani se ho jayega, data loss nahi hoga.
- Ek hi server + SQLite tab tak theek hai jab tak ek waqt mein
  hazaron log online na hon. Us se aage bara server, phir
  zaroorat pade to database alag machine par — ye bhi isi
  backup/restore se hoga.

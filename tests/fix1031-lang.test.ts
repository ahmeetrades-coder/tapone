// Problems 23-25 (owner order 2026-12-18): login errors, withdrawal
// payment labels, password-change + face-scan errors/instructions
// in every language. Machine-drafted translations; parity, no
// blanks, no English-identical values, placeholders kept, Roman
// Urdu Latin letters only.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DICT, t, type Lang } from "../client/src/i18n";
import { FULL_DICT_LOADERS } from "../client/src/worldFull/index";
import { PRELOGIN_KEYS } from "../client/src/preLoginKeys";
import { loadPreLoginFull, PRELOGIN_FULL_LANGS } from "../client/src/preLoginFull/index";

const PRE = [
  "Forgot password?", "Back", "Check your inbox or spam folder.",
  "Enter the reset code sent to {0} and choose a new password.",
  "Enter the 6-digit code sent to {0}.",
  "Enter the email of your account. If it uses email sign-in, a reset code will be sent.",
  "We sent a 6-digit code to {0} — enter it below to activate your account.",
  "Google sign-in is being set up — please check back shortly.",
  "New signups are paused right now. Existing users can still sign in.",
  "Wrong email or password.",
  "Wrong or expired code — check the code in your email, or request a new one.",
  "A code was just sent — please wait a minute before asking again.",
  "This username is already taken — please choose another.",
  "This password is too common. Choose a different password.",
  "Username can be at most 40 characters.",
  "Username can only use letters, numbers, spaces, dots, dashes and underscores — no emoji or symbols.",
  "This username is reserved — please choose another.",
  "Too many attempts — please try again later.",
  "Too many wrong attempts — try again in 15 minutes.",
  "Could not create your account.",
  "No account for this email — sign up first.",
  "This email does not use email sign-in.",
  "No email account for this address.",
  "Google sign-in could not be verified. Try again.",
  "Google did not return an email address.",
];
const SIGN = [
  "Account holder name", "Easypaisa mobile number", "JazzCash mobile number",
  "Bank name", "Account number / IBAN", "Routing number", "Account number",
  "PayPal email", "Binance USDT address / UID", "Wise email", "Payoneer email",
  "UPI ID", "Account details", "Bank Transfer", "Bank Transfer (ACH)",
  "Current password is wrong.",
  "New password must be different from the current password.",
  "Google accounts have no TapOne password to change.",
  "Password changed elsewhere — sign in again and retry.",
  "Enter your current password.",
  "Face detection could not load. Please check your connection and try again.",
  "Camera is not available on this device or browser. Please allow camera access and try again.",
  "This scan has expired — please do a fresh face scan.",
  "This scan has expired — please start the face scan again.",
  "Could not verify this step — please try again.",
  "Please follow the scan steps in order.",
  "Please do each movement slowly.",
  "Face not found clearly — centre your face in the circle.",
  "Bring your face closer to the camera.",
  "Please do the movement fully, then hold still.",
  "Photo could not be captured — please try this step again.",
  "Please do a fresh movement for this step.",
  "The face changed during the scan — please start again.",
  "This scan could not be verified — please do a fresh face scan.",
  "This photo was already used — please do a fresh face scan.",
  "That image is too large — please pick a smaller photo.",
  "This username is already taken — please choose another.",
  "Username can only use letters, numbers, spaces, dots, dashes and underscores — no emoji or symbols.",
];
const ARABIC_SCRIPT = /[؀-ۿݐ-ݿ]/;

describe("fix1031 problems 23-25 language", () => {
  test("23: login lines in PRELOGIN_KEYS + all 78 pre-login dicts", async () => {
    for (const k of PRE) expect(PRELOGIN_KEYS, k).toContain(k);
    expect(PRELOGIN_FULL_LANGS.length).toBe(78);
    for (const lang of PRELOGIN_FULL_LANGS) {
      const dict = await loadPreLoginFull(lang);
      expect(dict, lang).not.toBeNull();
      for (const k of PRE) {
        const v = dict![k];
        expect(v?.trim().length, `${lang}: ${k}`).toBeGreaterThan(0);
        expect(v, `${lang} untranslated: ${k}`).not.toBe(k);
        expect(v!.includes("{0}"), `${lang}: ${k}`).toBe(k.includes("{0}"));
      }
      if (lang === "ur-Latn")
        for (const k of PRE) expect(ARABIC_SCRIPT.test(dict![k]!), k).toBe(false);
    }
  });

  test("24+25: labels/password/face keys in all 78 signed-in dicts", async () => {
    const dicts: Record<string, Record<string, string>> = {};
    for (const lang of Object.keys(DICT)) dicts[lang] = DICT[lang as Lang]!;
    for (const [lang, load] of Object.entries(FULL_DICT_LOADERS))
      dicts[lang] = (await load()).default;
    expect(Object.keys(dicts).length).toBe(78);
    for (const [lang, dict] of Object.entries(dicts)) {
      for (const k of SIGN) {
        const v = dict[k];
        expect(v?.trim().length, `${lang}: ${k}`).toBeGreaterThan(0);
        expect(v, `${lang} untranslated: ${k}`).not.toBe(k);
      }
    }
    for (const k of SIGN)
      expect(ARABIC_SCRIPT.test(dicts["ur-Latn"]![k]!), k).toBe(false);
  });

  test("server errors translate at display time, label inside too", () => {
    const fill = t("hi", "Please fill in: Account holder name.");
    expect(fill).not.toContain("Account holder name");
    expect(fill).toContain(DICT["hi"]!["Account holder name"]!);
    expect(t("ur-Latn", "Current password is wrong.")).toBe(
      DICT["ur-Latn"]!["Current password is wrong."]!,
    );
    expect(t("hi", "This scan has expired — please do a fresh face scan.")).not.toBe(
      "This scan has expired — please do a fresh face scan.",
    );
    expect(t("ur-Latn", "Easypaisa mobile number")).not.toBe("Easypaisa mobile number");
  });

  test("display wiring: no raw login/label/face lines left", () => {
    const app = readFileSync("client/src/App.tsx", "utf8");
    expect(app).toContain('tp(lang, "Forgot password?")');
    expect(app).toContain('tp(lang, "Check your inbox or spam folder.")');
    expect(app).not.toContain("`Enter the reset code sent to ${codeEmail}");
    expect(app).not.toContain("`We sent a 6-digit code to ${emailAddr");
    const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
    expect(dash).toContain("{t(field.label)}");
    expect(dash).toContain("{t(m.label)}");
    expect(dash).toContain('tf("Please fill in: {0}", t(field.label))');
    expect(dash).toContain("{t(cameraError)}");
    expect(dash).toContain('setPasswordError(t("Enter your current password."))');
  });
});

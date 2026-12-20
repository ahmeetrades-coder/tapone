import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";
import { FlagBadge, FlagImg, Icons, MethodLogo, Money, PasswordInput, SafeImage, SkipLink, applyThemeMode, fmt, fmtSigned, fmtDate, fmtDateTime, fmtIn, fmtMillicents, fromDisplayAmount, getDisplayMoney, getThemeMode, isAuthError, letterAvatarBg, moneyFitClass, resetDisplayMoney, setDisplayLocale, setDisplayMoney, fmtNumber, fmtPadded, currencyNameFor, languageNameFor, getDisplayLocale, useCopyFeedback, useEscapeClose, useFocusTrap, useMenuKeyboard, responsiveSrcSet, type LetterAvatar } from "./lib"; import { LiveCashoutTab, fmtTimeAgo } from "./LiveFeed";
import {
  LANGUAGE_META,
  LangContext,
  normalizeLang,
  dirForLang,
  t as translate,
  useFullDict,
  useLang,
  useT,
  useTf,
  type Lang,
} from "./i18n";
import { contestUnlockProgress, isContestUnlocked } from "./contestGate";
import { chatPollIntervalMs } from "./chatPoll";
import { homeVisible, normalizeSiteControls, tabLabel, tabVisible, type SiteControls } from "./siteControls";
import { Gate, setVisibilityControls } from "./visibility";
import { fileToBase64 } from "@hatch/space-sdk/client";
import {
  checkFaceStep,
  computeBaseline,
  isHoldComplete,
  isTooDark,
  measureFacePose,
  sampleVideoBrightness,
  type FacePose,
  type PoseBaseline,
} from "./facePose";
import { FooterThemePill, Wordmark } from "./App";
import { disarmClickAds, ensureClickAdsArmed, getClickAdsConfig, getClickAdsPopSignalAtMs, getClickAdsScriptStatus, hideClickAdsOverlay, isClickAdsScriptSpent, markClickAdsScriptSpent, noteClickAdsPopSignal, rearmClickAdsScript, setClickAdsOverlayTapHandler, syncClickAdsOverlay } from "./clickAds";
import gemBlockPuzzleClean from "./assets/gem-block-puzzle-clean.webp";
import affiliateContestIcon from "./assets/affiliate-contest-icon.png";
import surveysPartnersIcon from "./assets/surveys-partners-icon.png";

const FIELDS = actionFields<typeof Actions>();

export type DashboardTab =
  | "dashboard"
  | "offers"
  | "surveys"
  | "playtime"
  | "partners"
  | "click-ads"
  | "level"
  | "cashout"
  | "contest"
  | "affiliate-contest"
  | "withdraw"
  | "invite"
    | "history"
  | "profile"
  | "help"
  | "contact";

const TABS: { id: DashboardTab; label: string; icon: (c?: string) => ReactNode }[] = [
  { id: "dashboard", label: "Dashboard", icon: Icons.home },
  { id: "offers", label: "Offers", icon: Icons.grid },
  { id: "surveys", label: "Surveys", icon: Icons.survey },
  { id: "playtime", label: "Games", icon: Icons.game },
  { id: "partners", label: "Surveys partners", icon: (c?: string) => <SafeImage src={surveysPartnersIcon} alt="" fallbackText="Surveys partners" className={`${c ?? ""} object-contain`} /> },
  { id: "click-ads", label: "Click Ads", icon: Icons.play },
  { id: "level", label: "Level & Privilege", icon: Icons.chart },
  { id: "cashout", label: "Live Cashout", icon: Icons.clock },
  { id: "contest", label: "Daily Contest", icon: Icons.trophy },
  { id: "affiliate-contest", label: "Affiliate Contest", icon: (c?: string) => <SafeImage src={affiliateContestIcon} alt="" fallbackText="Affiliate Contest" className={`${c ?? ""} object-contain`} /> },
  { id: "withdraw", label: "Withdraw", icon: Icons.wallet },
  { id: "invite", label: "Invite Friends", icon: Icons.users },
  { id: "history", label: "History", icon: Icons.history },
  { id: "profile", label: "Profile", icon: Icons.user },
  { id: "help", label: "Help", icon: Icons.mail },
  { id: "contact", label: "Redeem Code", icon: Icons.gift },
];

// Retest #5: dashboard tab lives in the URL (#/app/<tab>) so Back /
// Forward move between tabs and a tab link can be shared/bookmarked.
export function tabFromHash(hash: string): DashboardTab | null {
  if (hash === "#/app" || hash === "#/app/") return "dashboard";
  const m = /^#\/app\/([a-z-]+)$/.exec(hash);
  return m && TABS.some((t) => t.id === m[1]) ? (m[1] as DashboardTab) : null;
}

type MeData = ApiResponse<typeof api, "getMe">;
type User = MeData["user"];

const MONEY_BACK_REASON_LABELS: Record<string, string> = {
  illegal_activity: "Illegal activity",
  multiple_accounts: "Multiple accounts",
  partner_refund: "Partner refund",
  wrong_credit: "Wrong credit",
  duplicate_credit: "Duplicate credit",
  fake_activity: "Fake activity",
  policy_violation: "Policy violation",
  other_reason: "Other reason",
};
const KIND_LABELS: Record<string, string> = {
  offer_credit: "Offer earning",
  affiliate_earning: "Affiliate commission",
  affiliate_spending: "Affiliate spending commission",
  withdrawal_hold: "Withdrawal requested",
  withdrawal_refund: "Withdrawal refund",
  withdrawal_approved: "Withdrawal approved",
  withdrawal_rejected: "Withdrawal rejected",
  admin_adjust: "Adjustment",
  checkin_bonus: "Check-in bonus",
  contest_prize: "Daily contest prize",
  affiliate_contest_prize: "Affiliate Contest prize",
  level_reward: "Level reward",
  redeem_code: "Redeem code reward",
  proof_reward: "Proof reward",
  proof_rejected: "Proof rejected",
  welcome_bonus: "Welcome bonus",
  face_verification: "Identity verified",
  face_verification_rejected: "Identity verification rejected",
};

// Face verification scan screen (owner order 2026-12-02): TapOne's own
// camera capture — NO third-party face-scan service and NO automatic
// face-match verdict. A round-circle overlay guides the user: bring
// the face closer, then turn left, right, up, down. Each step advances
// ONLY when the real head movement is measured live from the camera
// (on-device MediaPipe Face Landmarker — no video is sent anywhere
// for the check; see facePose.ts). There is NO timer advance: if the
// movement is not done, the step waits. FACE-ONLY (owner order
// 2026-12-02 ~02:42 PST): anything other than the user's own live
// face — an object, a photo held up, no face at all — never advances
// a step, because no face landmarks means no step check can pass.
// LIGHTING (same order): while the face is too dark to see clearly,
// the screen says to move somewhere brighter and nothing advances
// until the light is good again (frame luminance check, facePose.ts).
// One photo is captured at the end of EACH direction step (left,
// right, up, down — the closer step takes no photo) and all four are
// sent together at the end.
// The owner reviews the four pictures in Admin and decides; the user
// sees a blue tick + "review within 24 hours" right after sending.
// There is no photo-upload option — only the camera face scan.
// If the camera cannot start, the user can only retry "Start face scan".
const FACE_SCAN_STEPS = [
  "Bring your face closer",
  "Slowly turn your head left",
  "Slowly turn your head right",
  "Slowly tilt your head up",
  "Slowly tilt your head down",
] as const;
// #19 server challenge: direction order is random per scan
// (closer first); prompts follow the server order, same circle.
const FACE_STEP_PROMPTS: Record<string, string> = {
  closer: FACE_SCAN_STEPS[0],
  left: FACE_SCAN_STEPS[1],
  right: FACE_SCAN_STEPS[2],
  up: FACE_SCAN_STEPS[3],
  down: FACE_SCAN_STEPS[4],
};
const FACE_KEY_LANDMARKS = [1, 10, 33, 61, 133, 152, 172, 234, 263, 291, 362, 397, 454];
type FaceStepId = "closer" | "left" | "right" | "up" | "down";

// On-device face detection for the liveness check (MediaPipe Face
// Landmarker). Loaded at runtime from the MediaPipe CDN — NO new npm
// dependency, nothing is bundled. The check runs ON THE PHONE ITSELF:
// no video is sent anywhere for it. Only the four still photos are
// sent to TapOne Admin at the end, exactly as before, and the verdict
// stays the owner's manual Admin review — there is no automatic
// face-match verdict. The model is cached after the first load, so a
// retry does not download it again. If the model cannot load (no
// connection, CDN blocked), the scan shows an error + retry and NEVER
// advances a step.
type FaceLandmarkerLike = {
  detectForVideo: (
    video: HTMLVideoElement,
    timestamp: number,
  ) => { faceLandmarks?: Array<Array<{ x: number; y: number; z?: number }>> };
  close: () => void;
};

type TasksVisionModule = {
  FilesetResolver: {
    forVisionTasks: (wasmPath: string) => Promise<unknown>;
  };
  FaceLandmarker: {
    createFromOptions: (
      vision: unknown,
      options: Record<string, unknown>,
    ) => Promise<FaceLandmarkerLike>;
  };
};

let cachedLandmarker: FaceLandmarkerLike | null = null;
let landmarkerLoading: Promise<FaceLandmarkerLike> | null = null;

async function loadFaceLandmarker(): Promise<FaceLandmarkerLike> {
  if (cachedLandmarker) return cachedLandmarker;
  if (landmarkerLoading) return landmarkerLoading;
  landmarkerLoading = (async () => {
    // The URLs are built at runtime (not a static import) so the
    // bundler leaves them alone — the phone's browser fetches them
    // on demand.
    const cdnBase = ["https://cdn.jsdelivr.net", "npm/@mediapipe/tasks-vision@0.10.14"].join("/");
    const tasksVision = (await import([cdnBase, "vision_bundle.mjs"].join("/"))) as unknown as TasksVisionModule;
    const wasmPath = [cdnBase, "wasm"].join("/");
    const modelPath =
      "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
    const vision = await tasksVision.FilesetResolver.forVisionTasks(wasmPath);
    const options = (delegate: string) => ({
      baseOptions: { modelAssetPath: modelPath, delegate },
      runningMode: "VIDEO",
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    try {
      cachedLandmarker = await tasksVision.FaceLandmarker.createFromOptions(vision, options("GPU"));
    } catch {
      // Some phones/browsers cannot run the GPU delegate — CPU works
      // everywhere, just a little slower.
      cachedLandmarker = await tasksVision.FaceLandmarker.createFromOptions(vision, options("CPU"));
    }
    return cachedLandmarker;
  })();
  try {
    return await landmarkerLoading;
  } catch (e) {
    landmarkerLoading = null;
    throw e;
  }
}

function FaceVerificationScreen({ token, onClose }: { token: string; onClose: () => void }) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const landmarkerRef = useRef<FaceLandmarkerLike | null>(null);
  const baselineRef = useRef<PoseBaseline | null>(null);
  const baselineSamplesRef = useRef<FacePose[]>([]);
  const holdSinceRef = useRef<number | null>(null);
  const stepRef = useRef(0);
  const finishedRef = useRef(false);
  // Fresh audit #18: bumped by every stopCamera() so an async
  // start (camera permission / model load still in flight) that
  // resolves AFTER the user cancelled can tell it is stale and
  // shut its stream down instead of turning the camera back on
  // behind a closed popup.
  const scanGenRef = useRef(0);
  const lastDetectRef = useRef(0);
  // Lighting check (owner order 2026-12-02 ~02:42 PST): a scratch
  // canvas for sampling the video frame's brightness, the last
  // sample time, and the last result (mirrored in state for the
  // message — the ref is what the loop reads every frame).
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastBrightnessRef = useRef(0);
  const tooDarkRef = useRef(false);
  // Captured direction photos, in step order (left, right, up, down).
  // The closer step takes no photo. Sent together at the end.
  const photosRef = useRef<{ direction: "left" | "right" | "up" | "down"; dataBase64: string; mimeType: string; perceptualHash: string }[]>([]);
  const challengeRef = useRef<{ challengeId: string; challenge: string } | null>(null);
  const orderRef = useRef<FaceStepId[]>(["closer", "left", "right", "up", "down"]);
  const [order, setOrder] = useState<FaceStepId[]>(orderRef.current);
  const lastLandmarksRef = useRef<Array<{ x: number; y: number }> | null>(null);
  const recordingRef = useRef(false);
  const [step, setStep] = useState(0);
  const [started, setStarted] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modelState, setModelState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [faceFound, setFaceFound] = useState(true);
  const [tooDark, setTooDark] = useState(false);
  const [stepHint, setStepHint] = useState<string | null>(null);
  const [sendFailed, setSendFailed] = useState(false);

  const stopCamera = () => {
    scanGenRef.current++;
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    landmarkerRef.current = null;
    baselineRef.current = null;
    baselineSamplesRef.current = [];
    holdSinceRef.current = null;
    finishedRef.current = false;
    photosRef.current = [];
    recordingRef.current = false;
  };
  useEffect(() => stopCamera, []);
  // Escape closes the face popup like "Not now" / "Done" — except
  // while the photos are actually sending.
  useEscapeClose(!sending, () => { stopCamera(); onClose(); });
  const faceDialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(true, faceDialogRef);

  // Attach the camera stream once the video element is on screen.
  useEffect(() => {
    if (started && streamRef.current && videoRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => undefined);
    }
  }, [started]);

  // Takes ONE still photo from the live camera (no submit). Used at the
  // end of each direction step, once that step's movement is verified.
  const capturePhoto = async (): Promise<{ dataBase64: string; mimeType: string; perceptualHash: string }> => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.videoWidth === 0)
      throw new Error("Could not take the photo — please try again.");
    const size = 640;
    canvas.width = size;
    canvas.height = size;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) throw new Error("Could not take the photo — please try again.");
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const side = Math.min(vw, vh);
    ctx2d.drawImage(video, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, size, size);
    // Retest #37: 64-bit perceptual dHash of the centre crop
    // (9x8 grayscale brightness gradient — a picture fingerprint,
    // not a face template). Lets Admin flag "ye chehra pehle bhi
    // aaya lagta hai" when a similar photo came from another
    // account. Best-effort: any failure just omits the hash.
    let perceptualHash: string | undefined;
    try {
      const small = document.createElement("canvas");
      small.width = 9; small.height = 8;
      const sctx = small.getContext("2d", { willReadFrequently: true });
      if (sctx) {
        const crop = size * 0.6, off = (size - crop) / 2;
        sctx.drawImage(canvas, off, off, crop, crop, 0, 0, 9, 8);
        const px = sctx.getImageData(0, 0, 9, 8).data;
        const gray: number[] = [];
        for (let i = 0; i < 72; i++)
          gray.push(0.299 * px[i * 4]! + 0.587 * px[i * 4 + 1]! + 0.114 * px[i * 4 + 2]!);
        let bits = 0n;
        for (let y = 0; y < 8; y++)
          for (let x = 0; x < 8; x++)
            bits = (bits << 1n) | (gray[y * 9 + x]! > gray[y * 9 + x + 1]! ? 1n : 0n);
        perceptualHash = bits.toString(16).padStart(16, "0");
      }
    } catch { perceptualHash = undefined; }
    if (!perceptualHash) throw new Error("Could not take the photo — please try again.");
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    const base64 = dataUrl.split(",")[1] ?? "";
    if (!base64) throw new Error("Could not take the photo — please try again.");
    return { dataBase64: base64, mimeType: "image/jpeg", perceptualHash };
  };

  // Sends all four direction photos together. On failure the photos
  // are kept, so "Try sending again" re-sends them without re-doing
  // the scan.
  const submitPhotos = async (
    photos: { direction: "left" | "right" | "up" | "down"; dataBase64: string; mimeType: string; perceptualHash: string }[],
  ) => {
    setSending(true);
    setError(null);
    setSendFailed(false);
    try {
      if (!challengeRef.current) throw new Error("This scan has expired — please do a fresh face scan.");
      await api.submitFaceVerification({
        token,
        challengeId: challengeRef.current.challengeId,
        challenge: challengeRef.current.challenge,
        deviceSignal: navigator.userAgent,
        photos: photos.map((p) => ({ direction: p.direction, imageDataBase64: p.dataBase64, imageMimeType: p.mimeType, perceptualHash: p.perceptualHash })),
      });
      stopCamera();
      setSent(true);
      void queryClient.invalidateQueries({ queryKey: ["withdraw-info", token] });
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    } catch (e) {
      setSendFailed(true);
      setError(t(e instanceof Error ? e.message : "Could not send the photos — please try again."));
    } finally {
      setSending(false);
    }
  };

  const goToStep = (i: number) => {
    stepRef.current = i;
    setStep(i);
    holdSinceRef.current = null;
  };

  // All steps genuinely done: submit the four captured photos.
  const finishScan = () => {
    if (finishedRef.current || sending) return;
    finishedRef.current = true;
    void submitPhotos(photosRef.current);
  };

  // The liveness loop: runs on the live video, ~10 checks a second.
  // A step advances ONLY when its real movement is measured AND held
  // for HOLD_MS. On any failure — no face, model error, detection
  // error — the step simply waits; NOTHING here auto-advances.
  const tick = () => {
    rafRef.current = requestAnimationFrame(tick);
    const video = videoRef.current;
    const landmarker = landmarkerRef.current;
    if (!streamRef.current || !video || !landmarker || video.readyState < 2 || video.videoWidth === 0) return;
    const now = performance.now();
    // Lighting check (owner order 2026-12-02 ~02:42 PST): the face
    // must be clearly visible. Re-checked twice a second; while it
    // is too dark NOTHING advances — no step, no capture, no submit —
    // and the screen tells the user to move somewhere brighter. The
    // message clears on its own as soon as the light is good. A
    // sampling failure (null) never blocks: the face detection below
    // still gates the steps.
    if (now - lastBrightnessRef.current >= 500) {
      lastBrightnessRef.current = now;
      if (!sampleCanvasRef.current) sampleCanvasRef.current = document.createElement("canvas");
      const mean = sampleVideoBrightness(video, sampleCanvasRef.current);
      const dark = mean !== null && isTooDark(mean);
      if (tooDarkRef.current !== dark) {
        tooDarkRef.current = dark;
        setTooDark(dark);
      }
    }
    if (tooDarkRef.current) {
      holdSinceRef.current = null;
      return;
    }
    if (now - lastDetectRef.current < 100) return;
    lastDetectRef.current = now;
    let landmarks: Array<{ x: number; y: number; z?: number }> | null = null;
    try {
      const res = landmarker.detectForVideo(video, now);
      landmarks = res.faceLandmarks?.[0] ?? null;
    } catch {
      return; // Detection hiccup: keep waiting, never advance.
    }
    if (landmarks) lastLandmarksRef.current = landmarks;
    const pose = landmarks ? measureFacePose(landmarks) : null;
    if (!pose) {
      setFaceFound(false);
      holdSinceRef.current = null;
      return;
    }
    setFaceFound(true);
    // Calibrate a per-user baseline from the first steady frames.
    if (!baselineRef.current) {
      baselineSamplesRef.current.push(pose);
      if (baselineSamplesRef.current.length >= 8) {
        baselineRef.current = computeBaseline(baselineSamplesRef.current);
      }
      return;
    }
    const stepId = orderRef.current[stepRef.current] ?? "closer";
    const check = checkFaceStep(stepId, pose, baselineRef.current);
    if (check !== "ok") {
      // "too-far" (face too small for a turn) gets a hint; anything
      // else just waits with no progress.
      setStepHint((prev) => {
        const hint = check === "too-far" ? "Move a little closer." : null;
        return prev === hint ? prev : hint;
      });
      holdSinceRef.current = null;
      return;
    }
    setStepHint((prev) => (prev === null ? prev : null));
    if (holdSinceRef.current == null) holdSinceRef.current = now;
    if (!isHoldComplete(holdSinceRef.current, now)) return;
    holdSinceRef.current = null;
    if (recordingRef.current) return;
    // Movement verified + held: record the step against the
    // server challenge (#19) — direction steps capture + hash the
    // photo first. Only a server-accepted step advances.
    recordingRef.current = true;
    const landmarksSnapshot = lastLandmarksRef.current;
    void (async () => {
      try {
        if (!challengeRef.current || !landmarksSnapshot)
          throw new Error("This scan has expired — please do a fresh face scan.");
        const keyLandmarks: Record<string, { x: number; y: number }> = {};
        for (const idx of FACE_KEY_LANDMARKS) {
          const pt = landmarksSnapshot[idx];
          if (pt) keyLandmarks[String(idx)] = { x: pt.x, y: pt.y };
        }
        let photo: { dataBase64: string; mimeType: string; perceptualHash: string } | null = null;
        let photoHash: string | undefined;
        if (stepId !== "closer") {
          photo = await capturePhoto();
          const bytes = Uint8Array.from(atob(photo.dataBase64), (c) => c.charCodeAt(0));
          const digest = await crypto.subtle.digest("SHA-256", bytes);
          photoHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
        }
        await api.recordFaceStep({
          token,
          challengeId: challengeRef.current.challengeId,
          challenge: challengeRef.current.challenge,
          direction: stepId,
          landmarks: keyLandmarks,
          photoHash,
          perceptualHash: photo?.perceptualHash,
          deviceSignal: navigator.userAgent,
        });
        if (!streamRef.current) return;
        if (photo && stepId !== "closer")
          photosRef.current.push({ direction: stepId, ...photo });
        setError(null);
        const next = stepRef.current + 1;
        if (next >= orderRef.current.length) finishScan();
        else goToStep(next);
      } catch (e) {
        if (!streamRef.current) return;
        setError(t(e instanceof Error ? e.message : "Could not verify this step — please try again."));
      } finally {
        recordingRef.current = false;
      }
    })();
  };

  const startLoop = () => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    lastDetectRef.current = 0;
    rafRef.current = requestAnimationFrame(tick);
  };

  const startCamera = async () => {
    stopCamera();
    const gen = scanGenRef.current;
    setError(null);
    setCameraError(null);
    setSendFailed(false);
    setModelState("idle");
    setFaceFound(true);
    setTooDark(false);
    setStepHint(null);
    try {
      // #19 fresh server challenge + random order for this scan.
      const startedScan = await api.startFaceScan({ token, deviceSignal: navigator.userAgent });
      if (gen !== scanGenRef.current) return;
      challengeRef.current = { challengeId: startedScan.challengeId, challenge: startedScan.challenge };
      orderRef.current = startedScan.order as FaceStepId[];
      setOrder(orderRef.current);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false,
      });
      if (gen !== scanGenRef.current) {
        // Cancelled while the camera was starting: never go live.
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      baselineRef.current = null;
      baselineSamplesRef.current = [];
      holdSinceRef.current = null;
      finishedRef.current = false;
      tooDarkRef.current = false;
      lastBrightnessRef.current = 0;
      photosRef.current = [];
      stepRef.current = 0;
      setStep(0);
      setStarted(true);
      // Load the on-device face model, then start the liveness loop.
      // If the model cannot load, the scan shows an error + retry and
      // NEVER advances a step.
      setModelState("loading");
      try {
        const landmarker = await loadFaceLandmarker();
        if (gen !== scanGenRef.current || !streamRef.current) return; // cancelled while loading
        landmarkerRef.current = landmarker;
        setModelState("ready");
        startLoop();
      } catch {
        if (gen !== scanGenRef.current) return; // cancelled while loading
        landmarkerRef.current = null;
        setModelState("error");
        setError("Face detection could not load. Please check your connection and try again.");
      }
    } catch {
      if (gen !== scanGenRef.current) return; // cancelled while starting
      setCameraError("Camera is not available on this device or browser. Please allow camera access and try again.");
    }
  };

  if (sent) {
    return (
      <Gate id="dash.face.sent-screen" group="Dashboard — Face verification" label="Face verification sent screen"><div ref={faceDialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 outline-none" role="dialog" aria-modal="true" aria-label={t("Face verification sent")}>
        <div className="w-full max-w-sm rounded-3xl bg-[var(--surface)] p-6 text-center shadow-xl ring-1 ring-[var(--border)]">
          <span className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-[var(--brand)] text-white">
            {Icons.check("h-10 w-10")}
          </span>
          <Gate id="dash.face.sent-title" group="Dashboard — Face verification" label="Sent title"><p className="mt-4 font-display text-xl font-extrabold">{t("Verification sent")}</p></Gate>
          <Gate id="dash.face.sent-text" group="Dashboard — Face verification" label="Sent text"><p className="mt-1 h-5 truncate text-sm leading-5 text-[var(--dim)]">
            {t("The TapOne team will review it within 24 hours. Your withdrawal will proceed once approved.")}
          </p></Gate>
          <Gate id="dash.face.sent-done-button" group="Dashboard — Face verification" label="Done button"><button
            type="button"
            onClick={onClose}
            className="mt-5 rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-[var(--brand-deep)]"
          >
            {t("Done")}
          </button></Gate>
        </div>
      </div></Gate>
    );
  }

  return (
    <Gate id="dash.face.screen" group="Dashboard — Face verification" label="Face verification screen"><div ref={faceDialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 outline-none" role="dialog" aria-modal="true" aria-label={t("Face verification")}>
      <div className="w-full max-w-sm rounded-3xl bg-[var(--surface)] p-6 text-center shadow-xl">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--brand)]/10 text-[var(--brand)]">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2l8 3v6c0 5-3.5 9.3-8 11-4.5-1.7-8-6-8-11V5z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></svg>
        </span>
        <Gate id="dash.face.title" group="Dashboard — Face verification" label="Title"><p className="mt-3 font-display text-xl font-extrabold">{t("Verify your identity")}</p></Gate>
        <Gate id="dash.face.subtitle" group="Dashboard — Face verification" label="Subtitle"><p className="mt-1 text-sm text-[var(--dim)]">
          {t("A quick face scan is needed before your withdrawal can be sent.")}
        </p></Gate>
        {!started ? (
          <>
            <Gate id="dash.face.start-button" group="Dashboard — Face verification" label="Start face scan button"><button
              type="button"
              onClick={() => void startCamera()}
              className="mt-5 rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-[var(--brand-deep)]"
            >
              {t("Start face scan")}
            </button></Gate>
            {cameraError && (
              <Gate id="dash.face.error-line" group="Dashboard — Face verification" label="Error line"><p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{t(cameraError)}</p></Gate>
            )}
          </>
        ) : (
          <>
            {/* Mirrored preview (like a mirror): turning right looks
                right on screen. Detection uses the raw camera frame. */}
            <Gate id="dash.face.camera-box" group="Dashboard — Face verification" label="Camera box"><div className="relative mx-auto mt-5 w-64">
              <Gate id="dash.face.live-badge" group="Dashboard — Face verification" label="LIVE badge"><span className="absolute -top-2 left-1/2 z-10 -translate-x-1/2 rounded-full bg-[var(--brand)] px-2.5 py-0.5 text-xs font-extrabold tracking-wide text-white">{t("LIVE")}</span></Gate>
              <div className="aspect-square w-64 overflow-hidden rounded-full bg-black ring-4 ring-[var(--brand)]">
                <video ref={videoRef} autoPlay playsInline muted className="h-full w-full object-cover" style={{ transform: "scaleX(-1)" }} />
                <canvas ref={canvasRef} className="hidden" />
              </div>
            </div></Gate>
            <Gate id="dash.face.status-line" group="Dashboard — Face verification" label="Status line"><p className="mt-4 font-display text-base font-bold">
              {sending
                ? t("Sending…")
                : modelState === "loading"
                  ? t("Loading face detection…")
                  : modelState === "error"
                    ? t("Face detection could not load.")
                    : t(FACE_STEP_PROMPTS[order[step] ?? "closer"] ?? FACE_SCAN_STEPS[0])}
            </p></Gate>
            <Gate id="dash.face.step-line" group="Dashboard — Face verification" label="Step line"><p className="mt-1 text-xs text-[var(--dim)]">{tf("Step {0} of 4 — centre your face in the circle.", String(step + 1))}</p></Gate>
            {modelState === "ready" && !faceFound && !tooDark && (
              <Gate id="dash.face.face-not-found" group="Dashboard — Face verification" label="Face not found warning"><p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                {t("Face not found — centre your face in the circle.")}
              </p></Gate>
            )}
            {modelState === "ready" && tooDark && (
              <Gate id="dash.face.brighter-warning" group="Dashboard — Face verification" label="Brighter place warning"><p role="alert" className="mt-2 text-sm font-medium text-amber-700 dark:text-amber-300">
                {t("Please move to a brighter place so your face is clearly visible.")}
              </p></Gate>
            )}
            {modelState === "ready" && faceFound && stepHint && (
              <p className="mt-2 text-sm font-medium text-[var(--dim)]">{t(stepHint)}</p>
            )}
            <Gate id="dash.face.progress-dots" group="Dashboard — Face verification" label="Progress dots"><div className="mx-auto mt-4 flex w-64 gap-1">
              {order.map((_, i) => (
                <span key={i} className={`h-1.5 flex-1 rounded-full ${i <= step ? "bg-[var(--brand)]" : "bg-[var(--border)]"}`} />
              ))}
            </div></Gate>
            <Gate id="dash.face.instructions" group="Dashboard — Face verification" label="Instructions"><p className="mt-3 text-xs text-[var(--dim)]">{t("Do each movement fully — the scan waits for it. The four photos are taken automatically as you finish each step.")}</p></Gate>
            {modelState === "error" && (
              <Gate id="dash.face.try-again-button" group="Dashboard — Face verification" label="Try again button"><button
                type="button"
                onClick={() => void startCamera()}
                className="mt-4 rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-[var(--brand-deep)]"
              >
                {t("Try again")}
              </button></Gate>
            )}
            {sendFailed && !sending && (
              <Gate id="dash.face.try-sending-button" group="Dashboard — Face verification" label="Try sending again button"><button
                type="button"
                onClick={() => void submitPhotos(photosRef.current)}
                className="mt-4 rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-[var(--brand-deep)]"
              >
                {t("Try sending again")}
              </button></Gate>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{t(error)}</p>
        )}
        {/* Fresh audit #18: cancel stays visible after Start too —
            if the camera or model stalls on mobile there was no
            way out except desktop Escape. Hidden only while the
            photos are actually sending (same rule as Escape). */}
        {!sending && (
          <Gate id="dash.face.not-now-button" group="Dashboard — Face verification" label="Not now button"><button
            type="button"
            onClick={() => { stopCamera(); onClose(); }}
            className={
              started
                ? "mx-auto mt-4 block rounded-full px-6 py-2.5 text-sm font-bold text-[var(--dim)] ring-1 ring-[var(--border)] transition hover:text-[var(--text)]"
                : "mx-auto mt-3 block text-xs font-semibold text-[var(--dim)] underline"
            }
          >
            {t("Not now")}
          </button></Gate>
        )}
      </div>
    </div></Gate>
  );
}

export function Dashboard({
  token,
  onSignOut,
}: {
  token: string;
  onSignOut: () => void;
}) {
  const [tab, setTab] = useState<DashboardTab>(() => {
    // Owner order 2026-12-08: login and refresh ALWAYS land on the
    // Dashboard at the top — the saved tab in localStorage
    // ("tapone3.tab") is never restored any more. The only exception
    // is a same-session deep link from the homepage footer (Support /
    // Affiliate / Live Cashout): goApp() hands it over as a one-time
    // intent that lives only in this page session, so a refresh wipes
    // it and the next load still lands on the Dashboard.
    try {
      const intent = (
        window as unknown as { __taponeTabIntent?: string }
      ).__taponeTabIntent;
      if (intent && TABS.some((t) => t.id === intent)) {
        delete (window as unknown as { __taponeTabIntent?: string })
          .__taponeTabIntent;
        return intent as DashboardTab;
      }
      // Shared/bookmarked tab link (#/app/<tab>) opens that tab.
      const fromHash = tabFromHash(window.location.hash);
      if (fromHash) return fromHash;
    } catch {
      /* ignore */
    }
    return "dashboard";
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [faceScanOpen, setFaceScanOpen] = useState(false);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [avatarCurOpen, setAvatarCurOpen] = useState(false);
  useEscapeClose(avatarOpen, () => { setAvatarOpen(false); setAvatarCurOpen(false); });
  useEscapeClose(menuOpen, () => setMenuOpen(false));
  const avatarMenuWrapRef = useRef<HTMLElement | null>(null);
  useMenuKeyboard(avatarOpen, avatarMenuWrapRef, setAvatarOpen);
  const moreSheetRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(menuOpen, moreSheetRef);
  const [showFullName, setShowFullName] = useState(false);
  const [themeMode, setThemeMode] = useState<"light" | "dark">(() => getThemeMode());
  const queryClient = useQueryClient();

  // Click Ads reliability (owner live test 2026-12-12): preload/arm
  // the pop-under as soon as the signed-in dashboard mounts, not
  // when the Click Ads section opens — a tap right after opening
  // the section used to race the script download and sometimes
  // opened nothing. The guard blocks every event from reaching
  // the script until the Click Ads section registers its allow
  // handler and a real Click Ad tap happens.
  useEffect(() => {
    ensureClickAdsArmed();
    return () => disarmClickAds();
  }, []);

  const me = useQuery({
    queryKey: ["me", token],
    queryFn: () => api.getMe({ token }),
    staleTime: 30_000,
    // Transient failures (a phone connection hiccup while the
    // dashboard is opening) are retried — the session is still valid.
    // Only a dead session fails fast. An earlier version used
    // retry:false + sign-out on ANY error, so one hiccup right after
    // signing in silently threw the visitor back to the homepage and
    // the sign-in looked like it did nothing.
    retry: (count, err) => !isAuthError(err) && count < 2,
  });

  const home = useQuery({
    queryKey: ["public-home"],
    queryFn: () => api.getPublicHome({}),
    staleTime: 60_000,
  });
  const socialLinks = home.data?.socialLinks ?? [];

  const user = me.data?.user;

  // Display currency (owner order 2026-12-02): the user's saved
  // choice from getMe (user.currency + the top-level currencyRate).
  // Set synchronously during render — every fmt() call in the
  // signed-in dashboard below (balance, contests, levels, Top 100,
  // Live Cashout, Withdraw, History) converts through it. The
  // cleanup resets to USD when this dashboard unmounts (sign-out,
  // or leaving for the admin route), so the pre-login homepage and the Admin
  // panel always stay in USD.
  if (user) setDisplayMoney(user.currency, me.data?.currencyRate ?? 1);
  useEffect(() => () => resetDisplayMoney(), []);
  // Header balance pill, length-adaptive (owner order 2026-12-02 —
  // currency overflow): "Balance $97.00" fits, but "Balance PKR
  // 26,844.77" wrapped to two lines. When the pill text would be
  // long the "Balance" word is dropped and only the amount shows
  // (smaller), so the pill stays one line and never overlaps the
  // bell or avatar. USD keeps its exact current look. The pill
  // itself also truncates with an ellipsis (fresh audit #10): a
  // very large converted balance used to paint OUTSIDE the capped
  // pill instead of clipping inside it; the full amount stays in
  // the title tooltip, and extra shrink steps keep realistic
  // amounts fully visible before the ellipsis ever engages.
  const headerBalance = user ? fmt(user.balanceCents) : "";
  // Instant prerender cache (owner 2026-12-19): agla open index.html
  // se foran dashboard frame (name + Balance) dikhata hai, loading
  // page kabhi nahi. Sirf display text, koi token/secret nahi.
  useEffect(() => {
    if (!user) return;
    try {
      window.localStorage.setItem("tapone3.prerender", JSON.stringify({
        name: user.name.split(" ")[0] ?? "",
        balance: headerBalance,
      }));
    } catch { /* ignore */ }
  }, [user, headerBalance]);

  // App language (owner order 2026-11-30): the user's saved
  // language from getMe — "en" until they pick their country's
  // main language in Profile → Language. The whole signed-in
  // dashboard below renders inside LangContext, so every section
  // translates; the pre-login homepage has no provider and stays
  // English.
  // NOTE (2026-11-30 white-page fix): these two lines MUST stay
  // above displayTabs below — displayTabs calls translate(lang, …)
  // while it renders, so `lang` has to exist before that line runs.
  const lang = normalizeLang(user?.language);
  // Full dictionary for the chosen language (lazy chunk); the whole
  // dashboard re-renders in that language when it lands.
  useFullDict(lang);
  setDisplayLocale(lang);
  // Keep <html lang> truthful for screen readers / browser translate.
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dirForLang(lang);
    // Fix 22 (2026-12-20): account ki language hi asal hai — purani
    // pre-login choice peeche na reh jaye, locale dobara wahi lage.
    setDisplayLocale(lang);
    try { window.localStorage.setItem("tapone.preLoginLanguage", lang); } catch { /* ignore */ }
    return () => {
      document.documentElement.lang = "en";
      document.documentElement.dir = "ltr";
    };
  }, [lang]);

  // Site Controls (Admin → Site Controls): which dashboard sections
  // show, what they are called, and the owner's custom menu links.
  // No saved config yet = the built-in layout (everything visible).
  const controls: SiteControls = useMemo(
    () => normalizeSiteControls(home.data?.siteControls),
    [home.data?.siteControls],
  );
  useEffect(() => {
    setVisibilityControls(home.data?.siteControls);
  }, [home.data?.siteControls]);
  const displayTabs = TABS.map((tab) => {
    const label = tabLabel(controls, tab.id, tab.label);
    return { ...tab, label: label === tab.label ? translate(lang, label) : label };
  });
  const visibleTabs = displayTabs.filter((t) => tabVisible(controls, t.id));
  // If the section the user is on was just hidden from Admin, fall
  // back to the Dashboard instead of showing a blank page.
  const effectiveTab = visibleTabs.some((t) => t.id === tab) ? tab : "dashboard";
  // Retest #5: Back/Forward (hashchange) switches the tab; the
  // browser title names the open tab.
  useEffect(() => {
    const onHash = () => {
      const t = tabFromHash(window.location.hash);
      if (t) {
        setTab(t);
        setMenuOpen(false);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const effectiveLabel =
    displayTabs.find((t) => t.id === effectiveTab)?.label ??
    translate(lang, "Dashboard");
  useEffect(() => {
    document.title = `${effectiveLabel} | TapOne`;
  }, [effectiveLabel]);
  // Owner bug 2026-12-18: changing section/tab left the page
  // scrolled down — the new section must open at the top. Only the
  // tab change triggers this; intentional in-page scrolls (chat,
  // anchors, carousel) are untouched.
  const firstTabRender = useRef(true);
  useEffect(() => {
    if (firstTabRender.current) {
      firstTabRender.current = false;
      return;
    }
    window.scrollTo(0, 0);
    const scroller =
      document.querySelector<HTMLElement>("[data-generated-space-root]") ??
      (document.scrollingElement as HTMLElement | null);
    if (scroller) scroller.scrollTop = 0;
  }, [effectiveTab]);
  const customLinks = controls.customLinks;
  // Mobile bottom bar: the 4 favourite sections first, filled from
  // the rest so the bar always has 4 buttons + More — even when some
  // are hidden from Admin.
  const BOTTOM_PREFERRED: DashboardTab[] = [
    "dashboard", "offers", "playtime", "withdraw",
    "surveys", "cashout", "contest", "invite",
    "level", "history", "profile", "help", "contact",
    "partners", "affiliate-contest",
  ];
  const bottomTabs = BOTTOM_PREFERRED.map((id) =>
    displayTabs.find((t) => t.id === id),
  )
    .filter((t): t is (typeof displayTabs)[number] => t !== undefined && tabVisible(controls, t.id))
    .slice(0, 4);
  const bottomCols =
    ({ 1: "grid-cols-2", 2: "grid-cols-3", 3: "grid-cols-4", 4: "grid-cols-5" })[
      bottomTabs.length
    ] ?? "grid-cols-5";
  // Mobile "More" sheet: only the sections NOT already in the bottom
  // bar — Dashboard, Offers, Playtime and Withdraw sit in the bar, so
  // listing them again in More showed each of them twice on mobile.
  // (Desktop sidebar lists every section once; it is untouched.)
  // Owner order 2026-12-10: Surveys and Level are ALSO left out of
  // More — both already show on the Dashboard (Surveys tile, Level
  // card; Level also in Profile), so listing them again only
  // confuses. Reaffirmed by owner 2026-12-19.
  // Owner order 2026-12-10 (round 2 — order delegated to Muse):
  // fixed More-sheet order — earning sections first (Surveys partners,
  // Daily Contest, Affiliate Contest), then Profile, Live Cashout,
  // History, then Invite Friends, Help, Redeem Code. Sign out is a
  // separate button below the grid, so it stays last on its own.
  // (Desktop sidebar lists every section once; it is untouched.)
  const MORE_ORDER: DashboardTab[] = [
    "partners",
    "click-ads",
    "contest",
    "affiliate-contest",
    "profile",
    "cashout",
    "history",
    "invite",
    "help",
    "contact",
  ];
  const moreRank = (id: DashboardTab) => {
    const i = MORE_ORDER.indexOf(id);
    return i === -1 ? MORE_ORDER.length : i;
  };
  const moreTabs = visibleTabs
    .filter(
      (t) =>
        !bottomTabs.some((b) => b.id === t.id) &&
        t.id !== "surveys" &&
        t.id !== "level",
    )
    .sort((a, b) => moreRank(a.id) - moreRank(b.id));

  // Sign out ONLY when the session itself is dead (signed out /
  // account gone / blocked). A network error keeps the session and
  // shows the retry panel below instead of ejecting the user.
  const bouncedRef = useRef(false);
  useEffect(() => {
    if (me.isError && isAuthError(me.error) && !bouncedRef.current) {
      bouncedRef.current = true;
      onSignOut();
    }
  }, [me.isError, me.error, onSignOut]);

  // Fix round 1 (2026-11-28): the proof invite used to fire only
  // on sign-in, so a user who stays logged in never got it. Check
  // once per dashboard load too — the server sends it at most once
  // per message version, so repeated loads never spam. Then refresh
  // the bell so a fresh invite shows its badge right away.
  const inviteCheckedRef = useRef(false);
  useEffect(() => {
    if (inviteCheckedRef.current) return;
    inviteCheckedRef.current = true;
    void api
      .ensureProofInvite({ token })
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ["announcements", token] });
      })
      .catch(() => {
        // Best-effort: the bell simply gets the invite on a later load.
      });
  }, [token, queryClient]);

  // Speed (owner 2026-12-19): har tab pehli dafa kholnay par loading
  // aata tha kyunke data tab click ke baad mangta tha. Dashboard
  // khultay hi, khaali waqt mein, tabon ka data ek ek karke peechay
  // tayyar ho jata hai (sequential — server par ek saath bojh nahi).
  // Tab click par data cache se foran dikhta hai. Surveys/games feed
  // aakhir mein hain (bahar ki partner API); user pehle click kar de
  // to wahi chalti hui request share ho jati hai, doosri nahi banti.
  const prefetchedRef = useRef(false);
  useEffect(() => {
    if (prefetchedRef.current) return;
    prefetchedRef.current = true;
    let cancelled = false;
    const device = detectDevicePlatform();
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : undefined;
    const jobs: (() => Promise<unknown>)[] = [
      () => queryClient.prefetchQuery({ queryKey: ["content", "offerwalls", token], queryFn: () => api.listContent({ token, section: "offerwalls" }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["content", "partners", token], queryFn: () => api.listContent({ token, section: "partners" }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["my-stats", token], queryFn: () => api.getMyStats({ token }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["click-ads-stats", token], queryFn: () => api.getClickAdsStats({ token }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["click-ads-status", token], queryFn: () => api.getClickAdsStatus({ token }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["withdraw-info", token], queryFn: () => api.getWithdrawInfo({ token }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["level", token], queryFn: () => api.getLevel({ token }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["daily-contest", token], queryFn: () => api.getDailyContest({ token }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["affiliate-contest", token], queryFn: () => api.getAffiliateContest({ token }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["announcements", token], queryFn: () => api.getAnnouncements({ token }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["content", "game", token], queryFn: () => api.listContent({ token, kind: "game" }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["survey-feed", token, device], queryFn: () => api.listSurveyFeed({ token, device: device === "ios" ? "iphone" : "android", userAgent: ua }), staleTime: 60_000 }),
      () => queryClient.prefetchQuery({ queryKey: ["game-feed", token, device], queryFn: () => api.listGameFeed({ token, device: device === "ios" ? "iphone" : "android", userAgent: ua }), staleTime: 60_000 }),
    ];
    const run = async () => {
      for (const job of jobs) {
        if (cancelled) return;
        try { await job(); } catch { /* tab khulay to dobara try hoga */ }
      }
    };
    const timer = window.setTimeout(() => { void run(); }, 600);
    return () => { cancelled = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // The dark/light choice saved on the account wins over the device copy.
  const savedTheme = user?.theme;
  useEffect(() => {
    if (savedTheme) {
      applyThemeMode(savedTheme === "dark" ? "dark" : "light");
      setThemeMode(savedTheme === "dark" ? "dark" : "light");
    }
  }, [savedTheme]);

  // Owner order 2026-12-08: the Dashboard tab fits one screen and
  // does not scroll in the normal case. Fix #18 (2026-12-16): a long
  // language or a big balance can make the home taller than the
  // screen — then the bottom must not be cut off behind the nav, so
  // scrolling unlocks ONLY when the content really overflows. The
  // measure is the home block's bottom edge against the visible area
  // above the fixed bottom nav (the main's 96px bottom padding is
  // clearance, not content, so scrollHeight alone would always look
  // like overflow). Re-checked on resize and whenever the home block
  // changes size (language switch, balance wrap, async level/history).
  //
  // NOTE: the page does NOT scroll on window/document here — the whole
  // app lives inside the SDK's fixed `[data-generated-space-root]`
  // div (overflow-y: auto), so THAT element is the scroller.
  useEffect(() => {
    if (effectiveTab !== "dashboard") return;
    const scroller =
      document.querySelector<HTMLElement>("[data-generated-space-root]") ??
      (document.scrollingElement as HTMLElement | null);
    if (!scroller) return;
    scroller.scrollTop = 0;
    window.scrollTo(0, 0);
    const prevOverflowY = scroller.style.overflowY;
    let raf = 0;
    let observed: Element | null = null;
    const apply = () => {
      const home = scroller.querySelector(".dashboard-home");
      if (home !== observed) {
        if (observed) resizeObserver.unobserve(observed);
        observed = home;
        if (observed) resizeObserver.observe(observed);
      }
      if (!home) return;
      const nav = scroller.querySelector<HTMLElement>("nav.fixed");
      const navH =
        nav && getComputedStyle(nav).display !== "none"
          ? nav.getBoundingClientRect().height
          : 0;
      const contentBottom =
        home.getBoundingClientRect().bottom -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      const fits = contentBottom <= scroller.clientHeight - navH + 1;
      const next = fits ? "hidden" : "auto";
      if (scroller.style.overflowY !== next) scroller.style.overflowY = next;
      if (fits && scroller.scrollTop !== 0) scroller.scrollTop = 0;
    };
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; apply(); });
    };
    const resizeObserver = new ResizeObserver(schedule);
    const mutationObserver = new MutationObserver(schedule);
    // Only watch for the home block appearing/replaced — NOT every
    // text tick inside it (timers re-render each second; the
    // ResizeObserver on the home block catches real size changes).
    mutationObserver.observe(scroller, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      scroller.style.overflowY = prevOverflowY;
    };
  }, [effectiveTab]);

  // Standalone (Add to Home Screen) detection — owner order 2026-12-08:
  // older iOS has no (display-mode: standalone) media query, so mirror
  // it with a `standalone` class on <html> for the theme.css fallback
  // rules. The class is removed when the dashboard unmounts (sign-out).
  useEffect(() => {
    let standalone = false;
    try {
      standalone =
        window.matchMedia("(display-mode: standalone)").matches ||
        (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    } catch {
      standalone = false;
    }
    if (!standalone) return;
    document.documentElement.classList.add("standalone");
    return () => {
      document.documentElement.classList.remove("standalone");
    };
  }, []);

  const pick = (t: DashboardTab) => {
    // A section hidden from Admin cannot be opened — not from the
    // menu, not from a shortcut, not from a saved tab.
    if (!tabVisible(controls, t)) return;
    setTab(t);
    // Retest #5: push the tab into the URL so Back returns here.
    const nextHash = t === "dashboard" ? "#/app" : `#/app/${t}`;
    if (window.location.hash !== nextHash) window.location.hash = nextHash;
    setMenuOpen(false);
    try {
      window.localStorage.setItem("tapone3.tab", t);
    } catch {
      /* ignore */
    }
    // SPEED (owner order 2026-12-09): do NOT invalidate all queries
    // here. The old blanket invalidateQueries() refetched every
    // query (getMe, getPublicHome, announcements, the sign-in games
    // carousel, …) on EVERY tab switch, so each switch waited on
    // several server round trips. React Query already refetches a
    // tab's own queries when it mounts (stale data) and shows cached
    // data instantly, and every mutation invalidates its own keys
    // (balance, withdraw info, announcements, …), so nothing goes
    // stale by dropping this.
  };

  const navButton = (t: (typeof TABS)[number]) => (
    <button
      key={t.id}
      type="button"
      onClick={() => pick(t.id)}
      aria-current={tab === t.id ? "page" : undefined}
      className={`flex h-10 w-full items-center gap-3 overflow-hidden whitespace-nowrap rounded-full px-3.5 text-sm font-normal transition ${
        tab === t.id
          ? "bg-[#f77419] text-white"
          : "text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
      }`}
    >
      {t.icon("h-5 w-5")}
      {t.label}
    </button>
  );

  return (
    <LangContext.Provider value={lang}>
    <div dir={dirForLang(lang)} className="min-h-screen bg-[var(--dash-bg)] text-[var(--text)] lg:flex">
      <SkipLink label={translate(lang, "Skip to main content")} />
      <p className="sr-only" role="status" aria-live="polite">{effectiveLabel}</p>
      {/* desktop sidebar — light grey, orange active pill */}
      <Gate id="dash.shell.sidebar" group="Dashboard — Shell" label="Sidebar"><aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col overflow-y-auto bg-[var(--surface-2)] p-4 lg:flex">
        <Gate id="dash.shell.sidebar-logo" group="Dashboard — Shell" label="Sidebar logo"><Wordmark /></Gate>
        {user && (
          <Gate id="dash.shell.sidebar-user-card" group="Dashboard — Shell" label="Sidebar user card"><div className="mt-5 flex items-center gap-3 rounded-2xl bg-[var(--surface)] p-3 ring-1 ring-[var(--border)]">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full avatar-letter font-extrabold text-white ${user.letterAvatar ? letterAvatarBg(user.letterAvatar.colorIndex) : "bg-[var(--avatar)]"}`}>
              {user.pictureUrl ? (
                <SafeImage src={user.pictureUrl} alt="" fallbackText={user.name} className="h-full w-full object-cover" />
              ) : user.letterAvatar ? (
                user.letterAvatar.letter
              ) : (
                user.name.charAt(0).toUpperCase()
              )}
            </span>
            <span className="min-w-0">
              <Gate id="dash.shell.sidebar-username" group="Dashboard — Shell" label="Sidebar username"><button type="button" title={user.name} aria-expanded={showFullName} aria-label={translate(lang, showFullName ? "Show shorter username" : "Show full username")} onClick={() => setShowFullName((v) => !v)} className={`-my-3 block min-h-0 w-full px-0 py-3 text-start font-semibold ${sidebarNameCls(user.name)} ${showFullName ? "break-words" : "truncate whitespace-nowrap"}`}>{user.name}</button></Gate>
              <Gate id="dash.shell.sidebar-email" group="Dashboard — Shell" label="Sidebar email"><span title={user.email} className="block truncate text-xs text-[var(--dim)] no-underline">{user.email}</span></Gate>
            </span>
          </div></Gate>
        )}
        <Gate id="dash.shell.sidebar-nav" group="Dashboard — Shell" label="Sidebar tab list"><nav className="mt-5 flex-1 space-y-1" aria-label={translate(lang, "Dashboard")}>
          {visibleTabs.map((t) => navButton(t))}
        </nav></Gate>
        {customLinks.length > 0 && (
          <Gate id="dash.shell.sidebar-custom-links" group="Dashboard — Shell" label="Sidebar custom links"><div className="mt-4 space-y-1 border-t border-[var(--border)] pt-4" aria-label={translate(lang, "Custom links")}>
            {customLinks.map((l) => (
              <a
                key={l.id}
                href={l.url}
                target="_blank"
                rel="noreferrer"
                className="flex w-full items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-normal text-[var(--dim)] transition hover:bg-[var(--surface)] hover:text-[var(--text)]"
              >
                {Icons.globe("h-5 w-5")}
                <span className="truncate">{l.label}</span>
              </a>
            ))}
          </div></Gate>
        )}
        <Gate id="dash.shell.sidebar-signout" group="Dashboard — Shell" label="Sidebar sign out"><button
          type="button"
          onClick={onSignOut}
          className="flex items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-normal text-[var(--dim)] transition hover:bg-[var(--surface)] hover:text-[var(--text)]"
        >
          {Icons.logout("h-5 w-5")} {translate(lang, "Sign out")}
        </button></Gate>
      </aside></Gate>

      <div className={`flex min-w-0 flex-1 flex-col${effectiveTab === "dashboard" ? " tapone-dashboard-tab" : ""}`}>
        {/* top bar — white on mobile and desktop */}
        {/* Top bar pinned LTR (owner 2026-12-19): changing language
            (incl. RTL ar/fa/he/dv) must never move the TapOne logo
            from the top-left; only the words change. */}
        <Gate id="dash.shell.header" group="Dashboard — Shell" label="Header bar"><header dir="ltr" className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] shadow-[0_1px_10px_rgba(0,0,0,0.05)] min-[400px]:gap-3 min-[400px]:px-4 md:mx-auto md:w-full md:max-w-3xl md:border-x lg:max-w-none lg:border-x-0 lg:py-2.5">
          <Gate id="dash.shell.header-logo" group="Dashboard — Shell" label="Header logo"><span className="shrink-0 lg:hidden">
            <Wordmark compactOnSmall />
          </span></Gate>
          <Gate id="dash.shell.header-tab-title" group="Dashboard — Shell" label="Header tab title"><span className="hidden font-display text-base font-semibold lg:block">
            {displayTabs.find((t) => t.id === effectiveTab)?.label ?? translate(lang, "Dashboard")}
          </span></Gate>
          <span className="flex min-w-0 flex-1 items-center justify-end gap-2 min-[400px]:gap-2.5">
            {user && (
              <Gate id="dash.shell.balance-pill" group="Dashboard — Shell" label="Header balance pill"><span
                title={headerBalance}
                className={`flex h-8 w-auto max-w-full flex-none items-center justify-center whitespace-nowrap rounded-full bg-[var(--pill)] font-display font-semibold text-[var(--text)] ring-1 ring-[var(--border)] ${
                  headerBalance.length > 22 ? "px-2 text-[9px]" : headerBalance.length > 17 ? "px-2 text-[10px]" : headerBalance.length > 8 ? "px-2.5 text-[11px]" : "px-2.5 text-[13px]"
                }`}
              >
                {`${translate(lang, "Balance")} ${headerBalance}`}
              </span></Gate>
            )}
            {user && <Gate id="dash.shell.notification-bell" group="Dashboard — Shell" label="Notification bell"><NotificationBell token={token} onOpenTab={pick} onOpenFaceVerification={() => setFaceScanOpen(true)} /></Gate>}
            {user && (
              <span ref={avatarMenuWrapRef} className="relative">
                <Gate id="dash.shell.avatar-button" group="Dashboard — Shell" label="Header avatar button"><button
                  type="button"
                  aria-label={translate(lang, "Profile menu")}
                  aria-haspopup="menu"
                  aria-expanded={avatarOpen}
                  onClick={() => { setAvatarOpen((v) => !v); setAvatarCurOpen(false); }}
                  className={`flex h-9 w-9 items-center justify-center overflow-hidden rounded-full avatar-letter text-sm font-extrabold text-white ring-2 ring-[var(--border)] ${user.letterAvatar ? letterAvatarBg(user.letterAvatar.colorIndex) : "bg-[var(--avatar)]"}`}
                >
                  {user.pictureUrl ? (
                    <SafeImage src={user.pictureUrl} alt="" fallbackText={user.name} className="h-full w-full object-cover" />
                  ) : user.letterAvatar ? (
                    user.letterAvatar.letter
                  ) : (
                    user.name.charAt(0).toUpperCase()
                  )}
                </button></Gate>
                {avatarOpen && (
                  <>
                    <div
                      aria-hidden="true"
                      className="fixed inset-0 z-10 cursor-default"
                      onClick={() => { setAvatarOpen(false); setAvatarCurOpen(false); }}
                      />
                    <Gate id="dash.shell.avatar-menu" group="Dashboard — Shell" label="Avatar menu panel"><span
                      role="menu"
                      className="absolute right-0 z-20 mt-2 block w-60 max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl bg-[var(--surface)] text-start shadow-xl ring-1 ring-[var(--border)]"
                    >
                      <Gate id="dash.shell.avatar-menu-header" group="Dashboard — Shell" label="Avatar menu user header"><span className="block border-b border-[var(--border)] px-4 py-3">
                        <button type="button" title={user.name} aria-expanded={showFullName} aria-label={translate(lang, showFullName ? "Show shorter username" : "Show full username")} onClick={() => setShowFullName((v) => !v)} className={`-my-3 block min-h-0 w-full px-0 py-3 text-start font-semibold ${menuNameCls(user.name)} ${showFullName ? "break-words" : "truncate whitespace-nowrap"}`}>{user.name}</button>
                        <span title={user.email} className="block truncate text-xs text-[var(--dim)] no-underline">{user.email}</span>
                      </span></Gate>
                      <Gate id="dash.shell.avatar-menu-account" group="Dashboard — Shell" label="Avatar menu Account item"><button
                        type="button"
                        role="menuitem"
                        onClick={() => { setAvatarOpen(false); pick("profile"); }}
                        className="flex w-full items-center gap-3 px-4 py-3 text-sm font-normal hover:bg-[var(--surface-2)]"
                      >
                        {Icons.user("h-5 w-5")} {translate(lang, "Account")}
                      </button></Gate>
                      <Gate id="dash.shell.avatar-menu-history" group="Dashboard — Shell" label="Avatar menu History item"><button
                        type="button"
                        role="menuitem"
                        onClick={() => { setAvatarOpen(false); pick("history"); }}
                        className="flex w-full items-center gap-3 px-4 py-3 text-sm font-normal hover:bg-[var(--surface-2)]"
                      >
                        {Icons.history("h-5 w-5")} {translate(lang, "History")}
                      </button></Gate>
                      <Gate id="dash.shell.avatar-menu-currency" group="Dashboard — Shell" label="Avatar menu currency section"><span className="block border-t border-[var(--border)]">
                        <button type="button" role="menuitem" aria-haspopup="listbox" aria-expanded={avatarCurOpen} onClick={() => setAvatarCurOpen((v) => !v)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-[var(--text)] hover:bg-[var(--surface-2)]">
                          <span className="text-sm font-normal">{translate(lang, "Currency")}</span>
                          <span className="flex items-center gap-1.5 font-display text-sm font-semibold text-[var(--text)]">
                            <FlagImg className="inline-block h-[16px] w-[22px] shrink-0 rounded-[2px] object-cover" flagEmoji={(user?.currencyOptions ?? []).find((o) => o.code === (user?.currency ?? "USD"))?.flag ?? "🇺🇸"} />
                            {user?.currency ?? "USD"}
                            {Icons.chevronDown("h-4 w-4")}
                          </span>
                        </button>
                        {avatarCurOpen && (
                          <span role="listbox" className="block pb-2">
                            {(user?.currencyOptions ?? [{ code: "USD", name: "US Dollar", flag: "🇺🇸" }]).map((opt) => (
                              <button key={opt.code} type="button" role="option" aria-selected={(user?.currency ?? "USD") === opt.code}
                                onClick={() => { setAvatarCurOpen(false); if (opt.code !== user?.currency) void api.setCurrency({ token, currency: opt.code }).then(() => queryClient.invalidateQueries({ queryKey: ["me", token] })).catch(() => undefined); }}
                                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-2)]">
                                <FlagImg className="inline-block h-[16px] w-[22px] shrink-0 rounded-[2px] object-cover" flagEmoji={opt.flag} />
                                <span className="text-[var(--text)]">{opt.code}</span>
                                <span className="flex-1 text-start font-normal text-[var(--text)]">{currencyNameFor(opt.code, lang, opt.name)}</span>
                                {(user?.currency ?? "USD") === opt.code && <span className="text-[var(--text)]">{Icons.check("h-4 w-4 shrink-0")}</span>}
                              </button>
                            ))}
                          </span>
                        )}
                      </span></Gate>
                      <Gate id="dash.shell.avatar-menu-theme" group="Dashboard — Shell" label="Avatar menu theme row"><span className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3">
                        <span className="text-sm font-normal">{translate(lang, "Theme")}</span>
                        <span className="flex overflow-hidden rounded-full ring-1 ring-[var(--border)]">
                          {(["light", "dark"] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              aria-pressed={themeMode === m}
                              onClick={() => { applyThemeMode(m); setThemeMode(m); void api.setThemePreference({ token, mode: m }).catch(() => undefined); }}
                              className={`px-3 py-1.5 text-xs font-semibold capitalize ${
                                themeMode === m
                                  ? "bg-[#f77419] text-white"
                                  : "bg-[var(--surface)] text-[var(--dim)]"
                              }`}
                            >
                              {m}
                            </button>
                          ))}
                        </span>
                      </span></Gate>
                      <Gate id="dash.signout.avatar" group="Dashboard — Shell" label="Sign out in avatar menu"><button
                        type="button"
                        role="menuitem"
                        onClick={() => { setAvatarOpen(false); onSignOut(); }}
                        className="flex w-full items-center gap-3 border-t border-[var(--border)] px-4 py-3 text-sm font-normal text-red-600 hover:bg-[var(--surface-2)] dark:text-red-400"
                      >
                        {Icons.logout("h-5 w-5")} {translate(lang, "Sign out")}
                      </button></Gate>
                    </span></Gate>
                  </>
                )}
              </span>
            )}
          </span>
        </header></Gate>

        <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-3 pb-24 pt-4 outline-none sm:px-4 sm:pt-5 md:max-w-3xl lg:max-w-5xl lg:pb-10 lg:pt-8 2xl:max-w-6xl">
          {me.isError && !isAuthError(me.error) ? (
            <Gate id="dash.shell.load-error" group="Dashboard — Shell" label="Dashboard load error box"><div className="py-16 text-center">
              <p className="font-display text-lg font-bold text-[var(--text)]">
                {translate(lang, "Couldn't load your dashboard")}
              </p>
              <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
                {translate(lang, "The connection hiccuped while loading your account. Your sign-in is still saved — try again.")}
              </p>
              <button
                type="button"
                onClick={() => void me.refetch()}
                disabled={me.isFetching}
                className="mt-5 rounded-full bg-[#f77419] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
              >
                {me.isFetching ? translate(lang, "Trying again…") : translate(lang, "Try again")}
              </button>
            </div></Gate>
          ) : me.isPending || !user ? (
            <Gate id="dash.shell.loading-line" group="Dashboard — Shell" label="Loading account line"><p className="py-16 text-center text-sm text-[var(--dim)]">{translate(lang, "Loading your account…")}</p></Gate>
          ) : (
            <>
              {effectiveTab === "dashboard" && (
                <DashboardHome token={token} user={user} go={pick} controls={controls} />
              )}
              {effectiveTab === "offers" && <ContentSection token={token} section="offerwalls" controls={controls} />}
              {effectiveTab === "surveys" && <SurveysSection token={token} controls={controls} />}
              {effectiveTab === "playtime" && <GamesSection token={token} />}
              {effectiveTab === "partners" && <ContentSection token={token} section="partners" heading="Surveys partners" controls={controls} />}
              {effectiveTab === "click-ads" && <ClickAdsSection token={token} />}
              {effectiveTab === "cashout" && <LiveCashoutTab />}
              {effectiveTab === "contest" && <DailyContestTab token={token} user={user} />}
              {effectiveTab === "affiliate-contest" && <AffiliateContestTab token={token} user={user} />}
              {effectiveTab === "withdraw" && <WithdrawTab token={token} balanceCents={user?.balanceCents} onOpenFaceVerification={() => setFaceScanOpen(true)} />}
              {effectiveTab === "history" && <HistoryTab token={token} />}
              {effectiveTab === "level" && <LevelTab token={token} go={pick} />}
              {effectiveTab === "invite" && <AffiliateTab token={token} />}
              {effectiveTab === "profile" && <ProfileTab token={token} user={user} go={pick} onSignOut={onSignOut} />}
              {effectiveTab === "help" && <HelpTab token={token} offerToken={user?.offerToken ?? ""} />}
              {effectiveTab === "contact" && <RedeemTab token={token} />}
            </>
          )}
        </main>

        {faceScanOpen && user && (
          <FaceVerificationScreen token={token} onClose={() => setFaceScanOpen(false)} />
        )}

        {/* Demo 7: the approved dashboard picture has no footer and the
            dashboard must fit on one phone screen — the dark footer
            (Follow us / copyright, ~208px) is hidden on the dashboard
            home tab only. It still shows on every other tab, and the
            theme control also lives in the avatar menu. */}
        {effectiveTab !== "dashboard" && (
        <Gate id="dash.shell.footer" group="Dashboard — Shell" label="Footer"><footer className="bg-[var(--ink-soft)] px-4 py-5 pb-24 text-center text-xs text-white/60 lg:pb-5">
          {/* Follow Us row — social links only. NO RSS/WiFi icon
              here (owner order 2026-11-20): the hidden owner entry
              lives ONLY in the pre-login homepage footer; inside a
              signed-in account nothing may open the admin panel. */}
          <Gate id="dash.shell.footer-follow" group="Dashboard — Shell" label="Footer follow row"><div className="mb-4 flex flex-wrap items-center justify-center gap-2" aria-label={translate(lang, "Follow us")}>
            <span className="font-display text-sm font-semibold text-white">{translate(lang, "Follow us")}</span>
            {socialLinks.map((s) => (
              <Gate key={s.platform} id="dash.shell.footer-social-link" group="Dashboard — Shell" label="Footer social link item"><a
                key={s.platform}
                href={s.url}
                target="_blank"
                rel="noreferrer"
                className="touch-hit relative inline-flex h-9 min-h-9 items-center justify-center rounded-full bg-white/10 px-4 text-sm font-semibold leading-none text-white ring-1 ring-white/15 transition hover:bg-[var(--brand)]"
              >
                {s.label}
              </a></Gate>
            ))}
          </div></Gate>
          <span className="flex flex-wrap items-center justify-center gap-3 lg:justify-start">
            <Gate id="dash.shell.footer-theme-pill" group="Dashboard — Shell" label="Footer theme pill"><FooterThemePill token={token} /></Gate>
            <Gate id="dash.shell.footer-copyright" group="Dashboard — Shell" label="Footer copyright line"><span>{translate(lang, "© 2026 TapOne. All rights reserved. · Launched 19 November 2026.")} {translate(lang, "All amounts in {0}.").replace("{0}", user?.currency ?? "USD")}</span></Gate>
          </span>
        </footer></Gate>
        )}

        {/* mobile bottom nav — white bar, orange active */}
        <Gate id="dash.shell.bottom-nav" group="Dashboard — Shell" label="Bottom navigation bar"><nav
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe text-[var(--text)] md:inset-x-auto md:left-1/2 md:w-full md:max-w-3xl md:-translate-x-1/2 md:border-x lg:hidden"
          aria-label={translate(lang, "Dashboard")}
        >
          <div className={`grid ${bottomCols}`}>
            {bottomTabs.map((t) => (
              <Gate key={t.id} id="dash.shell.bottom-nav-item" group="Dashboard — Shell" label="Bottom nav tab item"><button
                key={t.id}
                type="button"
                onClick={() => pick(t.id)}
                aria-current={effectiveTab === t.id ? "page" : undefined}
                className={`flex h-16 min-w-0 flex-col items-center justify-center gap-1 px-1 text-xs font-normal ${
                  effectiveTab === t.id ? "text-[#f77419]" : "text-[var(--dim)]"
                }`}
              >
                {t.icon("h-6 w-6 shrink-0")}
                <span className="line-clamp-2 w-full break-words text-center text-[10px] leading-[1.1] [hyphens:auto] min-[400px]:text-[11px]">{t.label}</span>
              </button></Gate>
            ))}
            <Gate key="more" id="dash.shell.bottom-nav-more" group="Dashboard — Shell" label="Bottom nav More button"><button
              key="more"
              type="button"
              onClick={() => setMenuOpen(true)}
              className="flex h-16 min-w-0 flex-col items-center justify-center gap-1 px-1 text-xs font-normal text-[var(--dim)]"
            >
              {Icons.grid("h-6 w-6 shrink-0")}
              <span className="line-clamp-2 w-full break-words text-center text-[10px] leading-[1.1] [hyphens:auto] min-[400px]:text-[11px]">{translate(lang, "More")}</span>
            </button></Gate>
          </div>
        </nav></Gate>

        {/* mobile "more" sheet */}
        {menuOpen && (
          <Gate id="dash.shell.more-sheet" group="Dashboard — Shell" label="More sheet"><div ref={moreSheetRef} tabIndex={-1} className="fixed inset-0 z-40 bg-black/50 outline-none lg:hidden" role="dialog" aria-modal="true" aria-label={translate(lang, "All sections")}>
            <div className="absolute inset-x-0 bottom-0 rounded-t-3xl bg-[var(--surface)] p-5 pb-safe md:mx-auto md:max-w-3xl">
              <div className="mb-4 flex items-center justify-between">
                <Gate id="dash.shell.more-sheet-title" group="Dashboard — Shell" label="More sheet title"><p className="font-display text-lg font-bold">{translate(lang, "All sections")}</p></Gate>
                <Gate id="dash.shell.more-sheet-close" group="Dashboard — Shell" label="More sheet close button"><button
                  type="button"
                  aria-label={translate(lang, "Close menu")}
                  onClick={() => setMenuOpen(false)}
                  className="rounded-full bg-[var(--surface-2)] p-2"
                >
                  {Icons.x("h-5 w-5")}
                </button></Gate>
              </div>
              <Gate id="dash.shell.more-sheet-tabs" group="Dashboard — Shell" label="More sheet tab grid"><div className="grid grid-cols-2 gap-2">
                {moreTabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => pick(t.id)}
                    className={`flex items-center gap-2.5 rounded-xl px-3.5 py-3 text-sm font-normal ${
                      effectiveTab === t.id
                        ? "bg-[#f77419] text-white"
                        : "bg-[var(--surface-2)] text-[var(--text)]"
                    }`}
                  >
                    {t.icon("h-5 w-5")}
                    {t.label}
                  </button>
                ))}
              </div></Gate>
              {customLinks.length > 0 && (
                <Gate id="dash.shell.more-sheet-custom-links" group="Dashboard — Shell" label="More sheet custom links"><div className="mt-2 space-y-2">
                  {customLinks.map((l) => (
                    <a
                      key={l.id}
                      href={l.url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-2)] px-3.5 py-3 text-sm font-normal text-[var(--text)]"
                    >
                      {Icons.globe("h-5 w-5")}
                      {l.label}
                    </a>
                  ))}
                </div></Gate>
              )}
              <Gate id="dash.signout.more" group="Dashboard — Shell" label="Sign out in More menu"><button
                type="button"
                onClick={onSignOut}
                className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-red-500/10 px-4 py-3 text-sm font-semibold text-red-600 dark:text-red-400"
              >
                {Icons.logout("h-5 w-5")} {translate(lang, "Sign out")}
              </button></Gate>
            </div>
          </div></Gate>
        )}
        {/* One-time welcome bonus (owner order 2026-12-02): driven
            purely by the server-side flag on getMe — it shows on
            every dashboard visit until the user clicks Continue. */}
        {user?.welcomeBonusPending ? <WelcomeBonusPopup token={token} user={user} /> : null}
      </div>
    </div>
    </LangContext.Provider>
  );
}

// ------------------------------------------------------- welcome bonus popup
//
// One-time welcome bonus (owner order 2026-12-02): every NEW user gets
// a centre popup right after signup + login offering the Admin-set
// amount (default $0.50). The popup has ONLY a Continue button — no
// cross/close, no backdrop click, no Escape key — and the amount is
// added to the BALANCE ONLY when Continue is clicked (see
// claimWelcomeBonus in server/src/actions.ts). Until then the popup
// comes back on every dashboard visit: it is driven purely by the
// server-side welcomeBonusPending flag on getMe, never by browser
// storage, so closing the site or switching device cannot lose it.
// After the claim the flag is 0 and the popup never shows again.
// The text is the owner's exact English wording (with emojis); fix #8
// translates it through i18n like the rest of the signed-in chrome
// (English wording unchanged). The VIP look is the site's own gold +
// TapOne orange.
function WelcomeBonusPopup({ token, user }: { token: string; user: User }) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  const [claimed, setClaimed] = useState(false);
  const welcomeRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(!claimed, welcomeRef);
  const [error, setError] = useState<string | null>(null);
  const claim = useMutation({
    mutationFn: async () => api.claimWelcomeBonus({ token }),
    onSuccess: () => {
      // Claimed (or already claimed by an earlier tap that lost the
      // race) — hide the popup for good and refresh the balance.
      setClaimed(true);
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", token] });
    },
    onError: (err: unknown) => {
      setError(t(err instanceof Error ? err.message : "Something went wrong — please try again."));
    },
  });
  if (claimed) return null;
  return (
    <Gate id="dash.welcome.popup" group="Dashboard — Welcome popup" label="Welcome bonus popup"><div
      ref={welcomeRef}
      tabIndex={-1}
      className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-black/70 p-4 outline-none"
      role="dialog"
      aria-modal="true"
      aria-label={t("Welcome bonus")}
    >
      <div className="max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-3xl bg-[var(--surface)] text-center shadow-2xl ring-2 ring-[var(--gold)]">
        <div className="bg-gradient-to-r from-[#f7cb05] via-[#ff8d32] to-[#f7cb05] px-6 py-5">
          <div className="text-4xl" aria-hidden="true">🎁</div>
          <Gate id="dash.welcome.text" group="Dashboard — Welcome popup" label="Welcome text"><p className="mt-2 break-words font-display text-xl font-extrabold leading-snug text-white">
            {tf("🎉 {0}, welcome to TapOne, your bonus has been added {1} 🎉", user.name, fmt(user.welcomeBonusAmountCents))}
          </p></Gate>
        </div>
        <div className="px-6 py-5">
          <Gate id="dash.welcome.amount" group="Dashboard — Welcome popup" label="Bonus amount"><p className="font-display text-4xl font-extrabold text-[var(--brand)]">{fmt(user.welcomeBonusAmountCents)}</p></Gate>
          <Gate id="dash.welcome.note" group="Dashboard — Welcome popup" label="Bonus note"><p className="mt-1 text-sm text-[var(--dim)]">{t("Added to your balance when you continue — one time only.")}</p></Gate>
          {error && (
            <Gate id="dash.welcome.error" group="Dashboard — Welcome popup" label="Error line"><p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p></Gate>
          )}
          <Gate id="dash.welcome.continue-button" group="Dashboard — Welcome popup" label="Continue button"><button
            type="button"
            disabled={claim.isPending}
            onClick={() => { setError(null); claim.mutate(); }}
            className="mt-5 w-full rounded-full bg-[var(--brand)] px-6 py-3 font-display text-base font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {claim.isPending ? t("Adding…") : t("Continue")}
          </button></Gate>
        </div>
      </div>
    </div></Gate>
  );
}

// ------------------------------------------------------------ dashboard tab

// Demo 7 patch — gold coins flanking the open balance (pure CSS, no
// image files): glossy gradient gold circles with a "$" glyph, like the
// approved Demo 7 picture. Lighting comes from ABOVE (measured from the
// owner's close-up of the real demo coin, 271x276 px): the top of the
// coin is pale bright yellow #FFEEB2, fading down through bright golden
// yellow to deep orange-gold #FFB61C at the bottom. The highlight is a
// BROAD soft light across the top ~30% of the coin, brightest slightly
// above-left of centre — not a small spot. A flat or diagonal gradient
// reads matte/brown; this vertical + radial light is what makes the coin
// glow golden. Positioned absolutely around the amount.
function Coin({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute flex items-center justify-center rounded-full font-display font-extrabold text-[#af6d23] shadow-md ${className ?? ""}`}
      style={{
        background:
          "radial-gradient(ellipse 75% 48% at 42% 15%, rgba(255, 238, 178, 0.9) 0%, rgba(255, 217, 116, 0.55) 40%, rgba(255, 217, 116, 0) 65%), linear-gradient(180deg, #FFEEB2 0%, #FFD974 15%, #FEC84E 50%, #FDB926 78%, #FFB61C 100%)",
        boxShadow:
          "inset 0 2px 4px rgba(255, 255, 255, 0.5), inset 0 -2px 4px rgba(200, 130, 10, 0.25), 0 2px 6px rgba(0, 0, 0, 0.18)",
      }}
    >
      $
    </span>
  );
}

function DashboardHome({
  token,
  user,
  go,
  controls,
}: {
  token: string;
  user: User;
  go: (t: DashboardTab) => void;
  controls: SiteControls;
}) {
  const t = useT();
  const tf = useTf();
  // Earn shortcuts follow the same visibility as their tabs — a
  // shortcut to a hidden section never shows.
  const earnShortcuts = [
    { tab: "offers" as DashboardTab, icon: Icons.grid("h-6 w-6"), label: "Offers" },
    { tab: "surveys" as DashboardTab, icon: Icons.survey("h-6 w-6"), label: "Surveys" },
    { tab: "playtime" as DashboardTab, icon: Icons.game("h-6 w-6"), label: "Games" },
  ]
    .filter((s) => tabVisible(controls, s.tab))
    .map((s) => {
      const lbl = tabLabel(controls, s.tab, s.label);
      return { ...s, label: lbl === s.label ? t(lbl) : lbl };
    });
  return (
    <div className="dashboard-home overflow-x-clip">
      {/* Welcome + name stay together as one block (the standalone
          stretch spreads the five blocks below, never these two). */}
      <Gate id="dash.home.welcome-block" group="Dashboard — Home" label="Welcome block"><div>
        <Gate id="dash.home.welcome-label" group="Dashboard — Home" label="Welcome label"><p className="text-sm font-normal text-[var(--dim)]">{t("Welcome")}</p></Gate>
        <Gate id="dash.home.greeting" group="Dashboard — Home" label="Greeting heading"><h1 className={`mt-0.5 break-words font-display font-bold leading-snug [overflow-wrap:anywhere] ${dashGreetingCls(tf("Hi, {0}", user.name.split(" ")[0] ?? ""))}`}>
          {tf("Hi, {0}", user.name.split(" ")[0] ?? "")}
        </h1></Gate>
      </div></Gate>

      {/* balance hero — Demo 7: open balance, no box, coins around it.
          One-screen fit (owner order 2026-12-08): vertical spacing
          tightened so header + balance + tiles + level + both History
          rows fit above the bottom nav on a real phone (Safari chrome)
          and short laptop windows. No text, amount, order or colour changed. */}
      {homeVisible(controls, "balance") && (
      <section className="mt-3 text-center" aria-label={t("Balance")}>
        <Gate id="dash.home.balance-label" group="Dashboard — Home" label="Available balance label"><p className="h-4 truncate text-xs font-normal uppercase leading-4 tracking-wider text-[var(--dim)]">{t("Available balance")}</p></Gate>
        <div className="relative mx-auto mt-1 flex h-[3.25rem] w-fit items-center justify-center lg:h-16">
          {/* Demo 7 approved picture: coins are SMALLER than live and
              sit a visible gap away from the amount — left coin gap
              ~40px, top-right ~44px at 390px wide (measured from the
              picture; live had them stuck close). The coin gold is the
              demo's bright gold (~#FDC648 centre) and the "$" glyph is
              the demo's lighter warm brown #af6d23. The bottom-right
              coin is anchored to the Total earned line below, not to
              the amount: the amount's width changes with the balance,
              so a coin anchored to it overlaps the Total earned text
              when the balance is small (e.g. $0.00). Its gap to the
              Total earned text is ~32px. */}
          <Gate id="dash.home.balance-coins" group="Dashboard — Home" label="Balance coins"><Coin className="left-[-3.5rem] top-1/2 h-8 w-8 -translate-y-1/2 text-lg" /></Gate>
          <Gate id="dash.home.balance-coins" group="Dashboard — Home" label="Balance coins"><Coin className="right-[-3.25rem] -top-6 h-6 w-6 text-xs" /></Gate>
          <Gate id="dash.home.balance-amount" group="Dashboard — Home" label="Balance amount"><p className="font-display font-extrabold tracking-tight text-[var(--text)]">
            <Money cents={user.balanceCents} size="4xl" className="balance-amount" />
          </p></Gate>
        </div>
        <Gate id="dash.home.total-earned-line" group="Dashboard — Home" label="Total earned line"><p className="mt-1 text-sm text-[var(--dim)]">
          <span className="relative inline-block">
            {t("Total earned:")} <span className="font-bold text-[var(--text)]">{fmt(user.totalEarnedCents)}</span>
            <Gate id="dash.home.balance-coins" group="Dashboard — Home" label="Balance coins"><Coin className="right-[-2.75rem] top-1/2 h-5 w-5 -translate-y-1/2 text-xs" /></Gate>
          </span>
        </p></Gate>
        <div className="mt-3 flex flex-nowrap justify-center gap-3">
          <Gate id="dash.home.withdraw-button" group="Dashboard — Home" label="Withdraw button"><button
            type="button"
            onClick={() => go("withdraw")}
            className="h-11 min-w-0 max-w-44 flex-1 truncate rounded-full bg-[#f77419] px-3 font-display text-base font-bold text-white transition hover:bg-[var(--brand-deep)]"
          >
            {t("Withdraw")}
          </button></Gate>
          <Gate id="dash.home.earn-more-button" group="Dashboard — Home" label="Earn more button"><button
            type="button"
            onClick={() => go("offers")}
            className="h-11 min-w-0 max-w-44 flex-1 truncate rounded-full bg-[var(--surface)] px-3 font-display text-base font-bold text-[var(--text)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
          >
            {t("Earn more")}
          </button></Gate>
        </div>
      </section>
      )}

      {/* earn shortcuts — Demo 7 order: right after the balance hero,
          peach tiles with white icon circles */}
      {homeVisible(controls, "earn") && earnShortcuts.length > 0 && (
      <section className="mt-3 grid grid-cols-3 gap-3" aria-label={t("Earn")}>
        {earnShortcuts.map((s) => {
          const tile = (
          <button
            type="button"
            onClick={() => go(s.tab)}
            className="flex h-[5.625rem] flex-col items-center justify-center gap-1.5 overflow-hidden rounded-2xl bg-[#fff3e5] px-2 py-3 ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
          >
            <Gate id="dash.home.earn-tile-icon" group="Dashboard — Home" label="Earn tile icon"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--surface)] text-[#f77419]">
              {s.icon}
            </span></Gate>
            <Gate id="dash.home.earn-tile-label" group="Dashboard — Home" label="Earn tile label"><span className="w-full truncate text-center text-sm font-semibold leading-5">{s.label}</span></Gate>
          </button>
          );
          // Har tile ka apna Show/Hide switch (owner order 2026-12-19).
          return s.tab === "offers" ? (
            <Gate key={s.tab} id="dash.home.earn-tile-offers" group="Dashboard — Home" label="Earn tile Offers">{tile}</Gate>
          ) : s.tab === "surveys" ? (
            <Gate key={s.tab} id="dash.home.earn-tile-surveys" group="Dashboard — Home" label="Earn tile Surveys">{tile}</Gate>
          ) : (
            <Gate key={s.tab} id="dash.home.earn-tile-games" group="Dashboard — Home" label="Earn tile Games">{tile}</Gate>
          );
        })}
      </section>
      )}

      {/* level progress — real level from lifetime earnings */}
      {homeVisible(controls, "level") && <LevelCard token={token} go={go} />}

      {/* own history — Demo 7 patch: always shown, core dashboard */}
      <DashboardHistorySection token={token} user={user} go={go} />

    </div>
  );
}

// ------------------------------------------------------- dashboard history
// Demo 7 correction (owner order 2026-12-07): the dashboard shows the
// signed-in user's OWN History — exactly 2 rows, newest first,
// rolling, NO separate "History" heading — the rows sit directly in
// one card, like the approved Demo 7 picture. Clicking ANY row opens
// the full History page. When the user has fewer than 2 real entries,
// starter rows fill the rest (top to bottom: Two quick tasks, Welcome
// bonus). The Play surveys & games starter is GONE (owner order
// 2026-12-07). Starters are placeholders only — they never write
// transactions, balances or totals. The Welcome bonus is always ON
// lifetime (owner order 2026-12-07), so the Welcome starter always
// shows per the fill rule. The Two-tasks row shows $0.20 exactly as
// in the approved demo (owner order 2026-12-07); the Facebook /
// Trustpilot task amounts in Admin are untouched — never replace the
// row amount with a live calculated sum.
const TWO_TASKS_STARTER_CENTS = 20;

// History loading skeleton (fix #34, 2026-12-16): while History loads,
// reserve the EXACT space the loaded rows will take so the page does
// not jump when they arrive. The dashboard always shows exactly 2
// rows, so its skeleton is the same card with 2 placeholder rows of
// the same height (icon 40px + py-2.5). The full History tab skeleton
// mirrors one day-group card with 4 rows (icon 44px + py-3). Bars are
// shorter than the icon, so the icon alone sets each row's height —
// identical before and after loading.
function HistorySkeletonRow({
  iconClass,
  titleWidth,
  subWidth,
  pill,
  tallText,
}: {
  iconClass: string;
  titleWidth: string;
  subWidth: string;
  pill?: boolean;
  // Full History rows: the subtitle ("Offer earning · Dec 16, 5:39 PM")
  // wraps to 2 lines on phones, so the loaded text block is 52px
  // (20 + 32) and sets the row height; on wider screens it fits one
  // line (36px) and the 44px icon sets the height instead.
  tallText?: boolean;
}) {
  return (
    <>
      <span className={`flex shrink-0 items-center justify-center rounded-xl bg-[#fff3e5] ${iconClass}`} aria-hidden="true" />
      <span
        className={`min-w-0 flex-1 ${tallText ? "flex h-[52px] flex-col justify-center min-[480px]:h-9" : ""}`}
        aria-hidden="true"
      >
        <span className={`block h-3.5 animate-pulse rounded bg-[var(--border)] ${titleWidth}`} />
        <span className={`mt-1.5 block h-3 animate-pulse rounded bg-[var(--border)] ${subWidth}`} />
      </span>
      <span
        className={`shrink-0 animate-pulse bg-[var(--border)] ${pill ? "h-8 w-16 rounded-full" : "h-4 w-12 rounded"}`}
        aria-hidden="true"
      />
    </>
  );
}

function DashboardHistorySection({
  token,
  user,
  go,
}: {
  token: string;
  user: User;
  go: (t: DashboardTab) => void;
}) {
  const t = useT();
  const lang = useLang();
  const history = useQuery({
    queryKey: ["dashboard-history", token],
    queryFn: () => api.getHistory({ token, limit: 2 }),
    staleTime: 30_000,
  });
  // Real entries, newest first. A failed query falls back to [] so
  // the starters still show instead of a blank section.
  const real = (history.data?.entries ?? []).slice(0, 2);
  // Starter rows in the owner-ordered top-to-bottom order. They fill
  // the slots left by real entries and drop off from the bottom
  // first (Welcome, then Two tasks) as real entries arrive:
  // 0 real → [Two tasks, Welcome]; 1 real → [real, Two tasks];
  // 2+ real → no starters.
  const starterCount = Math.max(0, 2 - real.length);
  const starters = [
    {
      key: "tasks",
      title: t("Two quick tasks"),
      subtitle: t("Complete both tasks"),
      emoji: "📋",
      box: "bg-[#fff3e5] text-[#f77419]",
      right: (
        <span className="shrink-0 font-display text-base font-bold text-[#f77419]">
          {fmtSigned(TWO_TASKS_STARTER_CENTS)}
        </span>
      ),
      onClick: () => go("contact"),
    },
    {
      key: "welcome",
      title: t("Welcome bonus"),
      subtitle: t("For creating your account"),
      emoji: "🎉",
      box: "bg-[#fff3e5] text-[#f77419]",
      right: (
        <span className="shrink-0 font-display text-base font-bold text-[#f77419]">
          {fmtSigned(user.welcomeBonusAmountCents)}
        </span>
      ),
      onClick: () => go("history"),
    },
  ].slice(0, starterCount);
  return (
    <Gate id="dash.home.history-section" group="Dashboard — Home" label="History section"><section className="mt-3" aria-label={t("History")}>
      {history.isPending && !history.data ? (
        // Fix #34: same card, same 2 rows, same height as loaded —
        // the dashboard below/above does not move when rows arrive.
        <div aria-busy="true">
          <span className="sr-only">{t("Loading…")}</span>
          <ul
            aria-hidden="true"
            className="divide-y divide-[#f6f5f3] overflow-hidden rounded-3xl bg-[var(--surface)] ring-1 ring-[var(--border)]"
          >
            {[
              { title: "w-2/5", sub: "w-1/4" },
              { title: "w-1/3", sub: "w-1/5" },
            ].map((w, i) => (
              <li key={i} className="history-skeleton-row flex w-full items-center gap-3 px-3.5 py-2.5">
                <HistorySkeletonRow iconClass="h-10 w-10" titleWidth={w.title} subWidth={w.sub} />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        // Demo 7 approved picture: NO "History" heading — the rows sit
        // directly in one white card, separated by hairline dividers.
        <Gate id="dash.home.history-list" group="Dashboard — Home" label="History list"><ul className="divide-y divide-[#f6f5f3] overflow-hidden rounded-3xl bg-[var(--surface)] ring-1 ring-[var(--border)]">
          {real.map((e) => {
            const style = HISTORY_KIND_STYLE[e.kind] ?? HISTORY_KIND_FALLBACK;
            return (
              <Gate key={`real-${e.id}`} id="dash.home.history-row" group="Dashboard — Home" label="History row"><li key={`real-${e.id}`}>
                <button
                  type="button"
                  onClick={() => go("history")}
                  className="flex w-full items-center gap-3 px-3.5 py-2.5 text-start transition hover:bg-[var(--surface-2)]"
                >
                  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${style.box}`}>
                    <span className="text-xl leading-none" aria-hidden="true">{e.kind === "checkin_bonus" ? Icons.calendar("h-6 w-6") : (HISTORY_KIND_EMOJI[e.kind] ?? HISTORY_EMOJI_FALLBACK)}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <Gate id="dash.home.history-row-title" group="Dashboard — Home" label="History row title"><span className="block break-words text-sm font-semibold">
                      {e.reasonCode ? `${t("Money taken back")} — ${t(MONEY_BACK_REASON_LABELS[e.reasonCode] ?? "Other reason")}` : e.note ? t(e.note) : t(KIND_LABELS[e.kind] ?? e.kind)}
                    </span></Gate>
                    <span className="block text-xs text-[var(--dim)]">{fmtTimeAgo(e.createdAt, lang)}</span>
                  </span>
                  {e.amountCents !== 0 && (
                    <Gate id="dash.home.history-row-amount" group="Dashboard — Home" label="History row amount"><span
                      className={`shrink-0 font-display text-base font-bold ${
                        e.amountCents >= 0 ? "text-[#f77419]" : "text-[var(--dim)]"
                      }`}
                    >
                      {e.amountCents >= 0 ? "+" : ""}
                      {fmt(e.amountCents)}
                    </span></Gate>
                  )}
                </button>
              </li></Gate>
            );
          })}
          {starters.map((s) => (
            <Gate key={`starter-${s.key}`} id="dash.home.history-starter-row" group="Dashboard — Home" label="History starter row"><li key={`starter-${s.key}`}>
              <button
                type="button"
                onClick={s.onClick}
                className="flex w-full items-center gap-3 px-3.5 py-2.5 text-start transition hover:bg-[var(--surface-2)]"
              >
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${s.box}`}>
                  <span className="text-xl leading-none" aria-hidden="true">{s.emoji}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <Gate id="dash.home.history-starter-title" group="Dashboard — Home" label="History starter title"><span className="block truncate text-sm font-semibold">{s.title}</span></Gate>
                  <span className="block text-xs text-[var(--dim)]">{s.subtitle}</span>
                </span>
                {s.right}
              </button>
            </li></Gate>
          ))}
        </ul></Gate>
      )}
    </section></Gate>
  );
}

// ---------------------------------------------------------- check-in bonus

/** Live countdown text for the check-in timer ("23h 14m 32s" / "14m 32s"). */
function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
}

function CheckinBonus({ token }: { token: string }) {
  const t = useT();
  const tf = useTf();
  const checkin = useQuery({
    queryKey: ["checkin", token],
    queryFn: () => api.getCheckin({ token }),
    staleTime: 30_000,
  });
  const d = checkin.data;
  const todayPct = d
    ? Math.min(100, Math.round((d.todayEarnedCents / d.goalCents) * 100))
    : 0;
  // Live countdown to the next 24h window. Ticks every second while a
  // wait is running; when it hits zero the check-in state is refetched
  // once so the newly opened window shows immediately.
  const nextStartsAt =
    d?.waitingForNext && d.nextDayStartsAt
      ? Date.parse(d.nextDayStartsAt)
      : null;
  // Deadline countdown for the currently OPEN day, Day 1 included
  // (owner order 2026-12-18 #11): server sends todayEndsAt on every
  // open day. Same 1-second tick; when it hits zero the state is
  // refetched once so the reset to Day 1 shows immediately.
  const deadlineEndsAt =
    !d?.waitingForNext && d?.todayEndsAt
      ? Date.parse(d.todayEndsAt)
      : null;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (nextStartsAt === null && deadlineEndsAt === null) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [nextStartsAt, deadlineEndsAt]);
  const remainingMs = nextStartsAt === null ? 0 : Math.max(0, nextStartsAt - nowMs);
  const deadlineRemainingMs =
    deadlineEndsAt === null ? 0 : Math.max(0, deadlineEndsAt - nowMs);
  const refetchRef = useRef(checkin.refetch);
  refetchRef.current = checkin.refetch;
  const refetchedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      d?.waitingForNext &&
      d.nextDayStartsAt !== null &&
      d.nextDayStartsAt !== undefined &&
      nextStartsAt !== null &&
      remainingMs <= 0 &&
      refetchedForRef.current !== d.nextDayStartsAt
    ) {
      refetchedForRef.current = d.nextDayStartsAt;
      void refetchRef.current();
    }
  }, [d?.waitingForNext, d?.nextDayStartsAt, nextStartsAt, remainingMs]);
  const deadlineRefetchedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !d?.waitingForNext &&
      d?.todayEndsAt !== null &&
      d?.todayEndsAt !== undefined &&
      deadlineEndsAt !== null &&
      deadlineRemainingMs <= 0 &&
      deadlineRefetchedForRef.current !== d.todayEndsAt
    ) {
      deadlineRefetchedForRef.current = d.todayEndsAt;
      void refetchRef.current();
    }
  }, [d?.waitingForNext, d?.todayEndsAt, deadlineEndsAt, deadlineRemainingMs]);
  const earnUpToRaw = d
    ? tf("earn up to {0} per 7-day streak", fmt(d.weekTotalCents))
    : "";
  const earnUpTo =
    earnUpToRaw.charAt(0).toUpperCase() + earnUpToRaw.slice(1);
  // Waiting state (approved Demo 3 picture): the card shows the just-
  // completed day — "Day 1 of 7" with a full bar — while the server
  // reports the NEXT day as todayPosition and 0 earned during the
  // wait. Derive the display from the last completed day instead.
  const displayPosition = d?.waitingForNext
    ? (d.lastCompletedPosition ?? d.todayPosition)
    : (d?.todayPosition ?? 1);
  const displayEarnedCents = d?.waitingForNext
    ? d.goalCents
    : (d?.todayEarnedCents ?? 0);
  const displayPct = d?.waitingForNext ? 100 : todayPct;
  return (
    <section
      className="mb-4 rounded-3xl bg-white p-4 shadow-sm ring-1 ring-[#ffd9b3] sm:p-5"
      aria-label={t("Weekly Check-in")}
    >
      {/* Black + brand-orange look (owner orders 2026-12-09, v2+v4 — the
          gold/brown did not suit, then the orange did not suit
          either; 2026-12-10 the day cells moved to the lighter brand
          orange #ff8d32, the wordmark "One" colour, then to the even
          lighter theme orange #ffa25e — a filled box of the same
          colour looks darker than thin text in it): the dashboard's
          glossy gold coin stays, but the
          title and "Day X of 7" are black, and the day cells are the
          theme orange #ffa25e with black text (today ringed
          black). The timer stays a small orange accent. No ribbon,
          no 24-hours subtitle — the small timer on the progress row
          makes the window clear. */}
      <div className="flex items-center gap-2">
        <span className="relative inline-flex h-7 w-7 shrink-0">
          <Coin className="left-0 top-0 h-7 w-7 text-base" />
        </span>
        <Gate id="dash.checkin.title" group="Dashboard — Weekly check-in" label="Title"><h2 className="font-display text-xl font-bold text-[#1a1a1a]">
          {t("Weekly Check-in")}
        </h2></Gate>
      </div>
      <Gate id="dash.checkin.day-line" group="Dashboard — Weekly check-in" label="Day of 7 line"><p className="mt-1 text-sm font-semibold text-[#1a1a1a]">
        {tf("Day {0} of 7", displayPosition)}
      </p></Gate>

      {checkin.isPending ? (
        <Gate id="dash.checkin.loading" group="Dashboard — Weekly check-in" label="Loading line"><p className="mt-4 text-sm text-[var(--dim)]">
          {t("Loading your streak…")}
        </p></Gate>
      ) : checkin.isError && !d ? (
        <ErrorRetry compact message="This could not be loaded just now." onRetry={() => void checkin.refetch()} fetching={checkin.isFetching} />
      ) : d ? (
        <>
          {/* Progress row: earned on the left; the live countdown (when
              one is running) small on the right — no "Day X starts in"
              words, no big timer line below. flex-nowrap + ms-auto
              (owner order 2026-12-20): the timer NEVER wraps below
              the earned text, it always stays on the right; long
              amounts/languages wrap inside their own side instead. */}
          <div className="mt-3 flex flex-nowrap items-center justify-between gap-2">
            <Gate id="dash.checkin.earned-text" group="Dashboard — Weekly check-in" label="Earned text"><p className="min-w-0 font-display text-sm font-bold text-black">
              {tf("{0} of {1} earned", fmt(displayEarnedCents), fmt(d.goalCents))}
            </p></Gate>
            {d.waitingForNext && nextStartsAt !== null ? (
              <Gate id="dash.checkin.next-timer" group="Dashboard — Weekly check-in" label="Next day timer"><span className="ms-auto min-w-0 text-right text-xs font-semibold text-[#f97516]">
                ⏳ {tf("Next day in {0}", formatCountdown(remainingMs))}
              </span></Gate>
            ) : deadlineEndsAt !== null ? (
              <span className="ms-auto min-w-0 text-right text-xs font-semibold text-[#f97516]">
                ⏳ {tf("Finish today in {0}", formatCountdown(deadlineRemainingMs))}
              </span>
            ) : null}
          </div>
          {!d.waitingForNext && (
            <Gate id="dash.checkin.earn-line" group="Dashboard — Weekly check-in" label="Earn within 24 hours line"><p className="mt-1 text-xs font-semibold text-[var(--dim)]">
              {tf("Earn {0} within 24 hours", fmt(d.goalCents))}
            </p></Gate>
          )}
          <Gate id="dash.checkin.progress-bar" group="Dashboard — Weekly check-in" label="Progress bar"><div className="mt-2 h-2.5 overflow-hidden rounded-full bg-[#fdeeda]">
            <div
              className="h-full rounded-full"
              style={{
                width: `${displayPct}%`,
                background:
                  "linear-gradient(90deg, #fcb91e 0%, #f97516 100%)",
              }}
            />
          </div></Gate>

          {/* Day cells: theme orange #ffa25e (owner order
              2026-12-10 round 2 — #ff8d32 still looked dark as a
              filled box) + black text for
              today/completed (today also gets a black ring so it
              stays visible next to completed), white + orange ring
              for the next day while waiting, pale cream + lock/gift
              for future days. Completed days show ✓ Done. */}
          <Gate id="dash.checkin.days" group="Dashboard — Weekly check-in" label="Days row"><div
            className="mt-3 flex gap-1 sm:gap-2"
            aria-label={t("Your check-in streak, Day 1 to Day 7")}
          >
            {(d?.days ?? []).map((day, i) => {
              const cls = day.completed
                ? "bg-[#ffa25e] text-black"
                : day.isToday && d?.waitingForNext
                  ? "bg-white text-[#f77419] ring-2 ring-[#f77419]"
                  : day.isToday
                    ? "bg-[#ffa25e] text-black ring-2 ring-[#1a1a1a]"
                    : day.missed
                      ? "bg-[var(--surface-2)] text-[var(--dim)] opacity-60"
                      : "bg-[#fff9e8] text-black";
              return (
                <Gate key={day.dayKey} id="dash.checkin.day-box" group="Dashboard — Weekly check-in" label="Day box"><span
                  key={day.dayKey}
                  className={`flex h-16 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-xl px-0.5 text-center sm:px-1 ${cls}`}
                >
                  <Gate id="dash.checkin.day-label" group="Dashboard — Weekly check-in" label="Day label"><span className="max-w-full truncate text-xs font-bold tracking-wide">
                    {tf("Day {0}", i + 1)}
                  </span></Gate>
                  <Gate id="dash.checkin.day-amount" group="Dashboard — Weekly check-in" label="Day amount"><Money
                    cents={day.rewardCents}
                    size="checkin"
                    className="max-w-full font-display font-extrabold leading-none"
                  /></Gate>
                  <Gate id="dash.checkin.day-status" group="Dashboard — Weekly check-in" label="Day status"><span
                    className="max-w-full truncate text-[11px] font-semibold leading-none sm:text-xs"
                    aria-hidden="true"
                  >
                    {day.completed
                      ? t("✓ Done")
                      : day.missed
                        ? t("Missed")
                        : day.isToday
                          ? d?.waitingForNext
                            ? t("Next")
                            : t("Today")
                          : i === 6
                            ? "🎁"
                            : "🔒"}
                  </span></Gate>
                </span></Gate>
              );
            })}
          </div></Gate>

          <Gate id="dash.checkin.message" group="Dashboard — Weekly check-in" label="Bottom message"><p className="mt-3 text-center font-display text-sm font-bold text-black">
            {earnUpTo}
          </p></Gate>
        </>
      ) : null}
    </section>
  );
}


// ------------------------------------------------------------ section stats

function SectionStats({ token, kind, big }: { token: string; kind: "offerwall" | "survey" | "game"; big?: boolean }) {
  const t = useT();
  const stats = useQuery({
    queryKey: ["my-stats", token],
    queryFn: () => api.getMyStats({ token }),
  });
  const d = stats.data;
  // Money values use the length-adaptive Money component (owner order
  // 2026-12-02 — currency overflow): these cells are the same ~70px
  // 3-column boxes as the quick stats, and a raw fmt() string like
  // "PKR 64,967.10" painted 30px past the cell edge. Counts keep the
  // old text-lg look; USD money values keep their exact old classes
  // (xl tier: <=8 chars -> text-xl, e.g. "$234.75").
  const moneyCell = (cents: number | undefined): ReactNode =>
    cents == null ? (
      <span className={`font-display font-bold text-[var(--brand)] ${big ? "text-2xl" : "text-lg sm:text-xl"}`}>–</span>
    ) : (
      <Money cents={cents} size={big ? "2xl" : "xl"} className="font-display font-extrabold text-[var(--brand)]" />
    );
  const countCell = (n: number | undefined): ReactNode => (
    <span className={`font-display font-bold text-[var(--brand)] ${big ? "text-2xl" : "text-lg sm:text-xl"}`}>
      {n == null ? "–" : String(n)}
    </span>
  );
  const cells: [string, ReactNode][] =
    kind === "survey"
      ? [
          ["Surveys Completed", countCell(d?.surveysCompleted)],
          ["Survey Earnings", moneyCell(d?.surveyEarningsCents)],
          ["Pending Earnings", moneyCell(d?.pendingCents)],
        ]
      : kind === "game"
        ? [
            ["Challenges Completed", countCell(d?.challengesCompleted)],
            ["Challenge Earnings", moneyCell(d?.challengeEarningsCents)],
            ["Pending Earnings", moneyCell(d?.pendingCents)],
          ]
        : [
            ["Offers Completed", countCell(d?.offersCompleted)],
            ["Offer Earnings", moneyCell(d?.offerEarningsCents)],
            ["Pending Earnings", moneyCell(d?.pendingCents)],
          ];
  if (stats.isError && !d) {
    return (
      <div className="mb-6">
        <ErrorRetry compact message="This could not be loaded just now." onRetry={() => void stats.refetch()} fetching={stats.isFetching} />
      </div>
    );
  }
  const statsSection = (
    <section className="mb-6 grid grid-cols-3 gap-2 sm:gap-3" aria-label={t("Your stats in this section")}>
      {cells.map(([label, value]) => {
        const statCard = (
        <div
          className={
            big
              ? "min-w-0 rounded-[20px] bg-white p-[18px_8px] shadow-[0_6px_18px_rgba(249,117,22,0.10)] ring-1 ring-[#ffe3c2]"
              : "min-w-0 rounded-2xl bg-[var(--surface)] p-3 ring-1 ring-[var(--border)] sm:p-4"
          }
        >
          <p className="min-w-0">{value}</p>
          <p className={`mt-0.5 font-normal text-[var(--dim)] text-xs`}>{t(label)}</p>
        </div>
        );
        // Har section ke stats card ka apna switch (2026-12-19).
        return kind === "survey" ? (
          <Gate key={label} id="dash.surveys.stats-card" group="Dashboard — Surveys" label="Stats card">{statCard}</Gate>
        ) : kind === "game" ? (
          <Gate key={label} id="dash.games.stats-card" group="Dashboard — Games" label="Stats card">{statCard}</Gate>
        ) : (
          <Gate key={label} id="dash.offers.stats-card" group="Dashboard — Offers" label="Stats card">{statCard}</Gate>
        );
      })}
    </section>
  );
  return kind === "survey" ? (
    <Gate id="dash.surveys.stats-section" group="Dashboard — Surveys" label="Stats section">{statsSection}</Gate>
  ) : kind === "game" ? (
    <Gate id="dash.games.stats-section" group="Dashboard — Games" label="Stats section">{statsSection}</Gate>
  ) : (
    <Gate id="dash.offers.stats-section" group="Dashboard — Offers" label="Stats section">{statsSection}</Gate>
  );
}

// ------------------------------------------------------------ content tabs

type ContentListItem = ApiResponse<typeof api, "listContent">["items"][number];

/**
 * Collapses duplicate rows for the same partner to a single card,
 * preferring the featured row (the server dedupes within each kind
 * too; this covers the Offers tab merging offerwalls + survey walls).
 */
function dedupePartners(items: ContentListItem[]): ContentListItem[] {
  const kept: ContentListItem[] = [];
  const indexByPartner = new Map<string, number>();
  for (const item of items) {
    const key =
      (item.provider || "").trim().toLowerCase() ||
      (item.title || "").trim().toLowerCase();
    const at = indexByPartner.get(key);
    if (at === undefined) {
      indexByPartner.set(key, kept.length);
      kept.push(item);
    } else {
      const existing = kept[at];
      if (existing && !existing.featured && item.featured) kept[at] = item;
    }
  }
  return kept;
}

// Offerwall / survey-partner card tints (owner order 2026-11-30):
// soft pastel wash, surface at the top fading to the tint at the
// bottom, exactly like the reference picture (green, teal, purple…).
// Wall cards are PLAIN WHITE again (owner order 2026-11-30 — revert to
// the original system, pre-LOOK batch 2d45f4d): NO tint, NO swipe, NO
// pages. The solid-pastel tint made both live walls read green, and the
// swipe pages hid walls. A wall added later from Admin just joins the
// grid, so this problem cannot come back.

/**
 * Offerwalls card (owner order 2026-11-21, TimeBucks model): ONLY the
 * partner's logo centred on a white card with its name below — no
 * payout, no description, no other text. A small badge (e.g. "+20%")
 * shows when the admin set one for that wall. Tapping the card opens
 * the partner's own wall website in a new tab — that IS the intended
 * behaviour on this tab; the wall itself is the partner's own page
 * with its own offers, TapOne only links to it. Individual surveys
 * and games live on their own tabs, never as wall cards.
 */
function OfferwallCard({ item, section }: { item: ContentListItem; section: "offerwalls" | "partners" }) {
  const tf = useTf();
  const [imgOk, setImgOk] = useState(true);
  const name = item.provider || item.title;
  const badgeEl = item.badge ? (
        <span className="absolute right-3 top-3 rounded-full bg-[#f77419] px-2 py-0.5 text-xs font-bold text-white">
          {item.badge}
        </span>
      ) : null;
  const logoEl = (
      <span className="flex h-16 items-center justify-center sm:h-20">
        {item.imageUrl && imgOk ? (
          <img
            src={item.imageUrl}
            srcSet={responsiveSrcSet(item.imageUrl, [160, 320])}
            sizes="160px"
            alt={name}
            className="max-h-16 max-w-[75%] object-contain mix-blend-multiply dark:rounded-lg dark:bg-white/90 dark:p-1 dark:mix-blend-normal sm:max-h-20"
            loading="lazy"
            decoding="async"
            onError={() => setImgOk(false)}
          />
        ) : (
          <span
            className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface-2)] font-display text-xl font-bold text-[var(--brand)]"
            aria-hidden="true"
          >
            {name.slice(0, 1).toUpperCase()}
          </span>
        )}
      </span>
  );
  const nameEl = (
      <span className="mt-3 block truncate text-center font-display text-sm font-semibold text-[var(--text)] sm:text-base">
        {name}
      </span>
  );
  // Offers aur Surveys partners ke card hisso ke alag Show/Hide
  // switches (owner order 2026-12-19); look/order bilkul same.
  const inner = (
    <>
      {section === "partners" ? (
        <Gate id="dash.partners.card-badge" group="Dashboard — Surveys partners" label="Partner card badge">{badgeEl}</Gate>
      ) : (
        <Gate id="dash.offers.card-badge" group="Dashboard — Offers" label="Offer card badge">{badgeEl}</Gate>
      )}
      {section === "partners" ? (
        <Gate id="dash.partners.card-logo" group="Dashboard — Surveys partners" label="Partner card logo">{logoEl}</Gate>
      ) : (
        <Gate id="dash.offers.card-logo" group="Dashboard — Offers" label="Offer card logo">{logoEl}</Gate>
      )}
      {section === "partners" ? (
        <Gate id="dash.partners.card-name" group="Dashboard — Surveys partners" label="Partner card name">{nameEl}</Gate>
      ) : (
        <Gate id="dash.offers.card-name" group="Dashboard — Offers" label="Offer card name">{nameEl}</Gate>
      )}
    </>
  );
  // Original look (owner order 2026-11-30, revert to 2d45f4d): plain
  // white card, logo centred, name centred below — no tint, no aspect.
  const cls =
    "relative block rounded-2xl bg-[var(--surface)] px-4 py-6 ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]";
  const card = item.url ? (
    <a
      href={item.url}
      target="_blank"
      rel="noreferrer"
      aria-label={tf("Open {0}", name)}
      className={cls}
    >
      {inner}
    </a>
  ) : (
    <div className={cls} aria-label={name}>
      {inner}
    </div>
  );
  return section === "partners" ? (
    <Gate id="dash.partners.card" group="Dashboard — Surveys partners" label="Partner card">{card}</Gate>
  ) : (
    <Gate id="dash.offers.card" group="Dashboard — Offers" label="Offer card">{card}</Gate>
  );
}

// Error retry (owner order 2026-12-14): when loading fails (slow
// net, server hiccup) the section must say so and offer a Try again
// button — never look empty as if there is no data.
function ErrorRetry({ message, onRetry, fetching, compact }: { message: string; onRetry: () => void; fetching?: boolean; compact?: boolean }) {
  const t = useT();
  return (
    <Gate id="dash.shell.error-box" group="Dashboard — Shell" label="Error box in sections"><div className={compact
      ? "mt-4 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-6 text-center"
      : "mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center"}>
      <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--dim)]">{t(message)}</p>
      <Gate id="dash.shell.error-retry" group="Dashboard — Shell" label="Error try again button"><button
        type="button"
        onClick={onRetry}
        disabled={fetching}
        className="mt-4 rounded-full bg-[#f77419] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
      >
        {fetching ? t("Trying again…") : t("Try again")}
      </button></Gate>
    </div></Gate>
  );
}

function ContentSection({
  token,
  section,
  heading,
  controls,
}: {
  token: string;
  /**
   * One tab, one section (owner order 2026-11-30, reversing the
   * 2026-11-21 order): each partner wall's card shows where its
   * Admin "Show in" choice puts it — Offerwalls, Survey Partners,
   * or both. A survey wall never leaks into the other tab. Feed
   * marker rows (a survey/game row with an Items feed URL) are not
   * cards at all — listContent drops them server-side — and the
   * Surveys tab lists individual surveys from the partners' own
   * feeds.
   */
  section: "offerwalls" | "partners";
  heading?: string;
  controls: SiteControls;
}) {
  // SectionStats and the section meta below still think in kinds.
  const kind = section === "partners" ? ("survey" as const) : ("offerwall" as const);
  const query = useQuery({
    queryKey: ["content", section, token],
    queryFn: () => api.listContent({ token, section }),
  });
  const meta = {
    offerwall: {
      title: "Offerwalls",
      icon: Icons.grid("h-10 w-10"),
      empty:
        "No offerwalls are live yet. Our partners are reviewing TapOne — as soon as one approves us, its offers will appear here for you.",
    },
    survey: {
      title: "Surveys",
      icon: Icons.survey("h-10 w-10"),
      empty:
        "No survey partners are live yet. When a survey network approves TapOne, surveys for you will appear here.",
    },
    game: {
      title: "Games",
      icon: Icons.game("h-10 w-10"),
      empty:
        "No games are live yet. Game partners are reviewing TapOne — approved games will appear here, with the best ones featured on the home page.",
    },
  }[kind];
  // One card per partner (owner order 2026-11-21): the same partner
  // can hold an offerwall row and a survey row that both show in this
  // section, so duplicates collapse here as well as server-side.
  const allItems = dedupePartners(query.data?.items ?? []);
  const t = useT();
  const loading = query.isPending;
  // Demo 5 (owner pick 2026-12-08, Survey Partners + Offerwalls):
  // soft peach page background, 30px heading, big stat boxes.
  // Cards stay exactly live (owner order 2026-12-08:
  // look only, cards NOT bigger). The grid, CheckinBonus,
  // data and links stay live.
  const isDemo5 = section === "partners" || section === "offerwalls";
  // Offers aur Surveys partners ki har cheez ka apna Show/Hide
  // switch (owner order 2026-12-19); look/text/order bilkul same,
  // sirf Gate id section ke hisaab se badalta hai.
  const headingEl = (
    <h1 className={`font-display font-bold ${isDemo5 ? "text-[30px]" : "text-2xl sm:text-3xl"}`}>{t(heading ?? meta.title)}</h1>
  );
  const statsEl = (
    <div className="mt-5">
      <SectionStats token={token} kind={kind} big={isDemo5} />
    </div>
  );
  const loadingEl = <p className="mt-8 text-sm text-[var(--dim)]">{t("Loading…")}</p>;
  const gridEl = (
    <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
      {allItems.map((item) => (
        <OfferwallCard key={item.id} item={item} section={section} />
      ))}
    </div>
  );
  const emptyEl = (
    <div className="mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
      <span className="text-[var(--brand)]">{meta.icon}</span>
      <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--dim)]">{t(meta.empty)}</p>
    </div>
  );
  const page = (
    <div
      className={
        isDemo5
          ? "mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
          : undefined
      }
    >
      {kind === "survey" && homeVisible(controls, "checkin") && <CheckinBonus token={token} />}
      {section === "partners" ? (
        <Gate id="dash.partners.heading" group="Dashboard — Surveys partners" label="Heading">{headingEl}</Gate>
      ) : (
        <Gate id="dash.offers.heading" group="Dashboard — Offers" label="Heading">{headingEl}</Gate>
      )}
      {section === "partners" ? (
        <Gate id="dash.partners.stats-wrap" group="Dashboard — Surveys partners" label="Stats area">{statsEl}</Gate>
      ) : (
        <Gate id="dash.offers.stats-wrap" group="Dashboard — Offers" label="Stats area">{statsEl}</Gate>
      )}
      {loading ? (
        section === "partners" ? (
          <Gate id="dash.partners.loading" group="Dashboard — Surveys partners" label="Loading line">{loadingEl}</Gate>
        ) : (
          <Gate id="dash.offers.loading" group="Dashboard — Offers" label="Loading line">{loadingEl}</Gate>
        )
      ) : query.isError ? (
        <ErrorRetry message="This could not be loaded just now." onRetry={() => void query.refetch()} fetching={query.isFetching} />
      ) : allItems.length > 0 ? (
        section === "partners" ? (
          <Gate id="dash.partners.grid" group="Dashboard — Surveys partners" label="Partner grid">{gridEl}</Gate>
        ) : (
          <Gate id="dash.offers.grid" group="Dashboard — Offers" label="Offer grid">{gridEl}</Gate>
        )
      ) : section === "partners" ? (
        <Gate id="dash.partners.empty-box" group="Dashboard — Surveys partners" label="Empty box">{emptyEl}</Gate>
      ) : (
        <Gate id="dash.offers.empty-box" group="Dashboard — Offers" label="Empty box">{emptyEl}</Gate>
      )}
    </div>
  );
  return section === "partners" ? (
    <Gate id="dash.partners.page" group="Dashboard — Surveys partners" label="Surveys partners page">{page}</Gate>
  ) : (
    <Gate id="dash.offers.page" group="Dashboard — Offers" label="Offers page">{page}</Gate>
  );
}

// ------------------------------------------------------------- Click Ads
//
// Click Ads (owner order 2026-12-12, replaces the old video-ad
// section): the user taps "Click Ad", the Adsterra Smartlink (or a
// pop-under script set in Admin) opens the advertiser in a new tab, and the user must stay away for
// 10 seconds. Returning after 10+ seconds credits $0.001 and shows
// "You won $0.001"; returning sooner credits nothing and shows
// "You came back from the ad, click again". The ad NEVER opens on
// its own — only on the button tap. LIMIT: at most 20 completed
// clicks per IP per rolling 1-hour window (tracked by IP, not
// account — the same WiFi/IP shares the same 20 even across
// accounts; deliberate, owner-confirmed). When the 20 are used up
// the button disables and a 1-hour countdown shows until the next
// 20 free up. The server enforces both the 10-second floor and
// the IP limit; the client timers here only mirror them.
//
// DIRECT OPEN (owner order 2026-12-12): no loading step between
// the tap and the ad. The server session mint runs in PARALLEL
// with the tap, never awaited before firing, and the visible
// 10-second countdown starts at the tap moment. Script mode
// isolation (fix #13, replacing the old same-page registration
// gate + overlay sweep): the pop-under script runs only inside
// the sandboxed /click-ads-frame (opaque origin — it cannot read
// session/admin tokens or this DOM), sized exactly over the Click
// Ad button while clickable, so its handlers/overlay anchor get
// the real tap and nothing outside the button can fire it; taps
// elsewhere never reach it. Honest limits: the script must have
// finished loading before the tap to fire instantly, its own
// frequency cap can still refuse a repeat button tap, and the 10
// seconds measure time away from this tab (the browser cannot
// see inside the advertiser's tab) — the owner's live test after
// redeploy is the final proof the pop-under opens and credits.
//
// Look: the approved Demo 7 look, same-to-same — white background,
// state box 325x190 CSS px, 36px radius, strong orange glow, 48px
// icon, 28px bold brand-orange text, big button 325x64, and the
// Total earning pill top-right (3 decimals, $0.000 at the start,
// growing $0.001 per completed click). Icons keep the old section's
// rule (owner order 2026-12-12): 🍿 popcorn in every state before
// completion (entry, counting, early return, limit), 🎬 clapperboard
// on the won state. While the 10 seconds run, the box shows the
// countdown ticking down live ("Wait 9s" …) so the user can see how
// many seconds are happening; the credit rules are unchanged —
// back before the full 10 seconds means no money, click again.
// The per-click user share is sub-cent, so clicks accumulate in
// millicents and whole cents reach the balance once $0.01 (10
// clicks) has accumulated. No History rows (sub-cent rows would
// confuse users into thinking each click pays $0.01).

type ClickAdsPhase = "entry" | "waiting" | "won" | "early" | "empty" | "noad";

function ClickAdsSection({ token }: { token: string }) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  const stats = useQuery({
    queryKey: ["click-ads-stats", token],
    queryFn: () => api.getClickAdsStats({ token }),
  });
  // Daily user cap: how many completed clicks this user still
  // has today (rolling 24 hours) and when the next slot frees. A separate
  // lightweight call — startClickAd mints a pending session row,
  // so it must NOT be called just to read the count.
  const status = useQuery({
    queryKey: ["click-ads-status", token],
    queryFn: () => api.getClickAdsStatus({ token }),
  });
  const clicksLeftToday = status.data?.remaining;
  const resetAtMs = status.data?.resetAtMs ?? null;
  // Live 1-second tick for the daily-limit countdown. Only runs
  // while a reset is pending.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (resetAtMs === null) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [resetAtMs]);
  const limitMsLeft = resetAtMs === null ? 0 : Math.max(0, resetAtMs - nowMs);
  // When the countdown hits zero a slot has refreshed: refetch
  // the status once.
  const refetchedForRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      resetAtMs !== null &&
      Date.now() >= resetAtMs &&
      refetchedForRef.current !== resetAtMs
    ) {
      refetchedForRef.current = resetAtMs;
      void queryClient.invalidateQueries({ queryKey: ["click-ads-status", token] });
    }
  }, [nowMs, resetAtMs, queryClient, token]);

  const [phase, setPhase] = useState<ClickAdsPhase>("entry");
  // Visible 10-second countdown (owner order 2026-12-12): when the
  // click starts, the box counts the seconds down live so the user
  // can see how many seconds are happening. Display only — the
  // server's 10-second floor still decides the credit.
  const [waitEndsAtMs, setWaitEndsAtMs] = useState<number | null>(null);
  const [waitNowMs, setWaitNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (phase !== "waiting") return;
    setWaitNowMs(Date.now());
    const id = setInterval(() => setWaitNowMs(Date.now()), 200);
    return () => clearInterval(id);
  }, [phase]);
  const waitSecondsLeft =
    waitEndsAtMs === null
      ? 10
      : Math.max(0, Math.ceil((waitEndsAtMs - waitNowMs) / 1000));
  const [error, setError] = useState<string | null>(null);
  const [lastEarnedMillicents, setLastEarnedMillicents] = useState(0);
  const amountRef = useRef(0);
  const completingRef = useRef(false);
  const autoTimerRef = useRef<number | null>(null);
  const noPopTimerRef = useRef<number | null>(null);
  const perClickMillicents = stats.data?.perClickUserMillicents ?? 0;
  // One in-progress click. The tap starts it synchronously (pop-
  // under fires from the same tap, countdown starts at the tap);
  // the server mint runs in parallel and reconciles into this
  // record when it resolves.
  type ActiveClick = {
    id: number;
    startedAtMs: number;
    left: boolean;
    leftAtMs: number;
    leftViaHidden: boolean;
    // Audit #30: accumulated milliseconds with the TapOne tab
    // hidden/blurred (ad in front), and when the current away
    // interval began (0 = present). Credit needs 10s away.
    awayMs: number;
    awaySinceMs: number;
    isHidden: boolean;
    isBlurred: boolean;
    sessionId: string | null;
    mint: Promise<ApiResponse<typeof api, "startClickAd"> | null> | null;
    mintError: unknown;
    // Proof sequence (#18): rotated one-time challenges.
    challenge: string;
    awayStampedAtMs: number;
    heartbeatChallenge: string;
    completeChallenge: string;
  };
  const activeClickRef = useRef<ActiveClick | null>(null);
  const clickSeqRef = useRef(0);
  // Event types of the current tap sequence already let through
  // the guard (pointerdown -> touchend -> click …): each type
  // passes once per tap, so repeat taps while counting are stopped
  // before they can re-fire the pop-under.
  const passedButtonEventsRef = useRef<Set<string>>(new Set());
  const clicksLeftRef = useRef<number | undefined>(undefined);
  clicksLeftRef.current = clicksLeftToday;
  const phaseRef = useRef<ClickAdsPhase>("entry");
  phaseRef.current = phase;
  const startClickRef = useRef<(eventType?: string) => boolean>(() => false);
  const rewardsKnownOffRef = useRef(false);
  rewardsKnownOffRef.current = stats.data !== undefined && perClickMillicents <= 0;
  // Proof sequence (#18): the click session + one-time challenge
  // are minted BEFORE the tap (section open / after each click),
  // so the tap itself can open TapOne's /click-ad-go redirect —
  // the server-observed ad-open proof — with no async gap and no
  // popup-blocker fight. Refreshed before the 5-minute TTL.
  type PreparedClick = {
    session: ApiResponse<typeof api, "startClickAd">;
    preparedAtMs: number;
  };
  const preparedRef = useRef<PreparedClick | null>(null);
  const preparingRef = useRef(false);
  const heartbeatTimerRef = useRef<number | null>(null);
  const prepareClick = async () => {
    if (preparingRef.current || activeClickRef.current) return;
    if (clicksLeftRef.current === 0 || rewardsKnownOffRef.current) return;
    const cur = preparedRef.current;
    if (cur && Date.now() - cur.preparedAtMs < 4 * 60_000) return;
    preparingRef.current = true;
    try {
      const session = await api.startClickAd({
        token,
        deviceSignal: navigator.userAgent,
      });
      preparedRef.current = session.available
        ? { session, preparedAtMs: Date.now() }
        : null;
    } catch {
      preparedRef.current = null;
    } finally {
      preparingRef.current = false;
    }
  };
  const prepareRef = useRef(prepareClick);
  prepareRef.current = prepareClick;
  useEffect(() => {
    void prepareRef.current();
    const id = window.setInterval(() => void prepareRef.current(), 30_000);
    return () => window.clearInterval(id);
  }, [status.data?.remaining, stats.data?.perClickUserMillicents]);

  // The frame was armed when the dashboard mounted; the section
  // registers its tap handler while open. If a
  // script is already present it may be spent (the user left the
  // section mid-count, so finishClick never re-armed it, and the
  // next tap ran the countdown and credited with NO ad opening —
  // caught in stress testing 2026-12-12): inject a fresh one on
  // every section open so the next tap always has a live script.
  useEffect(() => {
    if (status.data) ensureClickAdsArmed(status.data.adCode);
    // Re-arm only a READY script a tap already spent. A ready
    // unspent preload is used as-is (reloading it could delay
    // readiness on a slow connection), and a still-loading one
    // must not be restarted (re-injecting the same URL mid-load
    // can coalesce with the in-flight request).
    if (isClickAdsScriptSpent() && getClickAdsScriptStatus() === "ready")
      rearmClickAdsScript();
    // The isolated frame clipped over the button is the ad
    // opener; its reported taps start the same flow. Re-sync its
    // rect every frame while the section is open so
    // scroll/resize/layout shifts can never leave it covering
    // anything but the button, and hide it in every non-clickable
    // state (counting past the tap hold, limit, rewards off).
    setClickAdsOverlayTapHandler(() => startClickRef.current("click"));
    let raf = 0;
    const syncLoop = () => {
      const p = phaseRef.current;
      syncClickAdsOverlay(
        (p === "entry" || p === "won" || p === "early" || p === "noad") &&
          clicksLeftRef.current !== 0 &&
          !rewardsKnownOffRef.current,
      );
      raf = requestAnimationFrame(syncLoop);
    };
    raf = requestAnimationFrame(syncLoop);
    return () => {
      cancelAnimationFrame(raf);
      setClickAdsOverlayTapHandler(null);
      hideClickAdsOverlay();
    };
  }, [status.data?.adCode]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["click-ads-stats", token] });
    void queryClient.invalidateQueries({ queryKey: ["click-ads-status", token] });
  };

  // Finish the current click: reconcile with the parallel mint
  // first (it may still be in flight if the user returned fast),
  // then the server decides — credited (10+ seconds away),
  // tooEarly (back sooner, no credit), or limitReached (the IP's
  // 10 for today are used up). A refused/failed mint credits
  // nothing and lands on the limit/empty/error state.
  const finishClick = async () => {
    const active = activeClickRef.current;
    if (!active || completingRef.current) return;
    completingRef.current = true;
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    if (noPopTimerRef.current !== null) {
      window.clearTimeout(noPopTimerRef.current);
      noPopTimerRef.current = null;
    }
    try {
      // No pop, no credit (owner bug 2026-12-12): if neither pop
      // signal fired during this click, the ad never opened —
      // re-armed script still loading, spent, or refused. Show
      // the redo state, credit nothing, and let the finally
      // re-arm a fresh script so the next tap opens the ad.
      if (getClickAdsPopSignalAtMs() < active.startedAtMs - 250) {
        activeClickRef.current = null;
        setWaitEndsAtMs(null);
        // Fix 15 (2026-12-19): ad never opened is NOT "came back
        // early" — say what actually happened.
        setPhase("noad");
        refresh();
        return;
      }
      // Never let a hung mint/complete wedge the section: without
      // a timeout one stuck request left activeClick set forever
      // and every later tap did nothing (no ad, no countdown).
      const withTimeout = async <T,>(promise: Promise<T>, ms: number) =>
        Promise.race([
          promise,
          new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error("Network timeout.")), ms),
          ),
        ]);
      const session = active.mint
        ? await withTimeout(active.mint, 8000).catch((e) => {
            active.mintError = e;
            return null;
          })
        : null;
      if (activeClickRef.current !== active) return;
      if (!session?.available) {
        activeClickRef.current = null;
        setWaitEndsAtMs(null);
        if (active.mintError) {
          setError(
            active.mintError instanceof Error
              ? t(active.mintError.message)
              : t("Something went wrong."),
          );
          setPhase("entry");
        } else {
          // Limit reached shows the timer state; rewards off shows
          // the empty card. No credit either way.
          setPhase(session && session.remaining <= 0 ? "entry" : "empty");
        }
        refresh();
        return;
      }
      // Stayed-away total (#30), closing any open away interval.
      const stayedAwayMs =
        active.awayMs +
        (active.awaySinceMs > 0 ? Date.now() - active.awaySinceMs : 0);
      // The mint lands a beat after the tap, so a user who
      // returns at exactly 10s away can be a few hundred ms
      // short of the server's 10s session age — wait that out
      // instead of rejecting a full stay.
      const settleMs = Math.max(active.startedAtMs, active.leftAtMs || active.startedAtMs, active.awayStampedAtMs ? active.awayStampedAtMs - 500 : 0) + 10800 - Date.now();
      if (stayedAwayMs >= 10000 && settleMs > 0)
        await new Promise((r) => window.setTimeout(r, settleMs));
      if (activeClickRef.current !== active) return;
      if (!active.completeChallenge) {
        // Proof sequence never completed (away stamp / heartbeat
        // refused): sending an empty challenge only earns a raw
        // validation error on screen. Redo state instead.
        activeClickRef.current = null;
        setWaitEndsAtMs(null);
        setPhase("early");
        refresh();
        return;
      }
      const res = await withTimeout(
        api.completeClickAd({
          token,
          sessionId: session.sessionId,
          challenge: active.completeChallenge,
          deviceSignal: navigator.userAgent,
          returnedVisible: document.visibilityState === "visible",
          stayedAwayMs: Math.round(stayedAwayMs),
        }),
        10000,
      );
      if (activeClickRef.current !== active) return;
      activeClickRef.current = null;
      setWaitEndsAtMs(null);
      if (res.credited || res.alreadyCredited) {
        setLastEarnedMillicents(amountRef.current);
        setPhase("won");
      } else if (res.tooEarly || res.expired) {
        setPhase("early");
      } else {
        // limitReached — the count line + timer show the state.
        setPhase("entry");
      }
      refresh();
    } catch (e) {
      if (activeClickRef.current === active) {
        activeClickRef.current = null;
        setWaitEndsAtMs(null);
        setError(t(e instanceof Error ? e.message : "Something went wrong."));
        setPhase("entry");
        refresh();
      }
    } finally {
      completingRef.current = false;
      if (heartbeatTimerRef.current !== null) {
        window.clearTimeout(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
      // Fresh script + fresh proof session ready for next tap.
      rearmClickAdsScript();
      preparedRef.current = null;
      void prepareRef.current();
    }
  };
  const finishRef = useRef(finishClick);
  finishRef.current = finishClick;

  // Return detection: leaving (tab hidden / window blurred) arms
  // the return; coming back (visible / focused) finishes the
  // click. Tracked on the active click record, not the session id,
  // because the parallel mint may not have resolved yet when the
  // pop-under tab takes focus. Cleanup clears the auto timer when
  // the section unmounts (script/guard disarm is the arm effect).
  useEffect(() => {
    // Away tracking (#30): the click only earns if the TapOne
    // tab spends a full 10 seconds hidden or blurred (the ad
    // in front). Returning sooner finishes as too-early with
    // no credit; never leaving earns nothing either.
    const markAway = (active: ActiveClick, viaHidden: boolean) => {
      if (!active.left) {
        active.left = true;
        active.leftAtMs = Date.now();
        active.leftViaHidden = viaHidden;
        // Server-timed away stamp (2026-12-18): credit needs a
        // full server-timed 10s after this. Mint runs parallel to
        // the tap, so wait for it, then stamp. Best-effort: a lost
        // stamp simply earns nothing, never double-credits.
        void (async () => {
          try {
            const session = active.mint ? await active.mint : null;
            if (!session?.available || !session.sessionId) return;
            let away: Awaited<ReturnType<typeof api.markClickAdAway>> | null = null;
            for (let attempt = 0; attempt < 9; attempt++) {
              if (activeClickRef.current !== active) return;
              try {
                away = await api.markClickAdAway({
                  token,
                  sessionId: session.sessionId,
                  challenge: active.challenge,
                  deviceSignal: navigator.userAgent,
                  popSignalAtMs: getClickAdsPopSignalAtMs(),
                  visibility: viaHidden ? "hidden" : "blurred",
                });
              } catch { away = null; }
              if (away?.ok) break;
              // Ad-open hit may not be recorded yet (race with the
              // redirect) — wait and stamp again. Still inside the
              // server's 30s ad-open window; away clock starts at
              // the accepted stamp, so credit stays server-timed.
              await new Promise((r) => window.setTimeout(r, 700));
            }
            if (!away?.ok) return;
            active.awayStampedAtMs = Date.now();
            active.heartbeatChallenge = away.heartbeatChallenge;
            // Mid-away heartbeat (#18) at ~3s, retrying each
            // second inside the server's 2.5-9.5s window.
            const beat = async (attempt: number) => {
              if (activeClickRef.current !== active || active.completeChallenge)
                return;
              try {
                const hb = await api.clickAdHeartbeat({
                  token,
                  sessionId: session.sessionId,
                  challenge: active.heartbeatChallenge,
                  deviceSignal: navigator.userAgent,
                });
                if (hb.ok) {
                  active.completeChallenge = hb.completeChallenge;
                  return;
                }
              } catch { /* retry below */ }
              if (attempt < 6)
                heartbeatTimerRef.current = window.setTimeout(
                  () => void beat(attempt + 1),
                  1000,
                );
            };
            heartbeatTimerRef.current = window.setTimeout(
              () => void beat(0),
              3000,
            );
          } catch { /* no stamp, no credit */ }
        })();
      }
      if (active.awaySinceMs === 0) active.awaySinceMs = Date.now();
    };
    const markBack = (active: ActiveClick) => {
      if (active.isHidden || active.isBlurred) return;
      if (active.awaySinceMs > 0) {
        active.awayMs += Date.now() - active.awaySinceMs;
        active.awaySinceMs = 0;
      }
      if (!active.left) return;
      // Spurious blur/refocus (the pop-under opening behind this
      // tab, browser chrome, a notification): the tab was never
      // hidden and focus came back almost instantly. That is not
      // a return from the ad — keep the countdown running; the
      // away total stays near zero, so it cannot earn by itself.
      if (!active.leftViaHidden && Date.now() - active.leftAtMs < 1000) {
        active.left = false;
        active.awayMs = 0;
        return;
      }
      void finishRef.current();
    };
    const onVisibility = () => {
      const active = activeClickRef.current;
      if (!active) return;
      if (document.visibilityState === "hidden") {
        active.isHidden = true;
        markAway(active, true);
      } else if (document.visibilityState === "visible") {
        active.isHidden = false;
        active.isBlurred = false;
        markBack(active);
      }
    };
    const onBlur = () => {
      const active = activeClickRef.current;
      if (!active) return;
      active.isBlurred = true;
      markAway(active, false);
    };
    const onFocus = () => {
      const active = activeClickRef.current;
      if (!active) return;
      active.isBlurred = false;
      active.isHidden = document.visibilityState === "hidden";
      markBack(active);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      if (autoTimerRef.current !== null)
        window.clearTimeout(autoTimerRef.current);
      if (noPopTimerRef.current !== null)
        window.clearTimeout(noPopTimerRef.current);
    };
  }, []);

  // DIRECT OPEN: synchronous tap handler. The armed pop-under
  // receives this same tap (guard lets the button's tap sequence
  // through) and opens the ad immediately — nothing is awaited
  // first. The countdown starts at the tap moment and the server
  // mint runs in parallel, reconciling into the active record.
  // Started on pointerdown so the click record exists before the
  // script's touchend/click trigger; the click handler is the
  // keyboard fallback and dedupes on the active record. Returns
  // whether a click actually started.
  const startClick = (eventType = "click"): boolean => {
    // Self-heal a wedged click record (hung request, missed
    // return): a stale active record must never eat later taps.
    const stale = activeClickRef.current;
    let healedStale = false;
    if (
      stale &&
      !completingRef.current &&
      Date.now() - stale.startedAtMs > 310000
    ) {
      healedStale = true;
      activeClickRef.current = null;
      if (autoTimerRef.current !== null) {
        window.clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      setWaitEndsAtMs(null);
      setPhase("entry");
    }
    if (activeClickRef.current || (phase === "waiting" && !healedStale))
      return false;
    if (clicksLeftToday === 0) return false;
    setError(null);
    if (stats.data !== undefined && perClickMillicents <= 0) {
      // Rewards off in Admin: no pop-under (guard blocks it too),
      // show the empty card and refresh in case they were turned
      // back on.
      setPhase("empty");
      refresh();
      return false;
    }
    // Smartlink mode opens on the click itself (not pointerdown,
    // which some mobile browsers do not treat as a pop-up
    // gesture); the countdown below starts in the same handler,
    // so seconds run alongside the ad with no delay. Script mode
    // keeps starting on pointerdown so its tap sequence is ready.
    if (getClickAdsConfig()?.kind === "link" && eventType === "pointerdown")
      return false;
    // Proof sequence (#18): no prepared session = no ad open.
    // Opening the raw Smartlink without the server challenge
    // would earn nothing, so wait for the pre-mint instead of
    // sending the user to an ad that cannot credit.
    const prepared = preparedRef.current;
    if (!prepared || Date.now() - prepared.preparedAtMs > 4.5 * 60_000) {
      preparedRef.current = null;
      void prepareRef.current();
      return false;
    }
    preparedRef.current = null;
    const startedAtMs = Date.now();
    const clickAdsCfg = getClickAdsConfig();
    if (clickAdsCfg?.kind === "link") {
      // Open TapOne's one-time redirect: the server stamps the
      // ad-open, then 302s to the Smartlink (#18).
      const opened = window.open(prepared.session.adGoPath, "_blank");
      if (opened) {
        try { opened.opener = null; } catch { /* cross-origin */ }
        noteClickAdsPopSignal();
      }
    }
    const active: ActiveClick = {
      id: ++clickSeqRef.current,
      startedAtMs,
      left: false,
      leftAtMs: 0,
      leftViaHidden: false,
      awayMs: 0,
      awaySinceMs: 0,
      isHidden: false,
      isBlurred: false,
      sessionId: prepared.session.sessionId,
      mint: Promise.resolve(prepared.session),
      mintError: null,
      challenge: prepared.session.challenge,
      awayStampedAtMs: 0,
      heartbeatChallenge: "",
      completeChallenge: "",
    };
    activeClickRef.current = active;
    markClickAdsScriptSpent();
    passedButtonEventsRef.current = new Set();
    amountRef.current = prepared.session.perClickUserMillicents;
    setWaitEndsAtMs(startedAtMs + 10000);
    setWaitNowMs(startedAtMs);
    setPhase("waiting");
    // If the user never leaves this tab (pop-under opened behind
    // it, or they stayed on TapOne), the countdown ends with NO
    // credit (#30 — staying on the ad is mandatory): finish at
    // 10.2s so nobody is stuck on the counting card, and the
    // server rejects it for lack of away time. While the user
    // IS away on the ad this timer must not finish the click —
    // returning does that, whenever it happens (session TTL
    // 5 minutes on the server). A second timer ends a click
    // still present after the TTL window the same way.
    autoTimerRef.current = window.setTimeout(() => {
      const a = activeClickRef.current;
      if (a && a.awaySinceMs === 0) void finishRef.current();
    }, 10200);
    // No-pop fast redo: a real pop signals within moments of the
    // tap (window.open / overlay anchor click). If nothing has
    // signalled after 2.5s the ad did not open — finish now with
    // the redo state and no credit instead of making the user
    // wait out a countdown for an ad that never showed.
    if (noPopTimerRef.current !== null)
      window.clearTimeout(noPopTimerRef.current);
    noPopTimerRef.current = window.setTimeout(() => {
      if (
        activeClickRef.current === active &&
        getClickAdsPopSignalAtMs() < active.startedAtMs - 250
      )
        void finishRef.current();
    }, 2500);
    return true;
  };
  startClickRef.current = startClick;

  return (
    <Gate id="dash.clickads.page" group="Dashboard — Click Ads" label="Click Ads page"><div className="mx-[-12px] -mt-4 flex min-h-[calc(100dvh-180px)] flex-col px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8">
      {/* Header row — title left, Total earning pill right (Demo 7
          look: the pill is the ONLY place the total shows). */}
      <div className="flex items-start justify-between gap-3">
        <Gate id="dash.clickads.heading" group="Dashboard — Click Ads" label="Heading"><h1 className="font-display text-[38px] font-bold leading-tight">{t("Click Ads")}</h1></Gate>
        <Gate id="dash.clickads.total-box" group="Dashboard — Click Ads" label="Total earning box"><div className="mt-1 shrink-0 rounded-2xl bg-white px-3 py-2 text-center shadow-[0_8px_20px_rgba(255,141,50,0.28)] ring-1 ring-[#ffe3c2]">
          <p className="text-xs font-medium text-[var(--dim)]">{t("Total earning")}</p>
          <p className="font-display text-sm font-bold">{fmtMillicents(stats.data?.earnedMillicents ?? 0)}</p>
        </div></Gate>
      </div>
      <Gate id="dash.clickads.instruction" group="Dashboard — Click Ads" label="Instruction line"><p className="mt-1 text-[15px] font-semibold leading-relaxed text-[var(--text)]">
        {t("Stay on the ad for 10 seconds")}
      </p></Gate>
      {/* Daily user cap: clicks left today, or the countdown
          until refresh when the 10 are used up. Ticks every
          second while the timer runs. */}
      {clicksLeftToday !== undefined && (
        <Gate id="dash.clickads.clicks-left" group="Dashboard — Click Ads" label="Clicks left line"><p className="mt-1 text-sm font-semibold leading-relaxed text-[var(--brand)]">
          {clicksLeftToday > 0
            ? tf(clicksLeftToday === 1 ? "{0} click left today" : "{0} clicks left today", clicksLeftToday)
            : resetAtMs !== null
              ? `⏳ ${t("Come back in")} ${formatCountdown(limitMsLeft)}`
              : t("No clicks left today")}
        </p></Gate>
      )}

      {/* State box — ONE box, same size and place in every state
          (Demo 7 look, "same to same"): 325x190 CSS px, 36px
          radius, white, thick warm orange glow, 48px icon, 28px
          bold brand-orange text. Only the text changes. */}
      <div className="flex flex-1 items-center justify-center py-6">
        <Gate id="dash.clickads.state-box" group="Dashboard — Click Ads" label="State box"><div className="flex h-[190px] w-full max-w-[325px] flex-col items-center justify-center rounded-[36px] bg-white px-5 text-center shadow-[0_16px_32px_rgba(255,141,50,0.55),0_4px_12px_rgba(255,141,50,0.30)]">
          <Gate id="dash.clickads.state-icon" group="Dashboard — Click Ads" label="State icon"><span className="text-[48px] leading-none" aria-hidden="true">{phase === "won" ? "🎬" : "🍿"}</span></Gate>
          <Gate id="dash.clickads.state-text" group="Dashboard — Click Ads" label="State text"><p className={`mt-3 font-display font-bold leading-tight text-[var(--brand)] ${phase === "entry" || phase === "early" || phase === "noad" ? "text-[23px]" : "text-[28px]"}`}>
            {phase === "won"
              ? `${t("You won")} ${fmtMillicents(lastEarnedMillicents)}`
              : phase === "early"
                ? t("You came back too early. Click again and stay 10 seconds.")
                : phase === "noad"
                  ? t("The ad did not open. Click again.")
                : phase === "empty"
                  ? t("No ads right now")
                  : phase === "waiting"
                    ? `${t("Wait")} ${waitSecondsLeft}s`
                    : t("Click the ad and stay there for 10 seconds")}
          </p></Gate>
        </div></Gate>
      </div>
      {error && (
        <Gate id="dash.clickads.error" group="Dashboard — Click Ads" label="Error line"><p role="alert" className="mb-3 text-center text-sm font-medium text-red-600 dark:text-red-400">{error}</p></Gate>
      )}

      {/* Big button below the box — same 325px as the box, 64px
          tall, brand orange, rounded-full (Demo 7 look). Its label
          is the only thing that changes with the state. */}
      <Gate id="dash.clickads.button" group="Dashboard — Click Ads" label="Click Ad button"><button
        type="button"
        data-tapone-click-ads-button=""
        onPointerDown={() => startClick("pointerdown")}
        onClick={() => startClick("click")}
        disabled={clicksLeftToday === 0}
        aria-disabled={phase === "waiting"}
        className={`mx-auto h-16 w-full max-w-[325px] rounded-full bg-[var(--brand)] font-display text-[23px] font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:cursor-not-allowed disabled:opacity-40${phase === "waiting" ? " cursor-not-allowed opacity-40" : ""}`}
      >
        {phase === "won"
          ? t("Click next ad · wait 10s")
          : phase === "empty"
            ? t("Try again")
            : phase === "waiting"
              ? `${t("Wait")} ${waitSecondsLeft}s`
              : t("Click Ad · wait 10s")}
      </button></Gate>
    </div></Gate>
  );
}

// ------------------------------------------------------------- surveys tab

type FeedSurvey = ApiResponse<typeof api, "listSurveyFeed">["surveys"][number];
type FeedGame = ApiResponse<typeof api, "listGameFeed">["games"][number];

/**
 * Surveys tab (owner order 2026-11-21, TimeBucks model): ONE merged
 * list of INDIVIDUAL surveys from EVERY survey partner the admin has
 * added — the server pulls each partner's own survey feed for this
 * user (listSurveyFeed), so the surveys are the ones matched to the
 * user's IP/account, each with its picture, its price and its
 * minutes. There are NO partner cards and NO partner website links
 * here: tapping a survey card opens THAT survey directly.
 */
function SurveysSection({ token, controls }: { token: string; controls: SiteControls }) {
  const t = useT();
  const tf = useTf();
  // Surveys are matched per user AND per device by the panels, so
  // the visitor's device + user agent ride along (same as Games).
  // No popup here: tapping a survey card opens that survey
  // directly in a new tab (SurveyCard), never a detail view.
  const device = detectDevicePlatform();
  const query = useQuery({
    queryKey: ["survey-feed", token, device],
    queryFn: () =>
      api.listSurveyFeed({
        token,
        device: device === "ios" ? "iphone" : "android",
        userAgent:
          typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      }),
    staleTime: 60_000,
  });
  const surveys = query.data?.surveys ?? [];
  const totalPotential = surveys.reduce((sum, s) => sum + s.payoutCents, 0);
  // Demo 5 Big Cards (owner pick 2026-12-08, Surveys only): soft peach
  // white page background, 30px plain heading (no underline bar),
  // big stat boxes. Survey cards stay EXACTLY live size (owner
  // correction 2026-12-08 — cards are perfect as they are). The
  // provider filter is REMOVED entirely (owner order 2026-12-08 —
  // the dropdown shows companies on click; both the label and the
  // select are gone). CheckinBonus stays live.
  return (
    <Gate id="dash.surveys.page" group="Dashboard — Surveys" label="Surveys page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      {homeVisible(controls, "checkin") && <CheckinBonus token={token} />}
      <Gate id="dash.surveys.heading" group="Dashboard — Surveys" label="Heading"><h1 className="font-display text-[30px] font-bold">{t("Surveys")}</h1></Gate>
      <Gate id="dash.surveys.subtitle" group="Dashboard — Surveys" label="Subtitle"><p className="mt-1 text-sm text-[var(--dim)]">
        {t("The latest surveys matched to your account from every survey partner — tap a survey to start it.")}
      </p></Gate>
      <Gate id="dash.surveys.stats-wrap" group="Dashboard — Surveys" label="Stats area"><div className="mt-5">
        <SectionStats token={token} kind="survey" big />
      </div></Gate>
      {query.isPending ? (
        <Gate id="dash.surveys.loading" group="Dashboard — Surveys" label="Loading line"><p className="mt-8 text-sm text-[var(--dim)]">{t("Loading surveys…")}</p></Gate>
      ) : query.isError ? (
        <Gate id="dash.surveys.error-box" group="Dashboard — Surveys" label="Error box"><div className="mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--dim)]">
            {t("Surveys could not be loaded just now.")}
          </p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            className="mt-4 rounded-full bg-[#f77419] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {query.isFetching ? "Trying again…" : "Try again"}
          </button>
        </div></Gate>
      ) : surveys.length === 0 ? (
        <Gate id="dash.surveys.empty-box" group="Dashboard — Surveys" label="Empty box"><div className="mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <span className="text-[var(--brand)]">{Icons.survey("h-10 w-10")}</span>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            {t("No surveys are available for your account right now. Survey partners match new surveys to accounts through the day — check back soon.")}
          </p>
        </div></Gate>
      ) : (
        <>
          <Gate id="dash.surveys.summary-row" group="Dashboard — Surveys" label="Summary row"><div className="mt-6 flex flex-wrap items-center gap-x-8 gap-y-2 rounded-2xl bg-[var(--surface)] px-5 py-4 ring-1 ring-[var(--border)]">
            <p className="font-display text-lg font-bold sm:text-xl">
              {tf(surveys.length === 1 ? "{0} Available Survey" : "{0} Available Surveys", surveys.length)}
            </p>
            <p className="text-sm font-normal text-[var(--dim)]">
              {t("Total Potential Earnings")}{" "}
              <Money
                cents={totalPotential}
                size="lg"
                className="font-display font-extrabold text-[#f77419] dark:text-[#f77419]"
              />
            </p>
          </div></Gate>
          <Gate id="dash.surveys.grid" group="Dashboard — Surveys" label="Survey grid"><div className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {surveys.map((s) => (
              <SurveyCard key={s.key} survey={s} />
            ))}
          </div></Gate>
        </>
      )}
    </div></Gate>
  );
}

/**
 * One survey, ORIGINAL card (owner order 2026-11-30 — revert to the
 * pre-LOOK batch scene, 2d45f4d): white card in a 2-column grid
 * (left-right on mobile). Big payout on top with an orange chevron
 * button, minutes below it, survey title + provider logo at the
 * bottom. The whole card is the survey's own entry link: tapping
 * opens that one survey directly, never the partner's website.
 */
function SurveyCard({ survey }: { survey: FeedSurvey }) {
  const tf = useTf();
  const logo = survey.imageUrl ?? survey.providerImageUrl;
  return (
    <Gate id="dash.surveys.card" group="Dashboard — Surveys" label="Survey card"><a
      href={survey.url}
      target="_blank"
      rel="noreferrer"
      aria-label={tf("Survey from {0} paying {1}", survey.provider, fmt(survey.payoutCents)) + (survey.minutes != null ? tf(survey.minutes === 1 ? ", about {0} minute" : ", about {0} minutes", survey.minutes) : "")}
      className="relative flex min-h-[132px] flex-col rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
    >
      <span className="flex items-start justify-between gap-2">
        <Gate id="dash.surveys.card-price" group="Dashboard — Surveys" label="Survey card price"><Money
          cents={survey.payoutCents}
          size="2xl"
          className="font-display font-extrabold text-[var(--text)]"
        /></Gate>
        <span
          className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-[#f77419] text-white"
          aria-hidden="true"
        >
          {Icons.chevronRight("h-5 w-5 rtl-flip")}
        </span>
      </span>
      {survey.minutes != null && (
        <Gate id="dash.surveys.card-minutes" group="Dashboard — Surveys" label="Survey card minutes"><span className="mt-1.5 flex items-center gap-1.5 text-sm font-normal text-[var(--dim)]">
          {Icons.clock("h-4 w-4")} {survey.minutes} min
        </span></Gate>
      )}
      <span className="mt-auto flex items-end justify-between gap-2 pt-3">
        <Gate id="dash.surveys.card-title" group="Dashboard — Surveys" label="Survey card title"><span className="min-w-0 truncate text-xs font-normal text-[var(--dim)]">
          {survey.title ?? ""}
        </span></Gate>
        {logo ? (
          <Gate id="dash.surveys.card-logo" group="Dashboard — Surveys" label="Survey card partner logo"><SafeImage
            src={logo}
            alt={survey.provider}
            className="h-6 max-w-[76px] flex-none object-contain mix-blend-multiply dark:rounded dark:bg-white/90 dark:px-1 dark:mix-blend-normal"
            loading="lazy"
          /></Gate>
        ) : (
          <span className="flex-none text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
            {survey.provider}
          </span>
        )}
      </span>
    </a></Gate>
  );
}

// -------------------------------------------------------------- games tab

type GameItem = ContentListItem;

/** A game's total payout: its milestones added up, else its set reward. */
function gameTotalCents(item: GameItem): number {
  if (item.milestones.length > 0)
    return item.milestones.reduce((sum, m) => sum + m.amountCents, 0);
  return item.rewardCents ?? 0;
}

/** The visitor's own device platform — the Games toggle's default. */
function detectDevicePlatform(): "android" | "ios" {
  if (
    typeof navigator !== "undefined" &&
    /iphone|ipad|ipod/i.test(navigator.userAgent)
  )
    return "ios";
  return "android";
}

function PlatformIcon({
  platform,
  className,
}: {
  platform: string;
  className?: string;
}) {
  if (platform === "ios") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <rect x="7" y="2.5" width="10" height="19" rx="2" />
        <path d="M11 18.5h2" />
      </svg>
    );
  }
  if (platform === "both") return Icons.globe(className);
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M8.5 9 7 5.5M15.5 9 17 5.5" />
      <rect x="5" y="9" width="14" height="10" rx="2" />
      <circle cx="9.5" cy="14" r="0.5" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="14" r="0.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * One carousel row: swipe/scroll only — NO arrow buttons (owner order
 * 2026-11-30: the left/right arrows were never asked for, removed).
 * Each game is rendered exactly once — an earlier version duplicated
 * the row's content so scrolling wrapped around seamlessly (the
 * TimeBucks loop), which made every game appear twice; removed
 * 2026-11-25 (owner order: no duplicates).
 */
function LoopRow<T,>({
  items,
  renderCard,
  label,
  keyOf,
}: {
  items: T[];
  renderCard: (item: T, key: string) => ReactNode;
  label: string;
  keyOf: (item: T) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div>
      <div
        ref={ref}
        className="flex gap-3 overflow-x-auto pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="list"
        aria-label={label}
      >
        {items.map((item) => renderCard(item, `a-${keyOf(item)}`))}
      </div>
    </div>
  );
}

// Card price, reference-picture style: "$20.8", not "$20.80". The
// shared fmt() always keeps two decimals, but the Playtime card shows
// the price the way the reference card does — trailing zeros trimmed,
// so $20.80 -> $20.8, $3.00 -> $3, $2.45 stays $2.45. Only the card
// price uses this; popups, balances and everything else keep fmt().
// Display currency (owner order 2026-12-02): the card price converts
// too, in the user's chosen currency (Intl with 0–2 decimals keeps
// the trailing-zero trim: PKR 1,383.75, $20.8).
function fmtCardPrice(cents: number): string {
  const { currency, rate } = getDisplayMoney();
  const value = (cents / 100) * rate;
  // Owner 2026-12-19: US$ kabhi nahi, hamesha $.
  if (currency === "USD") {
    try {
      return "$" + new Intl.NumberFormat(getDisplayLocale(), {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      }).format(value);
    } catch { return `$${value.toFixed(2)}`; }
  }
  try {
    return new Intl.NumberFormat(getDisplayLocale(), {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
      .format(value)
      // Same non-breaking-space fix as fmt() in lib.tsx: Intl joins
      // code and number with U+00A0, so the price is one unbreakable
      // token that overflows the narrow game card. A normal space
      // lets it wrap after the code instead.
      .replace(/ /g, " ");
  } catch {
    return `$${value.toFixed(2)}`;
  }
}

// Playtime card price that always fits the narrow card, in any
// currency (owner order 2026-12-02 — currency overflow): same
// length-adaptive sizing as Money, but over the trimmed card price.
function CardMoney({ cents }: { cents: number }) {
  const s = fmtCardPrice(cents);
  return (
    <span
      dir="ltr"
      className={`${moneyFitClass(s, "card")} block font-display font-extrabold leading-none text-[#f77419] dark:text-[var(--brand)] [unicode-bidi:isolate]`}
    >
      {(() => {
        const cut = s.lastIndexOf(" ");
        return cut > 0 ? (
          <>{s.slice(0, cut + 1)}<span className="whitespace-nowrap">{s.slice(cut + 1)}</span></>
        ) : (
          <span className="whitespace-nowrap">{s}</span>
        );
      })()}
    </span>
  );
}

// Gem Block Puzzle (owner order 2026-11-30): the supplier's own icon
// file (api.lootably.com image 81-260071, via a wall feed)
// has solid black corners baked in — verified pixel-by-pixel, all
// four corners pure black and opaque — so the card showed black
// triangles at all four corners. The cleaned local copy
// (gem-block-puzzle-clean.webp) has only those corner pixels made
// transparent; the art in the middle is bit-identical. Matching is
// by the supplier image id in the URL, with the title as a fallback,
// so it covers the game on both the Android and iOS tabs (same game,
// same image, different payout per platform). Every other game keeps
// its own feed image. The same helper is also used for the GamePopup /
// FeedGamePopup large thumbnails (owner order 2026-11-30), so tapping
// the card shows the cleaned image in the popup too.
const GEM_BLOCK_PUZZLE_IMAGE_ID = "81-260071";
function cleanedGameImageUrl(
  imageUrl: string | null | undefined,
  title: string | null | undefined,
): string | undefined {
  if (!imageUrl) return undefined;
  if (
    imageUrl.includes(GEM_BLOCK_PUZZLE_IMAGE_ID) ||
    title === "Gem Block Puzzle"
  )
    return gemBlockPuzzleClean;
  return imageUrl;
}

/**
 * One game card (reference-picture design, owner order 2026-11-30):
 * large square artwork on top, the title below it in dark text, and
 * the total payout in large bold orange below the title. Nothing
 * else in the card — no platform icon, no provider name, no
 * description, no rating. The card itself is the button.
 *
 * Size is measured from the owner's reference picture (2026-11-30,
 * "Aqua Sort" card, 248px wide in the screenshot): card w-36 mobile
 * / sm:w-44 (owner order 2026-11-30 — the w-48 size did not fit the
 * phone screen), art ~90% of the card width, name ~10.5% of the card
 * width, price ~13.5% of the card width, art corner radius 10px.
 * Same card, same size for every game — any country, any IP,
 * Android and iOS. The games LIST is still per-country / per-IP
 * from the feed; only the card look and size change here.
 *
 * Picture fit is Fix Round 2 (2026-11-29, unchanged): the whole
 * picture sits INSIDE its box — object-contain with a small uniform
 * padding, no blurred backdrop, no crop, no white/black corners.
 */
// Fix 35 (2026-12-19): sahi device label — Android / iPhone / dono.
function platformLabel(platform: string | undefined): string {
  return platform === "ios" ? "iPhone" : platform === "both" ? "Android + iPhone" : "Android";
}
function GameCard({
  item,
  onOpen,
}: {
  item: GameItem;
  onOpen: () => void;
}) {
  const tf = useTf();
  const [imgOk, setImgOk] = useState(true);
  const total = gameTotalCents(item);
  return (
    <Gate id="dash.games.card" group="Dashboard — Games" label="Game card"><button
      type="button"
      role="listitem"
      onClick={onOpen}
      aria-label={tf("{0} — earn up to {1}", item.title, fmt(total))}
      className="w-36 flex-none overflow-hidden rounded-xl bg-[var(--surface)] text-start ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] sm:w-44"
    >
      <Gate id="dash.games.card-image" group="Dashboard — Games" label="Game card image"><span className="relative block aspect-square w-full overflow-hidden">
        {item.imageUrl && imgOk ? (
          <img
            src={cleanedGameImageUrl(item.imageUrl, item.title)}
            srcSet={responsiveSrcSet(cleanedGameImageUrl(item.imageUrl, item.title) ?? "", [144, 288, 432])}
            sizes="(max-width: 639px) 144px, 176px"
            alt={item.title}
            // Fix round 2 (2026-11-29, owner order — final): the
            // whole picture sits INSIDE its box — object-contain
            // with a small uniform padding (p-2.5 mobile, p-3
            // from sm — ~5% of the card width, so the art is ~90%
            // of the card width as in the reference picture), no
            // blurred backdrop, plain card background. The img
            // carries rounded corners (radius = padding + 10px, so
            // the visible art corner is 10px, as in the picture);
            // object-contain stays, the art is never cropped.
            // The picture fills ~90% of the box, so it
            // still looks full, but art already cut inside the
            // supplier's own file (e.g. Snake Slide) now sits
            // inside the box instead of touching its border.
            // Round 1's mistake was keeping the blurry enlarged
            // backdrop behind the inset picture — the halo read as
            // every game spilling outside. The backdrop is gone.
            className="h-full w-full object-contain p-2.5 rounded-[20px] sm:p-3 sm:rounded-[22px]"
            loading="lazy"
            decoding="async"
            onError={() => setImgOk(false)}
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center rounded-[20px] bg-[var(--surface-2)] text-[var(--brand)] sm:rounded-[22px]">
            {Icons.game("h-12 w-12")}
          </span>
        )}
      </span></Gate>
      <span className="block px-3 pb-3 pt-3">
        <Gate id="dash.games.card-name" group="Dashboard — Games" label="Game card name"><span className="block min-h-[2.5em] break-words font-display text-[15px] font-semibold leading-tight text-[var(--text)] sm:text-[18px]">
          {item.title}
        </span></Gate>
        <Gate id="dash.games.card-price" group="Dashboard — Games" label="Game card price"><span className="mt-2 block">
          <CardMoney cents={total} />
        </span></Gate>
        <Gate id="dash.games.card-platform" group="Dashboard — Games" label="Game card platform"><span className="mt-1 block text-[11px] font-semibold text-[var(--dim)]">{platformLabel(item.platform)}</span></Gate>
      </span>
    </button></Gate>
  );
}

/**
 * One game from a partner's own items feed (listGameFeed): the same
 * reference-picture card as an admin-added game — artwork, title,
 * orange payout — but tapping it now opens the payout popup first
 * (FeedGamePopup), exactly like an admin-added game, instead of
 * jumping straight out to the game's own link. PLAY AND EARN inside
 * the popup is what opens the link.
 */
function FeedGameCard({
  game,
  onOpen,
}: {
  game: FeedGame;
  onOpen: () => void;
}) {
  const tf = useTf();
  const [imgOk, setImgOk] = useState(true);
  const title = game.title ?? game.provider;
  const art = cleanedGameImageUrl(
    game.imageUrl ?? game.providerImageUrl,
    title,
  );
  return (
    <Gate id="dash.games.card" group="Dashboard — Games" label="Game card"><button
      type="button"
      onClick={onOpen}
      role="listitem"
      aria-label={tf("{0} — earn {1}", title, fmt(game.payoutCents))}
      className="w-36 flex-none overflow-hidden rounded-xl bg-[var(--surface)] text-start ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] sm:w-44"
    >
      <Gate id="dash.games.card-image" group="Dashboard — Games" label="Game card image"><span className="relative block aspect-square w-full overflow-hidden">
        {art && imgOk ? (
          <img
            src={art}
            srcSet={responsiveSrcSet(art, [144, 288, 432])}
            sizes="(max-width: 639px) 144px, 176px"
            alt={title}
            // Fix round 2 (2026-11-29): same as GameCard — the
            // whole picture sits INSIDE its box, object-contain
            // with a small p-2.5 / sm:p-3 padding, no blurred
            // backdrop, plain card background. The img carries
            // rounded corners (radius = padding + 10px, so the
            // visible art corner is 10px, as in the reference
            // picture) — object-contain stays, the art is never
            // cropped.
            className="h-full w-full object-contain p-2.5 rounded-[20px] sm:p-3 sm:rounded-[22px]"
            loading="lazy"
            decoding="async"
            onError={() => setImgOk(false)}
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center rounded-[20px] bg-[var(--surface-2)] text-[var(--brand)] sm:rounded-[22px]">
            {Icons.game("h-12 w-12")}
          </span>
        )}
      </span></Gate>
      <span className="block px-3 pb-3 pt-3">
        <Gate id="dash.games.card-name" group="Dashboard — Games" label="Game card name"><span className="block min-h-[2.5em] break-words font-display text-[15px] font-semibold leading-tight text-[var(--text)] sm:text-[18px]">
          {title}
        </span></Gate>
        <Gate id="dash.games.card-price" group="Dashboard — Games" label="Game card price"><span className="mt-2 block">
          <CardMoney cents={game.payoutCents} />
        </span></Gate>
        <Gate id="dash.games.card-platform" group="Dashboard — Games" label="Game card platform"><span className="mt-1 block text-[11px] font-semibold text-[var(--dim)]">{platformLabel(game.platform)}</span></Gate>
      </span>
    </button></Gate>
  );
}

/**
 * Game detail popup — opens INSIDE TapOne (the page never navigates):
 * green header with the game name and an X, the large thumbnail, the
 * EVENT / CASH milestone table adding up to the total payout, and the
 * green PLAY AND EARN button, which opens that game offerwall's
 * game/install page directly.
 */
function GamePopup({
  item,
  onClose,
}: {
  item: GameItem;
  onClose: () => void;
}) {
  const t = useT();
  const tf = useTf();
  const total = gameTotalCents(item);
  useEscapeClose(true, onClose);
  const gameDialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(true, gameDialogRef);
  return (
    <Gate id="dash.games.popup" group="Dashboard — Games" label="Game popup"><div
      ref={gameDialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 outline-none sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      onClick={onClose}
    >
      <div
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[#ffffff] shadow-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-4 px-5 pt-5">
          {item.imageUrl && (
            <Gate id="dash.games.popup-image" group="Dashboard — Games" label="Popup image"><SafeImage
              src={cleanedGameImageUrl(item.imageUrl, item.title)}
              alt={item.title}
              fallbackIcon
              className="h-24 w-24 flex-none rounded-xl object-cover"
              sizes="96px"
            /></Gate>
          )}
          <div className="min-w-0 flex-1">
            <Gate id="dash.games.popup-title" group="Dashboard — Games" label="Popup title"><h2 className="font-display text-xl font-bold leading-tight text-[var(--text)]">
              {item.title}
            </h2></Gate>
            <Gate id="dash.games.popup-amount" group="Dashboard — Games" label="Popup amount"><p className="mt-1 font-display text-[28px] font-extrabold leading-none text-[var(--brand)]">
              {fmt(total)}
            </p></Gate>
          </div>
          <Gate id="dash.games.popup-close" group="Dashboard — Games" label="Popup close button"><button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="touch-hit relative flex h-9 w-9 flex-none items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition hover:bg-[var(--surface-2)]"
          >
            {Icons.x("h-5 w-5")}
          </button></Gate>
        </div>
        <div className="px-5 pb-5">
          <Gate id="dash.games.popup-info-box" group="Dashboard — Games" label="Popup provider and category box"><div className="mt-4 rounded-2xl bg-[var(--surface-2)] px-4 py-3">
            {item.provider && (
              <Gate id="dash.games.popup-provider-row" group="Dashboard — Games" label="Popup provider row"><p className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
                  {t("Provider:")}
                </span>
                {item.provider}
              </p></Gate>
            )}
            <Gate id="dash.games.popup-category-row" group="Dashboard — Games" label="Popup category row"><p className="mt-2 flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
              <span className="text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
                {t("Category:")}
              </span>
              {Icons.game("h-4 w-4 text-[var(--dim)]")}
              {t("Game")}
            </p></Gate>
          </div></Gate>
          <Gate id="dash.games.popup-rewards-tabs" group="Dashboard — Games" label="Popup rewards tab"><div className="mt-4 flex gap-2">
            <span className="relative inline-block rounded-lg bg-[var(--brand)] px-4 py-2 font-display text-sm font-bold text-white">
              {t("Rewards")}
              <span className="absolute -bottom-[5px] left-1/2 h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-[var(--brand)]" />
            </span>
          </div></Gate>
          {item.description && (
            <Gate id="dash.games.popup-description" group="Dashboard — Games" label="Popup description"><p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
              {item.description}
            </p></Gate>
          )}
          {item.milestones.length > 0 ? (
            <Gate id="dash.games.popup-milestones" group="Dashboard — Games" label="Popup milestones"><div className="mt-4 flex flex-col gap-2.5">
              {item.milestones.map((m, i) => (
                <Gate key={`${m.event}-${i}`} id="dash.games.popup-milestone-row" group="Dashboard — Games" label="Popup milestone row"><div
                  key={`${m.event}-${i}`}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5"
                >
                  <p className="min-w-0 text-[15px] font-semibold text-[var(--text)]">
                    {m.event}
                  </p>
                  <span className="flex-none rounded-xl bg-[var(--surface-2)] px-3 py-1.5 font-display text-[15px] font-extrabold text-[var(--text)]">
                    {fmt(m.amountCents)}
                  </span>
                </div></Gate>
              ))}
            </div></Gate>
          ) : total > 0 ? (
            <Gate id="dash.games.popup-complete-line" group="Dashboard — Games" label="Popup complete line"><p className="mt-4 text-sm font-normal text-[var(--dim)]">
              {tf("Complete this game to earn {0}.", fmt(total))}
            </p></Gate>
          ) : null}
          {item.url ? (
            <Gate id="dash.games.popup-play-button" group="Dashboard — Games" label="Popup play button"><a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="mt-4 block rounded-lg bg-[#f77419] px-6 py-3.5 text-center font-display text-base font-bold uppercase tracking-wide text-white transition hover:bg-[var(--brand-deep)]"
            >
              {t("Play and Earn")} {fmt(total)}
            </a></Gate>
          ) : (
            <Gate id="dash.games.popup-not-open" group="Dashboard — Games" label="Popup not open note"><p className="mt-5 rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-center text-sm font-normal text-[var(--dim)]">
              {t("This game is not open for play yet.")}
            </p></Gate>
          )}
        </div>
      </div>
    </div></Gate>
  );
}

/**
 * Detail popup for a FEED game (listGameFeed): tapping a feed card no
 * longer jumps straight out to the game's link. It opens this popup
 * INSIDE TapOne first — the owner-approved demo look (2026-12-07):
 * creamy background, NO green header — thumbnail top-left with the
 * title and the ORANGE total beside it, a Provider row (the wall's
 * small logo + name, from its Admin row) and a Category row (TapOne's
 * own gamepad icon) in a light-grey card, an orange Rewards tab only
 * — there is no Recent tab — and the payout ladder as white cards
 * with the money in a light-grey pill in BLACK (never green).
 * Goal amounts sort ASCENDING, smallest first, in this shared popup, so the order is right for
 * EVERY wall's games. A goal row ticks orange ("✓ Done") only when
 * that goal's amount was actually credited to this user
 * (getCompletedGameGoals, matched by offer id + goal/event id
 * against their credited postbacks, whichever wall paid it) — ticks
 * are never shown from guesswork. A game with no goals shows the
 * total only — no levels are ever invented. Start Offer opens the
 * game's link.
 */
function FeedGamePopup({
  game,
  token,
  onClose,
}: {
  game: FeedGame;
  token: string;
  onClose: () => void;
}) {
  const t = useT();
  const tf = useTf();
  const title = game.title ?? game.provider;
  // Goals arrive with the feed item, already in the wall's own
  // order — sort ASCENDING here, in the shared popup, so every
  // wall's goals list smallest first.
  const goals = useMemo(
    () =>
      [...(game.goals ?? [])].sort(
        (a, b) => a.amountCents - b.amountCents,
      ),
    [game.goals],
  );
  // Steps this user already completed for this game (from their
  // credited postbacks, whichever wall paid them): ticked in the
  // cards below. The set is empty until a goal actually pays.
  const hasOfferId = game.offerId != null && game.offerId !== "";
  const ticks = useQuery({
    queryKey: ["game-completed-goals", game.key],
    queryFn: () =>
      api.getCompletedGameGoals({
        token,
        offerId: game.offerId ?? "",
        // The popup's own goal steps, so PubScale goals can tick
        // by credited amount (its callback carries no goal id).
        goals: goals.map((g) => ({ goalId: g.goalId, amountCents: g.amountCents })),
      }),
    enabled: hasOfferId,
    staleTime: 60_000,
  });
  useEscapeClose(true, onClose);
  const gameDialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(true, gameDialogRef);
  const completed = new Set(ticks.data?.completedGoalIds ?? []);
  const total = game.payoutCents;
  const art = cleanedGameImageUrl(
    game.imageUrl ?? game.providerImageUrl,
    title,
  );
  const playUrl = game.url;
  return (
    <Gate id="dash.games.popup" group="Dashboard — Games" label="Game popup"><div
      ref={gameDialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 outline-none sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[#ffffff] shadow-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-4 px-5 pt-5">
          {art && (
            <Gate id="dash.games.popup-image" group="Dashboard — Games" label="Popup image"><SafeImage
              src={art}
              alt={title}
              fallbackIcon
              className="h-24 w-24 flex-none rounded-xl object-cover"
              sizes="96px"
            /></Gate>
          )}
          <div className="min-w-0 flex-1">
            <Gate id="dash.games.popup-title" group="Dashboard — Games" label="Popup title"><h2 className="font-display text-xl font-bold leading-tight text-[var(--text)]">
              {title}
            </h2></Gate>
            <Gate id="dash.games.popup-amount" group="Dashboard — Games" label="Popup amount"><p className="mt-1 font-display text-[28px] font-extrabold leading-none text-[var(--brand)]">
              {fmt(total)}
            </p></Gate>
          </div>
          <Gate id="dash.games.popup-close" group="Dashboard — Games" label="Popup close button"><button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="touch-hit relative flex h-9 w-9 flex-none items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition hover:bg-[var(--surface-2)]"
          >
            {Icons.x("h-5 w-5")}
          </button></Gate>
        </div>
        <div className="px-5 pb-5">
          <Gate id="dash.games.popup-info-box" group="Dashboard — Games" label="Popup provider and category box"><div className="mt-4 rounded-2xl bg-[var(--surface-2)] px-4 py-3">
            <Gate id="dash.games.popup-provider-row" group="Dashboard — Games" label="Popup provider row"><p className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
              <span className="text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
                {t("Provider:")}
              </span>
              {game.providerImageUrl && (
                <Gate id="dash.games.popup-provider-logo" group="Dashboard — Games" label="Popup provider logo"><SafeImage
                  src={game.providerImageUrl}
                  alt=""
                  fallbackText={game.provider}
                  className="h-5 w-5 rounded object-contain mix-blend-multiply dark:bg-white/90 dark:mix-blend-normal"
                /></Gate>
              )}
              {game.provider}
            </p></Gate>
            <Gate id="dash.games.popup-category-row" group="Dashboard — Games" label="Popup category row"><p className="mt-2 flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
              <span className="text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
                {t("Category:")}
              </span>
              {Icons.game("h-4 w-4 text-[var(--dim)]")}
              {t("Game")}
            </p></Gate>
          </div></Gate>
          <Gate id="dash.games.popup-rewards-tabs" group="Dashboard — Games" label="Popup rewards tab"><div className="mt-4 flex gap-2">
            <span className="relative inline-block rounded-lg bg-[var(--brand)] px-4 py-2 font-display text-sm font-bold text-white">
              {t("Rewards")}
              <span className="absolute -bottom-[5px] left-1/2 h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-[var(--brand)]" />
            </span>
          </div></Gate>
          {goals.length > 0 ? (
            <Gate id="dash.games.popup-milestones" group="Dashboard — Games" label="Popup milestones"><div className="mt-4 flex flex-col gap-2.5">
              {goals.map((m, i) => {
                const done = m.goalId !== "" && completed.has(m.goalId);
                return (
                  <Gate key={`${m.event}-${i}`} id="dash.games.popup-milestone-row" group="Dashboard — Games" label="Popup milestone row"><div
                    key={`${m.event}-${i}`}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5"
                  >
                    <p className="min-w-0 text-[15px] font-semibold text-[var(--text)]">
                      {m.event}
                      {m.optional && (
                        <Gate id="dash.games.popup-bonus-badge" group="Dashboard — Games" label="Popup bonus badge"><span className="ms-2 rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-semibold text-[var(--dim)]">
                          {t("Bonus")}
                        </span></Gate>
                      )}
                      {done && (
                        <Gate id="dash.games.popup-done-badge" group="Dashboard — Games" label="Popup done badge"><span className="ms-2 rounded-full bg-[#f77419] px-2 py-0.5 text-xs font-semibold text-white">
                          {t("✓ Done")}
                        </span></Gate>
                      )}
                    </p>
                    <span className="flex-none rounded-xl bg-[var(--surface-2)] px-3 py-1.5 font-display text-[15px] font-extrabold text-[var(--text)]">
                      {fmt(m.amountCents)}
                    </span>
                  </div></Gate>
                );
              })}
            </div></Gate>
          ) : total > 0 ? (
            <Gate id="dash.games.popup-complete-line" group="Dashboard — Games" label="Popup complete line"><p className="mt-4 text-sm font-normal text-[var(--dim)]">
              {tf("Complete this game to earn {0}.", fmt(total))}
            </p></Gate>
          ) : null}
          <Gate id="dash.games.popup-start-button" group="Dashboard — Games" label="Popup start offer button"><a
            href={playUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-4 block rounded-lg bg-[#f77419] px-6 py-3.5 text-center font-display text-base font-bold uppercase tracking-wide text-white transition hover:bg-[var(--brand-deep)]"
          >
            {t("Start Offer")}
          </a></Gate>
        </div>
      </div>
    </div></Gate>
  );
}

type GameEntry =
  | { source: "admin"; name: string; platform: string; item: GameItem }
  | { source: "feed"; name: string; platform: string; item: FeedGame };

/**
 * Games tab (owner order 2026-11-21, TimeBucks model): ONE merged
 * list of every game from every game partner — the games the admin
 * added one by one (listContent) AND the individual games pulled
 * live from game walls that expose an items feed (listGameFeed).
 * Both lists are already matched to the user's country (login IP)
 * server-side; here the Android/iOS pills filter by device, with
 * the visitor's own device selected by default (feed games carry no
 * platform, so they show on both). Nothing is copied from anywhere:
 * games appear only from partners the admin added after approval.
 */
function GamesSection({ token }: { token: string }) {
  const t = useT();
  const tf = useTf();
  const query = useQuery({
    queryKey: ["content", "game", token],
    queryFn: () => api.listContent({ token, kind: "game" }),
  });
  // The toggle's platform is sent to the server so device-aware
  // feeds (GemiAd games) are asked for this device's games.
  const [platform, setPlatform] = useState<"android" | "ios">(() =>
    detectDevicePlatform(),
  );
  const feedQuery = useQuery({
    queryKey: ["game-feed", token, platform],
    queryFn: () =>
      api.listGameFeed({
        token,
        device: platform === "ios" ? "iphone" : "android",
        userAgent:
          typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      }),
    staleTime: 60_000,
  });
  const adminGames = query.data?.items ?? [];
  const entries: GameEntry[] = [
    ...adminGames.map(
      (item): GameEntry => ({
        source: "admin",
        name: item.provider || item.title,
        platform: item.platform,
        item,
      }),
    ),
    ...(feedQuery.data?.games ?? []).map(
      (item): GameEntry => ({
        source: "feed",
        name: item.provider,
        platform: item.platform ?? platform,
        item,
      }),
    ),
  ];
  const [openId, setOpenId] = useState<number | null>(null);
  const [openFeed, setOpenFeed] = useState<FeedGame | null>(null);

  // No partner filter: the Games tab shows individual games only
  // (owner order 2026-11-25) — there is no "Gaming Partners"
  // section and no per-partner filtering any more.
  const forPlatform = entries.filter(
    (e) => e.platform === platform || e.platform === "both",
  );
  const visible = forPlatform;
  const rowA = visible.filter((_, i) => i % 2 === 0);
  const rowB = visible.filter((_, i) => i % 2 === 1);
  const openItem = adminGames.find((g) => g.id === openId) ?? null;

  const renderCard = (entry: GameEntry, key: string) =>
    entry.source === "admin" ? (
      <GameCard
        key={key}
        item={entry.item}
        onOpen={() => setOpenId(entry.item.id)}
      />
    ) : (
      <FeedGameCard
        key={key}
        game={entry.item}
        onOpen={() => setOpenFeed(entry.item)}
      />
    );

  // Demo 5 Big Cards (owner pick 2026-12-08, Games only): soft peach
  // white page background, 30px plain heading (no underline bar —
  // owner correction 2026-12-08), big stat boxes. Game cards stay
  // EXACTLY live size (owner correction 2026-12-08 — cards are
  // perfect as they are). The 2 scrolling rows, toggle, data and
  // links stay live.
  return (
    <Gate id="dash.games.page" group="Dashboard — Games" label="Games page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <Gate id="dash.games.heading" group="Dashboard — Games" label="Heading"><h1 className="font-display text-[30px] font-bold">{t("Games")}</h1></Gate>
      <Gate id="dash.games.stats-wrap" group="Dashboard — Games" label="Stats area"><div className="mt-5">
        <SectionStats token={token} kind="game" big />
      </div></Gate>
      <Gate id="dash.games.platform-toggle" group="Dashboard — Games" label="Platform toggle"><div
        className="mt-2 flex gap-2"
        role="group"
        aria-label={t("Choose your device platform")}
      >
        {(["android", "ios"] as const).map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={platform === p}
            onClick={() => setPlatform(p)}
            className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold ring-1 transition ${
              platform === p
                ? "bg-[#f77419] text-white ring-[var(--brand)]"
                : "bg-[var(--surface)] text-[var(--text)] ring-[var(--border)] hover:ring-[var(--brand)]"
            }`}
          >
            <PlatformIcon platform={p} className="h-[18px] w-[18px]" />
            {p === "android" ? "Android" : "iOS"}
          </button>
        ))}
      </div></Gate>

      {query.isPending || feedQuery.isPending ? (
        <Gate id="dash.games.loading" group="Dashboard — Games" label="Loading line"><p className="mt-8 text-sm text-[var(--dim)]">{t("Loading games…")}</p></Gate>
      ) : (query.isError || feedQuery.isError) && entries.length === 0 ? (
        <ErrorRetry message="Games could not be loaded just now." onRetry={() => { void query.refetch(); void feedQuery.refetch(); }} fetching={query.isFetching || feedQuery.isFetching} />
      ) : entries.length === 0 ? (
        <Gate id="dash.games.empty-box" group="Dashboard — Games" label="Empty box"><div className="mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <span className="text-[var(--brand)]">{Icons.game("h-10 w-10")}</span>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            {t("No games are live yet. Game partners are reviewing TapOne — as soon as one approves us and its games are added, they will appear here for your device.")}
          </p>
        </div></Gate>
      ) : (
        <>
          {visible.length > 0 ? (
            <Gate id="dash.games.rows" group="Dashboard — Games" label="Game rows"><div className="mt-5 space-y-5">
              <Gate id="dash.games.row-1" group="Dashboard — Games" label="Games row 1"><LoopRow items={rowA} renderCard={renderCard} label="Games row 1" keyOf={(e) => (e.source === "admin" ? `a${e.item.id}` : e.item.key)} /></Gate>
              {rowB.length > 0 && (
                <Gate id="dash.games.row-2" group="Dashboard — Games" label="Games row 2"><LoopRow items={rowB} renderCard={renderCard} label="Games row 2" keyOf={(e) => (e.source === "admin" ? `a${e.item.id}` : e.item.key)} /></Gate>
              )}
            </div></Gate>
          ) : (
            <Gate id="dash.games.no-platform-box" group="Dashboard — Games" label="No games for platform box"><div className="mt-6 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center">
              <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--dim)]">
                {tf("No {0} games right now — try the other platform.", platform === "ios" ? "iOS" : "Android")}
              </p>
            </div></Gate>
          )}

        </>
      )}
      {openItem && (
        <GamePopup item={openItem} onClose={() => setOpenId(null)} />
      )}
      {openFeed && (
        <FeedGamePopup
          game={openFeed}
          token={token}
          onClose={() => setOpenFeed(null)}
        />
      )}
    </div></Gate>
  );
}

// ------------------------------------------------------------- withdraw tab

/** Owner scope (2026-12-17, fresh audit #27): only payout fields
 *  that ask for an email (PayPal, Payoneer, Wise, custom email
 *  fields) are checked, and the only check is "@" with something
 *  before/after — every kind of email is allowed, no domain/dot
 *  format required. All other fields stay exactly as they were.
 *  Server enforces too. */
function isEmailPayoutField(field: { key: string; label: string }): boolean {
  return /email/i.test(field.key) || /\bemail\b/i.test(field.label);
}

function hasEmailAtSign(value: string): boolean {
  const v = value.trim();
  const at = v.indexOf("@");
  return at > 0 && at < v.length - 1;
}

function WithdrawTab({ token, balanceCents, onOpenFaceVerification }: { token: string; balanceCents?: number; onOpenFaceVerification?: () => void }) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  const info = useQuery({
    queryKey: ["withdraw-info", token],
    queryFn: () => api.getWithdrawInfo({ token }),
    refetchOnMount: "always",
  });
  // Fix 18 (2026-12-19): header and Withdraw balances are one and
  // the same — refresh the header account whenever this tab opens.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ["me", token] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [methodId, setMethodId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [details, setDetails] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const methods = info.data?.methods ?? [];
  const selected = methods.find((m) => m.id === methodId) ?? methods[0];

  // Display currency for this tab (from getWithdrawInfo): the amount
  // is typed in the SHOWN currency and converted back to USD cents
  // before it is sent — the server always stores USD cents, and its
  // $5 minimum / balance checks run on those USD cents.
  const cur = info.data?.currency ?? "USD";
  const curRate = info.data?.currencyRate ?? 1;
  const enteredAmount = Number.parseFloat(amount);
  const enteredUsdCents = Number.isFinite(enteredAmount)
    ? Math.round(fromDisplayAmount(enteredAmount, curRate) * 100)
    : null;
  // #46: the maximum is never written on the page up front — the
  // warning appears only once the typed amount (in USD cents) goes
  // over it, shown converted into the display currency.
  const maxWithdrawCents = info.data?.maxWithdrawCents ?? null;
  const overMax =
    maxWithdrawCents != null && enteredUsdCents != null && enteredUsdCents > maxWithdrawCents;
  const maxWarning = overMax && maxWithdrawCents != null
    ? tf("Maximum withdrawal is {0} per request.", fmtIn(maxWithdrawCents, cur, curRate))
    : null;

  const request = useMutation({
    mutationFn: async () => {
      if (!selected) throw new Error("No payment method is available.");
      if (!Number.isFinite(enteredAmount) || enteredAmount <= 0)
        throw new Error("Enter a valid amount.");
      if (overMax && maxWarning) throw new Error(maxWarning);
      return api.requestWithdrawal({
        token,
        amountCents: Math.round(fromDisplayAmount(enteredAmount, curRate) * 100),
        method: selected.id,
        details,
      });
    },
    onSuccess: (data) => {
      // Face verification (owner order 2026-12-02): when the Continue
      // click held the withdrawal for a scan, open the scan screen
      // right away instead of the usual "request sent" line.
      if (data.verificationRequired) {
        setSuccess(t("Your withdrawal is waiting for face verification. Please complete the scan."));
        onOpenFaceVerification?.();
      } else {
        setSuccess(t("Request sent. You will receive your withdrawal within 5 days."));
      }
      setAmount("");
      setDetails({});
      void queryClient.invalidateQueries({ queryKey: ["withdraw-info", token] });
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (error) => setFormError(t(error.message)),
  });

  return (
    <Gate id="dash.withdraw.page" group="Dashboard — Withdraw" label="Withdraw page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <Gate id="dash.withdraw.heading" group="Dashboard — Withdraw" label="Heading"><h1 className="font-display text-2xl font-bold sm:text-3xl">{t("Withdraw")}</h1></Gate>
      <Gate id="dash.withdraw.subtitle" group="Dashboard — Withdraw" label="Subtitle"><p className="mt-1 text-sm text-[var(--dim)]">
        {t("Payment methods available for your account.")}{" "}
        {tf("Minimum withdrawal {0}.", info.data ? fmt(info.data.minWithdrawCents) : "…")}
      </p></Gate>

      {/* Demo 7: open balance, no box, coins around it */}
      <section className="mt-5 text-center" aria-label={t("Balance")}>
        <Gate id="dash.withdraw.balance-label" group="Dashboard — Withdraw" label="Available balance label"><p className="text-xs font-normal uppercase tracking-wider text-[var(--dim)]">{t("Available balance")}</p></Gate>
        <div className="relative mx-auto mt-1 w-fit">
          {/* Same coin sizes/gaps as the dashboard hero (left h-8, top-right
              h-6, bottom-right h-5; gaps 40/44/32) — one coin style everywhere. */}
          <Gate id="dash.withdraw.balance-coins" group="Dashboard — Withdraw" label="Balance coins"><Coin className="left-[-3.5rem] top-1/2 h-8 w-8 -translate-y-1/2 text-lg" /></Gate>
          <Gate id="dash.withdraw.balance-coins" group="Dashboard — Withdraw" label="Balance coins"><Coin className="right-[-3.25rem] -top-6 h-6 w-6 text-xs" /></Gate>
          <Gate id="dash.withdraw.balance-coins" group="Dashboard — Withdraw" label="Balance coins"><Coin className="bottom-[-1rem] right-[-2.75rem] h-5 w-5 text-xs" /></Gate>
          <Gate id="dash.withdraw.balance-amount" group="Dashboard — Withdraw" label="Balance amount"><p className="font-display font-extrabold text-[var(--text)]">
            {balanceCents != null ? <Money cents={balanceCents} size="4xl" /> : info.data ? <Money cents={info.data.balanceCents} size="4xl" /> : "…"}
          </p></Gate>
        </div>
      </section>

      {info.data?.faceVerificationStatus === "required" && (
        <Gate id="dash.withdraw.face-required-box" group="Dashboard — Withdraw" label="Face verification required box"><section className="mt-5 rounded-3xl border border-[rgba(255,255,255,0.9)] bg-[rgba(255,255,255,0.68)] p-5 shadow-[0_8px_24px_rgba(232,93,4,0.14)] backdrop-blur-[8px] sm:p-6" aria-label={t("Face verification required")}>
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 flex-none items-center justify-center rounded-2xl bg-[var(--brand)]/10 text-[var(--brand)]">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2l8 3v6c0 5-3.5 9.3-8 11-4.5-1.7-8-6-8-11V5z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></svg>
            </span>
            <div>
              <Gate id="dash.withdraw.face-required-title" group="Dashboard — Withdraw" label="Face verification required title"><p className="font-display text-base font-bold">{t("Verify your identity")}</p></Gate>
              <Gate id="dash.withdraw.face-required-text" group="Dashboard — Withdraw" label="Face verification required text"><p className="mt-1 text-sm text-[var(--dim)]">{t("Your withdrawal needs a quick face scan before it can be sent. It only takes a moment.")}</p></Gate>
            </div>
          </div>
          <Gate id="dash.withdraw.verify-button" group="Dashboard — Withdraw" label="Verify now button"><button
            type="button"
            onClick={() => onOpenFaceVerification?.()}
            className="mt-4 w-full rounded-full bg-[var(--brand)] px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-[var(--brand-deep)]"
          >
            {t("Verify now")}
          </button></Gate>
        </section></Gate>
      )}
      {info.data?.faceVerificationStatus === "pending" && (
        <Gate id="dash.withdraw.face-pending-box" group="Dashboard — Withdraw" label="Face verification pending box"><section className="mt-5 rounded-3xl border border-[rgba(255,255,255,0.9)] bg-[rgba(255,255,255,0.68)] p-5 shadow-[0_8px_24px_rgba(232,93,4,0.14)] backdrop-blur-[8px] sm:p-6" aria-label={t("Face verification pending")}>
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-[var(--brand)] text-white">
              {Icons.check("h-5 w-5")}
            </span>
            <div>
              <Gate id="dash.withdraw.face-pending-title" group="Dashboard — Withdraw" label="Verification under review title"><p className="font-display text-base font-bold">{t("Verification under review")}</p></Gate>
              <Gate id="dash.withdraw.face-pending-text" group="Dashboard — Withdraw" label="Verification under review text"><p className="mt-1 text-sm text-[var(--dim)]">{t("Your face scan is with the TapOne team. Your withdrawal will proceed once it is approved, usually within 24 hours.")}</p></Gate>
            </div>
          </div>
        </section></Gate>
      )}

      <Gate id="dash.withdraw.form" group="Dashboard — Withdraw" label="Withdraw form"><form
        className="mt-5 rounded-3xl border border-[rgba(255,255,255,0.9)] bg-[rgba(255,255,255,0.68)] p-5 shadow-[0_8px_24px_rgba(232,93,4,0.14)] backdrop-blur-[8px] sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          setFormError(null);
          setSuccess(null);
          if (!selected) {
            setFormError(t("No payment method is available for your account yet."));
            return;
          }
          if (overMax && maxWarning) {
            setFormError(maxWarning);
            return;
          }
          for (const field of selected.fields) {
            if (!details[field.key]?.trim()) {
              setFormError(tf("Please fill in: {0}", t(field.label)));
              return;
            }
            if (
              isEmailPayoutField(field) &&
              !hasEmailAtSign(details[field.key] ?? "")
            ) {
              setFormError(t("Enter a valid email address."));
              return;
            }
          }
          request.mutate();
        }}
      >
        <Gate id="dash.withdraw.method-label" group="Dashboard — Withdraw" label="Payment method label"><p className="font-display text-base font-bold">{t("Payment method")}</p></Gate>
        <Gate id="dash.withdraw.method-list" group="Dashboard — Withdraw" label="Payment method list"><div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label={t("Payment method")}>
          {methods.map((m) => (
            <Gate key={m.id} id="dash.withdraw.method-button" group="Dashboard — Withdraw" label="Payment method button"><button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={selected?.id === m.id}
              onClick={() => {
                setMethodId(m.id);
                setDetails({});
              }}
              className={`flex min-w-0 items-center gap-1.5 rounded-full py-1.5 pl-1 pr-2 text-sm font-bold ring-1 transition min-[400px]:gap-2 min-[400px]:pl-1.5 min-[400px]:pr-3 sm:gap-2.5 sm:pr-4 [&_.method-logo]:w-9 min-[400px]:[&_.method-logo]:w-12 sm:[&_.method-logo]:w-16 ${
                selected?.id === m.id
                  ? "bg-[var(--brand)] text-white ring-[var(--brand)]"
                  : "bg-[var(--surface)] ring-[var(--border)] hover:ring-[var(--brand)]"
              }`}
            >
              <Gate id="dash.withdraw.method-logo" group="Dashboard — Withdraw" label="Payment method logo"><MethodLogo methodId={m.id} imageUrl={m.imageUrl} label={t(m.label)} /></Gate>
              <span className="whitespace-nowrap">{t(m.label)}</span>
            </button></Gate>
          ))}
        </div></Gate>

        {selected && (
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {selected.fields.map((field) => (
              <Gate key={field.key} id="dash.withdraw.field" group="Dashboard — Withdraw" label="Payout field"><div key={field.key}>
                <label htmlFor={`wd-${field.key}`} className="text-sm font-semibold">
                  {t(field.label)}
                </label>
                <input
                  id={`wd-${field.key}`}
                  inputMode={isEmailPayoutField(field) ? "email" : undefined}
                  value={details[field.key] ?? ""}
                  onChange={(e) =>
                    setDetails((d) => ({ ...d, [field.key]: e.target.value }))
                  }
                  autoComplete="off"
                  className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
                />
              </div></Gate>
            ))}
            <Gate id="dash.withdraw.amount-field" group="Dashboard — Withdraw" label="Amount field"><div className="sm:col-span-2">
              <label htmlFor="wd-amount" className="text-sm font-semibold">
                {t("Amount")} ({cur})
              </label>
              <Gate id="dash.withdraw.amount-input" group="Dashboard — Withdraw" label="Amount input"><input
                id="wd-amount"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="decimal"
                placeholder={cur === "USD" ? "10.00" : "1000.00"}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
              /></Gate>
              {cur !== "USD" && enteredUsdCents != null && enteredUsdCents > 0 && (
                <Gate id="dash.withdraw.amount-converted" group="Dashboard — Withdraw" label="Converted amount line"><p className="mt-1 text-xs text-[var(--dim)]">
                  ≈ {fmtIn(enteredUsdCents, "USD", 1)}
                </p></Gate>
              )}
              {maxWarning && (
                <Gate id="dash.withdraw.amount-warning" group="Dashboard — Withdraw" label="Amount warning line"><p role="alert" className="mt-1 text-xs font-semibold text-red-600 dark:text-red-400">
                  {maxWarning}
                </p></Gate>
              )}
            </div></Gate>
          </div>
        )}

        {formError && (
          <Gate id="dash.withdraw.error" group="Dashboard — Withdraw" label="Error line"><p role="alert" className="mt-4 text-sm font-medium text-red-600 dark:text-red-400">
            {formError}
          </p></Gate>
        )}
        {success && (
          <p role="status" className="mt-4 text-sm font-medium text-[var(--brand-deep)] dark:text-[var(--brand)]">
            {success}
          </p>
        )}
        <Gate id="dash.withdraw.submit-button" group="Dashboard — Withdraw" label="Withdraw submit button"><button
          type="submit"
          disabled={request.isPending || !selected}
          className="mt-5 w-full rounded-full bg-[var(--brand)] px-6 py-3 font-display text-base font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {request.isPending ? t("Sending…") : t("Withdraw")}
        </button></Gate>
        <Gate id="dash.withdraw.receive-note" group="Dashboard — Withdraw" label="Receive within 5 days note"><p className="mt-3 text-center text-sm text-[var(--dim)]">{t("You will receive your withdrawal within 5 days.")}</p></Gate>
      </form></Gate>

    </div></Gate>
  );
}

// -------------------------------------------------------------- history tab

// History row look (owner order 2026-12-06 — premium/"4K" redesign of
// the plain divided list): one tinted icon per entry kind, the amount as
// a soft pill (orange for money in, grey for money out), entries grouped
// by day (Today / Yesterday / date), and each row its own soft card.
// Design only — the query, order, titles, dates and amounts are
// untouched, and nothing is clickable.
type HistoryKindStyle = {
  renderIcon: (className: string) => ReactNode;
  box: string;
};

// Medal for level rewards — original inline SVG in the same feather
// outline style as Icons (24 viewBox, stroke 2, round caps).
function MedalIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? "h-5 w-5"}
      aria-hidden="true"
    >
      <circle cx="12" cy="9" r="5" />
      <path d="m8.5 13.5-1.5 7 5-2.5 5 2.5-1.5-7" />
    </svg>
  );
}

const HISTORY_KIND_STYLE: Record<string, HistoryKindStyle> = {
  offer_credit: { renderIcon: (c) => Icons.gift(c), box: "bg-[#f77419]/10 text-[#f77419] dark:text-[var(--brand)]" },
  affiliate_earning: { renderIcon: (c) => Icons.users(c), box: "bg-sky-500/10 text-sky-700 dark:text-sky-400" },
  affiliate_spending: { renderIcon: (c) => Icons.users(c), box: "bg-sky-500/10 text-sky-700 dark:text-sky-400" },
  withdrawal_hold: { renderIcon: (c) => Icons.wallet(c), box: "bg-[var(--surface-2)] text-[var(--dim)]" },
  withdrawal_refund: { renderIcon: (c) => Icons.wallet(c), box: "bg-[#f77419]/10 text-[#f77419] dark:text-[#f77419]" },
  withdrawal_approved: { renderIcon: (c) => Icons.check(c), box: "bg-[#f77419]/10 text-[#f77419] dark:text-[#f77419]" },
  admin_adjust: { renderIcon: (c) => Icons.arrowUpRight(c), box: "bg-red-500/10 text-red-600 dark:text-red-400" },
  checkin_bonus: { renderIcon: (c) => Icons.calendar(c), box: "bg-[var(--gold)]/15 text-[#9a6200] dark:text-[var(--gold)]" },
  contest_prize: { renderIcon: (c) => Icons.trophy(c), box: "bg-[var(--gold)]/15 text-[#9a6200] dark:text-[var(--gold)]" },
  affiliate_contest_prize: { renderIcon: (c) => Icons.trophy(c), box: "bg-violet-500/10 text-violet-700 dark:text-violet-400" },
  level_reward: { renderIcon: (c) => <MedalIcon className={c} />, box: "bg-amber-500/10 text-amber-700 dark:text-amber-400" },
  redeem_code: { renderIcon: (c) => Icons.check(c), box: "bg-[#f77419]/10 text-[#f77419] dark:text-[#f77419]" },
  proof_reward: { renderIcon: (c) => Icons.shield(c), box: "bg-teal-500/10 text-teal-700 dark:text-teal-400" },
  welcome_bonus: { renderIcon: (c) => Icons.gift(c), box: "bg-rose-500/10 text-rose-700 dark:text-rose-400" },
  // Demo 7 patch: face-verification approval now writes a 0-amount
  // History row (see §3.5 of the Demo 7 spec) — orange tint, no green.
  face_verification: { renderIcon: (c) => Icons.shield(c), box: "bg-[var(--brand)]/10 text-[var(--brand-deep)] dark:text-[var(--brand)]" },
  // Rejection rows (owner order 2026-12-09): red tint, same as
  // admin_adjust — a rejection is not an earning.
  proof_rejected: { renderIcon: (c) => Icons.x(c), box: "bg-red-500/10 text-red-600 dark:text-red-400" },
  face_verification_rejected: { renderIcon: (c) => Icons.x(c), box: "bg-red-500/10 text-red-600 dark:text-red-400" },
  withdrawal_rejected: { renderIcon: (c) => Icons.x(c), box: "bg-red-500/10 text-red-600 dark:text-red-400" },
};

const HISTORY_KIND_FALLBACK: HistoryKindStyle = {
  renderIcon: (c) => Icons.history(c),
  box: "bg-[var(--surface-2)] text-[var(--dim)]",
};

// Demo 5 (owner pick 2026-12-08, History only): the demo's per-kind
// emoji icons, same-to-same as the approved demo. Box tints stay live
// (HISTORY_KIND_STYLE). Used by the full History tab AND, per the
// owner's explicit order 2026-12-08 ("emojis Dashboard ke same aane
// chahiye jo History mein aa rahe hain"), by the dashboard 2-row
// History real rows too. Every kind has its OWN different emoji that
// matches what it is (owner order 2026-12-08: "Sabke alag alag
// aayenge na emoji, ye bhi confirm kar jo match honge"). The two
// dashboard starter rows (Two quick tasks, Welcome bonus) use the
// same emoji as their matching kinds (proof_reward ✅, welcome_bonus
// 🎉) — see DashboardHistorySection.
const HISTORY_KIND_EMOJI: Record<string, string> = {
  offer_credit: "🎁",
  // Audit #51: calendar emoji hamesha 17 tareekh dikhata tha —
  // check-in row ab asal calendar icon use karti hai (neechay).
  checkin_bonus: "",
  face_verification: "🛡",
  withdrawal_approved: "✓",
  level_reward: "🏅",
  affiliate_earning: "👥",
  affiliate_spending: "💸",
  welcome_bonus: "🎉",
  proof_reward: "✅",
  redeem_code: "🎟️",
  withdrawal_hold: "💼",
  // Owner order 2026-12-08: NO animal anywhere in History — the pig
  // here was the only one. Money bag instead: money returned.
  withdrawal_refund: "💰",
  contest_prize: "🏆",
  // Owner order 2026-12-09: Star, not the gold medal — the medal had
  // a "1" on it that did not suit.
  affiliate_contest_prize: "⭐",
  // Rejection rows (owner order 2026-12-09): ❌, 0-amount, History only.
  proof_rejected: "❌",
  face_verification_rejected: "❌",
  withdrawal_rejected: "❌",
  admin_adjust: "↗️",
};
const HISTORY_EMOJI_FALLBACK = "🕐";

// Local calendar-day key ("2026-12-6") for grouping history entries.
function historyDayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function HistoryTab({ token }: { token: string }) {
  // `tr`, not `t`: the entries map below uses `t` for the entry.
  const tr = useT();
  // Full History loads 100 entries per page and fetches the next page
  // as the user scrolls (owner order 2026-12-07): ALL of a user's
  // history is reachable, even 100,000 entries, without rendering
  // them all at once. Query key stays ["history", token] — the
  // dashboard uses the separate ["dashboard-history", token] key
  // (PR #55 fix), so the two never share a cache entry.
  const PAGE_SIZE = 100;
  const history = useInfiniteQuery({
    queryKey: ["history", token],
    // Retest #62: keyset cursor paging (last entry seen), not OFFSET.
    queryFn: ({ pageParam }) =>
      api.getHistory({
        token,
        limit: PAGE_SIZE,
        ...(pageParam
          ? { cursorCreatedAt: pageParam.createdAt, cursorId: pageParam.id }
          : {}),
      }),
    initialPageParam: null as { createdAt: string; id: number } | null,
    getNextPageParam: (lastPage) =>
      lastPage.entries.length < PAGE_SIZE
        ? undefined
        : lastPage.entries[lastPage.entries.length - 1],
  });
  const entries = useMemo(
    () => (history.data?.pages ?? []).flatMap((p) => p.entries),
    [history.data],
  );
  // Entries arrive newest-first, so grouping in order keeps every day's
  // entries in their original order inside the group. Grouped by day
  // key in a Map (not "merge into the last group"): the server used to
  // order by id, and id order is not time order, so same-day entries
  // could arrive non-contiguous and the "Today" heading appeared twice
  // (fixed 2026-12-08). A Map guarantees one group per day no matter
  // the arrival order; first-seen order keeps newest day first.
  const groups = useMemo(() => {
    const byDay = new Map<string, { key: string; label: string; entries: typeof entries }>();
    const today = historyDayKey(new Date().toISOString());
    const yesterdayDate = new Date();
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = historyDayKey(yesterdayDate.toISOString());
    for (const e of entries) {
      const key = historyDayKey(e.createdAt);
      let g = byDay.get(key);
      if (!g) {
        const label =
          key === today
            ? "Today"
            : key === yesterday
              ? "Yesterday"
              : new Date(e.createdAt).toLocaleDateString(getDisplayLocale(), { month: "short", day: "numeric" });
        g = { key, label, entries: [] };
        byDay.set(key, g);
      }
      g.entries.push(e);
    }
    return [...byDay.values()];
  }, [entries]);
  // Infinite scroll: when the sentinel at the bottom of the list comes
  // into view, load the next page (if there is one). The observer
  // re-fires after each page while the sentinel stays visible, so a
  // short list keeps loading until every entry is on the page.
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = history;
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (es) => {
        if (es[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) {
          fetchNextPage();
        }
      },
      { rootMargin: "600px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  // Demo 5 (owner pick 2026-12-08): soft peach background, plain bold
  // black heading, white day-group cards, demo emoji icons in the
  // History tab only. Rows, data, infinite scroll and the dashboard
  // 2-row History are untouched.
  return (
    <Gate id="dash.history.page" group="Dashboard — History" label="History page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <Gate id="dash.history.heading" group="Dashboard — History" label="Heading"><h1 className="font-display text-[30px] font-bold">{tr("History")}</h1></Gate>
      <Gate id="dash.history.subtitle" group="Dashboard — History" label="Subtitle"><p className="mt-1 text-sm text-[var(--dim)]">{tr("Every dollar in and out of your account.")}</p></Gate>
      {history.isPending ? (
        // Fix #34: reserve one day-group card (heading + 4 rows) at
        // the loaded size, so the heading and page do not jump when
        // the entries arrive.
        <div className="mt-5" aria-busy="true">
          <span className="sr-only">{tr("Loading…")}</span>
          <section
            aria-hidden="true"
            className="rounded-[20px] bg-[var(--surface)] px-3 py-3 ring-1 ring-[var(--border)] sm:px-4"
          >
            <div className="mx-1 h-4 w-16 animate-pulse rounded bg-[var(--border)]" />
            <ul className="mt-2 space-y-2">
              {[
                { title: "w-2/5", sub: "w-1/3" },
                { title: "w-1/3", sub: "w-1/4" },
                { title: "w-1/2", sub: "w-1/3" },
                { title: "w-1/4", sub: "w-1/5" },
              ].map((w, i) => (
                <li
                  key={i}
                  className="flex items-center gap-3 rounded-2xl bg-[var(--surface)] px-3.5 py-3 ring-1 ring-[var(--border)]"
                >
                  <HistorySkeletonRow iconClass="h-11 w-11" titleWidth={w.title} subWidth={w.sub} pill tallText />
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : history.isError && entries.length === 0 ? (
        <ErrorRetry message="History could not be loaded just now." onRetry={() => void history.refetch()} fetching={history.isFetching} />
      ) : entries.length > 0 ? (
        <Gate id="dash.history.list" group="Dashboard — History" label="History list"><div className="mt-5 space-y-5">
          {groups.map((g) => (
            <Gate key={g.key} id="dash.history.day-section" group="Dashboard — History" label="Day section"><section key={g.key} className="rounded-[20px] bg-[var(--surface)] px-3 py-3 ring-1 ring-[var(--border)] sm:px-4">
              <Gate id="dash.history.day-heading" group="Dashboard — History" label="Day heading"><h2 className="px-1 text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                {tr(g.label)}
              </h2></Gate>
              <ul className="mt-2 space-y-2">
                {g.entries.map((t) => {
                  const style = HISTORY_KIND_STYLE[t.kind] ?? HISTORY_KIND_FALLBACK;
                  return (
                    <Gate key={t.id} id="dash.history.row" group="Dashboard — History" label="History row"><li
                      key={t.id}
                      className="flex items-center gap-3 rounded-2xl bg-[var(--surface)] px-3.5 py-3 ring-1 ring-[var(--border)]"
                    >
                      <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${style.box}`}>
                        <span className="text-xl leading-none" aria-hidden="true">{t.kind === "checkin_bonus" ? Icons.calendar("h-6 w-6") : (HISTORY_KIND_EMOJI[t.kind] ?? HISTORY_EMOJI_FALLBACK)}</span>
                      </span>
                      <div className="min-w-0 flex-1">
                        <Gate id="dash.history.row-title" group="Dashboard — History" label="History row title"><p className="break-words text-sm font-semibold">{t.reasonCode ? `${tr("Money taken back")} — ${tr(MONEY_BACK_REASON_LABELS[t.reasonCode] ?? "Other reason")}` : t.note ? tr(t.note) : tr(KIND_LABELS[t.kind] ?? t.kind)}</p></Gate>
                        <p className="text-xs text-[var(--dim)]">
                          {tr(KIND_LABELS[t.kind] ?? t.kind)} · {fmtDateTime(t.createdAt)}
                        </p>
                      </div>
                      {t.amountCents !== 0 && (
                        <Gate id="dash.history.row-amount" group="Dashboard — History" label="History row amount pill"><span
                          dir="ltr"
                          className={`shrink-0 rounded-full px-2.5 py-1 [unicode-bidi:isolate] ${
                            t.amountCents >= 0
                              ? "bg-[#f77419]/10 text-[#f77419] dark:text-[#f77419]"
                              : "bg-[var(--surface-2)] text-[var(--dim)]"
                          }`}
                        >
                          {t.amountCents >= 0 ? "+" : ""}
                          <Money
                            cents={t.amountCents}
                            size="base"
                            className="font-display font-bold"
                          />
                        </span></Gate>
                      )}
                    </li></Gate>
                  );
                })}
              </ul>
            </section></Gate>
          ))}
          <div ref={sentinelRef} aria-hidden="true" />
          {isFetchingNextPage && (
            <p className="pb-2 text-center text-sm text-[var(--dim)]">{tr("Loading more…")}</p>
          )}
        </div></Gate>
      ) : (
        <Gate id="dash.history.empty-box" group="Dashboard — History" label="Empty box"><div className="mt-6 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center text-sm text-[var(--dim)]">
          {tr("No history yet — your earnings and withdrawals will appear here.")}
        </div></Gate>
      )}
    </div></Gate>
  );
}

// --------------------------------------------------------------- daily contest

// Contest unlock gate, shared by the Daily Contest and the Affiliate Contest
// (owner orders 2026-11-28 + 2026-12-04). Shown while the viewer's LIFETIME
// total earnings are under the Admin-set amount (default $1.00). The unlock
// is permanent — the server stores a flag once a user crosses the amount —
// so a user who unlocked never sees this card again, even if the owner
// later raises the amount. The progress bar is earned ÷ amount, so it stays
// right when the amount changes ($0.50 of $2.00 = 25%).
function ContestLockedCard({ earnedCents, unlockCents, contestName }: { earnedCents: number; unlockCents: number; contestName: string }) {
  const t = useT();
  const tf = useTf();
  const { remainingCents, percent } = contestUnlockProgress(earnedCents, unlockCents);
  return (
    <Gate id="dash.contest.locked-card" group="Dashboard — Daily Contest" label="Locked card"><div className="mt-5 rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
      <p className="font-display text-lg font-bold">{tf("Earn {0} to unlock", fmt(unlockCents))}</p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {tf("{0} earned — {1} left", fmt(earnedCents), fmt(remainingCents))}
      </p>
      <Gate id="dash.contest.locked-progress-bar" group="Dashboard — Daily Contest" label="Locked progress bar"><div className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--border)]">
        <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${percent}%` }} />
      </div></Gate>
      <Gate id="dash.contest.locked-text" group="Dashboard — Daily Contest" label="Locked text"><p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
        {tf("Earn {0} in total from offers, surveys and games to open the {1}. Your earnings count toward it no matter how long they take — a minute or ten days.", fmt(unlockCents), t(contestName))}
      </p></Gate>
    </div></Gate>
  );
}

// ------------------------------------------------------- contest board look
// Leaderboard look for the Daily + Affiliate contests
// (owner order 2026-11-30): cream banner with the pool in big orange
// type, a clock + countdown row, two-digit ranks, avatar over name, and
// an orange prize ticket on the right. TapOne's own system is untouched
// — same pools, same ladder, same top 30, same contest unlock gate, same auto-settle.
// Deliberately NOT in the look: no stars, no country flags, no Guide
// link, no Warning badges, no copied artwork (no laurels, no logo).

// Row background tints, like the reference boards: rank 1 cream,
// rank 2 soft lavender, rank 3 cream again, the rest plain.
function contestRowTint(rank: number): string {
  if (rank === 1 || rank === 3) return "bg-[#fdf6e3] dark:bg-[#2b2118]";
  if (rank === 2) return "bg-[#f3f1fb] dark:bg-[#26202e]";
  return "";
}

// Prize ticket colours, like the reference boards: gold for 1st,
// silver-grey for 2nd, bronze for 3rd, pale ticket for the rest. The
// prize AMOUNT text on every ticket is #626262 (owner order 2026-11-30,
// sampled from his latest screenshot's amounts list — soft grey, not
// orange) — the same amount text as the banner and the standings,
// in Daily and Affiliate alike.
function contestTicketCls(rank: number): string {
  if (rank === 1) return "bg-[#fdf3c4] text-[#626262] dark:bg-[#3a2f10]";
  if (rank === 2) return "bg-[#efedf7] text-[#626262] dark:bg-[#2b2836]";
  if (rank === 3) return "bg-[#fbeed3] text-[#626262] dark:bg-[#33261a]";
  return "bg-[#fdf3d9] text-[#626262] dark:bg-[#332619]";
}

// Prize ticket: pale ticket badge with a dashed perforation stub on the
// left and the prize in orange. Amounts stay in TapOne's fmt() ($X.XX).
function PrizeTicket({ rank, prizeCents }: { rank: number; prizeCents: number }) {
  return (
    <Gate id="dash.contest.prize-ticket" group="Dashboard — Daily Contest" label="Prize ticket"><span
      className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-display font-extrabold tabular-nums ${contestTicketCls(rank)}`}
    >
      <span aria-hidden className="h-4 border-l border-dashed border-current opacity-40" />
      <Money cents={prizeCents} size="base" className="tabular-nums" />
    </span></Gate>
  );
}

// Laurel sprig beside the contest pool, drawn as original inline SVG
// (owner order 2026-11-30 — the reference banner has faint laurel
// branches flanking the amount; pale tan, same look, no copied image).
function ContestLaurel({ flip }: { flip?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 40 72"
      className={`pointer-events-none absolute top-1/2 h-14 w-7 -translate-y-1/2 text-[#e3cf9e] opacity-70 ${flip ? "right-3 -scale-x-100" : "left-3"}`}
    >
      <path d="M20 68 C 14 52, 14 30, 20 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <ellipse cx="13" cy="56" rx="6" ry="3" fill="currentColor" transform="rotate(-35 13 56)" />
      <ellipse cx="27" cy="50" rx="6" ry="3" fill="currentColor" transform="rotate(35 27 50)" />
      <ellipse cx="13" cy="42" rx="6" ry="3" fill="currentColor" transform="rotate(-35 13 42)" />
      <ellipse cx="27" cy="36" rx="6" ry="3" fill="currentColor" transform="rotate(35 27 36)" />
      <ellipse cx="13" cy="28" rx="6" ry="3" fill="currentColor" transform="rotate(-35 13 28)" />
      <ellipse cx="27" cy="22" rx="6" ry="3" fill="currentColor" transform="rotate(35 27 22)" />
      <ellipse cx="20" cy="12" rx="5" ry="3" fill="currentColor" />
    </svg>
  );
}

// White banner with the pool in big orange type and the period word
// under it — the heading of both contest boards. (Owner order
// 2026-11-30: the reference banner is white with faint laurels; the
// amount is the reference's light orange #f38e3f, sampled from his
// $120 DAILY screenshot (owner correction 2026-11-30: the banner amounts
// stay yellow — only the standings/ticket amounts are #626262). Same size on
// mobile and desktop: text-4xl everywhere, py-3, ~99px tall like the
// reference's 198px strip.)
function ContestBanner({ totalCents, period }: { totalCents: number; period: string }) {
  const t = useT();
  return (
    <Gate id="dash.contest.banner" group="Dashboard — Daily Contest" label="Prize banner"><div
      className="relative bg-white px-6 py-3 text-center dark:bg-[#2b2118]"
      style={{ clipPath: "polygon(4% 0, 96% 0, 100% 100%, 0 100%)" }}
    >
      <ContestLaurel />
      <ContestLaurel flip />
      <Gate id="dash.contest.banner-amount" group="Dashboard — Daily Contest" label="Banner prize amount"><p className="font-display font-extrabold tabular-nums text-[#f38e3f]">
        <Money cents={totalCents} size="4xl" />
      </p></Gate>
      <Gate id="dash.contest.banner-period" group="Dashboard — Daily Contest" label="Banner period label"><p className="mt-1 font-display text-lg font-semibold tracking-[0.25em] text-[var(--brand)] opacity-70">
        {t(period)}
      </p></Gate>
    </div></Gate>
  );
}

// One board row: two-digit rank, avatar with the name under it, the
// stat in the middle, and the prize ticket on the right. The avatar
// carries the user's country-flag badge at its bottom-right edge
// (same FlagBadge pattern as the feed rows in LiveFeed.tsx).
function ContestBoardRow({
  rank,
  name,
  pictureUrl,
  flagEmoji,
  letterAvatar,
  isMe,
  stat,
  prizeCents,
}: {
  rank: number;
  name: string;
  pictureUrl: string | null;
  flagEmoji?: string | null;
  letterAvatar?: LetterAvatar;
  isMe?: boolean;
  stat: ReactNode;
  prizeCents: number;
}) {
  const t = useT();
  return (
    <Gate id="dash.contest.board-row" group="Dashboard — Daily Contest" label="Board row"><li
      className={`flex items-center gap-3 px-3 py-2 ${contestRowTint(rank)} ${isMe ? "ring-1 ring-inset ring-[var(--brand)]" : ""}`}
    >
      <Gate id="dash.contest.board-rank" group="Dashboard — Daily Contest" label="Board rank"><span className="w-8 shrink-0 text-center font-display text-base font-semibold tabular-nums text-[var(--dim)]">
        {fmtPadded(rank)}
      </span></Gate>
      <span className="flex w-[76px] shrink-0 flex-col items-center">
        <span className="relative">
          <Gate id="dash.contest.board-avatar" group="Dashboard — Daily Contest" label="Board avatar"><span className={`flex h-10 w-10 items-center justify-center overflow-hidden rounded-full avatar-letter text-base font-extrabold text-white ${letterAvatar ? letterAvatarBg(letterAvatar.colorIndex) : "bg-[var(--avatar)]"}`}>
            {pictureUrl ? (
              <SafeImage src={pictureUrl} alt="" fallbackText={name} className="h-full w-full object-cover" />
            ) : letterAvatar ? (
              letterAvatar.letter
            ) : (
              name.charAt(0).toUpperCase()
            )}
          </span></Gate>
          <Gate id="dash.contest.board-flag" group="Dashboard — Daily Contest" label="Board flag badge"><FlagBadge flagEmoji={flagEmoji} size="sm" /></Gate>
        </span>
        <Gate id="dash.contest.board-name" group="Dashboard — Daily Contest" label="Board name"><span className="mt-1 w-full truncate text-center text-xs font-normal">
          {name}
          {isMe ? ` ${t("(you)")}` : ""}
        </span></Gate>
      </span>
      <span className="min-w-0 flex-1">{stat}</span>
      <PrizeTicket rank={rank} prizeCents={prizeCents} />
    </li></Gate>
  );
}

// Retest #19: the 1-second tick lives in this tiny component, so
// only the countdown text re-renders each second — not the whole
// contest tab with its standings list. Tick pauses while the tab
// is hidden; on return it shows the correct time immediately.
function ContestCountdown({ endsAt, weekly }: { endsAt: string; weekly?: boolean }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNowMs(Date.now());
    }, 1000);
    const onVis = () => { if (!document.hidden) setNowMs(Date.now()); };
    document.addEventListener("visibilitychange", onVis);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  const leftMs = Math.max(0, new Date(endsAt).getTime() - nowMs);
  const dd = Math.floor(leftMs / 86400000);
  const hh = Math.floor((leftMs % 86400000) / 3600000);
  const mm = Math.floor((leftMs % 3600000) / 60000);
  const ss = Math.floor((leftMs % 60000) / 1000);
  return <>{weekly ? `${fmtNumber(dd)}d ${fmtPadded(hh)}:${fmtPadded(mm)}:${fmtPadded(ss)}` : `${fmtPadded(hh)}:${fmtPadded(mm)}:${fmtPadded(ss)}`}</>;
}

function DailyContestTab({ token, user }: { token: string; user: User }) {
  const t = useT();
  const tf = useTf();
  const contest = useQuery({
    queryKey: ["daily-contest", token],
    queryFn: () => api.getDailyContest({ token }),
    // Standings move as users earn, so refresh every minute.
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const d = contest.data;
  return (
    <Gate id="dash.contest.page" group="Dashboard — Daily Contest" label="Daily Contest page"><div>
      {contest.isPending ? (
        <Gate id="dash.contest.loading" group="Dashboard — Daily Contest" label="Loading line"><p className="mt-6 text-sm text-[var(--dim)]">{t("Loading…")}</p></Gate>
      ) : contest.isError || !d ? (
        <ErrorRetry message="Could not load the contest." onRetry={() => void contest.refetch()} fetching={contest.isFetching} />
      ) : !isContestUnlocked(d.myLifetimeEarnedCents, d.unlockCents, d.contestUnlocked) ? (
        <ContestLockedCard earnedCents={d.myLifetimeEarnedCents} unlockCents={d.unlockCents} contestName="Daily Contest" />
      ) : (
        <>
          <ContestBanner totalCents={d.totalCents} period="DAILY" />
          <Gate id="dash.contest.countdown-line" group="Dashboard — Daily Contest" label="Countdown line"><p className="mt-4 flex items-center gap-2 text-base font-semibold tabular-nums">
            {Icons.clock("h-5 w-5 shrink-0")}
            <Gate id="dash.contest.countdown" group="Dashboard — Daily Contest" label="Countdown timer"><ContestCountdown endsAt={d.endsAt} /></Gate>
          </p></Gate>

          {d.standings.length > 0 ? (
            <Gate id="dash.contest.board" group="Dashboard — Daily Contest" label="Standings board"><ul className="mt-4">
              {d.standings.map((s) => (
                <ContestBoardRow
                  key={s.rank}
                  rank={s.rank}
                  name={s.name}
                  pictureUrl={s.pictureUrl}
                  flagEmoji={s.flagEmoji}
                  letterAvatar={s.letterAvatar}
                  isMe={s.isMe}
                  stat={
                    <Gate id="dash.contest.board-stat-amount" group="Dashboard — Daily Contest" label="Board earned amount"><Money
                      cents={s.earnedCents}
                      size="lg"
                      className="font-display font-bold tabular-nums text-[#626262]"
                    /></Gate>
                  }
                  prizeCents={s.prizeCents}
                />
              ))}
            </ul></Gate>
          ) : (
            <Gate id="dash.contest.empty-box" group="Dashboard — Daily Contest" label="Empty box"><div className="mt-6 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center text-sm text-[var(--dim)]">
              {t("No earnings yet today — complete an offer, survey or game to join the contest.")}
            </div></Gate>
          )}

          {d.myRank != null && d.myRank > d.standings.length && (
            <Gate id="dash.contest.my-row-box" group="Dashboard — Daily Contest" label="Your row box"><div className="mt-4 rounded-2xl bg-[var(--surface)] shadow-md ring-1 ring-[var(--border)]">
              <ul>
                <ContestBoardRow
                  rank={d.myRank}
                  name={user.name}
                  pictureUrl={user.pictureUrl}
                  flagEmoji={user.flagEmoji}
                  letterAvatar={user.letterAvatar}
                  stat={
                    <Money
                      cents={d.myEarnedCents}
                      size="lg"
                      className="font-display font-bold tabular-nums text-[#626262]"
                    />
                  }
                  prizeCents={d.myPrizeCents}
                />
              </ul>
            </div></Gate>
          )}

          {d.lastSettlement && (
            <Gate id="dash.contest.last-settled-line" group="Dashboard — Daily Contest" label="Last settled day line"><p className="mt-5 text-xs leading-relaxed text-[var(--dim)]">
              {tf("Last settled day ({0}): {1} {2} paid {3} from a {4} pool.", d.lastSettlement.dayKey, d.lastSettlement.winners, t(d.lastSettlement.winners === 1 ? "winner" : "winners"), fmt(d.lastSettlement.totalPaidCents), fmt(d.lastSettlement.totalCents))}
            </p></Gate>
          )}
        </>
      )}
    </div></Gate>
  );
}

// ------------------------------------------------------------ affiliate contest

function AffiliateContestTab({ token, user }: { token: string; user: User }) {
  const t = useT();
  const tf = useTf();
  const contest = useQuery({
    queryKey: ["affiliate-contest", token],
    queryFn: () => api.getAffiliateContest({ token }),
    // Standings move as invitees take their first withdrawal, so refresh every minute.
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const d = contest.data;
  return (
    <Gate id="dash.affiliate.page" group="Dashboard — Affiliate Contest" label="Affiliate Contest page"><div>
      {contest.isPending ? (
        <Gate id="dash.affiliate.loading" group="Dashboard — Affiliate Contest" label="Loading line"><p className="mt-6 text-sm text-[var(--dim)]">{t("Loading…")}</p></Gate>
      ) : contest.isError || !d ? (
        <ErrorRetry message="Could not load the contest." onRetry={() => void contest.refetch()} fetching={contest.isFetching} />
      ) : !isContestUnlocked(d.myLifetimeEarnedCents, d.unlockCents, d.contestUnlocked) ? (
        <ContestLockedCard earnedCents={d.myLifetimeEarnedCents} unlockCents={d.unlockCents} contestName="Affiliate Contest" />
      ) : (
        <>
          <ContestBanner totalCents={d.totalCents} period="WEEKLY" />
          <Gate id="dash.affiliate.countdown-line" group="Dashboard — Affiliate Contest" label="Countdown line"><p className="mt-4 flex items-center gap-2 text-base font-semibold tabular-nums">
            {Icons.clock("h-5 w-5 shrink-0")}
            <Gate id="dash.affiliate.countdown" group="Dashboard — Affiliate Contest" label="Countdown timer"><ContestCountdown endsAt={d.endsAt} weekly /></Gate>
          </p></Gate>

          {d.standings.length > 0 ? (
            <Gate id="dash.affiliate.board" group="Dashboard — Affiliate Contest" label="Standings board"><ul className="mt-4">
              {d.standings.map((s) => (
                <ContestBoardRow
                  key={s.rank}
                  rank={s.rank}
                  name={s.name}
                  pictureUrl={s.pictureUrl}
                  flagEmoji={s.flagEmoji}
                  letterAvatar={s.letterAvatar}
                  isMe={s.isMe}
                  stat={
                    <Gate id="dash.affiliate.board-stat" group="Dashboard — Affiliate Contest" label="Board invites stat"><span className="flex items-center gap-1.5 font-display text-lg font-bold tabular-nums">
                      <span className={s.rank === 1 ? "text-[#f77419]" : "text-[var(--dim)]"}>
                        {Icons.users("h-5 w-5")}
                      </span>
                      <span className="text-[#626262]">{s.validInvites}</span>
                    </span></Gate>
                  }
                  prizeCents={s.prizeCents}
                />
              ))}
            </ul></Gate>
          ) : (
            <Gate id="dash.affiliate.empty-box" group="Dashboard — Affiliate Contest" label="Empty box"><div className="mt-6 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center text-sm text-[var(--dim)]">
              {t("No valid invites yet this week — invite friends and help them take their first withdrawal to join the contest.")}
            </div></Gate>
          )}

          {d.myRank != null && d.myRank > d.standings.length && (
            <Gate id="dash.affiliate.my-row-box" group="Dashboard — Affiliate Contest" label="Your row box"><div className="mt-4 rounded-2xl bg-[var(--surface)] shadow-md ring-1 ring-[var(--border)]">
              <ul>
                <ContestBoardRow
                  rank={d.myRank}
                  name={user.name}
                  pictureUrl={user.pictureUrl}
                  flagEmoji={user.flagEmoji}
                  letterAvatar={user.letterAvatar}
                  stat={
                    <Gate id="dash.affiliate.my-stat" group="Dashboard — Affiliate Contest" label="Your invites stat"><span className="flex items-center gap-1.5 font-display text-lg font-bold tabular-nums">
                      <span className="text-[var(--dim)]">{Icons.users("h-5 w-5")}</span>
                      <span className="text-[#626262]">{d.myValidInvites}</span>
                    </span></Gate>
                  }
                  prizeCents={d.myPrizeCents}
                />
              </ul>
            </div></Gate>
          )}

          {d.lastSettlement && (
            <Gate id="dash.affiliate.last-settled-line" group="Dashboard — Affiliate Contest" label="Last settled week line"><p className="mt-5 text-xs leading-relaxed text-[var(--dim)]">
              {tf("Last settled week (week of {0}): {1} {2} paid {3} from a {4} pool.", d.lastSettlement.weekKey, d.lastSettlement.winners, t(d.lastSettlement.winners === 1 ? "winner" : "winners"), fmt(d.lastSettlement.totalPaidCents), fmt(d.lastSettlement.totalCents))}
            </p></Gate>
          )}
        </>
      )}
    </div></Gate>
  );
}

// --------------------------------------------------------------- level tab

function LevelCard({ token, go }: { token: string; go: (t: DashboardTab) => void }) {
  const t = useT();
  const tf = useTf();
  const lvl = useQuery({ queryKey: ["level", token], queryFn: () => api.getLevel({ token }), staleTime: 30_000 });
  const d = lvl.data;
  return (
    <button
      type="button"
      onClick={() => {
        if (lvl.isError && !d) void lvl.refetch();
        else go("level");
      }}
      className="mt-3 block w-full rounded-3xl bg-[var(--surface)] p-3 text-start ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
      aria-label={t("Your level and progress")}
    >
      <span className="flex items-center justify-between gap-3">
        <Gate id="dash.home.level-title" group="Dashboard — Home" label="Level card title"><span className="min-w-0 truncate font-display text-base font-semibold text-[var(--text)]">
          {/* Demo 7 approved picture: solid gold star, sampled #f0b22e —
              the ⭐ emoji renders a different gold on each phone, so the
              star is drawn inline to match the demo on every device. */}
          <svg aria-hidden="true" viewBox="0 0 24 24" className="me-1 inline h-4 w-4 align-[-2px]" fill="#f0b22e">
            <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
          </svg>
          Lv.{d ? fmtNumber(d.level) : "–"}
          {d?.title && <span className="ms-2 text-base font-semibold text-[var(--text)]">{t(d.title)}</span>}
        </span></Gate>
        <Gate id="dash.home.level-privilege-link" group="Dashboard — Home" label="Level card Privilege link"><span className="shrink-0 text-sm font-semibold text-[#f77419]">{t("Privilege →").replace(/\s*→\s*$/, "")} <span className="rtl-flip-arrow" aria-hidden="true">→</span></span></Gate>
      </span>
      {/* Demo 7 approved picture: pale peach track #f8e8d9 with a
          yellow→orange gradient fill, sampled #fcb91e → #f97516. */}
      <Gate id="dash.home.level-progress-bar" group="Dashboard — Home" label="Level card progress bar"><span className="mt-2 block h-3 overflow-hidden rounded-full bg-[#f8e8d9]">
        <span
          className="block h-full rounded-full"
          style={{ width: `${d?.progressPct ?? 0}%`, background: "linear-gradient(90deg, #fcb91e 0%, #f97516 100%)" }}
        />
      </span></Gate>
      <Gate id="dash.home.level-progress-text" group="Dashboard — Home" label="Level card progress text"><span className="mt-1.5 block text-xs font-normal text-[var(--dim)]">
        {d
          ? d.nextTitle
            ? tf("{0} earned · Progress to {1} — {2}%", fmt(d.totalEarnedCents), t(d.nextTitle.name), fmtNumber(d.progressPct))
            : tf("{0} earned · Highest title reached", fmt(d.totalEarnedCents))
          : lvl.isError
            ? `${t("This could not be loaded just now.")} ${t("Try again")}`
            : t("Loading your progress…")}
      </span></Gate>
    </button>
  );
}

// ------------------------------------------------------------ level titles
// Title-card look (owner order 2026-11-30): the six Level & Privilege
// titles render as cards — a gradient banner with the
// title name, a hexagon badge with a gem, "Lv.{level}" + "Unlocks at
// Level X", dots at the bottom — and a white card below with the
// one-time reward and the user's progress toward that title. The
// screenshots' Title Bonus / Bonus Rate / Chargeback Rate rows are NOT
// shown anywhere. Badges are original inline SVG in the reference
// colours and shapes (no copied image files). Amounts and unlock levels
// always come from the level API — only the per-title colours are keyed
// by title name here.

type TitleTheme = {
  banner: string;
  badgeOuter: string;
  badgeInner: string;
  gem: string;
  accent: string;
  accentDark: string;
};

const TITLE_THEMES: Record<string, TitleTheme> = {
  Bronze: {
    banner: "linear-gradient(115deg, #abe7ce 0%, #5fd3a5 55%, #2fca96 100%)",
    badgeOuter: "#8fd8b8",
    badgeInner: "#43b889",
    gem: "#e9f8f0",
    accent: "#2fca96",
    accentDark: "#1d8f66",
  },
  Silver: {
    banner: "linear-gradient(115deg, #b7c2de 0%, #9aa8cf 55%, #8395c4 100%)",
    badgeOuter: "#d3dae9",
    badgeInner: "#98a5c4",
    gem: "#f2f4f9",
    accent: "#8395c4",
    accentDark: "#5d6f9e",
  },
  Gold: {
    banner: "linear-gradient(115deg, #ddd0a6 0%, #d3bd7d 55%, #c2a55e 100%)",
    badgeOuter: "#e9daaa",
    badgeInner: "#c2a55e",
    gem: "#fdf6da",
    accent: "#c2a55e",
    accentDark: "#96792f",
  },
  Diamond: {
    banner: "linear-gradient(115deg, #a3d8e8 0%, #8ac7dc 55%, #6fb6cb 100%)",
    badgeOuter: "#c2e4ee",
    badgeInner: "#79b8cd",
    gem: "#eef8fb",
    accent: "#6fb6cb",
    accentDark: "#3f8ea6",
  },
  Champion: {
    banner: "linear-gradient(115deg, #c8aeea 0%, #b393df 55%, #a184d2 100%)",
    badgeOuter: "#dccdf3",
    badgeInner: "#ab87d8",
    gem: "#f5eefc",
    accent: "#a184d2",
    accentDark: "#7a57b3",
  },
  Master: {
    banner: "linear-gradient(115deg, #ded3a4 0%, #d0bf85 55%, #bfa96a 100%)",
    badgeOuter: "#e3cf8e",
    badgeInner: "#141414",
    gem: "#e8c95c",
    accent: "#bfa96a",
    accentDark: "#8a7433",
  },
};

const TITLE_THEME_FALLBACK: TitleTheme = {
  banner: "linear-gradient(115deg, #d7dce6 0%, #b9c2d4 55%, #9aa5bd 100%)",
  badgeOuter: "#d3dae9",
  badgeInner: "#98a5c4",
  gem: "#f2f4f9",
  accent: "#8395c4",
  accentDark: "#5d6f9e",
};

// Hexagon badge with a gem, drawn as inline SVG (original drawing).
// Flat-top hexagon: lighter outer ring, darker inner hexagon, gem in
// the middle; a white facet highlight gives the bevelled look.
function TitleBadge({ name, size = 68 }: { name: string; size?: number }) {
  const tf = useTf();
  const tr = useT();
  const t = TITLE_THEMES[name] ?? TITLE_THEME_FALLBACK;
  const gem =
    name === "Bronze" ? (
      <polygon points="42,42 78,42 60,82" fill={t.gem} />
    ) : name === "Silver" ? (
      <polygon points="60,36 76,60 60,84 44,60" fill={t.gem} />
    ) : name === "Gold" ? (
      <polygon points="60,37 66,52 82,53 69,63 74,79 60,70 47,79 51,63 38,53 54,52" fill={t.gem} />
    ) : name === "Diamond" ? (
      <g>
        <polygon points="38,52 60,40 82,52 60,84" fill={t.gem} />
        <polygon points="38,52 60,52 60,84" fill="#ffffff" opacity={0.45} />
        <polyline points="38,52 82,52" stroke={t.badgeInner} strokeWidth={1.5} />
      </g>
    ) : name === "Champion" ? (
      <polygon
        points="60,34 65,49 78,42 71,55 86,60 71,65 78,78 65,71 60,86 55,71 42,78 49,65 34,60 49,55 42,42 55,49"
        fill={t.gem}
      />
    ) : name === "Master" ? (
      <g fill={t.gem}>
        <polygon points="40,72 40,50 50,60 60,44 70,60 80,50 80,72" />
        <rect x="40" y="72" width="40" height="5" rx="1" />
      </g>
    ) : (
      <polygon points="60,36 76,60 60,84 44,60" fill={t.gem} />
    );
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label={tf("{0} badge", tr(name))}>
      <polygon points="112,60 86,105 34,105 8,60 34,15 86,15" fill={t.badgeOuter} />
      <polygon points="100,60 80,95 40,95 20,60 40,25 80,25" fill={t.badgeInner} />
      <polygon points="34,15 86,15 80,25 40,25" fill="#ffffff" opacity={0.3} />
      <polygon points="8,60 34,15 40,25 20,60" fill="#ffffff" opacity={0.15} />
      {gem}
    </svg>
  );
}

// Progress toward one title, in the same band the server uses for
// progressPct: from the previous title's level to this title's level.
// A reached title is 100%; the next title reuses the server's
// progressPct so the card matches the "Your level" card exactly.
function titleProgressPct(
  title: { name: string; level: number; reached: boolean },
  titles: { name: string; level: number }[],
  level: number,
  progressPct: number,
  nextTitle: { name: string } | null,
): number {
  if (title.reached) return 100;
  if (nextTitle && title.name === nextTitle.name) return progressPct;
  const idx = titles.findIndex((t) => t.name === title.name);
  const prevLevel = idx > 0 ? (titles[idx - 1]?.level ?? 0) : 0;
  const span = Math.max(1, title.level - prevLevel);
  return Math.min(100, Math.max(0, Math.floor(((level - prevLevel) / span) * 100)));
}

function LevelTab({ token, go }: { token: string; go: (t: DashboardTab) => void }) {
  const t = useT();
  const tf = useTf();
  void go;
  const lvl = useQuery({ queryKey: ["level", token], queryFn: () => api.getLevel({ token }), staleTime: 30_000 });
  const d = lvl.data;
  const titles = d?.titles ?? [];
  const currentIdx = titles.findIndex((t) => t.current);
  const nextIdx = titles.findIndex((t) => !t.reached);
  const defaultIdx = currentIdx >= 0 ? currentIdx : nextIdx >= 0 ? nextIdx : 0;
  const [titleIdx, setTitleIdx] = useState(0);
  const [titleIdxSet, setTitleIdxSet] = useState(false);
  useEffect(() => {
    if (d && !titleIdxSet) {
      setTitleIdx(defaultIdx);
      setTitleIdxSet(true);
    }
  }, [d, titleIdxSet, defaultIdx]);
  const shown = titles[titleIdx] ?? titles[defaultIdx] ?? null;
  const theme = TITLE_THEMES[shown?.name ?? ""] ?? TITLE_THEME_FALLBACK;
  const shownPct = shown
    ? titleProgressPct(shown, titles, d?.level ?? 0, d?.progressPct ?? 0, d?.nextTitle ?? null)
    : 0;
  // Demo 5 Big Cards (owner pick 2026-12-08, Level Privilege only):
  // white page background, 30px plain heading (no
  // underline bar). Title cards stay EXACTLY live size (owner
  // correction 2026-12-08 — the level cards are perfect).
  return (
    <Gate id="dash.level.page" group="Dashboard — Level & Privilege" label="Level and Privilege page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <Gate id="dash.level.heading" group="Dashboard — Level & Privilege" label="Heading"><h1 className="font-display text-[30px] font-bold">{t("Level & Privilege")}</h1></Gate>
      {d && d.titles.length > 0 && (
        <Gate id="dash.level.titles-total-pill" group="Dashboard — Level & Privilege" label="Titles total reward pill"><p className="mt-2 inline-block rounded-full bg-[#fff3e5] px-3.5 py-1.5 text-sm font-semibold text-[#f77419] ring-1 ring-[var(--border)]">
          {tf(d.titles.length === 1 ? "Together the {0} title pays {1}." : "Together the {0} titles pay {1}.", d.titles.length, fmt(d.titles.reduce((s, t) => s + t.rewardCents, 0)))}
        </p></Gate>
      )}
      <Gate id="dash.level.subtitle" group="Dashboard — Level & Privilege" label="Subtitle"><p className="mt-1 max-w-xl text-sm leading-relaxed text-[var(--dim)]">
        {tf("Every {0} you earn raises you one level. Reach a new title and its Level Reward is paid to your balance automatically.", fmt(100))}
      </p></Gate>

      <section className="mt-6" aria-label={t("Titles")}>
{d && shown ? (
          <div className="mt-3 overflow-hidden rounded-3xl ring-1 ring-[var(--border)]">
            <div className="relative px-4 pb-5 pt-4 text-center" style={{ background: theme.banner }}>
              <Gate id="dash.level.prev-button" group="Dashboard — Level & Privilege" label="Previous title button"><button
                type="button"
                aria-label={t("Previous title")}
                disabled={titleIdx <= 0}
                onClick={() => setTitleIdx((i) => Math.max(0, i - 1))}
                className="touch-hit absolute left-3 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/25 text-xl font-semibold text-white transition hover:bg-white/40 disabled:opacity-40"
              >
                ‹
              </button></Gate>
              <Gate id="dash.level.next-button" group="Dashboard — Level & Privilege" label="Next title button"><button
                type="button"
                aria-label={t("Next title")}
                disabled={titleIdx >= titles.length - 1}
                onClick={() => setTitleIdx((i) => Math.min(titles.length - 1, i + 1))}
                className="touch-hit absolute right-3 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/25 text-xl font-semibold text-white transition hover:bg-white/40 disabled:opacity-40"
              >
                ›
              </button></Gate>
              <Gate id="dash.level.title-name" group="Dashboard — Level & Privilege" label="Title name"><p className="font-display text-2xl font-bold uppercase tracking-wide text-white">
                {t(shown.name)}
              </p></Gate>
              <div className="mt-2 flex justify-center">
                <Gate id="dash.level.badge" group="Dashboard — Level & Privilege" label="Title badge"><TitleBadge name={shown.name} /></Gate>
              </div>
              <p className="mt-2 flex flex-wrap items-center justify-center gap-3 text-white">
                {shown.current && (
                  <Gate id="dash.level.title-level" group="Dashboard — Level & Privilege" label="Title level line"><span className="font-display text-lg font-semibold">Lv.{fmtNumber(d.level)}</span></Gate>
                )}
                <Gate id="dash.level.unlock-pill" group="Dashboard — Level & Privilege" label="Unlocks at level pill"><span className="rounded-full bg-black/15 px-3.5 py-1.5 text-sm font-semibold">
                  {tf("Unlocks at Level {0}", fmtNumber(shown.level))}
                </span></Gate>
              </p>
              <div className="mt-3 flex items-center justify-center gap-3">
                {titles.map((tt, i) => (
                  <Gate key={tt.name} id="dash.level.dot" group="Dashboard — Level & Privilege" label="Title dot"><button
                    key={tt.name}
                    type="button"
                    aria-label={tf("Show {0}", t(tt.name))}
                    onClick={() => setTitleIdx(i)}
                    className={`touch-dot h-2.5 w-2.5 rounded-full ${i === titleIdx ? "bg-white" : "bg-white/40"}`}
                  /></Gate>
                ))}
              </div>
            </div>
            <div className="bg-[var(--surface)] px-5 py-5">
              <div className="flex items-center justify-between gap-3">
                <span>
                  <Gate id="dash.level.reward-label" group="Dashboard — Level & Privilege" label="One-time reward label"><span className="block text-sm font-normal text-[var(--dim)]">{t("One-time reward")}</span></Gate>
                  <span className="block text-xs text-[var(--dim)]">
                    {tf("Paid once, the moment you reach {0}", t(shown.name))}
                  </span>
                </span>
                <Gate id="dash.level.reward-amount" group="Dashboard — Level & Privilege" label="Reward amount"><span className="font-display text-2xl font-extrabold" style={{ color: theme.accentDark }}>
                  {fmt(shown.rewardCents)}
                </span></Gate>
              </div>
              {(shown.current || shown.reached) && (
                <>
                  <Gate id="dash.level.progress-bar" group="Dashboard — Level & Privilege" label="Progress bar"><div className="mt-4 h-3 overflow-hidden rounded-full bg-[var(--surface-2)]">
                    <div className="h-full rounded-full" style={{ width: `${shownPct}%`, background: theme.accent }} />
                  </div></Gate>
                  <Gate id="dash.level.progress-line" group="Dashboard — Level & Privilege" label="Progress line"><p className="mt-2 flex items-center justify-between gap-3 text-sm font-normal text-[var(--dim)]">
                    <span>
                      {shown.reached
                        ? tf("Level {0} reached", fmtNumber(shown.level))
                        : `Lv.${fmtNumber(d.level)}`}
                    </span>
                    <span>{shownPct}%</span>
                  </p></Gate>
                </>
              )}
              {shown.current ? (
                <Gate id="dash.level.your-title-badge" group="Dashboard — Level & Privilege" label="Your title badge"><p className="mt-3 inline-block rounded-full bg-[#fff3e5] px-3 py-1.5 text-sm font-semibold text-[#f77419] ring-1 ring-[var(--border)]">
                  {t("Your title")}
                </p></Gate>
              ) : shown.reached ? (
                <Gate id="dash.level.paid-badge" group="Dashboard — Level & Privilege" label="Paid badge"><p className="mt-3 inline-block rounded-full bg-[#fff3e5] px-3 py-1.5 text-sm font-semibold text-[#f77419] ring-1 ring-[var(--border)]">
                  {t("✓ Paid")}
                </p></Gate>
              ) : null}
            </div>
          </div>
        ) : lvl.isError && !d ? (
          <ErrorRetry compact message="This could not be loaded just now." onRetry={() => void lvl.refetch()} fetching={lvl.isFetching} />
        ) : (
          <p className="mt-3 text-sm text-[var(--dim)]">{t("Loading…")}</p>
        )}
        <Gate id="dash.level.chargeback-note" group="Dashboard — Level & Privilege" label="Chargeback note"><p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
          {t("Chargebacks can reduce your level and title, and part of a reward already paid can be taken back.")}
        </p></Gate>
      </section>

      {/* Level reward history (2026-12-06, Demo 3 round): each reward is
          its own premium card with the title's own hexagon badge — the
          section's own language, not a copy of History (no day
          grouping, no per-type icons). Note text, date and amount are
          unchanged; the amount keeps its brand-orange text and only
          gains the section's peach pill background. */}
      <Gate id="dash.level.history-section" group="Dashboard — Level & Privilege" label="Level reward history section"><section className="mt-6" aria-label={t("Level reward history")}>
        <Gate id="dash.level.history-heading" group="Dashboard — Level & Privilege" label="Level reward history heading"><h2 className="font-display text-lg font-bold">{t("Level Rewards you received")}</h2></Gate>
        {lvl.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">{t("Loading…")}</p>
        ) : lvl.isError && !d ? (
          <p className="mt-3 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">
            {t("This could not be loaded just now.")}
          </p>
        ) : d && d.rewardHistory.length > 0 ? (
          <Gate id="dash.level.history-list" group="Dashboard — Level & Privilege" label="Level reward history list"><ul className="mt-3 space-y-3">
            {d.rewardHistory.map((h) => {
              const titleName = d.titles.find((t) => h.note.includes(t.name))?.name ?? "";
              return (
                <Gate key={h.id} id="dash.level.history-row" group="Dashboard — Level & Privilege" label="Level reward history row"><li key={h.id} className="flex items-center gap-3 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <span className="shrink-0">
                    <TitleBadge name={titleName} size={40} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <Gate id="dash.level.history-title" group="Dashboard — Level & Privilege" label="Level reward history title"><span className="block break-words text-sm font-semibold">{t(h.note)}</span></Gate>
                    <span className="mt-0.5 block text-xs text-[var(--dim)]">{fmtDateTime(h.createdAt)}</span>
                  </span>
                  <Gate id="dash.level.history-amount" group="Dashboard — Level & Privilege" label="Level reward history amount"><span className="shrink-0 rounded-full bg-[#fff3e5] px-3 py-1.5 font-display text-base font-bold text-[var(--brand)]">
                    {fmtSigned(h.amountCents)}
                  </span></Gate>
                </li></Gate>
              );
            })}
          </ul></Gate>
        ) : (
          <Gate id="dash.level.history-empty" group="Dashboard — Level & Privilege" label="Level reward history empty note"><p className="mt-3 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">
            {(() => {
              const first = d?.titles.find((t) => t.rewardCents > 0);
              return first
                ? tf("No Level Rewards yet — your first one, {0}, is credited the moment you reach {1} at Level {2}.", fmt(first.rewardCents), t(first.name), fmtNumber(first.level))
                : t("No Level Rewards yet — rewards are credited the moment you reach a title.");
            })()}
          </p></Gate>
        )}
      </section></Gate>
    </div></Gate>
  );
}

// ------------------------------------------------------------ affiliate tab

function AffiliateTab({ token }: { token: string }) {
  const t = useT();
  const tf = useTf();
  // Retest #61: referrals one server page (50) at a time; every
  // referral stays reachable via Show more, totals stay exact.
  const affQuery = useInfiniteQuery({
    queryKey: ["affiliate", token],
    queryFn: ({ pageParam }) =>
      api.getAffiliate({ token, limit: 50, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.referrals.length < 50 ? undefined : allPages.length * 50,
  });
  const affFirst = affQuery.data?.pages[0];
  const aff = {
    ...affQuery,
    data: affFirst
      ? {
          ...affFirst,
          referrals: (affQuery.data?.pages ?? []).flatMap((p) => p.referrals),
        }
      : undefined,
  };
  const { copyState, copy } = useCopyFeedback();
  // Retest #70: referral link follows the address the user is
  // actually on — no hard-coded domain to go stale.
  const link = aff.data ? `${window.location.origin}/?r=${aff.data.referralCode}` : "";
  // Demo 5 Big Cards (owner pick 2026-12-08, Invite Friends only): soft peach
  // white page background, 30px plain heading (no underline bar),
  // orange stat numbers (same --brand as the sibling Demo 5 patches).
  // Hero card, stat boxes and referral cards stay EXACTLY live size (owner
  // correction 2026-12-08 — cards are perfect as they are).
  return (
    <Gate id="dash.invite.page" group="Dashboard — Invite Friends" label="Invite Friends page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <Gate id="dash.invite.heading" group="Dashboard — Invite Friends" label="Heading"><h1 className="font-display text-[30px] font-bold">{t("Affiliate")}</h1></Gate>
      <Gate id="dash.invite.subtitle" group="Dashboard — Invite Friends" label="Subtitle"><p className="mt-1 max-w-xl text-sm leading-relaxed text-[var(--dim)]">
        {tf("Invite friends with your link. When someone you invite takes their first withdrawal (minimum $5), you earn {0}% of that withdrawal — once per friend. After that, you earn {1}% of every withdrawal they take — for life, paid in dollars.", aff.data?.firstWithdrawalPct ?? 8, aff.data?.lifetimePct ?? 5)}
      </p></Gate>

      {/* Invite Friends premium look (2026-12-06, Demo 3 round): the
          section's own design — referral-link hero card with its own
          code strip, icon-tile stats, and one premium card per
          referral instead of the cramped 4-column table. NOT a copy
          of History (no day grouping, no per-type icons). Text,
          colours, amounts, percentages and crediting rules are
          unchanged — only spacing, rounding, pills and arrangement. */}
      <Gate id="dash.invite.link-section" group="Dashboard — Invite Friends" label="Referral link section"><section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label={t("Referral link")}>
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--brand)]">
            {Icons.send("h-5 w-5")}
          </span>
          <Gate id="dash.invite.link-label" group="Dashboard — Invite Friends" label="Referral link label"><p className="text-sm font-normal text-[var(--dim)]">{t("Your referral link")}</p></Gate>
        </div>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Gate id="dash.invite.link-code" group="Dashboard — Invite Friends" label="Referral link code"><code title={link || undefined} className="min-w-0 flex-1 select-all break-all rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm font-normal">
            {link || "Loading…"}
          </code></Gate>
          <Gate id="dash.invite.copy-button" group="Dashboard — Invite Friends" label="Copy link button"><button
            type="button"
            disabled={!link}
            aria-live="polite"
            onClick={() => copy(link)}
            className="shrink-0 rounded-full bg-[#f77419] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {copyState === "copied"
              ? t("Copied!")
              : copyState === "failed"
                ? t("Copy failed")
                : t("Copy link")}
          </button></Gate>
        </div>
        <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3">
          <span className="shrink-0 text-sm text-[var(--dim)]">{t("Your code:")}</span>
          <Gate id="dash.invite.code-value" group="Dashboard — Invite Friends" label="Referral code value"><span className="min-w-0 select-all break-all text-end font-display text-xl font-bold text-[var(--text)]">{aff.data?.referralCode ?? "…"}</span></Gate>
        </div>
      </section></Gate>

      <section className="mt-4 grid grid-cols-2 gap-3" aria-label={t("Affiliate stats")}>
        <Gate id="dash.invite.referrals-card" group="Dashboard — Invite Friends" label="Total referrals card"><div className="rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--brand)]">
            {Icons.users("h-5 w-5")}
          </span>
          <Gate id="dash.invite.referrals-count" group="Dashboard — Invite Friends" label="Total referrals count"><p className="mt-3 font-display text-2xl font-bold text-[var(--brand)]">{aff.data?.totalReferrals ?? "–"}</p></Gate>
          <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{t("Total referrals")}</p>
        </div></Gate>
        <Gate id="dash.invite.commission-card" group="Dashboard — Invite Friends" label="Lifetime commission card"><div className="rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--brand)]">
            {Icons.dollar("h-5 w-5")}
          </span>
          <Gate id="dash.invite.commission-amount" group="Dashboard — Invite Friends" label="Lifetime commission amount"><p className="mt-3 font-display text-2xl font-bold text-[var(--brand)]">
            {aff.data ? fmt(aff.data.totalCommissionCents) : "–"}
          </p></Gate>
          <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{t("Lifetime commission earned")}</p>
        </div></Gate>
      </section>

      <section className="mt-6" aria-label={t("My referrals")}>
        <Gate id="dash.invite.referrals-heading" group="Dashboard — Invite Friends" label="My referrals heading"><h2 className="font-display text-lg font-bold">{t("My referrals")}</h2></Gate>
        <Gate id="dash.invite.referrals-subtitle" group="Dashboard — Invite Friends" label="My referrals subtitle"><p className="mt-1 text-sm text-[var(--dim)]">
          {t("Everyone who signed up with your link — every signup, what each of them has earned, and the commission they made for you.")}
        </p></Gate>
        {aff.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">{t("Loading…")}</p>
        ) : aff.isError ? (
          <ErrorRetry message="Your referrals could not be loaded just now." onRetry={() => void aff.refetch()} fetching={aff.isFetching} />
        ) : aff.data && aff.data.referrals.length > 0 ? (
          <>
            <Gate id="dash.invite.list" group="Dashboard — Invite Friends" label="Referrals list"><ul className="mt-3 space-y-3">
              {aff.data.referrals.map((r, i) => (
                <Gate key={i} id="dash.invite.referral-card" group="Dashboard — Invite Friends" label="Referral card"><li key={i} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <div className="flex items-start gap-3">
                    <span className={`flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full avatar-letter font-display text-lg font-extrabold text-white ${r.letterAvatar ? letterAvatarBg(r.letterAvatar.colorIndex) : "bg-[var(--avatar)]"}`} aria-hidden="true">
                      {r.pictureUrl ? (
                        <SafeImage src={r.pictureUrl} alt="" fallbackText={r.name} className="h-full w-full object-cover" />
                      ) : r.letterAvatar ? (
                        r.letterAvatar.letter
                      ) : (
                        (r.name || "?").charAt(0).toUpperCase()
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <Gate id="dash.invite.referral-name" group="Dashboard — Invite Friends" label="Referral name"><p className="break-words text-sm font-semibold">{r.name}</p></Gate>
                      <p className="mt-0.5 text-xs text-[var(--dim)]">{fmtDate(r.joinedAt)}</p>
                      <Gate id="dash.invite.referral-status" group="Dashboard — Invite Friends" label="Referral first withdrawal status"><span className="mt-2 inline-block rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-xs font-normal text-[var(--dim)]">
                        {t("First withdrawal:")} {r.firstWithdrawalDone ? t("Done ✓") : t("Pending")}
                      </span></Gate>
                    </div>
                    <div className="shrink-0 text-end">
                      <p className="text-xs font-normal text-[var(--dim)]">{t("They earned")}</p>
                      <Gate id="dash.invite.they-earned-amount" group="Dashboard — Invite Friends" label="They earned amount"><p className="mt-0.5 text-sm font-semibold">{fmt(r.totalEarnedCents)}</p></Gate>
                      <p className="mt-2 text-xs font-normal text-[var(--dim)]">{t("Your commission")}</p>
                      <Gate id="dash.invite.commission-earned-amount" group="Dashboard — Invite Friends" label="Your commission amount"><p className="mt-0.5 inline-block rounded-full bg-[#fff3e5] px-2.5 py-1 font-display text-sm font-semibold text-[#f77419] dark:text-[var(--brand)]">
                        {fmtSigned(r.earnedForYouCents)}
                      </p></Gate>
                    </div>
                  </div>
                </li></Gate>
              ))}
            </ul></Gate>
            {aff.hasNextPage ? (
              <Gate id="dash.invite.show-more-button" group="Dashboard — Invite Friends" label="Show more button"><button
                type="button"
                disabled={aff.isFetchingNextPage}
                onClick={() => void aff.fetchNextPage()}
                className="mt-3 w-full rounded-full bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[#f77419] ring-1 ring-[var(--border)] disabled:opacity-60"
              >
                {tf("Show more ({0} more)", (aff.data?.totalReferrals ?? 0) - aff.data.referrals.length)}
              </button></Gate>
            ) : null}
          </>
        ) : (
          <Gate id="dash.invite.empty" group="Dashboard — Invite Friends" label="Empty note"><p className="mt-3 text-sm text-[var(--dim)]">
            {t("No referrals yet. Share your link and start earning commission.")}
          </p></Gate>
        )}
      </section>
    </div></Gate>
  );
}

// -------------------------------------------------------------- profile tab

// Fix #60 (owner-approved 2026-12-17): a long name/email must stay
// READABLE. It may shrink a little, but never below the floor for
// its surface (email/sidebar/menu 12px, username/profile greeting
// 12px, dashboard greeting 13px). Past that it wraps onto the next
// line at the floor size (sidebar/menu truncate with a title, as
// their boxes are fixed) instead of shrinking to 6-9.5px. Normal
// names/emails keep exactly their previous size and one line.
function emailFitCls(email: string, narrow = false): string {
  const n = email.length;
  // The email under the Profile greeting sits beside the avatar, so
  // it has less room than the Email row and shrinks a step earlier.
  if (narrow) {
    if (n <= 24) return "text-[13.5px]";
    if (n <= 28) return "text-[12px] min-[420px]:text-[12.5px] sm:text-[13.5px]";
    if (n <= 32) return "text-[12px] min-[420px]:text-[12.5px] sm:text-[13.5px]";
    if (n <= 36) return "text-[12px] min-[420px]:text-[12.5px] sm:text-[12.5px]";
    return "text-[12px] min-[768px]:text-[12.5px]";
  }
  if (n <= 24) return "text-[13.5px]";
  // Normal-length emails (owner's is 28 chars) stay at/near the
  // original 13.5px — shrinking them looked too small (2026-12-13).
  if (n <= 28) return "text-[12.5px] min-[390px]:text-[13px] min-[420px]:text-[13.5px]";
  if (n <= 32) return "text-[12px] min-[420px]:text-[12.5px] min-[768px]:text-[13.5px]";
  if (n <= 36) return "text-[12px] min-[420px]:text-[12.5px] min-[768px]:text-[13.5px]";
  return "text-[12px] min-[768px]:text-[12.5px]";
}

function dashGreetingCls(text: string): string {
  const n = text.length;
  if (n <= 16) return "text-2xl sm:text-3xl";
  // "!" so the short-height compact h1 size in theme.css cannot
  // override the shrink and hide the name behind "..." again.
  if (n <= 20) return "text-[22px]! sm:text-3xl!";
  if (n <= 24) return "text-[19px]! min-[420px]:text-[21px]! sm:text-[26px]! lg:text-3xl!";
  if (n <= 28) return "text-[17px]! min-[420px]:text-[19px]! sm:text-[24px]! lg:text-3xl!";
  if (n <= 34) return "text-[15px]! min-[420px]:text-[17px]! sm:text-[22px]! lg:text-3xl!";
  if (n <= 40) return "text-[13px]! min-[420px]:text-[15px]! sm:text-[20px]! lg:text-[26px]!";
  return "text-[13px]! min-[420px]:text-[14px]! sm:text-[17px]! lg:text-[22px]!";
}
function profileGreetingCls(text: string): string {
  const n = text.length;
  if (n <= 20) return "text-xl";
  if (n <= 24) return "text-[15px] min-[390px]:text-[18px] min-[420px]:text-xl";
  if (n <= 28) return "text-[15px] min-[420px]:text-[17px] sm:text-xl";
  if (n <= 36) return "text-[13px] min-[420px]:text-[15px] sm:text-[18px] lg:text-xl";
  return "text-[12px] min-[420px]:text-[13px] sm:text-[15px] lg:text-[18px]";
}
function usernameCls(name: string): string {
  const n = name.length;
  if (n <= 20) return "text-base";
  if (n <= 26) return "text-[14px] min-[420px]:text-base";
  if (n <= 30) return "text-[13px] min-[390px]:text-[14px] min-[420px]:text-base";
  if (n <= 36) return "text-[12px] min-[420px]:text-[13.5px] sm:text-base";
  return "text-[12px] min-[420px]:text-[12.5px] sm:text-[14px]";
}
function sidebarNameCls(name: string): string {
  const n = name.length;
  if (n <= 15) return "text-sm";
  if (n <= 20) return "text-[12.5px]";
  return "text-[12px]";
}
function menuNameCls(name: string): string {
  const n = name.length;
  if (n <= 22) return "text-sm";
  if (n <= 28) return "text-[12.5px]";
  return "text-[12px]";
}

// Avatar bandwidth fix (owner-approved 2026-12-16): a profile photo
// only ever displays at 64px or smaller, so shrink it in the browser
// before upload — centre-crop square (the avatar is object-cover in a
// circle, so the visible picture is unchanged), max 256px, WebP.
// A multi-MB phone photo becomes a few KB; display/interface same.
async function shrinkAvatar(file: File): Promise<{ dataBase64: string; mimeType: string }> {
  try {
    const bmp = await createImageBitmap(file);
    const side = Math.min(bmp.width, bmp.height);
    const out = Math.min(256, side);
    const canvas = document.createElement("canvas");
    canvas.width = out;
    canvas.height = out;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no canvas");
    g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out);
    bmp.close();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/webp", 0.85));
    if (!blob) throw new Error("no blob");
    return await fileToBase64(new File([blob], "avatar.webp", { type: "image/webp" }));
  } catch {
    // Any decode failure: fall back to the original upload path.
    return await fileToBase64(file);
  }
}

// Proof/Help screenshot shrink (owner-approved 2026-12-16): these
// screenshots were stored at full phone size (up to 2.2 MB each), so
// storage grew fast. Shrink in the browser before upload — longest
// side max 1920px, WebP — small enough to save storage, still big
// enough for Admin to read every word full-size. If the result is
// still heavy, step quality/size down; never upload something bigger
// than the original. Any decode failure falls back to the original.
// #30 perceptual dHash (9x8) of a screenshot for Admin duplicate
// warning. Best-effort: failure omits it, exact hash still works.
async function imagePerceptualHash(file: File): Promise<string | undefined> {
  try {
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = 9; canvas.height = 8;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) return undefined;
    g.drawImage(bmp, 0, 0, 9, 8);
    bmp.close();
    const px = g.getImageData(0, 0, 9, 8).data;
    const gray: number[] = [];
    for (let i = 0; i < 72; i++)
      gray.push(0.299 * px[i * 4]! + 0.587 * px[i * 4 + 1]! + 0.114 * px[i * 4 + 2]!);
    let bits = 0n;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++)
        bits = (bits << 1n) | (gray[y * 9 + x]! > gray[y * 9 + x + 1]! ? 1n : 0n);
    return bits.toString(16).padStart(16, "0");
  } catch { return undefined; }
}

async function shrinkScreenshot(
  file: File,
): Promise<{ dataBase64: string; mimeType: string; bytes: number }> {
  try {
    let bmp: ImageBitmap;
    try {
      bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      bmp = await createImageBitmap(file);
    }
    const longest = Math.max(bmp.width, bmp.height);
    const attempts: Array<[number, number]> = [
      [1920, 0.88],
      [1600, 0.8],
      [1280, 0.72],
    ];
    let best: Blob | null = null;
    for (const [maxSide, quality] of attempts) {
      const scale = Math.min(1, maxSide / longest);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      const g = canvas.getContext("2d");
      if (!g) throw new Error("no canvas");
      g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((res) =>
        canvas.toBlob(res, "image/webp", quality),
      );
      if (!blob) throw new Error("no blob");
      if (!best || blob.size < best.size) best = blob;
      if (blob.size <= 700_000) break;
    }
    bmp.close();
    if (!best || best.size >= file.size) {
      const orig = await fileToBase64(file);
      return { ...orig, bytes: file.size };
    }
    const shrunk = await fileToBase64(
      new File([best], "screenshot.webp", { type: "image/webp" }),
    );
    return { ...shrunk, bytes: best.size };
  } catch {
    const orig = await fileToBase64(file);
    return { ...orig, bytes: file.size };
  }
}

function ProfileTab({
  token,
  user,
  go,
  onSignOut,
}: {
  token: string;
  user: User;
  go: (t: DashboardTab) => void;
  onSignOut: () => void;
}) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  const lvl = useQuery({ queryKey: ["level", token], queryFn: () => api.getLevel({ token }), staleTime: 30_000 });
  const stats = useQuery({ queryKey: ["my-stats", token], queryFn: () => api.getMyStats({ token }) });
  const [uploadError, setUploadError] = useState<string | null>(null);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const firstName = user.name.split(" ")[0] ?? user.name;

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const { dataBase64, mimeType } = await shrinkAvatar(file);
      return api.updateProfilePicture({ token, dataBase64, mimeType });
    },
    onSuccess: () => {
      setUploadError(null);
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (e) => setUploadError(t(e.message)),
  });
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const saveName = useMutation({
    mutationFn: async () => {
      const name = nameDraft.trim().toLowerCase();
      if (!name) throw new Error("Type a username.");
      return api.updateDisplayName({ token, name });
    },
    onSuccess: () => {
      setNameError(null);
      setEditingName(false);
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (e) => setNameError(t(e.message)),
  });
  const { copyState: tokenCopyState, copy: copyToken } = useCopyFeedback();
  // #44 delete account: wajah share, submit par 1 mahina message.
  // Fix 30: pending request server se wapis aane par bhi dikhti hai
  // (getMyDeleteRequest), Cancel button se user khud cancel kar
  // sakta hai, aur dobara submit se mahine ki ghari restart nahi
  // hoti (server pehli deleteAfter hi rakhta hai).
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteDone, setDeleteDone] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteQueryClient = useQueryClient();
  const myDeleteRequest = useQuery({
    queryKey: ["my-delete-request", token],
    queryFn: () => api.getMyDeleteRequest({ token }),
  });
  const pendingDelete = myDeleteRequest.data?.request ?? null;
  const deleteSaved = deleteDone || pendingDelete !== null;
  const deleteAccount = useMutation({
    mutationFn: async () => api.requestAccountDeletion({ token, reason: deleteReason.trim() }),
    onSuccess: () => {
      setDeleteDone(true); setDeleteError(null);
      void deleteQueryClient.invalidateQueries({ queryKey: ["my-delete-request", token] });
    },
    onError: (e) => setDeleteError(t(e.message)),
  });
  const cancelDelete = useMutation({
    mutationFn: async () => api.cancelAccountDeletion({ token }),
    onSuccess: () => {
      setDeleteDone(false); setDeleteOpen(false); setDeleteReason(""); setDeleteError(null);
      void deleteQueryClient.invalidateQueries({ queryKey: ["my-delete-request", token] });
    },
    onError: (e) => setDeleteError(t(e.message)),
  });
  // #51 password change only (owner 2026-12-18: email change
  // feature nahi rakhna). Password row Language ke neechay hai (Currency avatar menu mein shift ho gayi).
  const isEmailLogin = user.loginMethod === "email";
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordDone, setPasswordDone] = useState(false);
  const changePassword = useMutation({
    mutationFn: async () => api.changePassword({ token, currentPassword, newPassword }),
    onSuccess: () => {
      setPasswordError(null);
      setPasswordOpen(false);
      setCurrentPassword("");
      setNewPassword("");
      setPasswordDone(true);
    },
    onError: (e) => setPasswordError(t(e.message)),
  });
  // Profile shows NO IP address and NO login method — those stay
  // admin-only (never even sent to this client). Country + flag ARE
  // shown here (owner order 2026-11-30, display only — the user
  // cannot change them; only Admin → Fix country can).
  // App language: the user's saved choice ("en" until they pick
  // their country's main language). Options come from
  // user.languageOptions — server-computed from the locked
  // signup-IP country: English always, plus the country's main
  // language when it has a dictionary. Each option carries its
  // country's flag — English → US flag, the second language →
  // the user's stored flagEmoji (the SAME value the Country row
  // shows), so the two flags always match.
  const lang = normalizeLang(user.language);
  const languageOptions = user.languageOptions ?? [{ code: "en", flag: "🇺🇸" }];
  const currentLangOption =
    languageOptions.find((o) => o.code === lang) ?? languageOptions[0];
  const [langOpen, setLangOpen] = useState(false);
  useEscapeClose(langOpen, () => setLangOpen(false));
  const langMenuWrapRef = useRef<HTMLElement | null>(null);
  useMenuKeyboard(langOpen, langMenuWrapRef, setLangOpen);
  const [langError, setLangError] = useState<string | null>(null);
  const setLanguage = useMutation({
    mutationFn: async (code: Lang) => api.setLanguage({ token, language: code }),
    onSuccess: () => {
      setLangError(null);
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (e) => setLangError(t(e.message)),
  });
  // Display currency shifted to the avatar menu (owner order
  // 2026-12-19, demo45): options still come from
  // user.currencyOptions — server-computed from the locked
  // signup-IP country (USD always, plus the country's currency
  // with that country's flag). Profile ke andar currency row
  // nahi hai; Password row ab Language ke neechay hai.
  // The Offer Token IS shown: it is this user's own unique token —
  // every TapOne user has a different one.
  // Country row flag is a real IMAGE (FlagImg), not the emoji:
  // Windows browsers do not render flag emoji at all, so on the
  // owner's laptop this row showed no flag (owner order 2026-12-02).
  const countryLabel = user.countryName ? (
    <span className="inline-flex items-center gap-1.5">
      <FlagImg flagEmoji={user.flagEmoji} />
      {user.countryName}
    </span>
  ) : (
    "—"
  );
  const rows: [string, ReactNode][] = [
    ["Email", user.email],
    ["Offer Token", user.offerToken],
    ["Member since", fmtDate(user.createdAt)],
    ["Country", countryLabel],
  ];
  // Row icons — Demo 6 (owner order 2026-12-08): the demo's colourful
  // emoji, same-to-same, NOT the Feather outline icons.
  const rowIcons: Record<string, ReactNode> = {
    Email: "✉️",
    Country: "🌐",
    "Offer Token": "👤",
    "Member since": "🗓️",
  };
  const d = lvl.data;
  return (
    <Gate id="dash.profile.page" group="Dashboard — Profile" label="Profile page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <Gate id="dash.profile.heading" group="Dashboard — Profile" label="Heading"><h1 className="font-display text-[26px] font-extrabold text-[#1a1a1a]">{t("Profile")}</h1></Gate>
      {/* Demo 6 "Soft Peach Glass" (owner-chosen 2026-12-08): translucent
          white card over the peach gradient, same as the approved demo. */}
      <section className="mt-4 rounded-[22px] border border-[rgba(255,255,255,0.9)] bg-[rgba(255,255,255,0.68)] p-5 shadow-[0_8px_24px_rgba(232,93,4,0.14)] backdrop-blur-[8px] sm:p-6">
        <div className="flex flex-wrap items-center gap-4">
          {user.pictureUrl ? (
            <Gate id="dash.profile.avatar" group="Dashboard — Profile" label="Profile picture"><SafeImage src={user.pictureUrl} alt="" fallbackText={user.name} className="h-16 w-16 rounded-full object-cover" /></Gate>
          ) : (
            <Gate id="dash.profile.avatar" group="Dashboard — Profile" label="Profile picture"><span className="flex h-16 w-16 items-center justify-center rounded-full avatar-letter bg-[#f77419] text-2xl font-extrabold text-white">
              {user.letterAvatar ? user.letterAvatar.letter : user.name.charAt(0).toUpperCase()}
            </span></Gate>
          )}
          <div className={`min-w-0 flex-1 ${`${t(greeting)}, ${firstName}`.length > 24 ? "basis-full" : ""}`}>
            <Gate id="dash.profile.greeting" group="Dashboard — Profile" label="Greeting"><p className={`break-words font-display font-semibold leading-snug text-[#1a1a1a] [overflow-wrap:anywhere] ${profileGreetingCls(`${t(greeting)}, ${firstName}`)}`}>
              {t(greeting)}, {firstName}
            </p></Gate>
            <Gate id="dash.profile.email" group="Dashboard — Profile" label="Email under greeting"><p className={`break-all leading-snug text-[#666] no-underline ${emailFitCls(user.email, true)}`}>{user.email}</p></Gate>
            <Gate id="dash.profile.upload-button" group="Dashboard — Profile" label="Choose picture button"><label className="mt-2 inline-block cursor-pointer rounded-full border border-[#efe3d3] bg-[rgba(255,255,255,0.85)] px-4 py-2 text-[13.5px] font-semibold text-[#1a1a1a]">
              {upload.isPending ? t("Uploading…") : t("Choose File")}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                aria-label={t("Choose a new profile picture")}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) upload.mutate(f);
                  e.target.value = "";
                }}
              />
            </label></Gate>
            {uploadError && (
              <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{uploadError}</p>
            )}
          </div>
        </div>

        <div className="mt-4 rounded-2xl bg-[rgba(255,255,255,0.75)] px-4 pb-3 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className={`min-w-0 flex-1 ${user.name.length > 20 ? "basis-full" : user.name.length > 12 ? "max-[419px]:basis-full" : ""}`}>
              <Gate id="dash.profile.username-label" group="Dashboard — Profile" label="Username label"><p className="text-xs font-normal text-[#666]">{t("Username")}</p></Gate>
              <Gate id="dash.profile.username-value" group="Dashboard — Profile" label="Username value"><p className={`mt-0.5 break-words font-display font-semibold leading-snug text-[#1a1a1a] [overflow-wrap:anywhere] ${usernameCls(user.name)}`}>{user.name}</p></Gate>
            </div>
            {!editingName &&
              (user.nameChangesLeft > 0 ? (
                <Gate id="dash.profile.change-username-button" group="Dashboard — Profile" label="Change username button"><button
                  type="button"
                  onClick={() => {
                    setNameDraft(user.name);
                    setNameError(null);
                    setEditingName(true);
                  }}
                  className="rounded-full border border-[#efe3d3] bg-[rgba(255,255,255,0.85)] px-4 py-2 text-[13.5px] font-semibold text-[#1a1a1a]"
                >
                  {t("Change username")}
                </button></Gate>
              ) : (
                <span className="rounded-full border border-[#efe3d3] bg-[rgba(255,255,255,0.85)] px-4 py-2 text-[13.5px] font-semibold text-[#666]">
                  {t("Username locked")}
                </span>
              ))}
          </div>
          {editingName && (
            <form
              className="mt-3"
              onSubmit={(e) => {
                e.preventDefault();
                setNameError(null);
                if (!nameDraft.trim()) {
                  setNameError(t("Type a username."));
                  return;
                }
                saveName.mutate();
              }}
            >
              <label htmlFor="profile-display-name" className="mb-1 block text-sm font-semibold">{t("Username")}</label>
              <Gate id="dash.profile.username-input" group="Dashboard — Profile" label="Username input"><input
                id="profile-display-name"
                {...FIELDS.updateDisplayName.name}
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value.toLowerCase())}
                autoComplete="off"
                className="w-full rounded-xl border border-[#efe3d3] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#f77419]"
                placeholder={t("Your username")}
              /></Gate>
              {nameError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{nameError}</p>
              )}
              <div className="mt-3 flex gap-2">
                <Gate id="dash.profile.save-username-button" group="Dashboard — Profile" label="Save username button"><button
                  type="submit"
                  disabled={saveName.isPending}
                  className="rounded-full bg-[#f77419] px-5 py-2 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                >
                  {saveName.isPending ? t("Saving…") : t("Save username")}
                </button></Gate>
                <Gate id="dash.profile.cancel-username-button" group="Dashboard — Profile" label="Cancel username button"><button
                  type="button"
                  onClick={() => setEditingName(false)}
                  className="rounded-full border border-[#efe3d3] bg-[rgba(255,255,255,0.85)] px-5 py-2 text-sm font-semibold text-[#1a1a1a]"
                >
                  {t("Cancel")}
                </button></Gate>
              </div>
            </form>
          )}
          <Gate id="dash.profile.username-note" group="Dashboard — Profile" label="Username changes note"><p className="mt-2 text-xs leading-[1.5] text-[#666]">
            {t("You can change your username 3 times a year —")}{" "}
            <strong className="text-[#1a1a1a]">
              {user.nameChangesLeft}{" "}
              {t(user.nameChangesLeft === 1 ? "change" : "changes")} {t("left")}
            </strong>
            {user.nameChangesLeft === 0
              ? t(", try again next year.")
              : "."}
          </p></Gate>
        </div>

        <div className="mt-2 rounded-2xl bg-[rgba(255,255,255,0.75)] px-4 pb-4 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Gate id="dash.profile.level-text" group="Dashboard — Profile" label="Level text"><p className="min-w-0 truncate font-display text-base font-semibold text-[#626262]">
              Lv.{fmtNumber(d?.level ?? user.level)}
              {d?.title && <span className="ms-2 text-[#626262]">{t(d.title)}</span>}
            </p></Gate>
            <Gate id="dash.profile.privilege-button" group="Dashboard — Profile" label="Privilege button"><button
              type="button"
              onClick={() => go("level")}
              className="shrink-0 text-[13.5px] font-semibold text-[#f77419]"
            >
              {t("Privilege →").replace(/\s*→\s*$/, "")} <span className="rtl-flip-arrow" aria-hidden="true">→</span>
            </button></Gate>
          </div>
          <Gate id="dash.profile.level-progress-bar" group="Dashboard — Profile" label="Level progress bar"><div className="mt-3 h-3 overflow-hidden rounded-full bg-[#f8e8d9]">
            <div className="h-full rounded-full" style={{ width: `${d?.progressPct ?? 0}%`, background: "linear-gradient(90deg,#fcb91e 0%,#f97516 100%)" }} />
          </div></Gate>
          <Gate id="dash.profile.level-progress-text" group="Dashboard — Profile" label="Level progress text"><p className="mt-1.5 text-xs font-normal text-[#666]">
            {d?.nextTitle
              ? tf("Progress to {0} — {1}%", t(d.nextTitle.name), fmtNumber(d.progressPct))
              : t("Highest title reached")}
          </p></Gate>
        </div>

        {/* Performance — balance cards, screenshot look (owner order
            2026-11-30): one white card, two rows; Cashout/History buttons
            keep their exact onClick targets, only the look changed. */}
        <section className="mt-4" aria-label={t("Performance")}>
          <Gate id="dash.profile.performance-heading" group="Dashboard — Profile" label="Performance heading"><h2 className="font-display text-lg font-bold text-[#1a1a1a]">{t("Performance")}</h2></Gate>
          <div className="mt-3 rounded-2xl border border-[rgba(255,255,255,0.9)] bg-[rgba(255,255,255,0.75)] p-4 sm:p-5">
            <div className="flex items-center gap-4">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[rgba(255,255,255,0.85)] text-[26px] leading-none" aria-hidden="true">
                💰
              </span>
              <span className="min-w-0 flex-1">
                <Gate id="dash.profile.balance-amount" group="Dashboard — Profile" label="Main balance amount"><Money
                  cents={user.balanceCents}
                  size="2xl"
                  className="block font-display font-extrabold text-[#626262]"
                /></Gate>
                <span className="block text-[13.5px] font-normal text-[#666]">
                  {t("Main Balance")}
                </span>
              </span>
              <Gate id="dash.profile.cashout-button" group="Dashboard — Profile" label="Cashout button"><button
                type="button"
                onClick={() => go("withdraw")}
                className="flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-[13.5px] font-semibold text-white"
                style={{ background: "linear-gradient(90deg,#f48c06,#e85d04)" }}
              >
                ↗ {t("Cashout")}
              </button></Gate>
            </div>
            <div className="mt-5 flex items-center gap-4">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[rgba(255,255,255,0.85)] text-[26px] leading-none" aria-hidden="true">
                💳
              </span>
              <span className="min-w-0 flex-1">
                {stats.data ? (
                  <Gate id="dash.profile.cashout-amount" group="Dashboard — Profile" label="Total cashout amount"><Money
                    cents={stats.data.totalCashoutCents}
                    size="2xl"
                    className="block font-display font-extrabold text-[#626262]"
                  /></Gate>
                ) : (
                  <span className="block font-display text-2xl font-bold text-[#626262]">…</span>
                )}
                <span className="block text-[13.5px] font-normal text-[#666]">
                  {t("Total Cashout")}
                </span>
              </span>
              <Gate id="dash.profile.history-button" group="Dashboard — Profile" label="History button"><button
                type="button"
                onClick={() => go("history")}
                className="flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-[13.5px] font-semibold text-white"
                style={{ background: "linear-gradient(90deg,#f48c06,#e85d04)" }}
              >
                ◷ {t("History")}
              </button></Gate>
            </div>
          </div>
        </section>

        <dl className="mt-6 divide-y divide-[rgba(255,255,255,0.9)]">
          {rows.map(([label, value]) => {
            const row = (
            <div>
            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="flex shrink-0 items-center gap-2.5 text-[13.5px] font-normal text-[#666]">
                <span className="shrink-0 text-base leading-none" aria-hidden="true">{rowIcons[label]}</span>
                {t(label)}
              </dt>
              <dd className="min-w-0 break-words text-end font-display text-[13.5px] font-semibold text-[#1a1a1a]">
                {label === "Email" ? (
                  <span className={`block break-all leading-snug no-underline ${emailFitCls(user.email)}`}>{value}</span>
                ) : label === "Offer Token" ? (
                  <span className="flex items-center justify-end gap-2">
                    <span className="break-all">{value}</span>
                    <Gate id="dash.profile.token-copy-button" group="Dashboard — Profile" label="Copy Offer Token button"><button
                      type="button"
                      aria-label={t("Copy your Offer Token")}
                      aria-live="polite"
                      onClick={() => copyToken(user.offerToken)}
                      className="shrink-0 rounded-full border border-[#efe3d3] bg-[#fff3e5] px-3 py-1.5 font-sans text-xs font-semibold text-[#f77419]"
                    >
                      {tokenCopyState === "copied"
                        ? t("Copied!")
                        : tokenCopyState === "failed"
                          ? t("Copy failed")
                          : t("Copy")}
                    </button></Gate>
                  </span>
                ) : (
                  value
                )}
              </dd>
            </div>
            </div>
            );
            // Har profile row ka apna Show/Hide switch (2026-12-19).
            return label === "Email" ? (
              <Gate key={label} id="dash.profile.email-row" group="Dashboard — Profile" label="Email row">{row}</Gate>
            ) : label === "Offer Token" ? (
              <Gate key={label} id="dash.profile.token-row" group="Dashboard — Profile" label="Offer Token row">{row}</Gate>
            ) : label === "Member since" ? (
              <Gate key={label} id="dash.profile.member-since-row" group="Dashboard — Profile" label="Member since row">{row}</Gate>
            ) : (
              <Gate key={label} id="dash.profile.country-row" group="Dashboard — Profile" label="Country row">{row}</Gate>
            );
          })}
          {/* Language (owner order 2026-11-30): the dropdown
              exactly like the owner's screenshot — a pill with
              the selected language's flag + name + chevron; the
              open menu lists English (US flag) and the account
              country's main language (that country's flag), with
              a checkmark on the selected one. The flag for the
              second language is the user's stored flagEmoji —
              the SAME value the Country row shows — so the two
              flags always match. Options come from
              user.languageOptions (server-computed from the
              locked signup-IP country); when the country's main
              language is English there is only the English
              option. */}
          <div className="flex items-center justify-between gap-4 py-3">
            <Gate id="dash.profile.language-label" group="Dashboard — Profile" label="Language label"><dt className="flex shrink-0 items-center gap-2.5 text-[13.5px] font-normal text-[#666]">
              <span className="shrink-0 text-base leading-none" aria-hidden="true">🌐</span>
              {t("Language")}
            </dt></Gate>
            <dd ref={langMenuWrapRef} className="relative">
              <Gate id="dash.profile.language-button" group="Dashboard — Profile" label="Language dropdown button"><button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={langOpen}
                onClick={() => setLangOpen((v) => !v)}
                className="flex items-center gap-2 rounded-full border border-[#efe3d3] bg-[rgba(255,255,255,0.85)] px-4 py-2 text-[13.5px] font-semibold text-[#1a1a1a]"
              >
                <FlagImg flagEmoji={currentLangOption?.flag ?? "🇺🇸"} />
                <span>{languageNameFor(normalizeLang(currentLangOption?.code), lang, LANGUAGE_META[normalizeLang(currentLangOption?.code)].name)}</span>
                {Icons.chevronDown("h-4 w-4")}
              </button></Gate>
              {langOpen && (
                <>
                  <div
                    aria-hidden="true"
                    className="fixed inset-0 z-10 cursor-default"
                    onClick={() => setLangOpen(false)}
                    />
                  <Gate id="dash.profile.language-menu" group="Dashboard — Profile" label="Language menu"><span
                    role="listbox"
                    style={{ insetInlineEnd: 0 }} className="absolute z-20 mt-2 block w-56 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl bg-white shadow-xl ring-1 ring-[#efe3d3]"
                  >
                    {languageOptions.map((opt) => (
                      <Gate key={opt.code} id="dash.profile.language-option" group="Dashboard — Profile" label="Language option"><button
                        key={opt.code}
                        type="button"
                        role="option"
                        aria-selected={lang === opt.code}
                        disabled={setLanguage.isPending}
                        onClick={() => {
                          setLangOpen(false);
                          if (opt.code !== lang) setLanguage.mutate(normalizeLang(opt.code));
                        }}
                        className={`flex w-full items-center gap-3 px-4 py-3 text-sm font-semibold hover:bg-[#faf5ee] ${
                          lang === opt.code ? "text-[#f77419]" : ""
                        }`}
                      >
                        <FlagImg flagEmoji={opt.flag} />
                        <span className="flex-1 text-start">{languageNameFor(normalizeLang(opt.code), lang, LANGUAGE_META[normalizeLang(opt.code)].name)}</span>
                        {lang === opt.code && Icons.check("h-4 w-4 shrink-0")}
                      </button></Gate>
                    ))}
                  </span></Gate>
                </>
              )}
              {langError && (
                <p role="alert" className="mt-2 text-end text-xs font-medium text-red-600 dark:text-red-400">
                  {langError}
                </p>
              )}
            </dd>
          </div>
          {/* Owner order 2026-12-18 + correction 2026-12-19: Password
              row Language ke neechay (Currency avatar menu mein hai),
              SIRF email signup/login walon ko
              — Google walon ko row bilkul nahi dikhta. Lock icon +
              Password left, sirf Change button right (dots nahi). */}
          {isEmailLogin && (
          <div>
            <div className="flex items-center justify-between gap-4 py-3">
              <Gate id="dash.profile.password-label" group="Dashboard — Profile" label="Password label"><dt className="flex shrink-0 items-center gap-2.5 text-[13.5px] font-normal text-[#666]">
                <span className="shrink-0 text-base leading-none" aria-hidden="true">🔒</span>
                {t("Password")}
              </dt></Gate>
              <dd className="flex items-center gap-3">
                <Gate id="dash.profile.password-change-button" group="Dashboard — Profile" label="Password Change button"><button
                  type="button"
                  aria-expanded={passwordOpen}
                  onClick={() => { setPasswordDone(false); setPasswordError(null); setPasswordOpen((v) => !v); }}
                  className="shrink-0 rounded-full bg-[#ff8d32] px-4 py-1.5 text-[13.5px] font-bold text-white"
                >
                  {t("Change")}
                </button></Gate>
              </dd>
            </div>
            {passwordDone && (
              <p role="status" className="mt-1.5 text-[13px] font-semibold text-[#1a1a1a]">{t("Password changed.")}</p>
            )}
            {passwordOpen && (
              <Gate id="dash.profile.password-form" group="Dashboard — Profile" label="Password form"><form
                className="mt-3 rounded-2xl border border-[#ffd9b3] bg-[rgba(255,255,255,0.75)] p-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  setPasswordError(null);
                  if (!currentPassword) {
                    setPasswordError(t("Enter your current password."));
                    return;
                  }
                  if (newPassword.length < 8) {
                    setPasswordError(t("New password must be at least 8 characters."));
                    return;
                  }
                  changePassword.mutate();
                }}
              >
                <p className="font-display text-[15px] font-bold text-[#1a1a1a]">{t("Change password")}</p>
                <label htmlFor="profile-current-password" className="mt-3 block text-sm font-semibold">{t("Current password")}</label>
                <Gate id="dash.profile.current-password-input" group="Dashboard — Profile" label="Current password input"><PasswordInput
                  id="profile-current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  maxLength={200}
                  className="mt-1 w-full rounded-xl border border-[#efe3d3] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#ff8d32]"
                  placeholder={t("Current password")}
                /></Gate>
                <label htmlFor="profile-new-password" className="mt-3 block text-sm font-semibold">{t("New password")}</label>
                <Gate id="dash.profile.new-password-input" group="Dashboard — Profile" label="New password input"><PasswordInput
                  id="profile-new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  maxLength={200}
                  className="mt-1 w-full rounded-xl border border-[#efe3d3] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#ff8d32]"
                  placeholder={t("New password")}
                /></Gate>
                {passwordError && (
                  <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{passwordError}</p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Gate id="dash.profile.password-save-button" group="Dashboard — Profile" label="Change password button"><button
                    type="submit"
                    disabled={changePassword.isPending}
                    className="flex-1 rounded-full bg-[#ff8d32] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60"
                  >
                    {changePassword.isPending ? t("Saving…") : t("Change password")}
                  </button></Gate>
                  <Gate id="dash.profile.password-cancel-button" group="Dashboard — Profile" label="Password cancel button"><button
                    type="button"
                    onClick={() => { setPasswordOpen(false); setPasswordError(null); }}
                    className="rounded-full border border-[#efe3d3] bg-[rgba(255,255,255,0.85)] px-5 py-2.5 text-sm font-semibold text-[#1a1a1a]"
                  >
                    {t("Cancel")}
                  </button></Gate>
                </div>
              </form></Gate>
            )}
          </div>
          )}
        </dl>

        {/* Demo 6 (owner order 2026-12-08): big full-width Sign out
            button, directly below the rows. The Offer Token
            note line and the whole Settings card are removed. */}
        {/* #44 owner design: Sign out thoda bara, right side Delete
            account website yellow/orange (#ff8d32) mein. */}
        <div className="mt-5 flex gap-3">
          <Gate id="dash.signout.profile" group="Dashboard — Profile" label="Sign out in Profile"><button
            type="button"
            onClick={onSignOut}
            className="flex h-[52px] flex-[1.4] items-center justify-center rounded-full text-base font-bold text-white"
            style={{ background: "linear-gradient(90deg,#f472b6 0%,#e11d48 100%)" }}
          >
            {t("Sign out")}
          </button></Gate>
          {!deleteSaved && (
            <Gate id="dash.profile.delete-button" group="Dashboard — Profile" label="Delete account button"><button type="button" onClick={() => setDeleteOpen(true)}
              className="flex h-[52px] flex-1 items-center justify-center rounded-full px-2 text-sm font-bold text-white"
              style={{ background: "linear-gradient(90deg,#ff8d32 0%,#e8761a 100%)" }}>
              {t("Delete account")}
            </button></Gate>
          )}
        </div>
        <div className="mt-4">
          {deleteOpen && !deleteSaved && (
            <form onSubmit={(e) => { e.preventDefault(); if (!deleteReason.trim()) { setDeleteError(t("Why do you want to delete your account?")); return; } deleteAccount.mutate(); }}>
              <label htmlFor="delete-reason" className="text-sm font-semibold">{t("Why do you want to delete your account?")}</label>
              <Gate id="dash.profile.delete-textarea" group="Dashboard — Profile" label="Delete reason box"><textarea id="delete-reason" value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)}
                rows={4} maxLength={1000}
                className="mt-1 w-full rounded-xl border border-red-200 bg-white px-3 py-2.5 outline-none focus:border-red-400" /></Gate>
              {deleteError && <p role="alert" className="mt-2 text-sm font-medium text-red-600">{deleteError}</p>}
              <Gate id="dash.profile.delete-submit-button" group="Dashboard — Profile" label="Submit delete request button"><button type="submit" disabled={deleteAccount.isPending}
                className="mt-3 w-full rounded-full bg-red-600 py-3 text-sm font-bold text-white disabled:opacity-60">
                {t("Submit delete request")}
              </button></Gate>
            </form>
          )}
          {deleteSaved && (
            <div role="status" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
              <Gate id="dash.profile.delete-saved-text" group="Dashboard — Profile" label="Delete request saved text"><p>
                {t("Your delete request is saved.")} {t("If you do not open your account for one month, it will be permanently suspended or deleted.")}
                {pendingDelete ? <> {fmtDate(pendingDelete.deleteAfter)}</> : null}
              </p></Gate>
              <button type="button" disabled={cancelDelete.isPending}
                onClick={() => cancelDelete.mutate()}
                className="mt-3 w-full rounded-full bg-white py-2.5 text-sm font-bold text-red-700 ring-1 ring-red-300 disabled:opacity-60">
                {t("Cancel")}
              </button>
              {deleteError && <p role="alert" className="mt-2 text-sm font-medium text-red-600">{deleteError}</p>}
            </div>
          )}
        </div>
      </section>
    </div></Gate>
  );
}

// ------------------------------------------------------------ redeem tab
//
// Redeem Code (replaces Contact Us, owner order 2026-11-27): the
// owner's social channels, read live from the admin Social Links
// settings (getPublicHome) — only the links the owner switched ON in
// Admin show here, each WITH its logo image. Below them, the code
// box: the user types a code the owner shared on those channels and
// its full amount lands in their balance at once. Only Facebook is
// switched on by default; the owner adds or shows the rest himself.
const REDEEM_BLURBS: Record<string, string> = {
  youtube: "Watch our videos and updates",
  tiktok: "Short videos and announcements",
  facebook: "Follow our page and message us",
  twitter: "Follow us on X (Twitter)",
  instagram: "Photos and updates",
  discord: "Join our community",
  telegram: "Announcements and updates",
};

// Trustpilot review page for TapOne — owner-verified 2026-11-29 by
// opening the link: "Tapone Reviews | Be the first to review
// tapone.store", 0 reviews yet. Clean link on purpose: the link the
// owner sent carried long _gl/_ga tracking parameters, which are
// stripped here. The Trustpilot task below opens this page.
const TRUSTPILOT_REVIEW_URL = `https://www.trustpilot.com/review/${window.location.hostname.replace(/^www\./, "")}`;

// A link's logo image, with a first-letter fallback when the image
// link is empty or fails to load — a card never shows a broken image.
function SocialLogo({ imageUrl, label }: { imageUrl: string; label: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !imageUrl) {
    return (
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] avatar-letter text-lg font-extrabold text-[var(--brand)] ring-1 ring-[var(--border)]">
        {label.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return (
    <img
      src={imageUrl}
      srcSet={responsiveSrcSet(imageUrl, [44, 88])}
      sizes="44px"
      alt=""
      className="h-11 w-11 shrink-0 rounded-full object-contain p-1.5 mix-blend-multiply ring-1 ring-[var(--border)] dark:mix-blend-normal"
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

// Small brand mark for the one-time reward task cards (fix round 1,
// 2026-11-28): the Facebook card reuses the owner's own Facebook
// logo image from the social link (the same picture as the top
// card), the Trustpilot card uses a small green star (Trustpilot's
// mark). Both are SMALL icons next to the title — never a second
// big Facebook logo card/button (owner order).
function TaskBrandIcon({
  kind,
  imageUrl,
}: {
  kind: "facebook" | "trustpilot";
  imageUrl?: string;
}) {
  if (kind === "facebook") {
    if (imageUrl) {
      return (
        <SafeImage
          src={imageUrl}
          alt=""
          aria-hidden="true"
          className="h-6 w-6 shrink-0 rounded-full object-contain p-0.5 mix-blend-multiply ring-1 ring-[var(--border)] dark:mix-blend-normal"
        />
      );
    }
    return (
      <span
        aria-hidden="true"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#1877f2] font-display text-sm font-extrabold text-white"
      >
        f
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#00b67a]"
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4 fill-white">
        <path d="M12 2.5l2.95 6.3 6.9.8-5.1 4.7 1.35 6.8L12 17.9l-6.1 3.2 1.35-6.8-5.1-4.7 6.9-.8L12 2.5z" />
      </svg>
    </span>
  );
}

function RedeemTab({ token }: { token: string }) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  const home = useQuery({
    queryKey: ["public-home"],
    queryFn: () => api.getPublicHome({}),
  });
  // Only the links the owner switched ON in Admin → Settings show
  // here. The public footer is different: it lists every link that
  // has a URL, as before.
  const links = (home.data?.socialLinks ?? []).filter(
    (s) => s.active === 1 && s.url !== "",
  );
  const [code, setCode] = useState("");
  const [redeemed, setRedeemed] = useState<{ code: string; amountCents: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const redeem = useMutation({
    mutationFn: async () => api.redeemCode({ token, code: code.trim() }),
    onSuccess: (r) => {
      setRedeemed({ code: r.code, amountCents: r.amountCents });
      setError(null);
      setCode("");
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
      void queryClient.invalidateQueries({ queryKey: ["history", token] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", token] });
    },
    onError: (e) => {
      setRedeemed(null);
      setError(t(e.message));
    },
  });

  // One-time proof rewards (owner order 2026-11-28) — two tasks below
  // the code box. Each is once per user: an Approved task disappears
  // from this section forever; a Pending task shows as Pending and
  // cannot be re-sent; a Rejected task shows again and may be sent
  // again. The top Facebook social card and the code box above are
  // NOT part of this: they stay exactly as-is, always visible.
  // Each task title carries ONE small brand icon (fix round 1) — a
  // second big Facebook logo card would still look bad, so there
  // is none.
  const proofs = useQuery({
    queryKey: ["proof-rewards", token],
    queryFn: () => api.getProofRewards({ token }),
  });
  const facebookUrl = links.find((l) => l.platform === "facebook")?.url ?? "";
  const facebookImageUrl =
    links.find((l) => l.platform === "facebook")?.imageUrl ?? "";
  const [fbUsername, setFbUsername] = useState("");
  const [fbImage, setFbImage] = useState<{
    fileName: string;
    preview: string;
    dataBase64: string;
    mimeType: string;
    perceptualHash?: string;
  } | null>(null);
  const [tpImage, setTpImage] = useState<{
    fileName: string;
    preview: string;
    dataBase64: string;
    mimeType: string;
    perceptualHash?: string;
  } | null>(null);
  const [proofError, setProofError] = useState<string | null>(null);
  const [proofSent, setProofSent] = useState<string | null>(null);

  const pickProofImage = async (
    kind: "facebook_follow" | "trustpilot_review",
    file: File | undefined,
  ) => {
    setProofError(null);
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setProofError(t("Please choose a PNG, JPG or WebP image."));
      return;
    }
    if (file.size > 20_000_000) {
      setProofError(t("That image is too large — please pick one under 2 MB."));
      return;
    }
    const { dataBase64, mimeType, bytes } = await shrinkScreenshot(file);
    if (bytes > 2_200_000) {
      setProofError(t("That image is too large — please pick one under 2 MB."));
      return;
    }
    const shot = {
      fileName: file.name,
      preview: URL.createObjectURL(file),
      dataBase64,
      mimeType,
      perceptualHash: await imagePerceptualHash(file),
    };
    if (kind === "facebook_follow") setFbImage(shot);
    else setTpImage(shot);
  };

  const submitProof = useMutation({
    mutationFn: async (kind: "facebook_follow" | "trustpilot_review") => {
      const image = kind === "facebook_follow" ? fbImage : tpImage;
      if (!image) throw new Error("Attach a screenshot first.");
      if (kind === "facebook_follow" && !fbUsername.trim()) {
        throw new Error("Enter your Facebook username first.");
      }
      return api.submitProofReward({
        token,
        kind,
        ...(kind === "facebook_follow" ? { username: fbUsername.trim() } : {}),
        imageDataBase64: image.dataBase64,
        imageMimeType: image.mimeType,
        perceptualHash: image.perceptualHash,
      });
    },
    onSuccess: (_r, kind) => {
      if (kind === "facebook_follow") {
        setFbUsername("");
        setFbImage(null);
      } else {
        setTpImage(null);
      }
      setProofError(null);
      setProofSent(
        kind === "facebook_follow"
          ? t("Facebook proof sent — waiting for review.")
          : t("Trustpilot proof sent — waiting for review."),
      );
      void queryClient.invalidateQueries({ queryKey: ["proof-rewards", token] });
    },
    onError: (e) => {
      setProofSent(null);
      setProofError(t(e.message));
    },
  });

  // Demo 5 Big Cards (owner pick 2026-12-08, Redeem Code only): soft
  // white page background, 30px plain heading (no underline
  // bar). All cards and proof-task rows stay EXACTLY live size (owner
  // correction 2026-12-08 — cards are perfect as they are). The
  // TAPONE10 example is also removed from the hint and the input
  // placeholder (owner order 2026-12-08 — users would paste it).
  return (
    <Gate id="dash.redeem.page" group="Dashboard — Redeem Code" label="Redeem Code page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <Gate id="dash.redeem.heading" group="Dashboard — Redeem Code" label="Heading"><h1 className="font-display text-[30px] font-bold">{t("Redeem Code")}</h1></Gate>
      <Gate id="dash.redeem.subtitle" group="Dashboard — Redeem Code" label="Subtitle"><p className="mt-1 max-w-xl text-sm leading-relaxed text-[var(--dim)]">
        {t("Daily redeem codes are shared on our social channels — join them so you never miss a code. Enter a code below and its full reward goes straight into your balance. For account questions, you can also use Help.")}
      </p></Gate>
      {links.length > 0 && (
        <Gate id="dash.redeem.social-section" group="Dashboard — Redeem Code" label="Social channels section"><section className="mt-5 grid gap-3 sm:grid-cols-2" aria-label={t("Redeem codes on social media")}>
          {links.map((link) => (
            <Gate key={link.platform} id="dash.redeem.social-card" group="Dashboard — Redeem Code" label="Social channel card"><a
              key={link.platform}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              aria-label={tf("Follow TapOne on {0} (opens in a new tab)", link.label)}
              className="flex items-center gap-3 rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
            >
              <Gate id="dash.redeem.social-logo" group="Dashboard — Redeem Code" label="Social channel logo"><SocialLogo imageUrl={link.imageUrl} label={link.label} /></Gate>
              <span className="min-w-0 flex-1">
                <Gate id="dash.redeem.social-name" group="Dashboard — Redeem Code" label="Social channel name"><span className="block font-display text-base font-semibold">{link.label}</span></Gate>
                <span className="mt-0.5 block text-sm text-[var(--dim)]">
                  {t(REDEEM_BLURBS[link.platform] ?? "Follow us")}
                </span>
              </span>
              <Gate id="dash.redeem.social-open" group="Dashboard — Redeem Code" label="Social Open button"><span className="shrink-0 rounded-full bg-[#f77419] px-4 py-2 text-sm font-semibold text-white">
                {t("Open")}
              </span></Gate>
            </a></Gate>
          ))}
        </section></Gate>
      )}
      <Gate id="dash.redeem.code-section" group="Dashboard — Redeem Code" label="Redeem a code section"><section
        className="mt-5 rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
        aria-label={t("Redeem a code")}
      >
        <Gate id="dash.redeem.code-heading" group="Dashboard — Redeem Code" label="Enter your code heading"><h2 className="font-display text-lg font-bold">{t("Enter your code")}</h2></Gate>
        <Gate id="dash.redeem.code-subtitle" group="Dashboard — Redeem Code" label="Code subtitle"><p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          {t("Type the code exactly as it was shared.")}
        </p></Gate>
        <form
          className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setRedeemed(null);
            if (!code.trim()) {
              setError(t("Enter a code first."));
              return;
            }
            redeem.mutate();
          }}
        >
          <label htmlFor="redeem-code" className="w-full text-sm font-semibold">{t("Redeem code")}</label>
          <Gate id="dash.redeem.code-input" group="Dashboard — Redeem Code" label="Code input"><input
            id="redeem-code"
            {...FIELDS.redeemCode.code}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold uppercase outline-none focus:border-[var(--brand)]"
          /></Gate>
          <Gate id="dash.redeem.redeem-button" group="Dashboard — Redeem Code" label="Redeem button"><button
            type="submit"
            disabled={redeem.isPending}
            className="shrink-0 rounded-full bg-[#f77419] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {redeem.isPending ? t("Redeeming…") : t("Redeem")}
          </button></Gate>
        </form>
        {redeemed && (
          <Gate id="dash.redeem.success" group="Dashboard — Redeem Code" label="Redeemed success line"><p role="status" className="mt-3 text-sm font-semibold text-[#f77419] dark:text-[var(--brand)]">
            {tf("Redeemed! {0} from code {1} was added to your balance.", fmt(redeemed.amountCents), redeemed.code)}
          </p></Gate>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </section></Gate>

      {/* One-time rewards — below the code box. One SMALL brand
          icon per task title (fix round 1) — no second big
          Facebook logo card (owner order). The top Facebook social
          card and the code box above stay untouched. A task whose
          proof was Approved never renders again for that user; a
          Pending task renders as Pending with no form; a Rejected
          task renders again so the user can send a new proof. */}
      {proofs.data &&
        (proofs.data.facebook !== "approved" ||
          proofs.data.trustpilot !== "approved") && (
          <Gate id="dash.redeem.rewards-section" group="Dashboard — Redeem Code" label="One-time rewards section"><section
            className="mt-5 rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
            aria-label={t("One-time rewards")}
          >
            <Gate id="dash.redeem.rewards-heading" group="Dashboard — Redeem Code" label="One-time rewards heading"><h2 className="font-display text-lg font-bold">{t("One-time rewards")}</h2></Gate>
            <Gate id="dash.redeem.rewards-subtitle" group="Dashboard — Redeem Code" label="One-time rewards subtitle"><p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              {t("Complete a task once and get its reward in your balance after the TapOne team checks your screenshot. Each task pays only once per user, and it disappears here once it is approved.")}
            </p></Gate>

            {proofs.data.facebook !== "approved" && (
              <Gate id="dash.redeem.fb-task" group="Dashboard — Redeem Code" label="Facebook task"><div className="mt-4 border-t border-[var(--border)] pt-4">
                <p className="flex items-center gap-2 font-display text-base font-semibold">
                  <TaskBrandIcon kind="facebook" imageUrl={facebookImageUrl} />
                  <Gate id="dash.redeem.fb-title" group="Dashboard — Redeem Code" label="Facebook task title"><span>
                    {tf("Follow us on Facebook — Get {0}", fmt(proofs.data.facebookAmountCents))}
                  </span></Gate>
                </p>
                <Gate id="dash.redeem.fb-text" group="Dashboard — Redeem Code" label="Facebook task text"><p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                  {facebookUrl ? (
                    <>
                      <a
                        href={facebookUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-[#f77419] underline dark:text-[var(--brand)]"
                      >
                        {t("Open our Facebook Page")}
                      </a>{" "}
                      {t("and follow it, then send your Facebook username and a screenshot as proof.")}
                    </>
                  ) : (
                    t("Follow our Facebook Page, then send your Facebook username and a screenshot as proof.")
                  )}
                </p></Gate>
                {proofs.data.facebook === "pending" ? (
                  <Gate id="dash.redeem.fb-pending" group="Dashboard — Redeem Code" label="Facebook pending review line"><p role="status" className="mt-2 text-sm font-semibold text-[#f77419] dark:text-[var(--brand)]">
                    {t("Pending review — your proof is waiting for review.")}
                  </p></Gate>
                ) : (
                  <form
                    className="mt-3 space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setProofError(null);
                      setProofSent(null);
                      submitProof.mutate("facebook_follow");
                    }}
                  >
                    {proofs.data.facebook === "rejected" && (
                      <p className="text-sm text-[var(--dim)]">
                        {t("Your last proof was not accepted — you can send a new one.")}
                      </p>
                    )}
                    <label htmlFor="fb-username" className="block text-sm font-semibold">{t("Facebook username")}</label>
                    <Gate id="dash.redeem.fb-username-input" group="Dashboard — Redeem Code" label="Facebook username input"><input
                      id="fb-username"
                      value={fbUsername}
                      onChange={(e) => setFbUsername(e.target.value)}
                      placeholder={t("Your Facebook username")}
                      maxLength={120}
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
                    /></Gate>
                    <Gate id="dash.redeem.fb-screenshot-button" group="Dashboard — Redeem Code" label="Facebook choose screenshot button"><label className="inline-block cursor-pointer rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]">
                      {fbImage ? fbImage.fileName : t("Choose screenshot")}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        aria-label={t("Choose screenshot")}
                        onChange={(e) => void pickProofImage("facebook_follow", e.target.files?.[0])}
                      />
                    </label></Gate>
                    {fbImage && (
                      <SafeImage
                        src={fbImage.preview}
                        alt="Facebook follow proof"
                        className="mt-1 max-h-40 rounded-xl object-contain ring-1 ring-[var(--border)]"
                      />
                    )}
                    <div>
                      <Gate id="dash.redeem.fb-send-button" group="Dashboard — Redeem Code" label="Facebook send proof button"><button
                        type="submit"
                        disabled={submitProof.isPending}
                        className="rounded-full bg-[#f77419] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                      >
                        {submitProof.isPending ? t("Sending…") : t("Send proof")}
                      </button></Gate>
                    </div>
                  </form>
                )}
              </div></Gate>
            )}

            {proofs.data.trustpilot !== "approved" && (
              <Gate id="dash.redeem.tp-task" group="Dashboard — Redeem Code" label="Trustpilot task"><div className="mt-4 border-t border-[var(--border)] pt-4">
                <p className="flex items-center gap-2 font-display text-base font-semibold">
                  <TaskBrandIcon kind="trustpilot" />
                  <Gate id="dash.redeem.tp-title" group="Dashboard — Redeem Code" label="Trustpilot task title"><span>
                    {tf("Review us on Trustpilot — Get {0}", fmt(proofs.data.trustpilotAmountCents))}
                  </span></Gate>
                </p>
                <Gate id="dash.redeem.tp-text" group="Dashboard — Redeem Code" label="Trustpilot task text"><p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                  <a
                    href={TRUSTPILOT_REVIEW_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-[#f77419] underline dark:text-[var(--brand)]"
                  >
                    {t("Open our Trustpilot page")}
                  </a>{" "}
                  {t("and write a review, then send a screenshot of it as proof. No username needed — just the screenshot.")}
                </p></Gate>
                {proofs.data.trustpilot === "pending" ? (
                  <Gate id="dash.redeem.tp-pending" group="Dashboard — Redeem Code" label="Trustpilot pending review line"><p role="status" className="mt-2 text-sm font-semibold text-[#f77419] dark:text-[var(--brand)]">
                    {t("Pending review — your proof is waiting for review.")}
                  </p></Gate>
                ) : (
                  <form
                    className="mt-3 space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setProofError(null);
                      setProofSent(null);
                      submitProof.mutate("trustpilot_review");
                    }}
                  >
                    {proofs.data.trustpilot === "rejected" && (
                      <p className="text-sm text-[var(--dim)]">
                        {t("Your last proof was not accepted — you can send a new one.")}
                      </p>
                    )}
                    <Gate id="dash.redeem.tp-screenshot-button" group="Dashboard — Redeem Code" label="Trustpilot choose screenshot button"><label className="inline-block cursor-pointer rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]">
                      {tpImage ? tpImage.fileName : t("Choose screenshot")}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        aria-label={t("Choose screenshot")}
                        onChange={(e) => void pickProofImage("trustpilot_review", e.target.files?.[0])}
                      />
                    </label></Gate>
                    {tpImage && (
                      <SafeImage
                        src={tpImage.preview}
                        alt="Trustpilot review proof"
                        className="mt-1 max-h-40 rounded-xl object-contain ring-1 ring-[var(--border)]"
                      />
                    )}
                    <div>
                      <Gate id="dash.redeem.tp-send-button" group="Dashboard — Redeem Code" label="Trustpilot send proof button"><button
                        type="submit"
                        disabled={submitProof.isPending}
                        className="rounded-full bg-[#f77419] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                      >
                        {submitProof.isPending ? t("Sending…") : t("Send proof")}
                      </button></Gate>
                    </div>
                  </form>
                )}
              </div></Gate>
            )}

            {proofError && (
              <Gate id="dash.redeem.rewards-error" group="Dashboard — Redeem Code" label="Rewards error line"><p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
                {proofError}
              </p></Gate>
            )}
            {proofSent && (
              <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">
                {proofSent}
              </p>
            )}
          </section></Gate>
        )}
    </div></Gate>
  );
}

// ------------------------------------------------- notification bell
//
// Owner broadcasts (announcements + events) land here for every user:
// the bell sits next to Balance, shows the unread count, and opens the
// list. Read rules (owner order 2026-11-28, verified in code, fix
// round 1 only finished the missing parts — see below):
// - Every notification STAYS in the list until marked read; nothing
//   disappears when it is read, it just loses the NEW badge and the
//   highlight. Read state lives in announcement_reads (one row per
//   user per announcement, written onConflictDoNothing), so a read
//   notification never comes back as unread on reload.
// - "Mark all as read" is ALWAYS visible in the panel (disabled
//   when nothing is unread) and marks every listed item read at
//   once; the badge clears but the items stay listed.
// - Opening one item marks that one read. One announcement row is
//   one list entry — the list is deduped by id here as well, so a
//   notification can never appear twice.

function NotificationBell({
  token,
  onOpenTab,
  onOpenFaceVerification,
}: {
  token: string;
  // Deep-link: when a notification carries a target tab, tapping it
  // opens that section directly (owner order 2026-11-28) — the proof
  // invite opens Redeem Code ("contact"), a withdraw approve/reject
  // opens Withdraw ("withdraw"). The Dashboard passes `pick`, which
  // also respects Site Controls (a hidden section cannot be opened).
  onOpenTab?: (tab: DashboardTab) => void;
  // Face verification (owner order 2026-12-02): a verification
  // notification opens the face-scan screen directly — it is not a
  // dashboard tab, so it gets its own handler.
  onOpenFaceVerification?: () => void;
}) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  useEscapeClose(open, () => setOpen(false));
  const bellWrapRef = useRef<HTMLElement | null>(null);
  useMenuKeyboard(open, bellWrapRef, setOpen);
  const list = useQuery({
    queryKey: ["announcements", token],
    queryFn: () => api.getAnnouncements({ token }),
  });
  const unread = list.data?.unreadCount ?? 0;

  // One row, one entry: the server returns one row per announcement
  // id, but the list is deduped here too, so a notification can
  // never appear twice in the bell (owner order 2026-11-28).
  const seenIds = new Set<number>();
  const items = (list.data?.announcements ?? []).filter((a) => {
    if (seenIds.has(a.id)) return false;
    seenIds.add(a.id);
    return true;
  });

  const mark = useMutation({
    mutationFn: async (announcementId?: number) =>
      api.markAnnouncementsRead({ token, announcementId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["announcements", token] });
    },
  });

  return (
    <span ref={bellWrapRef} className="relative">
      <button
        type="button"
        aria-label={t("Notifications") + (unread > 0 ? ", " + tf("{0} unread", unread) : "")}
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="touch-hit relative flex h-9 w-9 items-center justify-center rounded-full bg-[var(--pill)] text-[var(--text)] ring-1 ring-[var(--border)]"
      >
        {Icons.bell("h-[18px] w-[18px]")}
        {unread > 0 && (
          <Gate id="dash.shell.notif-unread-badge" group="Dashboard — Shell" label="Notification unread count badge"><span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-semibold text-white">
            {unread > 99 ? "99+" : unread}
          </span></Gate>
        )}
      </button>
      {open && (
        <>
          <div
            aria-hidden="true"
            className="fixed inset-0 z-10 cursor-default"
            onClick={() => setOpen(false)}
            />
          <Gate id="dash.shell.notif-panel" group="Dashboard — Shell" label="Notifications panel"><span className="absolute right-0 z-20 mt-2 block w-80 max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl bg-[var(--surface)] text-start shadow-xl ring-1 ring-[var(--border)]">
            <span className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <Gate id="dash.shell.notif-title" group="Dashboard — Shell" label="Notifications title"><span className="font-display text-sm font-semibold">{t("Notifications")}</span></Gate>
              {/* Always visible (fix round 1): it used to render only
                  while unread > 0. Disabled when nothing is unread —
                  tapping it marks every listed item read at once, the
                  badge clears, and the items STAY in the list. */}
              <Gate id="dash.shell.notif-mark-read" group="Dashboard — Shell" label="Mark all as read button"><button
                type="button"
                disabled={mark.isPending || unread === 0}
                onClick={() => mark.mutate(undefined)}
                className="text-xs font-semibold text-[#f77419] disabled:opacity-40"
              >
                {t("Mark all as read")}
              </button></Gate>
            </span>
            <span className="block max-h-96 overflow-y-auto">
              {list.isPending ? (
                <span className="block px-4 py-6 text-center text-sm text-[var(--dim)]">{t("Loading…")}</span>
              ) : list.isError && !list.data ? (
                <span className="block px-4 py-6 text-center">
                  <span className="block text-sm text-[var(--dim)]">{t("This could not be loaded just now.")}</span>
                  <button
                    type="button"
                    disabled={list.isFetching}
                    onClick={() => void list.refetch()}
                    className="mt-3 rounded-full bg-[#f77419] px-5 py-2 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                  >
                    {list.isFetching ? t("Trying again…") : t("Try again")}
                  </button>
                </span>
              ) : items.length > 0 ? (
                items.map((a) => (
                  <Gate key={a.id} id="dash.shell.notif-item" group="Dashboard — Shell" label="Notification item"><button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      if (!a.read) mark.mutate(a.id);
                      // Deep-link: a notification with a target opens
                      // that section directly and closes the bell; one
                      // without a target only marks itself read, as
                      // before. The target is validated against the
                      // known tabs, so a stale value can never open
                      // anything strange.
                      // Face verification opens the scan screen directly
                      // (not a tab); every other target opens its tab.
                      if (a.target === "face-verification" && onOpenFaceVerification) {
                        setOpen(false);
                        onOpenFaceVerification();
                      } else if (a.target && onOpenTab && TABS.some((t) => t.id === a.target)) {
                        setOpen(false);
                        onOpenTab(a.target as DashboardTab);
                      }
                    }}
                    className={`block w-full border-b border-[var(--border)] px-4 py-3 text-start last:border-b-0 ${
                      a.read ? "" : "bg-[var(--pill)]"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Gate id="dash.shell.notif-item-badge" group="Dashboard — Shell" label="Notification kind badge"><span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ${
                          a.kind === "contest"
                            ? "bg-[var(--gold)] text-[var(--ink)]"
                            : a.kind === "withdrawal" || a.kind === "help" || a.kind === "message" || a.kind === "face_verification"
                              ? "bg-[#f77419]/15 text-[#f77419] dark:text-[var(--brand)]"
                              : "bg-[var(--surface-2)] text-[var(--dim)]"
                        }`}
                      >
                        {t(
                          a.kind === "withdrawal"
                            ? "Withdrawal"
                            : a.kind === "contest"
                              ? "Contest"
                              : a.kind === "help"
                                ? "Help"
                                : a.kind === "message"
                                  ? "Message"
                                  : a.kind === "face_verification"
                                    ? "Verification"
                                    : "Announcement",
                        )}
                      </span></Gate>
                      {!a.read && (
                        <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">
                          {t("NEW")}
                        </span>
                      )}
                      <Gate id="dash.shell.notif-item-time" group="Dashboard — Shell" label="Notification time"><span className="ms-auto shrink-0 text-xs text-[var(--dim)]">
                        {fmtDate(a.createdAt)}
                      </span></Gate>
                    </span>
                    <span className="mt-1 flex items-start gap-1.5 text-sm font-semibold">
                      {/* Gift icon, fix round 1 (owner order): reward
                          notifications — the proof invite and the
                          proof approval notice, both carrying target
                          "contact" — show the same small gift icon
                          the Redeem Code menu uses, in front of the
                          message text. Contest prize notices (kind
                          "contest", auto-settle 2026-11-29) are
                          rewards too, so they get the same icon.
                          Withdrawal notices and broadcasts keep their
                          current look. */}
                      {(a.target === "contact" || a.kind === "contest") && (
                        <span
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-[#f77419] dark:text-[var(--brand)]"
                        >
                          {Icons.gift("h-4 w-4")}
                        </span>
                      )}
                      {/* Help icon (owner order 2026-11-30): help-request
                          accepted notices (kind "help", target "help")
                          show the same mail icon the Help menu uses.
                          Admin-to-user messages (kind "message", owner
                          order 2026-12-01) get the same mail icon. */}
                      {(a.kind === "help" || a.kind === "message") && (
                        <span
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-[#f77419] dark:text-[var(--brand)]"
                        >
                          {Icons.mail("h-4 w-4")}
                        </span>
                      )}
                      <Gate id="dash.shell.notif-item-title" group="Dashboard — Shell" label="Notification title"><span>{t(a.title)}</span></Gate>
                    </span>
                    {/* Title-only notifications (fix round 2): when
                        the body is empty there is no description line
                        at all — no stray blank line. */}
                    {a.body ? (
                      <Gate id="dash.shell.notif-item-body" group="Dashboard — Shell" label="Notification body"><span className="mt-0.5 block whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">
                        {t(a.body)}
                      </span></Gate>
                    ) : null}
                  </button></Gate>
                ))
              ) : (
                <Gate id="dash.shell.notif-empty" group="Dashboard — Shell" label="No announcements note"><span className="block px-4 py-6 text-center text-sm text-[var(--dim)]">
                  {t("No announcements yet. New updates from TapOne will appear here.")}
                </span></Gate>
              )}
            </span>
          </span></Gate>
        </>
      )}
    </span>
  );
}

// ----------------------------------------------------------------- help tab

function HelpTab({ token, offerToken }: { token: string; offerToken: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ subject?: string; body?: string; image?: string }>({});
  const [body, setBody] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageData, setImageData] = useState<{
    dataBase64: string;
    mimeType: string;
  } | null>(null);

  const pickImage = async (file: File | undefined) => {
    setFormError(null);
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setFieldErrors({ image: t("Please choose a PNG, JPG or WebP image.") });
      return;
    }
    if (file.size > 20_000_000) {
      setFieldErrors({ image: t("That image is too large — please pick one under 2 MB.") });
      return;
    }
    const { dataBase64, mimeType, bytes } = await shrinkScreenshot(file);
    if (bytes > 2_200_000) {
      setFieldErrors({ image: t("That image is too large — please pick one under 2 MB.") });
      return;
    }
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
    setImageData({ dataBase64, mimeType });
  };

  const send = useMutation({
    // The photo is REQUIRED (fix round 1): onSubmit already blocks
    // without one, and this guard keeps the types honest — the
    // server schema now requires both photo fields.
    mutationFn: async () => {
      if (!imageData) throw new Error("Please add a photo.");
      return api.sendHelpMessage({
        token,
        subject: subject.trim() as never,
        offerToken,
        body: body.trim(),
        imageDataBase64: imageData.dataBase64,
        imageMimeType: imageData.mimeType,
      });
    },
    onSuccess: () => {
      setSubject("");
      setFieldErrors({});
      setBody("");
      setImageFile(null);
      setImagePreview(null);
      setImageData(null);
      setSent(true);
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (error) => setFormError(t(error.message)),
  });

  return (
    <Gate id="dash.help.page" group="Dashboard — Help & Live Chat" label="Help page"><div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <Gate id="dash.help.heading" group="Dashboard — Help & Live Chat" label="Heading"><h1 className="font-display text-[26px] font-extrabold text-[#1a1a1a]">{t("Help")}</h1></Gate>
      <Gate id="dash.help.subtitle" group="Dashboard — Help & Live Chat" label="Subtitle"><p className="mt-1 text-[13.5px] leading-[1.45] text-[#666]">
        {t("Messages go straight to the TapOne team. Your reply will be sent to your email by TapOne.")}
      </p></Gate>

      <Gate id="dash.help.live-chat" group="Dashboard — Help & Live Chat" label="Live Chat panel"><LiveChatPanel token={token} /></Gate>

      <Gate id="dash.help.form" group="Dashboard — Help & Live Chat" label="Help message form"><form
        className="mt-4 rounded-[18px] border-[1.5px] border-[#ffd9b3] bg-white p-4 shadow-[0_4px_16px_rgba(249,117,22,0.15)]"
        onSubmit={(e) => {
          e.preventDefault();
          setFormError(null);
          setSent(false);
          // Audit #40: galti usi field ke neechay, laal border,
          // aur focus seedha usi field par.
          const errs: { subject?: string; body?: string; image?: string } = {};
          if (!subject.trim()) errs.subject = t("Please choose a subject.");
          if (!body.trim()) errs.body = t("Please write your message first.");
          // Fix round 1 (2026-11-28, owner order): a photo is
          // REQUIRED — a Help message cannot be sent without one.
          // The server enforces this too.
          if (!imageData) errs.image = t("Please add a photo.");
          setFieldErrors(errs);
          const firstBad = errs.subject ? "help-subject" : errs.body ? "help-body" : errs.image ? "help-image" : null;
          if (firstBad) {
            document.getElementById(firstBad)?.focus();
            return;
          }
          send.mutate();
        }}
      >
        <Gate id="dash.help.form-title" group="Dashboard — Help & Live Chat" label="Form title"><p className="font-display text-base font-bold text-[#1a1a1a]">{t("✉️ Help — send a message")}</p></Gate>
        <div className="mt-3">
          <Gate id="dash.help.subject-label" group="Dashboard — Help & Live Chat" label="Subject label"><label htmlFor="help-subject" className="text-[13.5px] font-normal text-[#1a1a1a]">
            {t("Subject")}
          </label></Gate>
          <Gate id="dash.help.subject-select" group="Dashboard — Help & Live Chat" label="Subject dropdown"><select
            id="help-subject"
            value={subject}
            aria-invalid={Boolean(fieldErrors.subject)}
            aria-describedby={fieldErrors.subject ? "help-subject-error" : undefined}
            onChange={(e) => { setSubject(e.target.value); setFieldErrors((f) => ({ ...f, subject: undefined })); }}
            className={`mt-1 w-full rounded-xl border bg-white px-3 py-2.5 outline-none focus:border-[#f97516] ${fieldErrors.subject ? "border-red-500" : "border-[#ffd9b3]"}`}
          >
            <option value="">{t("Choose a subject…")}</option>
            <option value="Withdrawal not received">{t("Withdrawal not received")}</option>
            <option value="Withdrawal issue">{t("Withdrawal issue")}</option>
            <option value="Withdrawal method">{t("Withdrawal method")}</option>
            <option value="Reward not received">{t("Reward not received")}</option>
            <option value="Offer or survey not credited">{t("Offer or survey not credited")}</option>
            <option value="Account or login issue">{t("Account or login issue")}</option>
            <option value="Change my country">{t("Change my country")}</option>
            <option value="Face verification issue">{t("Face verification issue")}</option>
            <option value="Referral issue">{t("Referral issue")}</option>
            <option value="Game not working">{t("Game not working")}</option>
            <option value="Offerwall not working">{t("Offerwall not working")}</option>
            <option value="Other question">{t("Other question")}</option>
          </select></Gate>
          {fieldErrors.subject && <p id="help-subject-error" role="alert" className="mt-1 text-sm font-medium text-red-600">{fieldErrors.subject}</p>}
        </div>
        <div className="mt-3">
          <label htmlFor="help-offer-token" className="text-[13.5px] font-normal text-[#1a1a1a]">
            {t("Offer Token")}
          </label>
          <Gate id="dash.help.token-input" group="Dashboard — Help & Live Chat" label="Offer Token input"><input
            id="help-offer-token"
            type="text"
            value={offerToken}
            readOnly
            dir="ltr"
            aria-readonly="true"
            className="mt-1 w-full rounded-xl border border-[#ffd9b3] bg-[#fff8f1] px-3 py-2.5 font-semibold outline-none"
          /></Gate>
          <p className="mt-1 text-xs text-[#8a7a6a]">{t("Your Offer Token is filled in from your account — nothing to type.")}</p>
        </div>
        <div className="mt-3">
          <Gate id="dash.help.message-label" group="Dashboard — Help & Live Chat" label="Message label"><label htmlFor="help-body" className="text-[13.5px] font-normal text-[#1a1a1a]">
            {t("Message")}
          </label></Gate>
          <Gate id="dash.help.message-textarea" group="Dashboard — Help & Live Chat" label="Message box"><textarea
            id="help-body"
            {...FIELDS.sendHelpMessage.body}
            value={body}
            aria-invalid={Boolean(fieldErrors.body)}
            aria-describedby={fieldErrors.body ? "help-body-error" : undefined}
            onChange={(e) => { setBody(e.target.value); setFieldErrors((f) => ({ ...f, body: undefined })); }}
            rows={4}
            placeholder={t("How can we help?")}
            className={`mt-1 w-full rounded-xl border bg-white px-3 py-2.5 outline-none focus:border-[#f97516] ${fieldErrors.body ? "border-red-500" : "border-[#ffd9b3]"}`}
          /></Gate>
          {fieldErrors.body && <p id="help-body-error" role="alert" className="mt-1 text-sm font-medium text-red-600">{fieldErrors.body}</p>}
        </div>
        <div className="mt-3">
          <label htmlFor="help-image" className="text-[13.5px] font-normal text-[#1a1a1a]">
            {t("Photo")}
          </label>
          <Gate id="dash.help.photo-input" group="Dashboard — Help & Live Chat" label="Photo input"><input
            id="help-image"
            type="file"
            aria-invalid={Boolean(fieldErrors.image)}
            aria-describedby={fieldErrors.image ? "help-image-error" : undefined}
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              void pickImage(e.target.files?.[0]);
              e.target.value = "";
            }}
            className="mt-1.5 block w-full text-[13px] text-[#666] file:mr-3 file:rounded-full file:border-0 file:bg-[#fff1e6] file:px-[14px] file:py-[7px] file:text-[13px] file:font-bold file:text-[#f97516]"
          /></Gate>
          <p className="mt-1 text-xs text-[#8a7a6a]">{t("PNG / JPG / WebP, under 2 MB")}</p>
          {fieldErrors.image && <p id="help-image-error" role="alert" className="mt-1 text-sm font-medium text-red-600">{fieldErrors.image}</p>}
          {imagePreview && (
            <div className="mt-2 flex items-start gap-3">
              <SafeImage
                src={imagePreview}
                alt="Photo you attached"
                className="h-20 w-20 rounded-xl object-cover ring-1 ring-[var(--border)]"
              />
              <div>
                <p className="break-all text-sm font-semibold">{imageFile?.name}</p>
                <button
                  type="button"
                  onClick={() => {
                    setImageFile(null);
                    setImagePreview(null);
                    setImageData(null);
                  }}
                  className="mt-1 text-sm font-semibold text-red-600 dark:text-red-400"
                >
                  {t("Remove photo")}
                </button>
              </div>
            </div>
          )}
        </div>
        {formError && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
            {formError}
          </p>
        )}
        {sent && (
          <Gate id="dash.help.form-success" group="Dashboard — Help & Live Chat" label="Message sent line"><p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">
            {t("Message sent. Your reply will be sent to your email by TapOne.")}
          </p></Gate>
        )}
        <Gate id="dash.help.send-button" group="Dashboard — Help & Live Chat" label="Send message button"><button
          type="submit"
          disabled={send.isPending}
          style={{ background: "linear-gradient(90deg,#fcb91e,#f97516)" }}
          className="mt-4 flex items-center gap-2 rounded-full px-6 py-3 font-display text-sm font-bold text-white transition disabled:opacity-60"
        >
          {Icons.send("h-4 w-4")} {send.isPending ? t("Sending…") : t("Send message")}
        </button></Gate>
      </form></Gate>
    </div></Gate>
  );
}

// ----------------------------------------------------------------- live chat
//
// Public Live Chat inside Help: one shared room for all signed-in
// users. It only loads when the user taps it open (lazy) and refreshes
// every 5 seconds while open. The owner replies as "Official TapOne"
// (orange verified tick); a chat manager's messages carry a "Manager"
// tick and a manager can block / unblock users from here.

type ChatMsg = ApiResponse<typeof api, "getLiveChat">["messages"][number];

function ChatRoleBadge({ role }: { role: ChatMsg["role"] }) {
  const t = useT();
  if (role === "owner")
    return (
      <span className="mt-[3px] rounded-full bg-[#f97516] px-2 py-0.5 text-xs font-extrabold text-white">
        ✓ {t("Official TapOne")}
      </span>
    );
  if (role === "manager")
    return (
      <span className="rounded-full bg-blue-600 px-2 py-0.5 text-xs font-semibold text-white">
        ✓ {t("Manager")}
      </span>
    );
  return null;
}

function LiveChatPanel({ token }: { token: string }) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [blockDays, setBlockDays] = useState<Record<number, string>>({});
  const [blockBusy, setBlockBusy] = useState<number | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [reportedIds, setReportedIds] = useState<ReadonlySet<number>>(new Set());
  const [reportBusy, setReportBusy] = useState<number | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Fix1031 #20: polling backoff — baat chal rahi ho to 5s waisa
  // hi, khaamoshi par interval barhta hai, hidden tab par band.
  // Look/mobile bilkul same, sirf khaali polls kam.
  const chatIdleRef = useRef({ lastId: 0, changedAt: Date.now() });
  const chat = useQuery({
    queryKey: ["live-chat", token],
    queryFn: () => api.getLiveChat({ token }),
    enabled: open,
    refetchInterval: (query) =>
      chatPollIntervalMs({
        open,
        hidden: typeof document !== "undefined" && document.hidden,
        error: query.state.status === "error",
        idleMs: Date.now() - chatIdleRef.current.changedAt,
        baseMs: 5000,
      }),
    refetchIntervalInBackground: false,
  });
  useEffect(() => {
    const msgs = chat.data?.messages ?? [];
    const lastId = msgs[msgs.length - 1]?.id ?? 0;
    if (lastId !== chatIdleRef.current.lastId)
      chatIdleRef.current = { lastId, changedAt: Date.now() };
  }, [chat.data]);

  const messages = chat.data?.messages ?? [];
  const blockedByUser = new Map(
    (chat.data?.blocked ?? []).map((b) => [b.userId, b.expiresAt]),
  );

  // Retest #9: only follow new messages when the reader is already
  // near the bottom (or just opened the chat / sent the message
  // themselves) — never yank someone reading older messages down.
  const nearBottomRef = useRef(true);
  const prevMsgCountRef = useRef(0);
  useEffect(() => {
    const el = listRef.current;
    if (!el || !open) return;
    const last = messages[messages.length - 1];
    const mine = last !== undefined && last.userId === chat.data?.myUserId;
    const firstLoad = prevMsgCountRef.current === 0 && messages.length > 0;
    const grew = messages.length > prevMsgCountRef.current;
    if (firstLoad || (grew && (nearBottomRef.current || mine))) {
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
    }
    prevMsgCountRef.current = messages.length;
  }, [messages, open, chat.data?.myUserId]);

  const send = useMutation({
    mutationFn: async () => api.sendChatMessage({ token, body: draft.trim() }),
    onSuccess: () => {
      setDraft("");
      setSendError(null);
      void queryClient.invalidateQueries({ queryKey: ["live-chat", token] });
    },
    onError: (e) => setSendError(t(e.message)),
  });

  const blockUser = useMutation({
    mutationFn: async (args: { userId: number; days?: number }) =>
      api.managerBlockChatUser({
        token,
        userId: args.userId,
        ...(args.days ? { days: args.days } : {}),
      }),
    onSuccess: () => {
      setBlockBusy(null);
      setBlockError(null);
      void queryClient.invalidateQueries({ queryKey: ["live-chat", token] });
    },
    onError: (e) => {
      setBlockBusy(null);
      setBlockError(t(e.message));
    },
  });

  const unblockUser = useMutation({
    mutationFn: async (userId: number) =>
      api.managerUnblockChatUser({ token, userId }),
    onSuccess: () => {
      setBlockBusy(null);
      setBlockError(null);
      void queryClient.invalidateQueries({ queryKey: ["live-chat", token] });
    },
    onError: (e) => {
      setBlockBusy(null);
      setBlockError(t(e.message));
    },
  });

  const deleteMsg = useMutation({
    mutationFn: async (messageId: number) =>
      api.managerDeleteChatMessage({ token, messageId }),
    onSuccess: () => {
      setDeleteBusy(null);
      setDeleteError(null);
      void queryClient.invalidateQueries({ queryKey: ["live-chat", token] });
    },
    onError: (e) => {
      setDeleteBusy(null);
      setDeleteError(t(e.message));
    },
  });

  // Nayi10: report someone else's message to the Admin Live Chat
  // reports list. Never on my own or the owner's messages.
  const reportMsg = useMutation({
    mutationFn: async (messageId: number) =>
      api.reportChatMessage({ token, messageId }),
    onSuccess: (_data, messageId) => {
      setReportBusy(null);
      setReportError(null);
      setReportedIds((prev) => new Set(prev).add(messageId));
    },
    onError: (e) => {
      setReportBusy(null);
      setReportError(t(e.message));
    },
  });

  return (
    <Gate id="dash.help.chat-section" group="Dashboard — Help & Live Chat" label="Live Chat section"><section
      className="mt-4 rounded-2xl border border-[#ffd9b3] bg-white p-3"
      aria-label={t("Live Chat")}
    >
      <Gate id="dash.help.chat-header" group="Dashboard — Help & Live Chat" label="Live Chat header button"><button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 text-start"
      >
        <Gate id="dash.help.chat-icon" group="Dashboard — Help & Live Chat" label="Live Chat icon"><span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#f77419] text-xl"
          aria-hidden="true"
        >
          💬
        </span></Gate>
        <span className="min-w-0 flex-1">
          <Gate id="dash.help.chat-title" group="Dashboard — Help & Live Chat" label="Live Chat title"><span className="block font-display text-base font-extrabold text-[#1a1a1a]">{t("Live Chat")}</span></Gate>
          <Gate id="dash.help.chat-warning" group="Dashboard — Help & Live Chat" label="Public room warning"><span className="block text-[13.5px] text-[#666]">
            {t("Public room — everyone can read this. Do not share personal details.")}
          </span></Gate>
        </span>
        <Gate id="dash.help.chat-toggle-label" group="Dashboard — Help & Live Chat" label="Open and close label"><span className="shrink-0 text-[13.5px] font-bold text-[#f97516]">
          {open ? t("Close ▲") : t("Open ▼")}
        </span></Gate>
      </button></Gate>

      {open && (
        <div className="mt-4">
          {chat.isPending ? (
            <p className="text-sm text-[var(--dim)]">{t("Loading…")}</p>
          ) : chat.isError ? (
            <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
              {t(chat.error.message)}
            </p>
          ) : (
            <>
              <Gate id="dash.help.chat-messages" group="Dashboard — Help & Live Chat" label="Messages list"><div
                ref={listRef}
                role="log"
                aria-live="polite"
                aria-relevant="additions"
                aria-label={t("Live Chat")}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  nearBottomRef.current =
                    el.scrollHeight - el.scrollTop - el.clientHeight < 80;
                }}
                className="max-h-96 space-y-3 overflow-y-auto rounded-xl border border-[#f6e7d6] bg-[#fffaf4] p-2.5"
              >
                {messages.length === 0 ? (
                  <Gate id="dash.help.chat-empty" group="Dashboard — Help & Live Chat" label="No messages note"><p className="py-6 text-center text-sm text-[var(--dim)]">
                    {t("No messages yet — say hello!")}
                  </p></Gate>
                ) : (
                  messages.map((m) => {
                    const isBlocked = blockedByUser.has(m.userId);
                    const isMe = m.userId === chat.data?.myUserId;
                    const canModerate =
                      chat.data?.myRole === "manager" && !isMe && m.role !== "owner";
                    return (
                      <Gate key={m.id} id="dash.help.chat-message" group="Dashboard — Help & Live Chat" label="Chat message"><div key={m.id} className="flex items-start gap-2.5">
                        {m.pictureUrl ? (
                          <SafeImage
                            src={m.pictureUrl}
                            alt={m.name}
                            className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-[#f6e7d6]"
                          />
                        ) : (
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#fff3e5] avatar-letter text-[13px] font-extrabold text-[#f97516] ring-1 ring-[#f6e7d6]">
                            {(m.name || "?").slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                            <Gate id="dash.help.chat-message-name" group="Dashboard — Help & Live Chat" label="Message sender name"><span className="font-bold text-[#1a1a1a]">
                              {m.role === "owner" ? "TapOne" : m.name}
                            </span></Gate>
                            <Gate id="dash.help.chat-role-badge" group="Dashboard — Help & Live Chat" label="Message role badge"><ChatRoleBadge role={m.role} /></Gate>
                            <Gate id="dash.help.chat-message-time" group="Dashboard — Help & Live Chat" label="Message time"><span className="text-xs font-normal text-[#8a7a6a]">
                              {fmtDateTime(m.createdAt)}
                            </span></Gate>
                          </p>
                          <Gate id="dash.help.chat-message-text" group="Dashboard — Help & Live Chat" label="Message text"><p className="whitespace-pre-wrap text-[13.5px] leading-[1.45] text-[#333]">
                            {m.body}
                          </p></Gate>
                          {!isMe && m.role !== "owner" && (
                            reportedIds.has(m.id) ? (
                              <p role="status" className="mt-0.5 text-xs font-semibold text-[#8a7a6a]">
                                {t("Reported — thank you.")}
                              </p>
                            ) : (
                              <Gate id="dash.help.chat-report-button" group="Dashboard — Help & Live Chat" label="Report button"><button
                                type="button"
                                disabled={reportBusy === m.id}
                                onClick={() => {
                                  setReportBusy(m.id);
                                  setReportError(null);
                                  reportMsg.mutate(m.id);
                                }}
                                className="mt-0.5 text-xs font-semibold text-[#8a7a6a] underline underline-offset-2 disabled:opacity-60"
                              >
                                {t("Report")}
                              </button></Gate>
                            )
                          )}
                          {canModerate && (
                            <span className="mt-1 flex flex-wrap items-center gap-2">
                              {isBlocked ? (
                                <Gate id="dash.help.chat-unblock-button" group="Dashboard — Help & Live Chat" label="Unblock user button"><button
                                  type="button"
                                  disabled={blockBusy === m.userId}
                                  onClick={() => {
                                    setBlockBusy(m.userId);
                                    unblockUser.mutate(m.userId);
                                  }}
                                  className="rounded-full bg-[#f77419] px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                                >
                                  {t("Unblock user")}
                                </button></Gate>
                              ) : (
                                <>
                                  <Gate id="dash.help.chat-block-length" group="Dashboard — Help & Live Chat" label="Block length dropdown"><select
                                    value={blockDays[m.userId] ?? "permanent"}
                                    onChange={(e) =>
                                      setBlockDays((prev) => ({
                                        ...prev,
                                        [m.userId]: e.target.value,
                                      }))
                                    }
                                    aria-label={t("Block length")}
                                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs font-semibold outline-none"
                                  >
                                    <option value="permanent">{t("Permanent")}</option>
                                    <option value="1">{t("1 day")}</option>
                                    <option value="7">{t("7 days")}</option>
                                    <option value="30">{t("30 days")}</option>
                                  </select></Gate>
                                  <Gate id="dash.help.chat-block-button" group="Dashboard — Help & Live Chat" label="Block user button"><button
                                    type="button"
                                    disabled={blockBusy === m.userId}
                                    onClick={() => {
                                      setBlockBusy(m.userId);
                                      const v = blockDays[m.userId] ?? "permanent";
                                      blockUser.mutate({
                                        userId: m.userId,
                                        ...(v === "permanent" ? {} : { days: Number(v) }),
                                      });
                                    }}
                                    className="rounded-full bg-red-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                                  >
                                    {t("Block user")}
                                  </button></Gate>
                                </>
                              )}
                              <Gate id="dash.help.chat-delete-button" group="Dashboard — Help & Live Chat" label="Delete message button"><button
                                type="button"
                                disabled={deleteBusy === m.id}
                                onClick={() => {
                                  setDeleteBusy(m.id);
                                  deleteMsg.mutate(m.id);
                                }}
                                className="rounded-full bg-red-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                              >
                                {t("Delete")}
                              </button></Gate>
                            </span>
                          )}
                        </div>
                      </div></Gate>
                    );
                  })
                )}
              </div></Gate>
              {blockError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                  {blockError}
                </p>
              )}
              {deleteError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                  {deleteError}
                </p>
              )}
              {reportError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                  {reportError}
                </p>
              )}
              {chat.data && !chat.data.canSend ? (
                <Gate id="dash.help.chat-blocked-note" group="Dashboard — Help & Live Chat" label="Blocked from sending note"><p
                  role="status"
                  className="mt-3 rounded-xl bg-amber-500/10 px-3 py-2 text-sm font-medium text-amber-700 dark:text-amber-300"
                >
                  {tf("You are blocked from sending messages in Live Chat {0}. You can still read the chat.", chat.data.blockedUntil ? tf("until {0}", fmtDate(chat.data.blockedUntil)) : t("permanently"))}
                </p></Gate>
              ) : (
                <form
                  className="mt-3 flex flex-wrap gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setSendError(null);
                    if (!draft.trim()) return;
                    send.mutate();
                  }}
                >
                  <label htmlFor="live-chat-message" className="w-full text-sm font-semibold">{t("Live Chat message")}</label>
                  <Gate id="dash.help.chat-input" group="Dashboard — Help & Live Chat" label="Chat message input"><input
                    id="live-chat-message"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={t("Write a message…")}
                    maxLength={1000}
                    aria-label={t("Live Chat message")}
                    className="min-w-0 flex-1 rounded-full border border-[#ffd9b3] bg-white px-[14px] py-2.5 text-[13.5px] outline-none focus:border-[#f97516]"
                  /></Gate>
                  <Gate id="dash.help.chat-send-button" group="Dashboard — Help & Live Chat" label="Chat Send button"><button
                    type="submit"
                    disabled={send.isPending || !draft.trim()}
                    style={{ background: "linear-gradient(135deg,#fcb91e,#f97516)" }}
                    className="flex shrink-0 items-center gap-2 rounded-full px-[18px] py-2.5 font-display text-[13.5px] font-bold text-white disabled:opacity-60"
                  >
                    {Icons.send("h-4 w-4")} {t("Send")}
                  </button></Gate>
                </form>
              )}
              {sendError && (
                <Gate id="dash.help.chat-send-error" group="Dashboard — Help & Live Chat" label="Chat send error line"><p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                  {sendError}
                </p></Gate>
              )}
            </>
          )}
        </div>
      )}
    </section></Gate>
  );
}

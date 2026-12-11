// The sizes every walkthrough step is captured at (plan 6b.4, D18 section 1).
//
// The mobile audit's seven (ui/e2e/mobile-audit/viewports.ts, loaded from the repo under test
// when it has them), plus 320 px (the narrowest WCAG asks for), a phone on its side
// (844 x 390) and a 2560 px wide screen. The iPhone and iPad sizes also run in WebKit,
// Safari's engine: 10 sizes in Chromium + 5 in WebKit = 15 captures a step.
//
// TypeScript with erasable types only: node --experimental-strip-types runs it as it is.

export type Engine = 'chromium' | 'webkit';

export interface CaptureSize {
  name: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  /** Phones get the phone-only checks (input font, covered buttons, keyboard, ...). */
  isPhone: boolean;
  userAgent?: string;
  /** Also captured in WebKit (the iPhone and iPad sizes). */
  webkit: boolean;
}

export interface Capture {
  /** `phone-390-webkit` style: the size's name, then the engine. Also the baseline's file name. */
  id: string;
  size: CaptureSize;
  engine: Engine;
}

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

/** The audit's seven sizes, as viewports.ts has them (used when the repo has no viewports.ts). */
export const AUDIT_SIZES: CaptureSize[] = [
  { name: 'phone-small', width: 360, height: 780, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isPhone: true, userAgent: ANDROID_UA, webkit: false },
  { name: 'phone-se', width: 375, height: 667, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isPhone: true, userAgent: IPHONE_UA, webkit: true },
  { name: 'phone', width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isPhone: true, userAgent: IPHONE_UA, webkit: true },
  { name: 'phone-large', width: 430, height: 932, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isPhone: true, userAgent: IPHONE_UA, webkit: true },
  { name: 'tablet', width: 768, height: 1024, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isPhone: false, userAgent: IPAD_UA, webkit: true },
  { name: 'tablet-landscape', width: 1024, height: 768, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isPhone: false, userAgent: IPAD_UA, webkit: true },
  { name: 'desktop', width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false, isPhone: false, webkit: false },
];

/** What the plan adds to the audit's seven. */
export const EXTRA_SIZES: CaptureSize[] = [
  { name: 'phone-320', width: 320, height: 568, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isPhone: true, userAgent: ANDROID_UA, webkit: false },
  { name: 'phone-landscape', width: 844, height: 390, deviceScaleFactor: 3, isMobile: true, hasTouch: true, isPhone: true, userAgent: ANDROID_UA, webkit: false },
  { name: 'wide', width: 2560, height: 1440, deviceScaleFactor: 1, isMobile: false, hasTouch: false, isPhone: false, webkit: false },
];

/**
 * The audit's sizes (from the repo under test when given) with the extras after them. The
 * repo's own list wins for the sizes it has; only the iPhone and iPad ones (named in
 * IOS_SIZE_NAMES) are also captured in WebKit.
 */
export const IOS_SIZE_NAMES = ['phone-se', 'phone', 'phone-large', 'tablet', 'tablet-landscape'];

export function buildSizes(auditSizes: CaptureSize[] = AUDIT_SIZES): CaptureSize[] {
  const audit = auditSizes.map((s) => ({ ...s, webkit: IOS_SIZE_NAMES.includes(s.name) }));
  const names = new Set(audit.map((s) => s.name));
  return [...audit, ...EXTRA_SIZES.filter((s) => !names.has(s.name))];
}

/** Every capture a step gets: each size in Chromium, and the iOS sizes in WebKit too. */
export function captureMatrix(sizes: CaptureSize[] = buildSizes()): Capture[] {
  const out: Capture[] = [];
  for (const size of sizes) {
    out.push({ id: `${size.name}-chromium`, size, engine: 'chromium' });
    if (size.webkit) out.push({ id: `${size.name}-webkit`, size, engine: 'webkit' });
  }
  return out;
}

/** A repo's viewports.ts entry (name, width, height, deviceScaleFactor, isMobile, hasTouch, isPhone) as a CaptureSize. */
export function fromAuditViewport(v: Record<string, unknown>, userAgent?: string): CaptureSize {
  return {
    name: String(v.name), width: Number(v.width), height: Number(v.height),
    deviceScaleFactor: Number(v.deviceScaleFactor ?? 1), isMobile: Boolean(v.isMobile), hasTouch: Boolean(v.hasTouch),
    isPhone: Boolean(v.isPhone), userAgent, webkit: IOS_SIZE_NAMES.includes(String(v.name)),
  };
}

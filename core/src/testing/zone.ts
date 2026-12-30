/** Runs `fn` with this process in another time zone. Clearing TZ doesn't bring the machine's own back, so that one is named first. */
export function inZone(zone: string, fn: () => void): void {
  const had = process.env.TZ;
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = zone;
  try {
    fn();
  } finally {
    process.env.TZ = had ?? own;
    if (had === undefined) delete process.env.TZ;
  }
}

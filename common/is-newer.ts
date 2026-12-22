/** Compares versions such as "1.10.0" and "1.9.2". Anything else is not newer. */
export function isNewer(offered: string, current: string): boolean {
  if (!/^\d+\.\d+\.\d+$/.test(offered)) return false;
  const [a, b] = [offered, current].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * The engines print "12.34%" per tile, but the text can arrive in any
 * chunking, with or without line breaks. Joining the chunks and taking the
 * last complete number works for all of them.
 */
export function percentReader() {
  let buffer = "";
  return (text: string): number | null => {
    buffer = (buffer + text).slice(-200);
    const last = Array.from(buffer.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*%/g)).pop();
    if (!last) return null;
    buffer = buffer.slice((last.index ?? 0) + last[0].length);
    return Math.min(100, parseFloat(last[1].replace(",", ".")));
  };
}

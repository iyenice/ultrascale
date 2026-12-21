import React, { useCallback, useEffect, useRef, useState } from "react";
import { Eye } from "lucide-react";
import { Segmented } from "../ui-kit";

type Mode = "split" | "side" | "single";

/**
 * A decoded image plus a small stand-in for zoomed-out drawing. Very large
 * results (tens of megapixels) are slow or impossible to show as a plain
 * <img> once zoomed, so the viewer paints only the visible part onto a
 * viewport-sized canvas instead.
 */
type Source = {
  full: HTMLImageElement;
  w: number;
  h: number;
  proxy: ImageBitmap | null;
  proxyScale: number;
  /** false when the image is too large to be drawn directly at full size */
  direct: boolean;
};

const PROXY_SIDE = 3200;

async function loadSource(path: string): Promise<Source> {
  const full = new Image();
  await new Promise<void>((resolve, reject) => {
    full.onload = () => resolve();
    full.onerror = () => reject(new Error("load failed"));
    full.src = "file:///" + path;
  });
  const w = full.naturalWidth;
  const h = full.naturalHeight;
  // Very large images load but refuse a full decode; those are drawn from a
  // reduced copy, with the visible part fetched at full detail on demand.
  let direct = true;
  try {
    await full.decode();
  } catch {
    direct = false;
  }
  let proxy: ImageBitmap | null = null;
  let proxyScale = 1;
  if (Math.max(w, h) > PROXY_SIDE || !direct) {
    proxyScale = Math.min(1, PROXY_SIDE / Math.max(w, h));
    try {
      proxy = await createImageBitmap(full, {
        resizeWidth: Math.round(w * proxyScale),
        resizeHeight: Math.round(h * proxyScale),
        resizeQuality: "high",
      });
    } catch {
      proxy = null;
    }
  }
  if (!direct && !proxy) throw new Error("too large");
  return { full, w, h, proxy, proxyScale, direct };
}

/** Before/after viewer: split, side by side or single, with zoom and pan. */
const CompareViewer = ({
  original,
  upscaled,
}: {
  original: string;
  upscaled: string;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<Mode>(
    () => (localStorage.getItem("viewMode") as Mode) || "split",
  );
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [before, setBefore] = useState<Source | null>(null);
  const [after, setAfter] = useState<Source | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1); // 1 = fit
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [split, setSplit] = useState(0.5);
  const [peek, setPeek] = useState(false);
  const drag = useRef<null | { kind: "pan" | "split"; x: number; y: number }>(null);

  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setBox({ w: entry.contentRect.width, h: entry.contentRect.height }),
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    let loadedAfter: Source | null = null;
    let loadedBefore: Source | null = null;
    setAfter(null);
    setBefore(null);
    setFailed(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    loadSource(upscaled)
      .then((source) => {
        if (!alive) {
          source.proxy?.close();
          return;
        }
        loadedAfter = source;
        setAfter(source);
      })
      .catch(() => alive && setFailed(true));
    loadSource(original)
      .then((source) => {
        if (!alive) {
          source.proxy?.close();
          return;
        }
        loadedBefore = source;
        setBefore(source);
      })
      .catch(() => {});
    return () => {
      alive = false;
      loadedAfter?.proxy?.close();
      loadedBefore?.proxy?.close();
    };
  }, [original, upscaled]);

  const changeMode = useCallback((next: Mode) => {
    setMode(next);
    localStorage.setItem("viewMode", next);
    setPan({ x: 0, y: 0 });
    setZoom(1);
  }, []);

  const paneW = mode === "side" ? box.w / 2 : box.w;
  const fit = after && paneW ? Math.min(paneW / after.w, box.h / after.h) : 0;
  const scale = fit * zoom;
  const percent = Math.round(scale * 100);

  const zoomTo = useCallback(
    (next: number, px = 0, py = 0) => {
      const clamped = Math.min(Math.max(next, 1), fit ? Math.max(8 / fit, 1) : 1);
      const ratio = clamped / zoom;
      setPan((p) =>
        clamped === 1
          ? { x: 0, y: 0 }
          : { x: px - (px - p.x) * ratio, y: py - (py - p.y) * ratio },
      );
      setZoom(clamped);
    },
    [zoom, fit],
  );

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (!ref.current?.offsetParent || document.querySelector("[role=dialog]")) return; // not in view
      if (e.code === "Space") {
        e.preventDefault();
        setPeek(true);
      } else if (e.key === "1") {
        changeMode("split");
      } else if (e.key === "2") {
        changeMode("side");
      } else if (e.key === "3") {
        changeMode("single");
      } else if (e.key === "0") {
        zoomTo(1);
      } else if (e.key === "+" || e.key === "=") {
        zoomTo(zoom * 1.25);
      } else if (e.key === "-" || e.key === "_") {
        zoomTo(zoom / 1.25);
      }
    };
    const up = (e: KeyboardEvent) => e.code === "Space" && setPeek(false);
    const onBlur = () => setPeek(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", onBlur);
    };
  }, [changeMode, zoom, zoomTo]);

  // PAINT
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !after || !box.w || !box.h) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(box.w * dpr);
    const ch = Math.round(box.h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.w, box.h);

    type SharpJob = {
      source: Source;
      sx: number; sy: number; sw: number; sh: number;
      dx: number; dy: number; dw: number; dh: number;
      smooth: boolean;
    };
    const sharpJobs: SharpJob[] = [];

    // Draw `source` so that it covers the on-screen rectangle of the result
    // image inside the pane starting at paneX, clipped to that pane.
    const paint = (source: Source | null, paneX: number, clipX: number, clipW: number) => {
      if (!source || clipW <= 0) return;
      const dw = after.w * scale;
      const dh = after.h * scale;
      const dx = paneX + paneW / 2 + pan.x - dw / 2;
      const dy = box.h / 2 + pan.y - dh / 2;
      // visible part of the destination rectangle
      const vx0 = Math.max(dx, clipX);
      const vy0 = Math.max(dy, 0);
      const vx1 = Math.min(dx + dw, clipX + clipW);
      const vy1 = Math.min(dy + dh, box.h);
      if (vx1 <= vx0 || vy1 <= vy0) return;
      // the matching part of the source image
      const perPixel = source.w / dw; // source pixels per screen pixel
      const proxyEnough = source.proxy && source.proxyScale / perPixel >= dpr;
      const useProxy = proxyEnough || !source.direct;
      if (!proxyEnough && !source.direct) {
        // full detail for just the visible part, fetched after the view settles
        const perPixelY = source.h / dh;
        const fx = Math.max(0, Math.floor((vx0 - dx) * perPixel));
        const fy = Math.max(0, Math.floor((vy0 - dy) * perPixelY));
        const fw = Math.min(source.w - fx, Math.ceil((vx1 - vx0) * perPixel) + 1);
        const fh = Math.min(source.h - fy, Math.ceil((vy1 - vy0) * perPixelY) + 1);
        if (fw > 0 && fh > 0) {
          sharpJobs.push({
            source,
            sx: fx, sy: fy, sw: fw, sh: fh,
            dx: dx + fx / perPixel, dy: dy + fy / perPixelY,
            dw: fw / perPixel, dh: fh / perPixelY,
            smooth: perPixel > 0.34,
          });
        }
      }
      const image = useProxy ? source.proxy! : source.full;
      const k = useProxy ? source.proxyScale : 1;
      const sx = (vx0 - dx) * perPixel * k;
      const sy = (vy0 - dy) * (source.h / dh) * k;
      const sw = (vx1 - vx0) * perPixel * k;
      const sh = (vy1 - vy0) * (source.h / dh) * k;
      ctx.imageSmoothingEnabled = perPixel > 0.34;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, sx, sy, sw, sh, vx0, vy0, vx1 - vx0, vy1 - vy0);
    };

    if (mode === "split") {
      const x = split * box.w;
      paint(before, 0, 0, x);
      paint(after, 0, x, box.w - x);
    } else if (mode === "side") {
      paint(before, 0, 0, paneW);
      paint(after, paneW, paneW, paneW);
    } else {
      paint(peek ? before : after, 0, 0, box.w);
    }

    if (sharpJobs.length === 0) return;
    let cancelled = false;
    const clips =
      mode === "split"
        ? [[0, split * box.w], [split * box.w, box.w - split * box.w]]
        : mode === "side"
          ? [[0, paneW], [paneW, paneW]]
          : [[0, box.w]];
    const timer = setTimeout(async () => {
      for (const job of sharpJobs) {
        let bitmap: ImageBitmap;
        try {
          bitmap = await createImageBitmap(job.source.full, job.sx, job.sy, job.sw, job.sh);
        } catch {
          continue;
        }
        if (cancelled) return bitmap.close();
        const index = mode === "single" ? 0 : job.source === before ? 0 : 1;
        const [clipX, clipW] = clips[index];
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.beginPath();
        ctx.rect(clipX, 0, clipW, box.h);
        ctx.clip();
        ctx.imageSmoothingEnabled = job.smooth;
        ctx.drawImage(bitmap, job.dx, job.dy, job.dw, job.dh);
        ctx.restore();
        bitmap.close();
      }
    }, 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [before, after, box, mode, scale, pan, split, peek, paneW]);

  const onWheel = (e: React.WheelEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    let x = e.clientX - rect.left;
    if (mode === "side") x = x % paneW;
    zoomTo(
      zoom * Math.exp(-e.deltaY * 0.0015),
      x - paneW / 2,
      e.clientY - rect.top - box.h / 2,
    );
  };

  const onPointerDown = (e: React.PointerEvent, kind: "pan" | "split") => {
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {}
    drag.current = { kind, x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    if (drag.current.kind === "split") {
      const rect = ref.current!.getBoundingClientRect();
      setSplit(Math.min(Math.max((e.clientX - rect.left) / rect.width, 0.02), 0.98));
      return;
    }
    const dx = e.clientX - drag.current.x;
    const dy = e.clientY - drag.current.y;
    drag.current = { ...drag.current, x: e.clientX, y: e.clientY };
    setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
  };
  const onPointerUp = () => (drag.current = null);

  const chip = "absolute top-3 z-10 rounded-lg px-2.5 py-1 text-xs font-semibold";
  const beforeChip = `${chip} bg-base-300/90 text-base-content`;
  const afterChip = `${chip} bg-secondary text-secondary-content`;

  return (
    <div
      ref={ref}
      className="absolute inset-0 cursor-grab overflow-hidden active:cursor-grabbing"
      onWheel={onWheel}
      onPointerDown={(e) => onPointerDown(e, "pan")}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (fit) zoomTo(zoom > 1 ? 1 : 1 / fit);
      }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />

      {!after && !failed && (
        <p className="absolute inset-0 flex items-center justify-center text-sm text-base-content/55">
          Loading the result…
        </p>
      )}
      {failed && (
        <p className="absolute inset-0 flex items-center justify-center px-10 text-center text-sm text-base-content/70">
          The result was saved, but it is too large to preview here. Use Show in
          folder to open it.
        </p>
      )}

      {after && mode === "split" && (
        <>
          <div
            className="absolute inset-y-0 z-20 -ml-4 flex w-8 cursor-ew-resize justify-center"
            style={{ left: `${split * 100}%` }}
            onPointerDown={(e) => onPointerDown(e, "split")}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          >
            <div className="h-full w-0.5 bg-white/90" />
            <div className="absolute top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-base-300 text-xs text-white">
              ‹›
            </div>
          </div>
          <span className={`${beforeChip} left-3`}>Original</span>
          <span className={`${afterChip} right-3`}>Upscaled</span>
        </>
      )}
      {after && mode === "side" && (
        <>
          <div className="absolute inset-y-0 left-1/2 w-px bg-neutral/60" />
          <span className={`${beforeChip} left-3`}>Original</span>
          <span className={`${afterChip} right-3`}>Upscaled</span>
        </>
      )}
      {after && mode === "single" && (
        <span className={`${peek ? beforeChip : afterChip} right-3`}>
          {peek ? "Original" : "Upscaled"}
        </span>
      )}

      {/* VIEW BAR */}
      <div
        className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 cursor-default items-center gap-2 rounded-2xl border border-neutral/60 bg-base-300/95 p-1.5 shadow-xl"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <Segmented<Mode>
          value={mode}
          onChange={changeMode}
          className="border-0 bg-transparent p-0"
          options={[
            { value: "split", label: "Split" },
            { value: "side", label: "Side by side" },
            { value: "single", label: "Single" },
          ]}
        />
        <div className="h-6 w-px bg-neutral/70" />
        <button
          className="h-9 rounded-lg px-2.5 text-sm text-base-content/70 hover:text-base-content"
          onClick={() => zoomTo(1)}
        >
          Fit
        </button>
        {[1, 2].map((level) => (
          <button
            key={level}
            className="h-9 rounded-lg px-2.5 text-sm text-base-content/70 hover:text-base-content"
            onClick={() => fit && zoomTo(level / fit)}
          >
            {level * 100}%
          </button>
        ))}
        <span className="w-14 text-center text-xs tabular-nums text-base-content/55">
          {percent}%
        </span>
        {after && (
          <span className="whitespace-nowrap pr-2 text-xs tabular-nums text-base-content/45">
            {after.w} × {after.h}
          </span>
        )}
        {mode === "single" && (
          <button
            aria-label="Hold to show the original"
            className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm text-accent"
            onPointerDown={() => setPeek(true)}
            onPointerUp={() => setPeek(false)}
            onPointerLeave={() => setPeek(false)}
          >
            <Eye className="h-4 w-4" /> Hold
          </button>
        )}
      </div>
    </div>
  );
};

export default CompareViewer;

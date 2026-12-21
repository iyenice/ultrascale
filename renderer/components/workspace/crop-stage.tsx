import React, { useEffect, useRef, useState } from "react";
import { Crop, QueueItem } from "@/atoms/queue-atom";
import { sanitizePath } from "@common/sanitize-path";
import { updateItem } from "./runner";

/** Shows the selected image and, in crop mode, lets the user drag out a region. */
const CropStage = ({ item, cropping }: { item: QueueItem; cropping: boolean }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [draft, setDraft] = useState<Crop | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setBox({ w: entry.contentRect.width, h: entry.contentRect.height }),
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  const iw = item.width ?? 0;
  const ih = item.height ?? 0;
  const fit = iw && box.w ? Math.min(box.w / iw, box.h / ih) : 0;
  const rect = {
    w: iw * fit,
    h: ih * fit,
    left: (box.w - iw * fit) / 2,
    top: (box.h - ih * fit) / 2,
  };
  const shown = draft ?? item.crop ?? null;

  const point = (e: React.PointerEvent) => {
    const bounds = ref.current!.getBoundingClientRect();
    return {
      x: Math.min(Math.max((e.clientX - bounds.left - rect.left) / rect.w, 0), 1),
      y: Math.min(Math.max((e.clientY - bounds.top - rect.top) / rect.h, 0), 1),
    };
  };

  return (
    <div
      ref={ref}
      className={`absolute inset-0 ${cropping ? "cursor-crosshair" : ""}`}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (!cropping || !fit) return;
        try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {}
        start.current = point(e);
        setDraft({ ...start.current, w: 0, h: 0 });
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const p = point(e);
        setDraft({
          x: Math.min(p.x, start.current.x),
          y: Math.min(p.y, start.current.y),
          w: Math.abs(p.x - start.current.x),
          h: Math.abs(p.y - start.current.y),
        });
      }}
      onPointerUp={() => {
        if (!start.current) return;
        start.current = null;
        if (draft && draft.w * iw >= 16 && draft.h * ih >= 16) {
          updateItem(item.id, { crop: draft });
        }
        setDraft(null);
      }}
    >
      <img
        src={"file:///" + sanitizePath(item.view ?? item.path)}
        alt=""
        draggable={false}
        className="pointer-events-none h-full w-full select-none object-contain"
        onLoad={(e) =>
          updateItem(item.id, {
            width: e.currentTarget.naturalWidth,
            height: e.currentTarget.naturalHeight,
          })
        }
      />
      {shown && fit > 0 && (
        <div
          className="pointer-events-none absolute overflow-hidden"
          style={{ left: rect.left, top: rect.top, width: rect.w, height: rect.h }}
        >
          <div
            className="absolute border-2 border-secondary shadow-[0_0_0_9999px_rgba(5,8,12,0.65)]"
            style={{
              left: `${shown.x * 100}%`,
              top: `${shown.y * 100}%`,
              width: `${shown.w * 100}%`,
              height: `${shown.h * 100}%`,
            }}
          >
            <span className="absolute left-1 top-1 rounded bg-base-300/90 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums">
              {Math.round(shown.w * iw)} × {Math.round(shown.h * ih)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

export default CropStage;

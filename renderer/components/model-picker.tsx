import React, { useEffect, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Check, ChevronDown, X } from "lucide-react";
import { MODELS } from "@common/models-list";
import { activeTabAtom, selectedModelIdAtom } from "@/atoms/user-settings-atom";
import { customModelIdsAtom } from "@/atoms/models-list-atom";
import { modelName, modelDescription } from "@common/model-text";
import { cn } from "@/lib/utils";
import { ModelThumb } from "./models-page";
import { ENGINE_MODELS, enginesAtom } from "@/atoms/queue-atom";

const ModelPicker = () => {
  const [selected, setSelected] = useAtom(selectedModelIdAtom);
  const customIds = useAtomValue(customModelIdsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const [open, setOpen] = useState(false);
  const engines = useAtomValue(enginesAtom);
  const engineIds = Object.keys(ENGINE_MODELS).filter(
    (id) => engines?.engines.find((e) => `engine:${e.id}` === id)?.installed,
  );
  const engineModel = ENGINE_MODELS[selected];

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const builtin = selected in MODELS;
  const pick = (id: string) => {
    setSelected(id);
    setOpen(false);
  };
  const card = (active: boolean) =>
    cn(
      "flex flex-col overflow-hidden rounded-xl border bg-base-100 text-left transition-colors",
      active ? "border-secondary" : "border-neutral/60 hover:border-base-content/30",
    );

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-3 rounded-xl border border-neutral/70 bg-base-100 p-2 pr-3 text-left transition-colors hover:border-base-content/30"
      >
        {builtin ? (
          <ModelThumb id={selected} className="h-11 w-16 shrink-0 rounded-lg" />
        ) : (
          <div className="flex h-11 w-16 shrink-0 items-center justify-center rounded-lg bg-base-200 font-display text-xs font-semibold text-accent">
            4×
          </div>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">
            {builtin
              ? modelName(selected)
              : (engineModel?.name ?? selected)}
          </span>
          <span className="block truncate text-xs text-base-content/55">
            {builtin
              ? modelDescription(selected)
              : (engineModel?.note ?? "Downloaded model")}
          </span>
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-base-content/50" />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-8 backdrop-blur-sm"
          onClick={() => setOpen(false)}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Choose a model"
            className="flex max-h-full w-full max-w-4xl flex-col rounded-2xl border border-neutral/60 bg-base-300 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4">
              <h2 className="font-display text-lg font-bold">Choose a model</h2>
              <button
                aria-label="Close"
                onClick={() => setOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-base-content/60 hover:bg-base-100 hover:text-base-content"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 overflow-y-auto px-6 pb-6">
              <div className="grid grid-cols-3 gap-3">
                {Object.keys(MODELS).map((id) => (
                  <button key={id} className={card(selected === id)} onClick={() => pick(id)}>
                    <ModelThumb id={id} className="h-28 w-full" />
                    <div className="flex flex-col gap-1 p-3">
                      <span className="flex items-center justify-between gap-2 text-sm font-semibold">
                        {modelName(id)}
                        {selected === id && <Check className="h-4 w-4 text-accent" />}
                      </span>
                      <span className="text-xs leading-relaxed text-base-content/55">
                        {modelDescription(id)}
                      </span>
                    </div>
                  </button>
                ))}
                {engineIds.map((id) => (
                  <button key={id} className={card(selected === id)} onClick={() => pick(id)}>
                    <div className="flex flex-col gap-1 p-3">
                      <span className="flex items-center justify-between gap-2 text-sm font-semibold">
                        {ENGINE_MODELS[id].name}
                        {selected === id && <Check className="h-4 w-4 shrink-0 text-accent" />}
                      </span>
                      <span className="text-xs text-base-content/55">
                        {ENGINE_MODELS[id].note} Separate engine.
                      </span>
                    </div>
                  </button>
                ))}
                {customIds.map((id) => (
                  <button key={id} className={card(selected === id)} onClick={() => pick(id)}>
                    <div className="flex flex-col gap-1 p-3">
                      <span className="flex items-center justify-between gap-2 break-all text-sm font-semibold">
                        {id}
                        {selected === id && <Check className="h-4 w-4 shrink-0 text-accent" />}
                      </span>
                      <span className="text-xs text-base-content/55">Downloaded model</span>
                    </div>
                  </button>
                ))}
              </div>
              <button
                className="mt-4 text-sm text-accent hover:underline"
                onClick={() => {
                  setOpen(false);
                  setActiveTab("models");
                }}
              >
                Download more models
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default ModelPicker;

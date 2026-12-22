import React, { createContext, useContext, useId } from "react";
import { cn } from "@/lib/utils";

/** Names the field inside a Row for screen readers. */
const RowName = createContext<string | undefined>(undefined);
export const useRowName = () => useContext(RowName);

export const Toggle = ({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) => (
  <input
    type="checkbox"
    className="toggle toggle-secondary shrink-0"
    aria-labelledby={useRowName()}
    checked={!!checked}
    onChange={(e) => onChange(e.target.checked)}
  />
);

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  disabled,
  className,
}: {
  options: { value: T; label: string }[];
  value: T | string;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "inline-flex rounded-xl border border-neutral/70 bg-base-200 p-1",
        disabled && "opacity-50",
        className,
      )}
    >
      {options.map((option) => (
        <button
          key={option.value}
          disabled={disabled}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-9 min-w-[3.25rem] flex-auto whitespace-nowrap rounded-lg px-3 text-sm transition-colors",
            value === option.value
              ? "bg-secondary font-semibold text-secondary-content"
              : "text-base-content/60 hover:text-base-content",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export const Card = ({
  title,
  children,
  className,
}: {
  title?: string;
  children: React.ReactNode;
  className?: string;
}) => (
  <section className={cn("flex flex-col gap-3", className)}>
    {title && (
      <h2 className="font-display text-sm font-semibold text-base-content/60">
        {title}
      </h2>
    )}
    <div className="divide-y divide-neutral/50 rounded-2xl border border-neutral/60 bg-base-100">
      {children}
    </div>
  </section>
);

export const Row = ({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: React.ReactNode;
}) => {
  const id = useId();
  return (
  <div className="flex min-h-[64px] items-center justify-between gap-6 px-5 py-3.5">
    <div className="min-w-0">
      <p id={id} className="text-sm font-medium">{title}</p>
      {description && (
        <p className="mt-0.5 text-xs leading-relaxed text-base-content/55">
          {description}
        </p>
      )}
    </div>
    <div className="flex shrink-0 items-center gap-2">
      <RowName.Provider value={id}>{children}</RowName.Provider>
    </div>
  </div>
  );
};

export const GhostButton = ({
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button
    {...props}
    className={cn(
      "inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-neutral/70 bg-base-200 px-3.5 text-sm font-medium text-base-content transition-colors hover:border-base-content/30 disabled:opacity-40",
      className,
    )}
  />
);

export const PrimaryButton = ({
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button
    {...props}
    className={cn(
      "inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-secondary px-3.5 text-sm font-semibold text-secondary-content transition-opacity hover:opacity-90 disabled:opacity-40",
      className,
    )}
  />
);

export const fieldClass =
  "h-9 rounded-lg border border-neutral/70 bg-base-200 px-3 text-sm text-base-content outline-none focus:border-secondary";

/** An input or select that takes its name from its Row. */
export const Field = (props: React.InputHTMLAttributes<HTMLInputElement>) => (
  <input aria-labelledby={useRowName()} {...props} />
);
export const Choice = (props: React.SelectHTMLAttributes<HTMLSelectElement>) => (
  <select aria-labelledby={useRowName()} {...props} />
);

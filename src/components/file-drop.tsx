"use client";

import { FileIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { hintClass } from "./input";

/*
 * FileDrop. One file, chosen with a click, the keyboard, or by dropping it. The real file input lies
 * over the whole area (invisible), so the browser does the work: Tab reaches it, Enter and Space open
 * the picker, and dropping works without extra code. The area shows hover, focus, a file held over it,
 * and the chosen file.
 */

export interface FileDropProps {
  label: string;
  hint?: ReactNode;
  /** File types to offer, e.g. ".csv,.xlsx". Only a filter in the picker: check the file itself too. */
  accept?: string;
  /** The chosen file's name. */
  fileName?: string | null;
  onFile: (file: File) => void;
  disabled?: boolean;
  className?: string;
}

export function FileDrop({ label, hint, accept, fileName, onFile, disabled, className }: FileDropProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div className={cn("flex w-full min-w-0 flex-col gap-1.5", className)}>
      <div
        data-over={over || undefined}
        data-disabled={disabled || undefined}
        className={cn(
          "relative flex min-h-28 flex-col items-center justify-center gap-2 rounded-card border-stroke border-dashed border-border-control bg-surface px-4 py-5 text-center",
          "transition-[background-color,border-color] duration-instant ease-hover hover:bg-hover",
          "has-focus-visible:field-focus",
          "data-over:border-ink data-over:bg-hover data-disabled:bg-sunken data-disabled:text-ink-disabled",
        )}
      >
        <span aria-hidden className="text-ink-3">{fileName ? <FileIcon size={20} /> : <UploadSimpleIcon size={20} />}</span>
        <label htmlFor={id} className="max-w-full truncate text-control font-control">{fileName ?? label}</label>
        {fileName && <span className="text-caption text-ink-3">Choose another file</span>}
        <input
          ref={input}
          id={id}
          type="file"
          accept={accept}
          disabled={disabled}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          onDragEnter={() => setOver(true)}
          onDragLeave={() => setOver(false)}
          onDrop={() => setOver(false)}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFile(file);
            e.target.value = ""; // choosing the same file again, after correcting it, counts
          }}
        />
      </div>
      {hint && <p id={`${id}-hint`} className={cn(hintClass, "m-0")}>{hint}</p>}
    </div>
  );
}

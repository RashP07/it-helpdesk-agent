"use client";

import type { ReactNode } from "react";
import { IconContext } from "@phosphor-icons/react";
import { MotionConfig } from "motion/react";
import { ToastProvider, TooltipProvider } from "@/components";
import { settle } from "@/lib/motion";

/** Caret's four root providers (see https://caretui.rashmitaparmanik.com/docs/installation). */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={settle}>
      <IconContext.Provider value={{ size: 16, weight: "regular" }}>
        <TooltipProvider>
          <ToastProvider>{children}</ToastProvider>
        </TooltipProvider>
      </IconContext.Provider>
    </MotionConfig>
  );
}

"use client";

import { useEffect } from "react";
import { markUpdatesRead } from "./actions";

/** Once someone has opened their updates, they stop counting as new in the sidebar. */
export function MarkRead() {
  useEffect(() => {
    void markUpdatesRead();
  }, []);
  return null;
}

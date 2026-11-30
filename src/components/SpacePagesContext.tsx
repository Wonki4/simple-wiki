"use client";

import { createContext, type ReactNode } from "react";
import type { LinkPage } from "@/lib/wiki-link-completion";

export const SpacePagesContext = createContext<{ pages: LinkPage[]; wikiSlugs: string[]; spaces: { key: string; name: string }[] }>({ pages: [], wikiSlugs: [], spaces: [] });

export function SpacePagesProvider({ pages, wikiSlugs, spaces, children }: { pages: LinkPage[]; wikiSlugs: string[]; spaces: { key: string; name: string }[]; children: ReactNode }) {
  return <SpacePagesContext.Provider value={{ pages, wikiSlugs, spaces }}>{children}</SpacePagesContext.Provider>;
}

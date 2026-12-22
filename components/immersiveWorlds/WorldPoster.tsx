import React from 'react';
import { isWorldId, worldPreview } from './worldCatalog';

/** The browser picks one still before requesting it. Narrow shots come from
 * the same portrait camera used by the live engine on the cover screen. */
export function WorldPoster({ id, className }: { id?: string; className?: string }) {
  if (!isWorldId(id)) return null;
  const base = import.meta.env.BASE_URL;
  return (
    <picture className={className}>
      <source media="(max-aspect-ratio: 3/4)" srcSet={base + worldPreview(id, true)} />
      <img className="absolute inset-0 h-full w-full object-cover" src={base + worldPreview(id)}
        fetchPriority="high" alt="" decoding="async" />
    </picture>
  );
}

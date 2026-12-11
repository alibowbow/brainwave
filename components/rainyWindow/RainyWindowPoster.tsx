import React from 'react';
import { WorldPoster } from '../immersiveWorlds/WorldPoster';

export const RainyWindowPoster = () => <WorldPoster id="focus" />;

export const RainyWindowFallback: React.FC = () => (
  <div className="absolute inset-0 overflow-hidden bg-[#050a14]">
    <RainyWindowPoster />
  </div>
);

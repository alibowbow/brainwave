import React from 'react';
import { WorldPoster } from '../immersiveWorlds/WorldPoster';

export const OilSeaPoster = () => <WorldPoster id="amb:ocean_shore" />;

export const OilSeaFallback: React.FC = () => (
  <div className="absolute inset-0 overflow-hidden bg-[#1a4656]">
    <OilSeaPoster />
  </div>
);

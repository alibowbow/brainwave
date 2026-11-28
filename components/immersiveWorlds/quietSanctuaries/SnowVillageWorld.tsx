import React from 'react';
import { SanctuaryHost } from './SanctuaryEngine';
import SanctuaryView from './SanctuaryView';
import { buildSnowVillage } from './snowVillage';
import type { SanctuaryProps } from './worldTypes';
const host = new SanctuaryHost('snow-village', buildSnowVillage);
export default function SnowVillageWorld(props: SanctuaryProps) {
  return <SanctuaryView {...props} host={host} label="눈 내리는 밤 — 처마 아래에서 바라보는 마을의 눈길, 성에 낀 창 너머 따뜻한 방과 등불 빛이 눈 위에 번지고 굴뚝 연기가 피어올라요. 난간 위 눈을 가볍게 쓸어 보세요." />;
}

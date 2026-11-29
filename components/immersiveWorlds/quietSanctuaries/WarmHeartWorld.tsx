import React from 'react';
import { SanctuaryHost } from './SanctuaryEngine';
import SanctuaryView from './SanctuaryView';
import { buildWarmHeart } from './warmHeart';
import type { SanctuaryProps } from './worldTypes';
const host = new SanctuaryHost('warm-heart', buildWarmHeart);
export default function WarmHeartWorld(props: SanctuaryProps) {
  return <SanctuaryView {...props} host={host} label="포근한 심장 — 빛이 비쳐 드는 얇은 막이 겹겹이 아치를 이루고, 촉촉한 바닥의 부드러운 주름이 가운데 꽃봉오리 속 심장으로 이어지는 고요한 쉼터. 심장은 천천히 뛰며 은은하게 빛나요. 가까운 막을 가볍게 만져 보세요." />;
}

import { CozyWorld } from './CozyWorld';
import type { CozyWorldProps } from './contracts';
import { sleepRoomWorldSteps } from './sleepRoom';

/** A reclined bedroom, composed separately for wide and narrow displays. */
export default function SleepRoomWorld(props: CozyWorldProps) {
  return <CozyWorld {...props} id="sleep_prep" factory={sleepRoomWorldSteps} />;
}

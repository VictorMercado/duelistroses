import { useExodiaStore } from './exodiaStore';
import { useFusionStore } from './fusionStore';
import { useRitualStore } from './ritualStore';
import { useStageStore } from './stageStore';
import { useActivationStore } from './activationStore';
import { useCameraFocus } from './cameraFocus';

/**
 * Whether an announcement is playing: a fusion in front of the camera, a
 * ritual or Exodia rising, the battle overlay, a banner, a card's popup, or
 * the camera closing in on something (see cameraFocus).
 * While one plays the camera holds still and the board takes no touches, so
 * it stays centred and in full view, and no tap ever cuts one short.
 */
export function useAnnouncing(): boolean {
  const fusion = useFusionStore((s) => s.queue.length > 0);
  const exodia = useExodiaStore((s) => s.stage !== 'idle');
  const ritual = useRitualStore((s) => s.hidden.length > 0);
  const stage = useStageStore((s) => s.battle !== null || s.banner !== null);
  const popup = useActivationStore((s) => s.queue.length > 0);
  const focus = useCameraFocus((s) => s.active);
  return fusion || exodia || ritual || stage || popup || focus;
}

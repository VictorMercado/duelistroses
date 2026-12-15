import { create } from 'zustand';

/** A point on the board the camera closes in on, in world space, and how close: a share of the distance it stood at. */
export interface CameraTarget { x: number; y: number; z: number; zoom: number; }

interface CameraFocusState {
  /** Where the camera is drawn in to now; null lets it go back to where it was. */
  focus: CameraTarget | null;
  /** True from the moment it starts closing in until it is back where it was: the camera is not the player's meanwhile. */
  active: boolean;
}

/**
 * A board effect asking the camera to close in on something (a deck leader
 * dragged into the shadow realm): App's CameraFocus eases the camera there,
 * centred on it, and back to where the player had it once it is released.
 */
export const useCameraFocus = create<CameraFocusState>(() => ({ focus: null, active: false }));

export const focusCamera = (target: CameraTarget) => useCameraFocus.setState({ focus: target, active: true });
export const releaseCamera = () => useCameraFocus.setState({ focus: null });

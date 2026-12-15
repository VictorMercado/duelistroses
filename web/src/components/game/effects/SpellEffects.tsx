import type { EffectProps } from "./types";
import DarknessApproaches from "./DarknessApproaches";
import DarkPiercingLight from "./DarkPiercingLight";
import StopDefense from "./StopDefense";
import InexperiencedSpy from "./InexperiencedSpy";
import Earthshaker from "./Earthshaker";
import CreatureSwap from "./CreatureSwap";
import ShieldAndSword from "./ShieldAndSword";
import Cleanse from "./Cleanse";
import MagicDrain from "./MagicDrain";
import SolomonsLawbook from "./SolomonsLawbook";
import EyeOfTruth from "./EyeOfTruth";
import MonsterRecovery from "./MonsterRecovery";
import Shift from "./Shift";
import LabyrinthWall from "./LabyrinthWall";
import MagicalLabyrinth from "./MagicalLabyrinth";
import CallOfTheHaunted from "./CallOfTheHaunted";

/**
 * Every spell effect animation, mounted once on the board (see GameBoard).
 * Add each new effect as one line below: <Name {...props} /> (or only the props it needs).
 * Keep this file to imports and mounts; each effect lives in its own file in this folder.
 */
export default function SpellEffects(props: EffectProps) {
  return (
    <>
      <DarknessApproaches {...props} />
      <DarkPiercingLight {...props} />
      <StopDefense {...props} />
      <InexperiencedSpy {...props} />
      <Earthshaker {...props} />
      <CreatureSwap {...props} />
      <ShieldAndSword {...props} />
      <Cleanse {...props} />
      <MagicDrain {...props} />
      <SolomonsLawbook {...props} />
      <EyeOfTruth {...props} />
      <MonsterRecovery {...props} />
      <Shift {...props} />
      <LabyrinthWall {...props} />
      <MagicalLabyrinth {...props} />
      <CallOfTheHaunted {...props} />
    </>
  );
}

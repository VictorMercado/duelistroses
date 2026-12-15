import type { EffectProps } from "./types";
import MonsterTeleport from "./MonsterTeleport";
import CaratPull from "./CaratPull";
import MoveTerrain from "./MoveTerrain";
import ReturnToHand from "./ReturnToHand";
import PositionShift from "./PositionShift";
import Mimicry from "./Mimicry";
import TransformEvolve from "./TransformEvolve";
import CamouflageHide from "./CamouflageHide";
import JigenCrack from "./JigenCrack";
import JigenBlast from "./JigenBlast";
import BanishRift from "./BanishRift";
import RelinquishedAbsorb from "./RelinquishedAbsorb";
import SouleaterDrain from "./SouleaterDrain";
import WeakenDrain from "./WeakenDrain";
import UnbindChains from "./UnbindChains";
import HourglassRally from "./HourglassRally";
import StarMotes from "./StarMotes";
import MachineKingBoost from "./MachineKingBoost";
import RevealScan from "./RevealScan";
import DiscardHands from "./DiscardHands";
import MonsterSummon from "./MonsterSummon";
import ValkyrionUnfuse from "./ValkyrionUnfuse";
import GoddessWhim from "./GoddessWhim";
import BlastOnDestroy from "./BlastOnDestroy";
import BreakLabyrinth from "./BreakLabyrinth";
import ZombieMist from "./ZombieMist";

/**
 * Every monster effect animation, mounted once on the board (see GameBoard).
 * Add each new effect as one line below: <Name {...props} /> (or only the props it needs).
 * Keep this file to imports and mounts; each effect lives in its own file in this folder.
 */
export default function MonsterEffects(props: EffectProps) {
  return (
    <>
      <MonsterTeleport {...props} />
      <CaratPull {...props} />
      <MoveTerrain {...props} />
      <ReturnToHand {...props} />
      <PositionShift {...props} />
      <Mimicry {...props} />
      <TransformEvolve {...props} />
      <CamouflageHide {...props} />
      <JigenCrack {...props} />
      <JigenBlast {...props} />
      <BanishRift {...props} />
      <RelinquishedAbsorb {...props} />
      <SouleaterDrain {...props} />
      <WeakenDrain {...props} />
      <UnbindChains {...props} />
      <HourglassRally {...props} />
      <StarMotes {...props} />
      <MachineKingBoost {...props} />
      <RevealScan {...props} />
      <DiscardHands {...props} />
      <MonsterSummon {...props} />
      <ValkyrionUnfuse {...props} />
      <GoddessWhim {...props} />
      <BlastOnDestroy {...props} />
      <BreakLabyrinth {...props} />
      <ZombieMist {...props} />
    </>
  );
}

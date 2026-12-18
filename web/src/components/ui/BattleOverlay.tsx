import { useEffect, useMemo, useRef, useState } from "react";
import { animNow } from "@/game/pace";
import CardFace from "./CardFace";
import { ASSET_URL, SEAT_COLORS } from "@/const";
import { ROSE_EMBLEM, useSeatRose } from "@/game/rose";
import { cardArt, catalogCard } from "@/game/catalog";
import { HURT_LEAD, TEAR_AT, hearBlow, hearDestroyed } from "@/game/destruction";
import { finishBattle, inflictBattleDamage, useStageStore, type BattleAnnouncement, type BattleFighter } from "@/stores/stageStore";

// Timeline (seconds), matching Destructions.tsx inside the announcement.
const ANNOUNCE_HOLD = 0.7;
const SPIN_START = ANNOUNCE_HOLD + HURT_LEAD; // 1.15s
const SPIN_END = SPIN_START + TEAR_AT;        // 1.70s (pixels begin ripping while spinning)
const RIP_TAIL = 1.65;                        // spinning card shreds pixel-by-pixel & red LP text lingers
const NO_DEATH_TAIL = 0.95;
const TURNS = 0.85;                           // wind-up turns before pixels start peeling
const BASE_ANGLE = 2 * Math.PI * TURNS;
const OMEGA = (4 * Math.PI * TURNS) / TEAR_AT; // continuous angular velocity (rad/s) carried through the rip
const DAMAGE_DELAY_AFTER_TEAR = 0.45;          // red LP text pops in mid-shred
const CHIP_LIFE = 0.75;
const COLS = 22;
const ROWS = 30;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function hash(n: number) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

interface Chip {
  col: number;
  row: number;
  hx: number; // [-0.5 .. 0.5] of card width
  hy: number; // [-0.5 .. 0.5] of card height (y down)
  side: number;
  edge: number;
  delay: number;
  vx: number;
  vy: number;
  spin: number;
}

function makeChips(seed: number): Chip[] {
  const out: Chip[] = [];
  const tearX = (y: number) => 0.065 * Math.sin(y * 18 + seed * 7) + 0.03 * Math.sin(y * 49 + seed * 3);
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const i = row * COLS + col;
      const hx = -0.5 + (col + 0.5) / COLS;
      const hy = -0.5 + (row + 0.5) / ROWS;
      const r = (k: number) => hash(i * 13.37 + k * 7.1 + seed);
      const dx = hx - tearX(hy);
      const d = Math.abs(dx);
      const side = dx < 0 ? -1 : 1;
      const edge = d < (1.6 / COLS) ? 1 : 0;
      // Outer corners and the jagged centerline peel off first while the inner core keeps spinning.
      const rad = Math.hypot(hx, hy);
      const delay = Math.max(0.01, (0.72 - rad) * 0.7 + d * 0.5 + r(1) * 0.24);
      const speed = 0.4 + r(2) * 0.75;
      // Radial burst + tangential fling in the direction of the clockwise spin (-hy, +hx).
      const tang = 0.55;
      out.push({
        col,
        row,
        hx,
        hy,
        side,
        edge,
        delay,
        vx: side * speed - hy * tang + (r(3) - 0.5) * 0.28,
        vy: hy * 0.6 + hx * tang + (r(4) - 0.5) * 0.45,
        spin: 4 + r(6) * 9,
      });
    }
  }
  return out;
}

// Canvas backing size; the card occupies the middle 1/2.4 of it so chips have room to fly out.
const CANVAS_W = 360;
const CANVAS_H = 520;
const CARD_W = (CANVAS_W / 2.4) * 1.08; // matches the 1.08 scale at TEAR_AT
const CARD_H = (CANVAS_H / 2.4) * 1.08;

const loadImage = (src: string) => new Promise<HTMLImageElement | null>((resolve) => {
  const img = new Image();
  img.decoding = "async";
  img.src = src;
  img.decode().then(() => resolve(img), () => resolve(null));
});

/**
 * Composites frame + art once into a card-sized offscreen canvas, so each chip samples a tiny
 * pre-decoded sprite instead of the full-size source images every frame.
 */
async function buildSprite(num: number): Promise<HTMLCanvasElement | null> {
  const mystery = !catalogCard(num);
  const info = cardArt(num);
  const [tpl, art] = await Promise.all([
    loadImage(mystery ? `${ASSET_URL}/cards/mysteryCard.png` : info.templateSmall),
    mystery ? Promise.resolve(null) : loadImage(info.art),
  ]);
  if (!tpl && !art) return null;
  const sprite = document.createElement("canvas");
  sprite.width = Math.round(CARD_W);
  sprite.height = Math.round(CARD_H);
  const g = sprite.getContext("2d");
  if (!g) return null;
  const { width: w, height: h } = sprite;
  g.fillStyle = "#513224";
  g.fillRect(0, 0, w, h);
  if (tpl) g.drawImage(tpl, 0, 0, w, h);
  if (art) g.drawImage(art, 0.022 * w, 0.016 * h, 0.956 * w, 0.714 * h);
  return sprite;
}

/**
 * Mounted for every fallen fighter as soon as the battle shows, so the sprite is built well before
 * the tear; it draws nothing until tearTimeRef goes non-negative, and stops once every chip is gone.
 */
function TearCanvas({ num, seed, tearTimeRef }: { num: number; seed: number; tearTimeRef: React.RefObject<number>; }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chips = useMemo(() => makeChips(seed), [seed]);

  useEffect(() => {
    let sprite: HTMLCanvasElement | null = null;
    let cancelled = false;
    void buildSprite(num).then((s) => { if (!cancelled) sprite = s; });

    let endT = 0;
    for (const c of chips) endT = Math.max(endT, c.delay + CHIP_LIFE);

    const cw = CARD_W;
    const ch = CARD_H;
    const cx = CANVAS_W / 2;
    const cy = CANVAS_H / 2;
    const cellW = cw / COLS + 0.9;
    const cellH = ch / ROWS + 0.9;
    const hw = cellW / 2;
    const hh = cellH / 2;

    let raf = 0;
    const draw = () => {
      const canvas = canvasRef.current;
      const t = tearTimeRef.current;
      const ctx = canvas?.getContext("2d");
      if (!ctx || t < 0) {
        raf = requestAnimationFrame(draw);
        return;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
      if (t >= endT) return; // every chip has burnt out: stop the loop

      const sw = sprite ? sprite.width / COLS : 0;
      const sh = sprite ? sprite.height / ROWS : 0;
      const edgeRamp = clamp01(t / 0.18);

      for (let i = 0; i < chips.length; i++) {
        const c = chips[i];
        const lt = Math.max(0, t - c.delay);
        const life = clamp01(lt / CHIP_LIFE);
        if (life >= 1) continue;
        const alpha = 1 - clamp01((life - 0.65) / 0.35);
        if (alpha <= 0.01) continue;
        const size = 1 - clamp01((life - 0.35) / 0.65);
        if (size <= 0.01) continue;

        // Still-attached pixels keep spinning continuously with the card; detached pixels
        // fly off from the exact angle & position they peeled away from.
        const attachT = lt > 0 ? c.delay : t;
        const theta = BASE_ANGLE + OMEGA * attachT;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const pull = Math.min(1, attachT / 0.35) * 0.03;
        const lx = (c.hx + c.side * pull) * cw;
        const ly = c.hy * ch;
        let px = cx + lx * cosT - ly * sinT;
        let py = cy + lx * sinT + ly * cosT;
        if (lt > 0) {
          const flight = (1 - Math.exp(-2.6 * lt)) / 2.6;
          const lvx = c.vx * cw;
          const lvy = c.vy * ch;
          px += (lvx * cosT - lvy * sinT) * flight;
          py += (lvx * sinT + lvy * cosT) * flight;
        }
        const angle = theta + c.spin * lt;
        const sx = size * (lt > 0.0001 ? Math.abs(Math.cos(c.spin * lt * 0.7)) * 0.8 + 0.2 : 1);
        const sy = size;
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        // translate · rotate · scale in one call, no save/restore.
        ctx.setTransform(ca * sx, sa * sx, -sa * sy, ca * sy, px, py);

        ctx.globalAlpha = alpha;
        if (sprite) {
          ctx.drawImage(sprite, c.col * sw, c.row * sh, sw, sh, -hw, -hh, cellW, cellH);
        } else {
          ctx.fillStyle = "#513224";
          ctx.fillRect(-hw, -hh, cellW, cellH);
        }

        // White-hot tear edge -> fiery orange ember -> dark char (only once detaching or along crack).
        if (c.edge > 0 && life < 0.85) {
          ctx.globalAlpha = alpha * edgeRamp * (1 - life) * 0.85;
          ctx.fillStyle = "#ffebbe";
          ctx.fillRect(-hw, -hh, cellW, cellH);
        }
        if (lt > 0) {
          ctx.globalAlpha = alpha * clamp01(life / 0.45) * 0.75;
          ctx.fillStyle = "#ff6b1e";
          ctx.fillRect(-hw, -hh, cellW, cellH);
          if (life > 0.45) {
            ctx.globalAlpha = alpha * clamp01((life - 0.45) / 0.55) * 0.72;
            ctx.fillStyle = "#1e0505";
            ctx.fillRect(-hw, -hh, cellW, cellH);
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [chips, num, tearTimeRef]);

  return (
    <canvas
      ref={canvasRef}
      width={CANVAS_W}
      height={CANVAS_H}
      className="pointer-events-none absolute left-1/2 top-1/2 h-[240%] w-[240%] -translate-x-1/2 -translate-y-1/2"
    />
  );
}

/** A deck leader as it stands on the board: its team's rose, framed in its seat's colour, with its card's artwork in the middle. */
function LeaderRose({ fighter, color }: { fighter: BattleFighter; color: string; }) {
  const art = catalogCard(fighter.num) ? cardArt(fighter.num).art : null;
  const rose = useSeatRose(fighter.seat);
  return (
    <div className="relative aspect-square w-full border-[6px]" style={{ borderColor: color, backgroundColor: `${color}40` }}>
      <img src={ROSE_EMBLEM[rose]} alt="" className="absolute inset-0 size-full object-contain" draggable={false} />
      {art && (
        <div className="absolute left-1/2 top-1/2 h-[57%] w-[53%] -translate-x-1/2 -translate-y-1/2 bg-[#120c08] p-[2%]">
          <img src={art} alt="" className="size-full object-cover" draggable={false} />
        </div>
      )}
      <div className="absolute -top-3 right-1 border border-white/25 bg-black/85 px-1.5 py-0.5 text-[11px] font-black tabular-nums sm:text-xs">
        <span className="text-red-400">LP </span>
        <span className="text-white">{fighter.stat}</span>
      </div>
    </div>
  );
}

function FighterSlot({
  fighter, role, seed, cardRef, haloRef, torn, tearTimeRef,
}: {
  fighter: BattleFighter;
  role: "attacker" | "defender";
  seed: number;
  cardRef: React.RefObject<HTMLDivElement | null>;
  haloRef: React.RefObject<HTMLDivElement | null>;
  torn: boolean;
  tearTimeRef: React.RefObject<number>;
}) {
  const color = SEAT_COLORS[fighter.seat] ?? "#ffffff";
  const def = fighter.num >= 0 ? catalogCard(fighter.num) : undefined;
  const isAttacker = role === "attacker";

  return (
    <div className="flex w-[9.6rem] flex-col items-center gap-2 sm:w-[13rem] lg:w-[14.5rem]">
      <div className="flex w-full items-center justify-between gap-1.5 text-xs font-bold uppercase tracking-wider sm:text-sm">
        <span
          className="shrink-0 px-2 py-0.5 text-black"
          style={{ backgroundColor: isAttacker ? color : "rgba(255,255,255,0.88)" }}
        >
          {isAttacker ? "⚔ Attacker" : fighter.leader ? "Deck Leader" : "Defender"}
        </span>
        <span className="truncate text-white/75">{fighter.who}</span>
      </div>

      <div className="relative aspect-[68/98] w-full">
        {/* Pulsing red halo as the losing card spins up before tearing. */}
        <div
          ref={haloRef}
          className="pointer-events-none absolute -inset-4 rounded-full bg-red-500/50 opacity-0 blur-xl will-change-[opacity]"
        />

        <div
          ref={cardRef}
          className={`relative size-full will-change-transform ${fighter.leader ? "flex items-center" : "border-2 bg-black/80"} ${torn ? "invisible" : ""}`}
          style={fighter.leader ? undefined : {
            borderColor: color,
            boxShadow: isAttacker ? `0 0 22px ${color}85` : `0 0 12px ${color}40`,
          }}
        >
          {fighter.leader ? <LeaderRose fighter={fighter} color={color} /> : <CardFace
            num={fighter.num}
            atk={fighter.atk}
            def={fighter.def}
            terrain={fighter.bonus}
            rarity={fighter.rarity}
            className="size-full"
          />}
          {!fighter.leader && (
            <div className="absolute right-1.5 top-1.5 border border-white/25 bg-black/85 px-1.5 py-0.5 text-[11px] font-black tabular-nums sm:text-xs">
              <span className={fighter.defense ? "text-sky-300" : "text-amber-300"}>
                {fighter.defense ? "DEF " : "ATK "}
              </span>
              <span className="text-white">{fighter.stat}</span>
            </div>
          )}
          {!fighter.leader && fighter.battleBonus && (
            <div
              className="absolute inset-x-1 bottom-2 flex items-center justify-center border border-amber-300/80 bg-amber-950/90 px-1.5 py-0.5 text-center text-[10px] font-black uppercase tracking-wider text-amber-200 shadow-[0_0_16px_rgba(251,191,36,0.75)] animate-pulse sm:text-xs"
            >
              {fighter.battleBonus.amount > 0 ? `+${fighter.battleBonus.amount}` : fighter.battleBonus.amount}
              {fighter.battleBonus.vs ? ` vs ${fighter.battleBonus.vs.toUpperCase()}` : ""}
            </div>
          )}
        </div>

        {fighter.fell && (
          <TearCanvas num={fighter.num} seed={seed} tearTimeRef={tearTimeRef} />
        )}
      </div>

      <p className="w-full truncate text-center text-xs font-bold text-white/90 sm:text-sm">
        {def?.name ?? (fighter.leader ? fighter.who : "Face-down")}
      </p>
    </div>
  );
}

function BattleScene({ battle }: { battle: BattleAnnouncement; }) {
  const attCardRef = useRef<HTMLDivElement | null>(null);
  const defCardRef = useRef<HTMLDivElement | null>(null);
  const attHaloRef = useRef<HTMLDivElement | null>(null);
  const defHaloRef = useRef<HTMLDivElement | null>(null);
  const tearTimeRef = useRef(-1);
  const [torn, setTorn] = useState(false);
  const [showDamage, setShowDamage] = useState(false);

  const anyFell = battle.attacker.fell || battle.defender.fell;
  const totalTime = anyFell ? SPIN_END + RIP_TAIL : SPIN_START + NO_DEATH_TAIL;

  useEffect(() => {
    if (reducedMotion()) {
      hearBlow();
      if (anyFell) hearDestroyed();
      setTorn(anyFell);
      setShowDamage(true);
      inflictBattleDamage();
      const id = setTimeout(() => finishBattle(battle.key), 1100);
      return () => clearTimeout(id);
    }

    // On the animations' clock, so it speeds up with them when the duel is behind (see game/pace).
    const start = animNow();
    let struck = false;
    let startedSpin = false;
    let didTear = false;
    let didDamage = false;
    let raf = 0;

    const animateCard = (el: HTMLDivElement | null, halo: HTMLDivElement | null, fell: boolean, recoils: boolean, t: number) => {
      if (!el) return;
      if (!fell) {
        if (recoils && t >= ANNOUNCE_HOLD && t < SPIN_START) {
          const k = 1 - (t - ANNOUNCE_HOLD) / HURT_LEAD;
          const dx = Math.sin(t * 95) * 8 * k;
          const dy = Math.cos(t * 77) * 5 * k;
          el.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
        } else {
          el.style.transform = "";
        }
        return;
      }

      if (t < ANNOUNCE_HOLD) {
        el.style.transform = "";
        if (halo) halo.style.opacity = "0";
        return;
      }
      if (t < SPIN_START) {
        const k = 1 - (t - ANNOUNCE_HOLD) / HURT_LEAD;
        const dx = Math.sin(t * 95) * 9 * k;
        const dy = Math.cos(t * 77) * 6 * k;
        el.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
        if (halo) halo.style.opacity = "0.25";
        return;
      }
      const spinElapsed = t - SPIN_START;
      if (spinElapsed < TEAR_AT) {
        const p = spinElapsed / TEAR_AT;
        const deg = 360 * TURNS * p * p;
        const shudder = clamp01((spinElapsed - (TEAR_AT - 0.3)) / 0.3) * 4;
        const dx = Math.sin(t * 110) * shudder;
        const dy = Math.cos(t * 89) * shudder;
        const scale = 1 + 0.08 * p;
        el.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) rotate(${deg.toFixed(1)}deg) scale(${scale.toFixed(3)})`;
        if (halo) {
          const pulse = 0.65 + 0.35 * Math.sin(spinElapsed * (12 + 28 * p));
          halo.style.opacity = (0.75 * clamp01(spinElapsed / 0.25) * pulse).toFixed(3);
        }
      } else if (halo) {
        const fade = 1 - clamp01((spinElapsed - TEAR_AT) / 0.85);
        halo.style.opacity = (0.65 * fade).toFixed(3);
      }
    };

    const tick = () => {
      const t = (animNow() - start) / 1000;

      if (t >= ANNOUNCE_HOLD && !struck) {
        struck = true;
        hearBlow();
      }
      if (anyFell && t >= SPIN_START && !startedSpin) {
        startedSpin = true;
        hearDestroyed();
      }
      if (anyFell && t >= SPIN_END) {
        tearTimeRef.current = t - SPIN_END;
        if (!didTear) {
          didTear = true;
          setTorn(true);
        }
      }
      const damageMoment = anyFell ? SPIN_END + DAMAGE_DELAY_AFTER_TEAR : SPIN_START;
      if (t >= damageMoment && !didDamage) {
        didDamage = true;
        setShowDamage(true);
        inflictBattleDamage();
      }

      const attRecoils = !anyFell && battle.damage?.seat === battle.attacker.seat;
      const defRecoils = !anyFell && battle.damage?.seat === battle.defender.seat;
      animateCard(attCardRef.current, attHaloRef.current, battle.attacker.fell, attRecoils, t);
      animateCard(defCardRef.current, defHaloRef.current, battle.defender.fell, defRecoils, t);

      if (t >= totalTime) {
        finishBattle(battle.key);
        return;
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [anyFell, battle, totalTime]);

  const terrainLabel = battle.terrain && battle.terrain !== "normal"
    ? battle.terrain.charAt(0).toUpperCase() + battle.terrain.slice(1)
    : null;

  return (
    <div
      className="pointer-events-none fixed inset-0 z-[58] flex items-center justify-center px-3 font-mono"
      role="status"
      aria-live="polite"
    >
      {/* The ground they fight on is the backdrop, darkened enough to read over. */}
      <div
        className="flex flex-col items-center gap-3.5 border border-white/25 bg-black bg-cover bg-center px-5 py-4 shadow-2xl sm:gap-4 sm:px-8 sm:py-6"
        style={{ backgroundImage: `radial-gradient(ellipse at center, rgba(0,0,0,0.35), rgba(0,0,0,0.8)), url(${terrainUrl(battle.terrain)})` }}
      >
        <div className="flex flex-col items-center gap-0.5">
          <p className="text-sm font-black uppercase tracking-[0.3em] text-yellow-300 sm:text-lg">
            {battle.defender.leader ? "Direct Attack" : "Battle"}
          </p>
          {terrainLabel && (
            <p className="text-[11px] uppercase tracking-wider text-white/55 sm:text-xs">
              Field · {terrainLabel}
            </p>
          )}
        </div>

        <div className="flex items-center gap-4 sm:gap-7">
          <FighterSlot
            fighter={battle.attacker}
            role="attacker"
            seed={battle.key * 7 + 1}
            cardRef={attCardRef}
            haloRef={attHaloRef}
            torn={torn && battle.attacker.fell}
            tearTimeRef={tearTimeRef}
          />
          <span className="text-2xl font-black text-yellow-400 sm:text-3xl">VS</span>
          <FighterSlot
            fighter={battle.defender}
            role="defender"
            seed={battle.key * 7 + 2}
            cardRef={defCardRef}
            haloRef={defHaloRef}
            torn={torn && battle.defender.fell}
            tearTimeRef={tearTimeRef}
          />
        </div>

        {/* Laid out from the start, hidden until the hit lands: showing it never moves the panel. */}
        <div className={`flex h-12 items-center justify-center border-t border-white/15 pt-2 sm:h-14 ${showDamage ? "" : "invisible"}`}>
          {battle.damage && battle.damage.amount > 0 ? (
            <div className="flex items-baseline gap-2.5">
              <span className="text-sm font-bold text-white/85 sm:text-base">{battle.damage.who}</span>
              <span
                className="text-2xl font-black tabular-nums text-red-500 sm:text-3xl"
                style={{ textShadow: "0 0 14px rgba(239,68,68,0.9), 0 2px 0 #000" }}
              >
                -{battle.damage.amount} LP
              </span>
            </div>
          ) : (
            <span className="text-xs font-bold uppercase tracking-wider text-white/55 sm:text-sm">
              {anyFell ? "No LP damage" : "Stalemate"}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** The flat picture of a terrain, as menus show it (the board builds some in 3D from other atlases). */
const terrainUrl = (terrain?: string) => `${ASSET_URL}/terrains/${terrain || "normal"}.png`;

/**
 * Announces a battle (monster against monster, or a direct attack that gets
 * through to a deck leader) while the field stays frozen in the background, runs the losing card's spin-and-tear destruction animation inside
 * the announcement, and displays + inflicts the red ATK/DEF difference.
 */
export default function BattleOverlay() {
  const battle = useStageStore((s) => s.battle);
  if (!battle) return null;
  return <BattleScene key={battle.key} battle={battle} />;
}

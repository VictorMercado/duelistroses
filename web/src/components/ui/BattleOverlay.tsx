import { useEffect, useMemo, useRef, useState } from "react";
import CardFace from "./CardFace";
import { ASSET_URL, ROSE_EMBLEMS, SEAT_COLORS } from "@/const";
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

function TearCanvas({ num, seed, tearTimeRef }: { num: number; seed: number; tearTimeRef: React.RefObject<number>; }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chips = useMemo(() => makeChips(seed), [seed]);
  const artInfo = cardArt(num);
  const mystery = !catalogCard(num);

  useEffect(() => {
    const tplImg = new Image();
    const artImg = new Image();
    tplImg.src = mystery ? `${ASSET_URL}/cards/mysteryCard.png` : artInfo.templateSmall;
    if (!mystery) artImg.src = artInfo.art;

    let raf = 0;
    const draw = () => {
      const canvas = canvasRef.current;
      const t = tearTimeRef.current;
      if (canvas && t >= 0) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);
          // Card occupies the middle 1/2.4 of the canvas so chips have room to fly out.
          const cw = (w / 2.4) * 1.08; // matches the 1.08 scale at TEAR_AT
          const ch = (h / 2.4) * 1.08;
          const cx = w / 2;
          const cy = h / 2;
          const cellW = cw / COLS + 0.9;
          const cellH = ch / ROWS + 0.9;
          const tplReady = tplImg.complete && tplImg.naturalWidth > 0;
          const artReady = !mystery && artImg.complete && artImg.naturalWidth > 0;

          for (let i = 0; i < chips.length; i++) {
            const c = chips[i];
            const lt = Math.max(0, t - c.delay);
            const life = clamp01(lt / CHIP_LIFE);
            if (life >= 1) continue;
            const alpha = 1 - clamp01((life - 0.65) / 0.35);
            if (alpha <= 0.01) continue;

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
            const size = 1 - clamp01((life - 0.35) / 0.65);
            const flipX = lt > 0.0001 ? Math.abs(Math.cos(c.spin * lt * 0.7)) * 0.8 + 0.2 : 1;

            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.translate(px, py);
            ctx.rotate(angle);
            ctx.scale(size * flipX, size);

            const u = (c.col + 0.5) / COLS;
            const v = (c.row + 0.5) / ROWS;
            const inArt = artReady && u >= 0.022 && u <= 0.978 && v >= 0.016 && v <= 0.73;
            if (inArt) {
              const au = (u - 0.022) / 0.956;
              const av = (v - 0.016) / 0.714;
              const sw = artImg.naturalWidth / COLS;
              const sh = artImg.naturalHeight / ROWS;
              ctx.drawImage(
                artImg,
                clamp01(au - 0.5 / COLS) * artImg.naturalWidth,
                clamp01(av - 0.5 / ROWS) * artImg.naturalHeight,
                sw, sh,
                -cellW / 2, -cellH / 2, cellW, cellH,
              );
            } else if (tplReady) {
              const sw = tplImg.naturalWidth / COLS;
              const sh = tplImg.naturalHeight / ROWS;
              ctx.drawImage(
                tplImg,
                (c.col / COLS) * tplImg.naturalWidth,
                (c.row / ROWS) * tplImg.naturalHeight,
                sw, sh,
                -cellW / 2, -cellH / 2, cellW, cellH,
              );
            } else {
              ctx.fillStyle = "#513224";
              ctx.fillRect(-cellW / 2, -cellH / 2, cellW, cellH);
            }

            // White-hot tear edge -> fiery orange ember -> dark char (only once detaching or along crack).
            if (c.edge > 0 && life < 0.85) {
              const glow = clamp01(t / 0.18) * c.edge * (1 - life) * 0.85;
              ctx.fillStyle = `rgba(255, 235, 190, ${glow.toFixed(3)})`;
              ctx.fillRect(-cellW / 2, -cellH / 2, cellW, cellH);
            }
            if (lt > 0) {
              const ember = clamp01(life / 0.45) * 0.75;
              ctx.fillStyle = `rgba(255, 107, 30, ${ember.toFixed(3)})`;
              ctx.fillRect(-cellW / 2, -cellH / 2, cellW, cellH);
              if (life > 0.45) {
                const char = clamp01((life - 0.45) / 0.55) * 0.72;
                ctx.fillStyle = `rgba(30, 5, 5, ${char.toFixed(3)})`;
                ctx.fillRect(-cellW / 2, -cellH / 2, cellW, cellH);
              }
            }
            ctx.restore();
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [artInfo.art, artInfo.templateSmall, chips, mystery, tearTimeRef]);

  return (
    <canvas
      ref={canvasRef}
      width={360}
      height={520}
      className="pointer-events-none absolute left-1/2 top-1/2 h-[240%] w-[240%] -translate-x-1/2 -translate-y-1/2"
    />
  );
}

/** A deck leader as it stands on the board: its team's rose, framed in its seat's colour, with its card's artwork in the middle. */
function LeaderRose({ fighter, color }: { fighter: BattleFighter; color: string; }) {
  const art = catalogCard(fighter.num) ? cardArt(fighter.num).art : null;
  return (
    <div className="relative aspect-square w-full border-[6px]" style={{ borderColor: color, backgroundColor: `${color}40` }}>
      <img src={ROSE_EMBLEMS[(fighter.team ?? 0) % 2]} alt="" className="absolute inset-0 size-full object-contain" draggable={false} />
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
          className="pointer-events-none absolute -inset-4 rounded-full bg-red-500/50 opacity-0 blur-xl"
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
        </div>

        {fighter.fell && torn && (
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

    const start = performance.now();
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

    const tick = (now: number) => {
      const t = (now - start) / 1000;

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
      <div className="flex flex-col items-center gap-3.5 border border-white/25 bg-black/90 px-5 py-4 shadow-2xl backdrop-blur sm:gap-4 sm:px-8 sm:py-6">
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

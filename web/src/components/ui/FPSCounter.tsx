import { useState, useEffect } from "react";
import { animationRate, totalFrames } from "@/game/frameStats";

interface FPSCounterProps {
  style?: "default" | "minimal";
}

/**
 * The board's frame rate. It renders on demand, so with nothing moving it draws
 * no frames at all: the counter then keeps the rate of the last animation
 * instead of reading a misleading 0.
 */
export default function FPSCounter({ style }: FPSCounterProps) {
  const [fps, setFps] = useState(0);

  useEffect(() => {
    let last = performance.now();
    let seen = totalFrames();
    const timer = setInterval(() => {
      const now = performance.now();
      const total = totalFrames();
      const drawn = total - seen;
      // A few frames in the last second (a hover, one card moving) is still animating; else keep the last rate.
      const rate = animationRate().fps;
      if (drawn >= 2) setFps(rate || Math.round((drawn * 1000) / (now - last)));
      else if (rate) setFps(rate);
      seen = total;
      last = now;
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  if (style === "minimal") {
    return (
      <div className="bg-black/80 text-white px-2 py-2 border border-white/20 font-mono text-xs" title="The board only draws while something moves">
        FPS: {fps}
      </div>
    );
  }

  return (
    <div className="absolute top-4 left-24 bg-black/80 text-white px-4 py-2 border border-white/20 font-mono text-sm z-50" title="The board only draws while something moves">
      FPS: {fps}
    </div>
  );
}

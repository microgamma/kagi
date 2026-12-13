import { Component, css, html, OnDestroy, OnViewInit, ViewChild } from '@microphi/flux';

interface Drop {
  x: number;
  y: number;
  len: number;
  speed: number;
  /** Most rain is grey-teal; a few drops catch the neon. */
  color: string;
}

const COLORS = [
  'rgba(150, 205, 220, 0.28)',
  'rgba(150, 205, 220, 0.28)',
  'rgba(150, 205, 220, 0.22)',
  'rgba(110, 175, 195, 0.18)',
  'rgba(255, 158, 61, 0.35)',
  'rgba(255, 61, 127, 0.3)',
];

/** The wind: drops fall this many pixels sideways per pixel down. */
const SLANT = 0.18;

/**
 * Rain behind everything: thin slanted streaks, a few lit by the signs, and
 * splashes where they hit the bottom of the screen. Still, one frame, for
 * anyone who asks for less motion.
 */
@Component({
  selector: 'k-rain',
  style: css`
    :host {
      position: fixed;
      inset: 0;
      z-index: 0;
      pointer-events: none;
    }
    canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
  `,
  template: html`<canvas #canvas aria-hidden="true"></canvas>`,
})
export class Rain implements OnViewInit, OnDestroy {
  @ViewChild('canvas') canvas?: HTMLCanvasElement;
  private stop = () => {};

  fxOnViewInit(): void {
    const canvas = this.canvas;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let drops: Drop[] = [];
    const splashes: { x: number; age: number }[] = [];

    const spawn = (anywhere: boolean): Drop => {
      const near = Math.random();
      return {
        x: Math.random() * (canvas.width + canvas.height * SLANT) - canvas.height * SLANT,
        y: anywhere ? Math.random() * canvas.height : -40 - Math.random() * canvas.height * 0.3,
        len: 10 + near * 26,
        speed: 9 + near * 14,
        color: COLORS[(Math.random() * COLORS.length) | 0],
      };
    };

    const resize = () => {
      canvas.width = innerWidth;
      canvas.height = innerHeight;
      const count = Math.round((innerWidth * innerHeight) / 5200);
      drops = Array.from({ length: count }, () => spawn(true));
    };
    resize();
    addEventListener('resize', resize);

    let frame = 0;
    const tick = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.lineWidth = 1;
      for (const d of drops) {
        ctx.strokeStyle = d.color;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x + d.len * SLANT, d.y + d.len);
        ctx.stroke();
        if (still) continue;
        d.y += d.speed;
        d.x += d.speed * SLANT;
        if (d.y > canvas.height) {
          if (Math.random() < 0.25) splashes.push({ x: d.x, age: 0 });
          Object.assign(d, spawn(false));
        }
      }
      for (let i = splashes.length - 1; i >= 0; i--) {
        const s = splashes[i];
        const r = 2 + s.age * 1.4;
        ctx.strokeStyle = `rgba(150, 205, 220, ${0.3 - s.age * 0.03})`;
        ctx.beginPath();
        ctx.ellipse(s.x, canvas.height - 3, r, r * 0.25, 0, Math.PI, 2 * Math.PI);
        ctx.stroke();
        if (++s.age > 9) splashes.splice(i, 1);
      }
      if (!still) frame = requestAnimationFrame(tick);
    };
    tick();
    this.stop = () => {
      cancelAnimationFrame(frame);
      removeEventListener('resize', resize);
    };
  }

  fxOnDestroy(): void {
    this.stop();
  }
}

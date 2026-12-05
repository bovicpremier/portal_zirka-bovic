// 3D motion: any element with a `data-tilt` attribute leans towards the mouse
// pointer, with a soft glare that follows it. Uses one delegated listener for
// the whole app, so pages only add the attribute. Off for touch screens and
// for people who ask their system for reduced motion.
//
//   <div data-tilt>…</div>            default strength (8°)
//   <div data-tilt="4">…</div>        gentler
//   children with className "z1" / "z2" float above the surface (parallax)

const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
let active = null;
let frame = 0;

function reset(el) {
  if (!el) return;
  el.classList.remove("tilting");
  el.style.setProperty("--rx", "0deg");
  el.style.setProperty("--ry", "0deg");
}

function onMove(e) {
  if (e.pointerType && e.pointerType !== "mouse") return;
  const el = e.target.closest?.("[data-tilt]");
  if (el !== active) { reset(active); active = el; }
  if (!el || reduced()) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const r = el.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;   // 0..1
    const py = (e.clientY - r.top) / r.height;
    const max = Number(el.dataset.tilt) || 8;
    el.classList.add("tilting");
    el.style.setProperty("--ry", `${((px - 0.5) * 2 * max).toFixed(2)}deg`);
    el.style.setProperty("--rx", `${((0.5 - py) * 2 * max).toFixed(2)}deg`);
    el.style.setProperty("--gx", `${(px * 100).toFixed(1)}%`);
    el.style.setProperty("--gy", `${(py * 100).toFixed(1)}%`);
  });
}

let installed = false;
export function installTilt() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  document.addEventListener("pointermove", onMove, { passive: true });
  document.addEventListener("pointerleave", () => { reset(active); active = null; });
  window.addEventListener("blur", () => { reset(active); active = null; });
}

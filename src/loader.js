// The loading screen (index.html): the name and a bar. The bar follows the real loading: the code is
// here, the grains are built, the shaders are compiled. Between steps it creeps toward the next one
// without reaching it, and it fills only when the smoke is ready.
//
// The creep is a CSS transition, not a script: the browser draws it off the page's thread, so it keeps
// moving while the page is busy for a moment (the first build is paced so it never is for long:
// main.js, compile.js).

const bar = document.querySelector('.loader .bar i');
const order = ['code', 'grains', 'shaders'];
// Each step's share of the bar: the grains take the longest, the shaders next.
const marks = { code: 0.12, grains: 0.64, shaders: 1 };
const easeOut = 'cubic-bezier(0.23, 1, 0.32, 1)';

function fillTo(value, ms) {
  bar.style.transition = `transform ${ms}ms ${easeOut}`;
  bar.style.transform = `scaleX(${value})`;
}

export function step(name) {
  // Laid over a page (?embed&bare), the page shows the loading: it hears each step.
  if (/[?&]bare\b/.test(location.search)) parent.postMessage({ pureArt: 'progress', step: name }, '*');
  const next = order[order.indexOf(name) + 1];
  if (next) return fillTo(marks[next] - 0.02, 2400);
  // Ready: the bar fills, then the loader leaves. A background tab may never end the transition.
  fillTo(1, 200);
  const loaded = () => document.body.classList.add('loaded');
  bar.addEventListener('transitionend', loaded, { once: true });
  setTimeout(loaded, 300);
}

// This module running means the code has arrived. Until now the stylesheet has crept the bar on its own
// (style.css, .loader .bar i), so a slow line still sees it move; take it over from where it is.
bar.style.transform = getComputedStyle(bar).transform;
bar.style.animation = 'none';
getComputedStyle(bar).transform;
step('code');

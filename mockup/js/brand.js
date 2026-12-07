/* The brand page: the mark, how it is built and how it is used. A view of its own, opened from the bar (Brand).
   Every drawing on it is made from the measures below, so the page cannot drift from the mark. */
(() => {
  const stage = document.querySelector('#stage');
  if (!stage) return;
  const Q = Math.SQRT1_2, D = Math.PI / 180, f = (n) => +n.toFixed(2);
  const RED = '#ff4322', BLUE = '#3d7bff', YELLOW = '#ffb000';
  /* On a canvas of 120 centred on 60. One unit is the orbit's stroke. */
  const U = 2, ORBIT = 20 * U, DISC = 12 * U, HOLE = 6 * U, SIDE = 8 * U, REACH = 20 * U, FRAME = 43 * U, VIEW = '17 17 86 86';
  const at = (r, a) => [60 + r * Math.cos(a * D), 60 - r * Math.sin(a * D)], pt = (r, a) => at(r, a).map(f).join(' ');
  const HALF = (Math.atan(SIDE * Q / ORBIT) + U / ORBIT) / D;
  const orbitPath = `M${pt(ORBIT, 45 - HALF)}A${ORBIT} ${ORBIT} 0 1 1 ${pt(ORBIT, 45 + HALF)}`;
  const BODY = at(ORBIT, 45);
  const mix = (pct) => `color-mix(in srgb,var(--fg) ${pct}%,var(--bg))`;
  const TONES = { colour: [RED, BLUE, YELLOW], grey: [mix(45), mix(60), mix(30)], ink: ['currentColor', 'currentColor', 'currentColor'] };
  const parts = ({ tone = 'colour', thin = false, weight = U, body = BODY, colours } = {}) => {
    const [red, blue, yellow] = colours || TONES[tone], w = thin ? 'stroke-width="1" vector-effect="non-scaling-stroke"' : `stroke-width="${U}"`;
    return `<path d="M${60 - REACH} ${60 + REACH}L${60 + REACH} ${60 - REACH}" stroke="${yellow}" ${w}/><path d="${orbitPath}" stroke="currentColor" ${weight === U ? w : `stroke-width="${weight}"`}/>`
      + `<rect x="${f(body[0] - SIDE / 2)}" y="${f(body[1] - SIDE / 2)}" width="${SIDE}" height="${SIDE}" fill="${blue}"/>`
      + `<rect x="60" y="${60 - SIDE}" width="${SIDE}" height="${SIDE}" fill="${red}"/><circle cx="60" cy="60" r="${(DISC + HOLE) / 2}" stroke="currentColor" stroke-width="${DISC - HOLE}"/>`;
  };
  /* Below 44 px a unit is under a pixel: the orbit and the line are then drawn one pixel wide. */
  const mark = (px, o = {}, attrs = '') => `<svg class="br-mark" viewBox="${VIEW}" ${px ? `width="${px}" height="${px}"` : ''} fill="none" aria-hidden="true" ${attrs}>${parts({ thin: !!px && px < 44, ...o })}</svg>`;
  const GROUND = { black: '--fg:#f5f5f5;--bg:#000', white: '--fg:#18181b;--bg:#fcfcfc', dark: '--fg:#f5f5f5;--bg:#0f0f0d', light: '--fg:#16130f;--bg:#f4f2ec' };
  const tile = (px, ground = 'dark', o = {}) => `<span class="br-tile" style="width:${px}px;height:${px}px;${GROUND[ground]}">${mark(Math.round(px * .68), o)}</span>`;
  /* The browser tab: the mark alone at 16 px, on the grounds of a browser's tab strip. */
  const STRIP = { dark: '--fg:#f5f5f5;--bg:#3c3c3c;--strip:#1f1f1f', light: '--fg:#18181b;--bg:#fff;--strip:#dee1e6' };
  const tab = (tone, label) => `<span><span class="br-tab" style="${STRIP[tone]}"><i>${mark(16)}<b>Echo</b></i></span><small>${label}</small></span>`;
  const plate = (ground, o, label) => `<figure class="br-plate"><div style="${GROUND[ground]}">${mark(112, o)}</div><figcaption>${label}</figcaption></figure>`;
  const fig = (html, label) => `<figure class="br-fig">${html}<figcaption>${label}</figcaption></figure>`;

  /* The construction: the unit grid, the three circles, the 45° axis, the body and the frame, with their measures. */
  const construction = () => {
    let fine = '', strong = '';
    for (let v = -22; v <= 22; v += 1) { const x = 60 + v * U, d = `M${x} 14V106M14 ${x}H106`; if (v % 4) fine += d; else strong += d; }
    const hair = 'class="br-hair" fill="none"', text = (x, y, s, anchor = 'middle') => `<text x="${f(x)}" y="${f(y)}" text-anchor="${anchor}">${s}</text>`;
    const tick = (x) => `M${x} 58.2V61.8`;
    return `<svg class="br-build" viewBox="11 11 98 98" fill="none" role="img" aria-label="The construction of the mark">
      <path d="${fine}" class="br-grid"/><path d="${strong}" class="br-grid strong"/>
      <g opacity=".2">${parts()}</g>
      <rect x="17" y="17" width="${FRAME}" height="${FRAME}" ${hair} stroke-dasharray="1.5 1.5"/>
      <circle cx="60" cy="60" r="${ORBIT}" ${hair}/><circle cx="60" cy="60" r="${DISC}" ${hair}/><circle cx="60" cy="60" r="${HOLE}" ${hair}/>
      <path d="M14 106L106 14" ${hair} stroke-dasharray="3 2"/><path d="M60 60H${60 - ORBIT}" ${hair}/><rect x="60" y="${60 - SIDE}" width="${SIDE}" height="${SIDE}" ${hair} stroke-dasharray="1.5 1.5"/>
      <path d="${tick(60 - HOLE)}${tick(60 - DISC)}${tick(60 - ORBIT)}" ${hair}/>
      <rect x="${f(BODY[0] - SIDE / 2)}" y="${f(BODY[1] - SIDE / 2)}" width="${SIDE}" height="${SIDE}" ${hair}/>
      <path d="M${f(BODY[0] - SIDE / 2)} ${f(BODY[1] - SIDE / 2 - 2.4)}H${f(BODY[0] + SIDE / 2)}" ${hair}/>
      <path d="M${60 + 26} 60A26 26 0 0 0 ${pt(26, 45)}" ${hair}/>
      <circle cx="60" cy="60" r=".9" class="br-dot"/><circle cx="${f(BODY[0])}" cy="${f(BODY[1])}" r=".9" class="br-dot"/>
      <g class="br-num">${text(60 - HOLE / 2, 64.6, '6')}${text(60 - (HOLE + DISC) / 2, 64.6, '12')}${text(60 - (DISC + ORBIT) / 2, 64.6, '20')}${text(BODY[0], BODY[1] - SIDE / 2 - 3.4, '8')}${text(60 + 29.5, 52.5, '45°', 'start')}${text(18.2, 20.6, '43', 'start')}</g>
    </svg>`;
  };
  /* Clear space: the body's side, on every side of the frame. */
  const space = () => { const m = SIDE, o = 17 - m, w = FRAME + 2 * m, box = (x, y) => `<rect x="${f(x)}" y="${f(y)}" width="${m}" height="${m}" class="br-hair" fill="none"/>`;
    return `<svg class="br-space" viewBox="${o - 3} ${o - 3} ${w + 6} ${w + 6}" fill="none" role="img" aria-label="Clear space around the mark">
      <rect x="${o}" y="${o}" width="${w}" height="${w}" class="br-zone"/><rect x="17" y="17" width="${FRAME}" height="${FRAME}" class="br-well"/>
      ${box(o, 60 - m / 2)}${box(60 - m / 2, o)}${box(17 + FRAME, 60 - m / 2)}${box(60 - m / 2, 17 + FRAME)}${parts()}</svg>`; };

  const swatch = (name, hex, rgb, use, ink) => `<div class="br-sw"><i style="background:${hex};color:${ink}">${hex}</i><b>${name}</b><span>${rgb}</span><small>${use}</small></div>`;
  const row = (a, b, c) => `<tr><th>${a}</th><td>${b}</td><td>${c}</td></tr>`;
  const sec = (n, title, say, body) => `<section class="br-sec"><header><i>${n}</i><h2>${title}</h2><p>${say}</p></header><div class="br-body">${body}</div></section>`;
  const no = (html, label) => `<figure class="br-no"><div>${html}</div><figcaption>${label}</figcaption></figure>`;
  const word = (size) => `<b style="font-size:${size}px">Echo</b>`;

  const page = `<div class="br">
    <header class="br-top"><span class="br-kick">Brand</span><h1>Echo</h1><p>The mark, how it is built, and how to use it. Drawn on 29 November 2026.</p></header>

    ${sec('01', 'The mark', 'A bright disc around a dark centre, and one thing in orbit. It is an eye, and it is the main screen in small.', `
      <div class="br-hero"><div class="br-stagebox">${mark(0)}</div>
      <dl class="br-parts">
        <div><dt>Disc</dt><dd>The bright ring of matter round a dark centre. It is Echo.</dd></div>
        <div><dt>Quarter</dt><dd>A red square under the disc. The dark centre shows a quarter of it: where Echo looks.</dd></div>
        <div><dt>Orbit and body</dt><dd>A thin circle, open where a square sits on it: a project, held in orbit.</dd></div>
        <div><dt>Line of sight</dt><dd>One diagonal, from the far side through the centre to the body, under everything else.</dd></div>
      </dl></div>`)}

    ${sec('02', 'Construction', 'Everything is measured in one unit, the stroke of the orbit, from one centre and on one axis at 45°.', `
      <div class="br-two">${construction()}
      <div><table class="br-table"><thead><tr><th>Measure</th><td>Units</td><td>Canvas of 120</td></tr></thead><tbody>
        ${row('Unit, the orbit’s stroke', '1', '2')}
        ${row('Orbit radius', '20', '40')}
        ${row('Disc radius', '12', '24')}
        ${row('Dark centre radius', '6', '12')}
        ${row('Body side', '8', '16')}
        ${row('Line width', '1', '2')}
        ${row('Frame side', '43', '86')}
      </tbody></table>
      <ul class="br-rules"><li><b>Orbit.</b> Its radius is measured to the middle of its stroke. Its ends stop 1 unit of arc past the body’s corners.</li>
      <li><b>Quarter.</b> A square of 8 units, the body’s side, with a corner at the centre, under the disc. Its edges lie inside the disc, so no seam shows, and its far corner, 11.3 units out, stays under the disc as it turns. When the disc pulses, more of the square shows.</li>
      <li><b>Body.</b> Centred on the orbit, at 45°: 88.28, 31.72 on the canvas.</li>
      <li><b>Line of sight.</b> From 20 left and 20 down of the centre to 20 right and 20 up: 20, 100 to 100, 20 on the canvas.</li>
      <li><b>Order, from the back.</b> Line of sight, orbit, body, red square, disc. The line shows through the dark centre.</li></ul></div></div>`)}

    ${sec('03', 'Space and size', 'Keep the mark clear of other things, and keep its thin strokes visible.', `
      <div class="br-two">${fig(space(), 'Clear space: the side of the body, 8 units, on every side of the frame.')}
      <div><div class="br-sizes">${[96, 64, 48, 32, 24, 16, 12].map((px) => `<span>${mark(px)}<small>${px}</small></span>`).join('')}</div>
      <ul class="br-rules"><li><b>No stroke thinner than one pixel.</b> Below 44 px a unit is less than a pixel, so the orbit and the line are drawn one pixel wide. The disc, the quarter and the body keep their true size.</li>
      <li><b>Smallest size: 12 px.</b> Below that the quarter and the body can no longer be told apart.</li></ul></div></div>`)}

    ${sec('04', 'Colour', 'Three colours, each for one part, on black or on white. The ink is the colour of the text around it.', `
      <div class="br-sws">${swatch('Red', RED, 'rgb 255 67 34', 'The quarter', '#000')}${swatch('Blue', BLUE, 'rgb 61 123 255', 'The body', '#000')}${swatch('Yellow', YELLOW, 'rgb 255 176 0', 'The line of sight', '#000')}${swatch('Ink on black', '#f5f5f5', 'rgb 245 245 245', 'The disc and the orbit', '#000')}${swatch('Ink on white', '#18181b', 'rgb 24 24 27', 'The disc and the orbit', '#fff')}</div>
      <div class="br-plates">${plate('black', {}, 'Colour, on black')}${plate('white', {}, 'Colour, on white')}${plate('black', { tone: 'grey' }, 'Greys: 45, 60 and 30% of the ink')}${plate('black', { tone: 'ink' }, 'One ink, on black')}${plate('white', { tone: 'ink' }, 'One ink, on white')}</div>
      <p class="br-note">Use the colour version wherever colour is free. Use greys where colours already mean something, and one ink where only one colour can be printed.</p>`)}

    ${sec('05', 'App icon and browser tab', 'The app icon is the mark on a tile with rounded corners. A browser tab shows the mark alone.', `
      <div class="br-icons">${[128, 64, 32, 16].map((px) => `<span>${tile(px)}<small>${px}</small></span>`).join('')}<span>${tile(128, 'light')}<small>On a light ground</small></span></div>
      <p class="br-note">Tile: #0f0f0d, or #f4f2ec on a light ground. Corner radius: 22.5% of the side. The mark takes 68% of the tile’s side.</p>
      <div class="br-icons br-tabs">${tab('dark', 'A dark browser')}${tab('light', 'A light browser')}</div>
      <p class="br-note">Browser tab: no tile. The mark fills the icon, in its frame, with its lines one pixel wide. Its ink follows the browser: #f5f5f5 when it is dark, #18181b when it is light.</p>`)}

    ${sec('06', 'Name', 'The name is set in Inter, semibold, beside the mark or under it.', `
      <div class="br-locks">
        ${fig(`<div class="br-lock">${mark(64)}${word(51)}</div>`, 'Beside: the name is 0.8 of the mark’s height, at 0.4 of it from the mark.')}
        ${fig(`<div class="br-lock stack">${mark(72)}${word(26)}</div>`, 'Under: the name is 0.36 of the mark’s height, centred.')}
        ${fig(`<div class="br-lock small">${mark(20)}${word(16)}</div>`, 'The title row of the app, at its real size.')}
      </div>`)}

    ${sec('07', 'Type', 'One family, Inter, in three weights.', `
      <div class="br-type"><div><b>Echo keeps the work in orbit.</b><small>Semibold 600 · titles, the name · tracking −0.02em</small></div>
      <div><span style="font-weight:500">Three projects are moving. One waits for you.</span><small>Medium 500 · what stands out in a line</small></div>
      <div><span>It reads the threads, decides what it may, and asks you the rest.</span><small>Regular 400 · everything else</small></div></div>`)}

    ${sec('08', 'In the app', 'Where the mark appears, at what size, and how it moves.', `
      <table class="br-table"><thead><tr><th>Place</th><td>Size</td><td>Version</td></tr></thead><tbody>
        ${row('Browser tab', '16 px', 'Colour, no tile. The ink follows the browser’s light or dark.')}
        ${row('App icon', '16 to 128 px', 'Tile, colour')}
        ${row('Title row, beside the name', '16 px', 'Colour')}
        ${row('In a conversation, beside what Echo says or decided', '12 to 22 px', 'Colour')}
        ${row('Empty conversation, first run', '40 to 60 px', 'Colour')}
        ${row('Centre of the orbits', 'None', 'Nothing: the projects are the picture. The mark stays in the title row.')}
      </tbody></table>
      <div class="br-moves">${fig(typeof eyeMark === 'function' ? eyeMark('xl', 'working') : '', 'Working: the quarter turns, in eight steps.')}${fig(typeof eyeMark === 'function' ? eyeMark('xl', 'listening') : '', 'Listening: the disc pulses.')}${fig(typeof eyeMark === 'function' ? eyeMark('xl', 'speaking') : '', 'Speaking: the disc pulses faster and the quarter turns.')}</div>`)}

    ${sec('09', 'Not like this', 'The mark is one drawing. Do not make another from it.', `
      <div class="br-nos">
        ${no(mark(0, {}, 'preserveAspectRatio="none" style="width:132px;height:74px"'), 'Do not stretch it.')}
        ${no(mark(96, {}, 'style="transform:rotate(-50deg)"'), 'Do not turn it.')}
        ${no(mark(96, { colours: ['#2bd67b', '#c04dff', '#ff6fb1'] }), 'Do not change its colours.')}
        ${no(mark(96, { weight: 9 }), 'Do not change its weights.')}
        ${no(mark(96, { body: [80, 84] }), 'Do not move its parts.')}
        ${no(mark(96, {}, 'style="filter:drop-shadow(0 0 7px #3d7bff)"'), 'Do not add a glow, a shadow or a gradient.')}
      </div>`)}
  </div>`;
  stage.insertAdjacentHTML('afterend', `<div id="brand" aria-label="Brand">${page}</div>`);
})();

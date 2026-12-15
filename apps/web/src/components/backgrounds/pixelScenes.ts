export const pixelScenes = ["orbit", "lookout", "radio"] as const;

export function drawPixelScene(
  canvas: HTMLCanvasElement,
  scene: (typeof pixelScenes)[number],
  seed: number,
) {
  canvas.width = 400;
  canvas.height = 240;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;
  let state = seed + 281;
  const roll = (range: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * range);
  };
  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };
  const line = (x: number, y: number, endX: number, endY: number, color: string) => {
    const n = Math.max(1, Math.abs(x - endX), Math.abs(y - endY));
    for (let i = 0; i <= n; i++)
      rect(x + ((endX - x) * i) / n, y + ((endY - y) * i) / n, 1, 1, color);
  };
  const disc = (x: number, y: number, r: number, color: string) => {
    for (let dy = -r; dy <= r; dy++) {
      const dx = Math.round(Math.sqrt(r * r - dy * dy));
      rect(x - dx, y + dy, 2 * dx + 1, 1, color);
    }
  };
  const sky = (colors: string[], height: number) => {
    const stripe = height / colors.length;
    for (const [i, color] of colors.entries()) {
      rect(0, i * stripe, 400, Math.ceil(stripe) + 1, color);
      if (i === 0) continue;
      for (let x = 0; x < 400; x += 2) {
        const y = Math.round(i * stripe);
        rect(x, y - 1, 1, 1, color);
        if (roll(2)) rect(x + 1, y - 2, 1, 1, color);
        if (roll(3) === 0) rect(x, y - 3, 1, 1, color);
      }
    }
  };
  const stars = (count: number, height: number) => {
    for (let i = 0; i < count; i++) {
      const x = roll(400),
        y = roll(height);
      const color = roll(4) === 0 ? "#ffeac3" : "#938475";
      if (i % 20 === 0) {
        rect(x - 1, y, 3, 1, "#d49870");
        rect(x, y - 2, 1, 5, "#d49870");
      }
      rect(x, y, 1, 1, color);
    }
  };
  const ridge = (height: number, heightRange: number, color: string) => {
    const phase = roll(100);
    let bump = 0;
    for (let x = 0; x < 400; x++) {
      bump = Math.max(-4, Math.min(4, bump + roll(3) - 1));
      const y =
        height +
        bump +
        heightRange *
          (Math.sin((x + phase) / 39) * 0.46 +
            Math.sin((x + phase * 2) / 15) * 0.23 +
            Math.sin((x + phase) / 6) * 0.09);
      rect(x, y, 1, 240 - y, color);
    }
  };
  if (scene === "orbit") {
    sky(
      [
        "#110f18",
        "#1a1521",
        "#211925",
        "#2b1f2c",
        "#382433",
        "#4e303a",
        "#733d40",
        "#a45143",
        "#dd8050",
        "#ffd391",
      ],
      219,
    );
    stars(138, 143);
    const cx = 234 + roll(25),
      cy = 85 + roll(21),
      r = 42 + roll(13);
    const tones = ["#332232", "#59303c", "#8a4343", "#bb5d48", "#e48556", "#f7ac69", "#ffdaa2"];
    for (let y = -r; y <= r; y++) {
      for (let x = -r; x <= r; x++) {
        const z2 = r * r - x * x - y * y;
        if (z2 < 0) continue;
        const z = Math.sqrt(z2);
        const bands = Math.round(y + x * 0.26 + z * 0.12);
        const band = Math.sin(bands * 0.3) * 0.3 + Math.sin(bands * 0.69) * 0.32;
        const light = (-0.77 * x - 0.6 * y + 0.12 * z) / r;
        const value = light * 4.3 + 1 + band + ((x + y) & 1) * 0.46;
        rect(
          cx + x,
          cy + y,
          1,
          1,
          tones[z < 9 && light > 0 ? 6 : Math.max(0, Math.min(6, Math.floor(value)))]!,
        );
      }
    }
    for (let x = -Math.ceil(r * 1.94); x <= r * 1.94; x++) {
      for (let y = -r; y <= r; y++) {
        const depth = (y + x * 0.26) * 4.8;
        const orbit = Math.sqrt(x * x + depth * depth) / r;
        if (orbit < 1.27 || orbit > 1.91 || (depth < 0 && x * x + y * y <= r * r)) continue;
        if ((orbit > 1.63 && orbit < 1.7) || (orbit > 1.82 && roll(3) !== 0)) continue;
        const shadow = x > 0 && depth > 0 && y < 8;
        rect(
          cx + x,
          cy + y,
          1,
          1,
          shadow ? "#633b43" : orbit < 1.38 ? "#9f5751" : orbit > 1.58 ? "#d48666" : "#f2b881",
        );
      }
    }
    const mx = 65 + roll(34),
      my = 54 + roll(38);
    disc(mx, my, 9, "#eab088");
    disc(mx + 3, my + 1, 8, "#3e2d38");
    ridge(180, 28, "#814337");
    ridge(195, 22, "#4f2c32");
    ridge(213, 32, "#241c25");
    ridge(235, 25, "#120f16");
    for (let i = 0; i < 5; i++) {
      const x = roll(172) + 40,
        y = roll(90) + 12;
      line(x, y, x + 13, y - 6, "#82605c");
      line(x, y, x + 4, y - 2, "#f4c597");
    }
    return;
  }
  if (scene === "lookout") {
    sky(
      ["#263934", "#384c3f", "#576751", "#778367", "#9a9971", "#c6ad75", "#f3ba76", "#fcd594"],
      150,
    );
    const sunX = 77 + roll(68),
      sunY = 77 + roll(20);
    disc(sunX, sunY, 22, "#ffe7a7");
    for (let i = 0; i < 43; i++) {
      const x = roll(412) - 18,
        y = roll(68) + 35;
      rect(x, y, 8 + roll(48), 1, "#bca371");
      if (i % 3 === 0) rect(x + 9, y - 1, roll(20), 1, "#bca371");
    }
    ridge(113, 44, "#967d5a");
    ridge(130, 38, "#686f52");
    ridge(147, 50, "#475943");
    ridge(169, 33, "#334838");
    const pine = (x: number, y: number, h: number, color: string) => {
      rect(x, y - h, 1, h, color);
      for (let i = 4; i < h * 0.93; i++) {
        const span = Math.floor(i * 0.18 * (0.5 + (i % 7) / 12));
        rect(x - span, y - h + i, span * 2 + 1, 1, color);
        rect(x - span - roll(3), y - h + i + 1, 2, 1, color);
        rect(x + span, y - h + i + 1, roll(3), 1, color);
      }
    };
    for (let i = 0; i < 178; i++) {
      const x = roll(400);
      pine(x, 181 + Math.sin(x / 31) * 9, roll(29) + 10, "#273c30");
    }
    const tx = 264 + roll(56),
      ty = 88 + roll(14);
    const wood = "#29281e";
    for (const dir of [-1, 1]) {
      line(tx + dir * 11, ty + 18, tx + dir * 19, ty + 93, wood);
      line(tx + dir * 12, ty + 18, tx + dir * 20, ty + 93, wood);
      for (let i = 0; i < 3; i++)
        line(
          tx + dir * (11 + i * 2),
          ty + 22 + i * 21,
          tx - dir * (13 + i * 2),
          ty + 43 + i * 21,
          wood,
        );
    }
    rect(tx - 20, ty + 18, 41, 5, wood);
    rect(tx - 15, ty, 31, 18, "#543829");
    rect(tx - 15, ty + 3, 31, 9, "#e19749");
    rect(tx - 14, ty + 3, 16, 8, "#ffdd82");
    for (let x = -15; x <= 15; x += 5) rect(tx + x, ty + 3, 1, 9, wood);
    for (let i = 0; i < 10; i++) rect(tx - 1 - 2 * i, ty - 7 + i, 3 + 4 * i, 1, wood);
    rect(tx + 8, ty - 30, 1, 29, wood);
    rect(tx + 5, ty - 21, 7, 1, wood);
    rect(tx + 8, ty - 30, 1, 2, "#ff9b48");
    for (let i = 0; i < 7; i++) {
      const x = roll(65) + 122,
        y = roll(24) + 54;
      line(x - 3, y - 1, x, y + 1, wood);
      line(x, y + 1, x + 3, y - 1, wood);
    }
    ridge(190, 26, "#192d26");
    for (let x = 0; x < 400; x += 4 + roll(6)) {
      const margin = Math.abs(x - 200) / 200;
      pine(x, 244, Math.floor(34 + roll(56) + margin ** 4 * 112), "#111f1c");
    }
    return;
  }
  sky(["#291e29", "#48303c", "#72404a", "#a8544c", "#c46d50", "#ec9b61", "#f7c782"], 149);
  stars(52, 57);
  disc(102 + roll(80), 92, 25, "#ffe6a3");
  for (let layer = 0; layer < 3; layer++) {
    for (let x = -10; x < 400;) {
      const w = 10 + roll(36),
        y = 65 + layer * 25 + roll(62);
      const color = ["#844544", "#512e39", "#2e222e"][layer]!;
      rect(x, y, w, 195 - y, color);
      if (roll(3) === 0) rect(x + 5, y - 16, 1, 16, color);
      for (let wx = x + 3; wx < x + w - 3; wx += 5) {
        for (let wy = y + 4; wy < 172; wy += 7)
          if (roll(5) === 0) rect(wx, wy, 2, 3, roll(3) ? "#e59a56" : "#ffd394");
      }
      x += w;
    }
  }
  const dark = "#19151c";
  for (const x of [0, 78, 327, 394]) rect(x, 0, 6, 190, dark);
  rect(0, 48, 400, 4, dark);
  rect(0, 177, 400, 10, dark);
  rect(0, 187, 400, 53, "#542d2c");
  for (let i = 0; i < 70; i++) rect(roll(400), 187 + roll(51), roll(35) + 2, 1, "#713931");
  rect(185, 204, 215, 7, "#2b1d24");
  line(296, 117, 344, 43, "#efd7ad");
  line(297, 117, 345, 43, dark);
  rect(341, 42, 5, 3, dark);
  rect(218, 113, 139, 92, dark);
  rect(215, 115, 145, 86, dark);
  rect(218, 116, 132, 80, "#cd6243");
  rect(218, 116, 132, 3, "#f5a362");
  rect(220, 121, 128, 26, "#583636");
  rect(224, 124, 120, 19, "#201e20");
  rect(227, 127, 83, 12, "#df9852");
  for (let x = 229; x < 310; x += 3) rect(x, 128, 1, x % 5 === 0 ? 7 : 4, dark);
  rect(233 + roll(70), 126, 1, 14, "#fff1c1");
  for (const x of [320, 335]) {
    disc(x, 133, 6, "#a96749");
    disc(x - 1, 132, 5, "#ffcc81");
    line(x - 1, 132, x + 1, 128, dark);
  }
  for (const x of [246, 319]) {
    disc(x, 172, 21, dark);
    disc(x, 172, 19, "#65413c");
    disc(x, 172, 17, "#292229");
    for (let j = -15; j <= 15; j += 3) {
      const offset = Math.floor(Math.sqrt(16 * 16 - j * j));
      rect(x - offset, 172 + j, offset * 2 + 1, 1, "#775047");
    }
    disc(x, 172, 7, "#201d24");
  }
  rect(269, 154, 27, 36, dark);
  rect(271, 156, 23, 26, "#87503c");
  rect(273, 163, 19, 10, dark);
  for (const x of [277, 287]) disc(x, 168, 2, "#ecbd83");
  for (let i = 0; i < 6; i++) rect(271 + i * 4, 185, 3, 3, i === 0 ? "#fa7141" : "#dba36e");
  for (let i = 0; i < 7; i++) {
    const x = 22 + roll(94),
      y = 103 + roll(55);
    line(65, 185, x, y, dark);
    for (let j = 0; j < 20; j++) {
      const w = Math.round(Math.sin((Math.PI * j) / 20) * 7);
      rect(x - w + (j - 10) * 0.35, y + j - 12, 2 * w, 1, dark);
    }
  }
  rect(40, 163, 51, 6, dark);
  for (let i = 0; i < 35; i++) rect(43 + i / 6, 169 + i, 45 - i / 3, 1, "#352229");
  rect(44, 169, 4, 22, "#713933");
}

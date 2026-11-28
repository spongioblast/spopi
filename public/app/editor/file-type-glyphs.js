// ABOUTME: Original file and folder glyphs for the tree, Git panel, and editor tabs.
// ABOUTME: Rounded badges and pages, one or two colours, drawn here. No remote artwork.

/** @typedef {[string, Record<string, string>]} Part */
/** @typedef {Part[]} Glyph */

const SANS = "Segoe UI, Arial, sans-serif";

/**
 * @param {string} tag
 * @param {Record<string, string>} attrs
 * @returns {Part}
 */
function el(tag, attrs) {
  return [tag, attrs];
}

/**
 * @param {string} d
 * @param {string} color
 * @param {string} [width]
 * @returns {Part}
 */
function stroke(d, color, width = "1.5") {
  return el("path", {
    d,
    fill: "none",
    stroke: color,
    "stroke-width": width,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
}

/**
 * @param {string} fill
 * @param {string} [edge]
 * @returns {Glyph}
 */
function tile(fill, edge) {
  /** @type {Record<string, string>} */
  const attrs = { x: "1.5", y: "1.5", width: "17", height: "17", rx: "3.8", fill };
  if (edge) {
    attrs.stroke = edge;
    attrs["stroke-width"] = "1.15";
  }
  return [el("rect", attrs)];
}

/**
 * @param {string} text
 * @param {string} fill
 * @param {string} size
 * @param {string} [y]
 * @returns {Part}
 */
function label(text, fill, size, y = "13.7") {
  return el("text", {
    x: "10",
    y,
    "text-anchor": "middle",
    "font-family": SANS,
    "font-weight": "700",
    "font-size": size,
    style: `font-family:${SANS};font-weight:700`,
    fill,
    _text: text,
  });
}

/**
 * Light page that keeps a dark outline, so it reads on white and on #1a1a1a.
 * @param {string} fill
 * @param {string} edge
 * @param {string} fold
 * @returns {Glyph}
 */
function page(fill, edge, fold) {
  return [
    el("path", {
      d: "M5.2 2.6h6L16.4 7.6v8.4a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4.2A1.6 1.6 0 0 1 5.2 2.6z",
      fill,
      stroke: edge,
      "stroke-width": "1.15",
      "stroke-linejoin": "round",
    }),
    el("path", { d: "M11.2 2.7 16.3 7.5h-5.1z", fill: fold }),
  ];
}

/**
 * @param {string} color
 * @param {string} x
 * @param {number[]} widths
 * @returns {Glyph}
 */
function rules(color, x, widths) {
  return widths.map((width, index) =>
    stroke(`M${x} ${9.8 + index * 2.45}h${width}`, color, "1.25"),
  );
}

/**
 * @param {string} tab
 * @param {string} body
 * @param {boolean} open
 * @param {Glyph} mark
 * @returns {Glyph}
 */
function folder(tab, body, open, mark) {
  if (!open) {
    return [
      el("path", {
        d: "M2.4 8.1V5.8A1.5 1.5 0 0 1 3.9 4.3h4l1.6 1.6h6.4A1.5 1.5 0 0 1 17.4 7.4v.7z",
        fill: tab,
      }),
      el("path", {
        d: "M2.2 8h15.6a1.4 1.4 0 0 1 1.4 1.4v6.1a1.6 1.6 0 0 1-1.6 1.6H3.6A1.6 1.6 0 0 1 2 15.5V8z",
        fill: body,
        stroke: tab,
        "stroke-width": "0.75",
        "stroke-linejoin": "round",
      }),
      ...mark,
    ];
  }
  return [
    el("path", {
      d: "M2.2 7V5.2A1.4 1.4 0 0 1 3.6 3.8h4.1l1.5 1.5h6.6A1.4 1.4 0 0 1 17.2 6.7v.3z",
      fill: tab,
    }),
    el("path", {
      d: "M1.5 8.1h17L16.6 16.4a1.4 1.4 0 0 1-1.35 1.1H4.4a1.4 1.4 0 0 1-1.4-1.2z",
      fill: body,
      stroke: tab,
      "stroke-width": "0.7",
      "stroke-linejoin": "round",
    }),
    ...mark,
  ];
}

/**
 * @param {Record<string, Glyph>} glyphs
 * @param {string} name
 * @param {string} tab
 * @param {string} body
 * @param {Glyph} mark
 */
function addFolder(glyphs, name, tab, body, mark) {
  glyphs[name] = folder(tab, body, false, mark);
  glyphs[`${name}-open`] = folder(tab, body, true, mark);
}

/** @returns {Glyph} */
function database() {
  return [
    el("path", {
      d: "M3.6 7.4v6.6c0 1.7 2.85 2.9 6.4 2.9s6.4-1.2 6.4-2.9V7.4c0 1.7-2.85 2.8-6.4 2.8S3.6 9.1 3.6 7.4z",
      fill: "#1f8a62",
      stroke: "#0e5c40",
      "stroke-width": "1.15",
      "stroke-linejoin": "round",
    }),
    el("ellipse", {
      cx: "10",
      cy: "7.4",
      rx: "6.4",
      ry: "2.45",
      fill: "#49c896",
      stroke: "#0e5c40",
      "stroke-width": "1.15",
    }),
    stroke("M3.6 10.8c0 1.4 2.85 2.35 6.4 2.35s6.4-.95 6.4-2.35", "#0e5c40", "1.1"),
  ];
}

/** @returns {Glyph} */
function sql() {
  return [
    ...tile("#1f6feb", "#144a9e"),
    stroke("M6.5 8.2v5.4c0 1.15 1.55 1.9 3.5 1.9s3.5-.75 3.5-1.9V8.2", "#fff", "1.4"),
    stroke(
      "M6.5 8.2c0-1.1 1.55-1.9 3.5-1.9s3.5.8 3.5 1.9-1.55 1.85-3.5 1.85-3.5-.75-3.5-1.85z",
      "#fff",
      "1.35",
    ),
    stroke("M6.5 11c0 .95 1.55 1.6 3.5 1.6s3.5-.65 3.5-1.6", "#fff", "1.15"),
  ];
}

/** @returns {Glyph} */
function rust() {
  /** @type {Glyph} */
  const teeth = [];
  for (let i = 0; i < 8; i++) {
    teeth.push(
      el("rect", {
        x: "8.95",
        y: "1.55",
        width: "2.1",
        height: "3.5",
        rx: "0.45",
        fill: "#e44820",
        transform: `rotate(${i * 45} 10 10)`,
      }),
    );
  }
  return [
    ...teeth,
    el("circle", { cx: "10", cy: "10", r: "5.35", fill: "#e44820" }),
    el("circle", { cx: "10", cy: "10", r: "3.15", fill: "#2a120e" }),
    label("R", "#fff", "5.6", "11.9"),
  ];
}

/** @returns {Glyph} */
function react() {
  return [
    ...tile("#1b232c", "#61dafb"),
    el("circle", { cx: "10", cy: "10", r: "1.35", fill: "#61dafb" }),
    el("ellipse", {
      cx: "10",
      cy: "10",
      rx: "6.1",
      ry: "2.25",
      fill: "none",
      stroke: "#61dafb",
      "stroke-width": "1.1",
    }),
    el("ellipse", {
      cx: "10",
      cy: "10",
      rx: "6.1",
      ry: "2.25",
      fill: "none",
      stroke: "#61dafb",
      "stroke-width": "1.1",
      transform: "rotate(60 10 10)",
    }),
    el("ellipse", {
      cx: "10",
      cy: "10",
      rx: "6.1",
      ry: "2.25",
      fill: "none",
      stroke: "#61dafb",
      "stroke-width": "1.1",
      transform: "rotate(120 10 10)",
    }),
  ];
}

/** @returns {Glyph} */
function python() {
  return [
    el("path", {
      d: "M7.6 2.6h4.6a2 2 0 0 1 2 2V9.4H5.8V4.6a2 2 0 0 1 1.8-2z",
      fill: "#3b7fc4",
      stroke: "#1d4e82",
      "stroke-width": "0.7",
      "stroke-linejoin": "round",
    }),
    el("path", {
      d: "M12.4 17.4H7.8a2 2 0 0 1-2-2V10.6h8.4v4.8a2 2 0 0 1-1.8 2z",
      fill: "#ffd34d",
      stroke: "#a07810",
      "stroke-width": "0.7",
      "stroke-linejoin": "round",
    }),
    el("circle", { cx: "8.3", cy: "5.5", r: "0.75", fill: "#fff" }),
    el("circle", { cx: "11.7", cy: "14.5", r: "0.75", fill: "#3a3010" }),
  ];
}

/** @returns {Glyph} */
function binary() {
  /** @type {Glyph} */
  const pins = [];
  for (const y of ["6.3", "9.15", "12"]) {
    pins.push(
      el("rect", { x: "1.7", y, width: "2.5", height: "1.45", rx: "0.3", fill: "#4e6070" }),
    );
    pins.push(
      el("rect", { x: "15.8", y, width: "2.5", height: "1.45", rx: "0.3", fill: "#4e6070" }),
    );
  }
  return [
    ...pins,
    el("rect", {
      x: "4",
      y: "4.2",
      width: "12",
      height: "11.6",
      rx: "1.6",
      fill: "#7d92a3",
      stroke: "#31414e",
      "stroke-width": "0.8",
    }),
    el("rect", { x: "6.5", y: "7", width: "7", height: "6", rx: "0.5", fill: "#24303a" }),
  ];
}

/** @returns {Glyph} */
function archive() {
  /** @type {Glyph} */
  const teeth = [];
  for (const y of ["3.7", "5.55", "7.4", "12.15", "14", "15.85"]) {
    teeth.push(
      el("rect", { x: "8.85", y, width: "2.3", height: "1.15", rx: "0.2", fill: "#5a3810" }),
    );
  }
  return [
    el("rect", {
      x: "4.3",
      y: "2.3",
      width: "11.4",
      height: "15.4",
      rx: "1.5",
      fill: "#e0943a",
      stroke: "#8a5410",
      "stroke-width": "0.85",
    }),
    ...teeth,
    el("rect", {
      x: "7.35",
      y: "8.55",
      width: "5.3",
      height: "3.3",
      rx: "0.7",
      fill: "#f8e4c4",
      stroke: "#5a3810",
      "stroke-width": "0.75",
    }),
  ];
}

/** @returns {Glyph} */
function video() {
  /** @type {Glyph} */
  const holes = [];
  for (const x of ["3.3", "6.7", "11.5", "14.9"]) {
    holes.push(el("rect", { x, y: "4.5", width: "1.7", height: "1.45", rx: "0.25", fill: "#fff" }));
    holes.push(
      el("rect", { x, y: "14.05", width: "1.7", height: "1.45", rx: "0.25", fill: "#fff" }),
    );
  }
  return [
    el("rect", { x: "2.2", y: "3.6", width: "15.6", height: "12.8", rx: "1.5", fill: "#3c315f" }),
    el("rect", { x: "2.2", y: "6.7", width: "15.6", height: "6.6", fill: "#6a59b0" }),
    ...holes,
  ];
}

/** @returns {Record<string, Glyph>} */
function buildGlyphs() {
  const paper = "#e8eef3";
  const edge = "#4a5968";
  const fold = "#c3ced8";
  /** @type {Record<string, Glyph>} */
  const g = {};

  const srcMark = [
    stroke("M7.5 11.5 5.5 13.2l2 1.8", "#fff", "1.4"),
    stroke("M12.5 11.5 14.5 13.2l-2 1.8", "#fff", "1.4"),
  ];
  const docsMark = [stroke("M7.1 11.2h5.8M7.1 13.15h5.8M7.1 15.1h3.8", "#3f2c0c", "1.2")];
  const testMark = [stroke("M6.5 13.15 8.7 15.25 13.7 10.3", "#fff", "1.65")];
  const nodeMark = [
    el("circle", {
      cx: "10",
      cy: "13.1",
      r: "2.15",
      fill: "none",
      stroke: "#fff",
      "stroke-width": "1.3",
    }),
    el("circle", { cx: "10", cy: "13.1", r: "0.7", fill: "#fff" }),
  ];
  const codeMark = [
    el("rect", {
      x: "6.4",
      y: "10.5",
      width: "7.2",
      height: "5.1",
      rx: "0.55",
      fill: "none",
      stroke: "#fff",
      "stroke-width": "1.2",
    }),
    stroke("M6.4 12.3h7.2", "#fff", "1.05"),
  ];
  const piMark = [label("π", "#fff", "8.2", "15.5")];
  const gitMark = [
    stroke("M8.2 11.3v3.3", "#6a221e", "1.3"),
    stroke("M8.2 12.7c1.5-1.2 2.6-1.15 3.6.15", "#6a221e", "1.3"),
    el("circle", { cx: "8.2", cy: "10.7", r: "0.95", fill: "#6a221e" }),
    el("circle", { cx: "8.2", cy: "15.2", r: "0.95", fill: "#6a221e" }),
    el("circle", { cx: "11.9", cy: "12.9", r: "0.95", fill: "#6a221e" }),
  ];

  addFolder(g, "folder", "#2c5274", "#4f86b3", []);
  addFolder(g, "folder-git", "#9a3d3a", "#e07068", gitMark);
  addFolder(g, "folder-src", "#1a4f96", "#3d7fd0", srcMark);
  addFolder(g, "folder-docs", "#8a5a10", "#e0a33a", docsMark);
  addFolder(g, "folder-test", "#176b38", "#2fa35a", testMark);
  addFolder(g, "folder-node", "#3c5614", "#6b9a28", nodeMark);
  addFolder(g, "folder-vscode", "#2a3d86", "#5a78d6", codeMark);
  addFolder(g, "folder-pi", "#5a2e86", "#9460d0", piMark);

  g.file = page(paper, edge, fold);
  g.text = [...page(paper, edge, fold), ...rules(edge, "6.2", [7.4, 7.4, 4.8])];
  g.log = [
    ...page("#2a3440", "#7d90a2", "#3d4c5c"),
    el("rect", { x: "10.4", y: "9.1", width: "4.8", height: "5.8", rx: "0.7", fill: "#f0b429" }),
    stroke("M6.1 10.3h3.2M6.1 12.7h3.2", "#d5dee6", "1.25"),
  ];
  g.markdown = [
    ...tile("#2f6fdb", "#1d4fa8"),
    stroke("M4.2 14.3V6.5l2.7 3.5 2.6-3.5v7.8", "#fff", "1.5"),
    stroke("M12.5 7.6v5.2", "#fff", "1.45"),
    stroke("M10.7 11.1 12.5 13.2l1.8-2.1", "#fff", "1.45"),
  ];
  g.database = database();
  g.sql = sql();
  g.shell = [
    ...tile("#12352f", "#3dceb4"),
    stroke("M4.7 7.3 8.6 10.1 4.7 12.9", "#d9fff3", "1.7"),
    stroke("M10.2 13.1h5.1", "#d9fff3", "1.7"),
  ];
  g.json = [
    ...tile("#f0b429", "#9a7408"),
    stroke(
      "M8 4.7C6.4 4.9 6.2 6.2 6.2 7.2 6.2 8.4 6.6 8.8 5.3 10 6.6 11.2 6.2 11.6 6.2 12.8 6.2 13.8 6.4 15.1 8 15.3",
      "#2a220c",
      "1.6",
    ),
    stroke(
      "M12 4.7C13.6 4.9 13.8 6.2 13.8 7.2 13.8 8.4 13.4 8.8 14.7 10 13.4 11.2 13.8 11.6 13.8 12.8 13.8 13.8 13.6 15.1 12 15.3",
      "#2a220c",
      "1.6",
    ),
  ];
  g.config = [
    ...tile("#7b61c9", "#543f96"),
    stroke("M4.6 7.1h10.8", "#fff", "1.4"),
    el("circle", { cx: "8.1", cy: "7.1", r: "1.55", fill: "#fff" }),
    stroke("M4.6 10h10.8", "#fff", "1.4"),
    el("circle", { cx: "12.6", cy: "10", r: "1.55", fill: "#fff" }),
    stroke("M4.6 12.9h10.8", "#fff", "1.4"),
    el("circle", { cx: "7.2", cy: "12.9", r: "1.55", fill: "#fff" }),
  ];
  g.lock = [
    el("rect", {
      x: "4.3",
      y: "8.7",
      width: "11.4",
      height: "8.1",
      rx: "1.6",
      fill: "#f0b429",
      stroke: "#8a6808",
      "stroke-width": "0.9",
    }),
    stroke("M7.1 8.9V6.7a2.9 2.9 0 0 1 5.8 0v2.2", "#a07810", "1.8"),
    el("circle", { cx: "10", cy: "12.2", r: "1.15", fill: "#5c4308" }),
    stroke("M10 13.2v1.8", "#5c4308", "1.25"),
  ];
  g.env = [
    el("circle", {
      cx: "6.9",
      cy: "8.1",
      r: "2.55",
      fill: "none",
      stroke: "#1f8a45",
      "stroke-width": "1.75",
    }),
    el("circle", { cx: "6.9", cy: "8.1", r: "0.85", fill: "#1f8a45" }),
    stroke("M9.3 8.1h6.8", "#1f8a45", "1.75"),
    stroke("M13.3 8.1v2.35M15.6 8.1v2.35", "#1f8a45", "1.6"),
  ];
  g.git = [
    stroke("M6.3 5.3v9.4", "#f05133", "1.6"),
    stroke("M6.3 9.8c0-2.5 7.4-2.7 7.4.5", "#f05133", "1.6"),
    el("circle", { cx: "6.3", cy: "5.2", r: "1.9", fill: "#f05133" }),
    el("circle", { cx: "6.3", cy: "14.8", r: "1.9", fill: "#f05133" }),
    el("circle", { cx: "13.7", cy: "10.3", r: "1.9", fill: "#f05133" }),
  ];
  g.docker = [
    el("rect", { x: "3.1", y: "4.2", width: "13.8", height: "8.6", rx: "1.4", fill: "#2496ed" }),
    stroke("M7.4 4.5v8M11 4.5v8M14.5 4.5v8", "#e7f5ff", "1.1"),
    stroke(
      "M2.6 15.2c1.8 1.45 3.5 1.15 4.9-.15 1.5 1.25 3.2 1.05 4.6-.2 1.45 1.15 3.1 1.25 4.9-.05",
      "#2496ed",
      "1.4",
    ),
  ];
  g.makefile = [
    ...tile("#6a4b32", "#3e2c1c"),
    el("rect", { x: "8.2", y: "3.8", width: "7.6", height: "3.3", rx: "0.6", fill: "#f6e6d0" }),
    el("rect", { x: "9.5", y: "6.5", width: "2.4", height: "1.5", fill: "#f6e6d0" }),
    stroke("M10.7 7.6 6.1 15.6", "#f6e6d0", "1.9"),
  ];
  g.license = [
    ...tile("#e6b325", "#8a6808"),
    stroke("M10 4.2v8.6", "#3a2c08", "1.65"),
    stroke("M4.8 6.4h10.4", "#3a2c08", "1.65"),
    stroke("M6.6 15.4h6.8", "#3a2c08", "1.7"),
    el("ellipse", {
      cx: "5.6",
      cy: "10.1",
      rx: "2.15",
      ry: "1.25",
      fill: "#fff4cc",
      stroke: "#3a2c08",
      "stroke-width": "0.7",
    }),
    el("ellipse", {
      cx: "14.4",
      cy: "10.1",
      rx: "2.15",
      ry: "1.25",
      fill: "#fff4cc",
      stroke: "#3a2c08",
      "stroke-width": "0.7",
    }),
    stroke("M4.8 6.4 5.6 8.7M15.2 6.4 14.4 8.7", "#3a2c08", "1.15"),
  ];
  g.readme = [
    el("path", { d: "M2.5 4.6h6.3c.6.9 1.2 1.4 1.2 1.4V16s-.7-.8-1.5-.8H2.5z", fill: "#3c74d4" }),
    el("path", { d: "M17.5 4.6h-6.3c-.6.9-1.2 1.4-1.2 1.4V16s.7-.8 1.5-.8h6z", fill: "#2b5bb0" }),
    stroke("M4.3 7.8h3.5M4.3 10h3.5M12.2 7.8h3.5M12.2 10h3.5", "#fff", "1.05"),
  ];
  g.image = [
    el("rect", { x: "2.2", y: "3.5", width: "15.6", height: "13", rx: "2", fill: "#5c4d96" }),
    el("circle", { cx: "6.7", cy: "7.3", r: "1.55", fill: "#fff" }),
    el("path", { d: "M3.2 14.8 7.6 10.2l2.5 2.3 3.1-3.3 3.8 5.6z", fill: "#fff" }),
  ];
  g.svg = [
    el("path", {
      d: "M4.8 3.2h10.4L12.6 16.4h-5.2z",
      fill: "#f08a2a",
      stroke: "#8a4e0c",
      "stroke-width": "0.9",
      "stroke-linejoin": "round",
    }),
    el("ellipse", { cx: "10", cy: "5.3", rx: "1.55", ry: "1.05", fill: "#fff6ea" }),
    stroke("M10 7.1v4.8", "#fff6ea", "1.15"),
  ];
  g.video = video();
  g.audio = [
    el("ellipse", {
      cx: "6.8",
      cy: "14.3",
      rx: "2.7",
      ry: "1.85",
      fill: "#e25b8c",
      transform: "rotate(-18 6.8 14.3)",
    }),
    stroke("M9.2 13.3V4.3", "#e25b8c", "1.65"),
    stroke("M9.2 4.3c2.3.55 4.5 1.25 5.3 2.9", "#e25b8c", "1.6"),
  ];
  g.archive = archive();
  g.pdf = [...tile("#e23b3b", "#a82020"), label("PDF", "#fff", "6.3", "13.2")];
  g.word = [
    ...tile("#2b579a", "#1b3c70"),
    stroke("M4.7 5.6 7.3 14.5 10 8.2l2.7 6.3 2.6-8.9", "#fff", "1.7"),
  ];
  g.sheet = [
    ...tile("#1f7a45", "#145c32"),
    stroke("M5 5.1h10v9.8H5zM5 8.35h10M5 11.6h10M8.35 5.1v9.8M11.7 5.1v9.8", "#fff", "1.1"),
  ];
  g.slides = [
    ...tile("#d24726", "#9a3016"),
    stroke("M7 15.2V5.2h4.3a3.15 3.15 0 0 1 0 6.3H7", "#fff", "1.8"),
  ];
  g.markup = [
    ...tile("#e44d26", "#b33212"),
    stroke("M7.6 7 4.5 10.1l3.1 3.1M12.4 7l3.1 3.1-3.1 3.1M11.3 6.1 8.5 13.9", "#fff", "1.55"),
  ];
  g.css = [
    ...tile("#1d6fb8", "#14528a"),
    stroke("M8.3 4.3 6.6 15.7M13.8 4.3 12.1 15.7M4.2 8h12.1M3.5 12.2h12.1", "#fff", "1.55"),
  ];
  g.js = [...tile("#f5c518", "#9a7408"), label("JS", "#2a2208", "8.2", "13.9")];
  g.ts = [...tile("#3178c6", "#1d4f86"), label("TS", "#fff", "8.2", "13.9")];
  g.react = react();
  g.python = python();
  g.rust = rust();
  g.go = [...tile("#00add8", "#067a99"), label("Go", "#fff", "8.4", "13.9")];
  g.java = [
    stroke("M8.3 3.5c.55.95.05 1.45.55 2.25", "#7eb4d4", "1.2"),
    stroke("M11.1 3.1c.55 1 .05 1.55.55 2.35", "#7eb4d4", "1.2"),
    el("path", {
      d: "M4.8 8h7.4v4.9a3.3 3.3 0 0 1-3.3 3.3H8.1A3.3 3.3 0 0 1 4.8 12.9z",
      fill: "#5382a1",
    }),
    stroke("M12.2 9.2h1.3a2.05 2.05 0 0 1 0 4.1H12.2", "#5382a1", "1.4"),
  ];
  g.kotlin = [
    ...tile("#7f52ff", "#5b32cc"),
    stroke("M6.2 4.8v10.4M6.2 10.1 13.8 4.8M6.2 9.9 14 15.2", "#fff", "1.85"),
  ];
  g.c = [
    ...tile("#00599c", "#03406f"),
    stroke("M12.6 6.2C8.3 6.2 5.6 7.8 5.6 10s2.7 3.8 7 3.8", "#fff", "1.85"),
  ];
  g.cpp = [
    ...tile("#004482", "#03325f"),
    stroke("M9.8 6.8C6.8 6.8 4.8 8.2 4.8 10s2 3.2 5 3.2", "#fff", "1.7"),
    stroke("M12.5 6.7h2.7M13.85 5.35v2.7", "#fff", "1.45"),
    stroke("M12.5 12.5h2.7M13.85 11.15v2.7", "#fff", "1.45"),
  ];
  g.csharp = [
    ...tile("#68217a", "#4c1460"),
    stroke("M9.6 6.5C6.6 6.5 4.7 8 4.7 10s1.9 3.5 4.9 3.5", "#fff", "1.65"),
    stroke("M12.3 6.1 11.1 13.9M15.3 6.1 14.1 13.9M10.7 8.3h5.2M10.3 11.5h5.2", "#fff", "1.2"),
  ];
  g.header = [...tile("#1f9a86", "#14685b"), stroke("M6 5.3v9.4M14 5.3v9.4M6 10h8", "#fff", "1.9")];
  g.ruby = [
    el("path", {
      d: "M4.2 7.4 10 2.9l5.8 4.5L10 17.3z",
      fill: "#d13b34",
      stroke: "#8e221c",
      "stroke-width": "0.7",
      "stroke-linejoin": "round",
    }),
    stroke("M4.4 7.4h11.2M7.2 7.4 10 3.2l2.8 4.2M7.2 7.4 10 16.6 12.8 7.4", "#ffd4d0", "0.85"),
  ];
  g.php = [...tile("#7377ad", "#4e5284"), label("php", "#fff", "6.6", "13.3")];
  g.swift = [
    ...tile("#f05138", "#b8321c"),
    stroke("M4 13C8.2 7.2 12.4 5.2 16.5 6.2", "#fff", "2.15"),
    stroke("M6.2 14.8c3.4-2.4 6.6-2.1 9.8.6", "#fff", "2"),
  ];
  g.lua = [
    ...tile("#10244f", "#8eb4ff"),
    el("path", {
      d: "M4.6 10a5 5 0 1 0 10 0 5 5 0 1 0-10 0zM9.4 10a3.9 3.9 0 1 0 7.8 0 3.9 3.9 0 1 0-7.8 0z",
      fill: "#d6e6ff",
      "fill-rule": "evenodd",
    }),
  ];
  g.vue = [
    el("path", { d: "M3 4h4.4L10 12.6 12.6 4H17L10 16.8z", fill: "#42b883" }),
    el("path", { d: "M7.3 4 10 10.2 12.7 4z", fill: "#35495e" }),
  ];
  g.svelte = [
    ...tile("#ff3e00", "#c23000"),
    stroke(
      "M13.2 6.3c-.8-1.5-4.4-1.7-5.1.2-.7 1.9 3.6 2.2 3.2 4.4-.5 2-4.2 2.3-5.3.5",
      "#fff",
      "1.75",
    ),
  ];
  g.notebook = [
    ...page("#f37726", "#c45a12", "#ffc7a3"),
    el("rect", { x: "6.1", y: "9.2", width: "7.2", height: "2.05", rx: "0.35", fill: "#fff" }),
    el("rect", { x: "6.1", y: "12.3", width: "5.2", height: "2.05", rx: "0.35", fill: "#ffe3cc" }),
  ];
  g.font = [...tile("#455a64", "#2c3e46"), label("Aa", "#fff", "8.4", "13.9")];
  g.binary = binary();
  g.cert = [
    el("path", {
      d: "M10 2.2 16.4 4.7v5.3c0 3.5-2.7 5.9-6.4 7.6-3.7-1.7-6.4-4.1-6.4-7.6V4.7z",
      fill: "#2f86b8",
      stroke: "#1a5270",
      "stroke-width": "0.75",
      "stroke-linejoin": "round",
    }),
    stroke("M7 10.2 9.2 12.5 13.3 7.7", "#fff", "1.65"),
  ];
  g.diff = [
    el("rect", { x: "2", y: "3.3", width: "7.4", height: "13.4", rx: "1.6", fill: "#e15b5b" }),
    stroke("M3.9 10h3.6", "#fff", "1.75"),
    el("rect", { x: "10.6", y: "3.3", width: "7.4", height: "13.4", rx: "1.6", fill: "#2f9d58" }),
    stroke("M12.5 10h3.6M14.3 8.2v3.6", "#fff", "1.7"),
  ];
  return g;
}

export const FILE_TYPE_GLYPHS = buildGlyphs();

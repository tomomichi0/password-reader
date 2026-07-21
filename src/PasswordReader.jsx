import React, { useState, useRef, useCallback, useEffect } from "react";

// ---- Kana grid used by this game's on-screen keyboard ----
const KANA_ROWS = [
  ["あ","い","う","え","お","か","き","く","け","こ","さ","し","す","せ","そ","た","ち","つ"],
  ["て","と","な","に","ぬ","ね","の","は","ひ","ふ","へ","ほ","ま","み","む","め","も","や"],
  ["ゆ","よ","ら","り","る","れ","ろ","わ","ん","が","ぎ","ぐ","げ","ご","ざ","じ","ず","ぜ"],
  ["ぞ","だ","で","ど","ば","び","ぶ","べ","ぼ","★"],
];
const ALPHABET = KANA_ROWS.flat();

// パスワード欄の実測座標（基準画像 2532x1170 = IMG_9360.png相当）
// 構造: 4ブロック × 1ブロック5文字 × 4行 = 最大80文字
const PASSWORD_GRID = {
  refW: 2532,
  refH: 1170,
  blockStartX: [637, 964, 1281, 1602], // 各ブロックの左端
  charW: 58.5,    // 1文字あたりの幅（実測: 空白列の位置から算出）
  charsPerBlock: 5,
  rowTop: [380, 468, 556, 644], // 各行の上端（4行目は3行分の間隔から外挿）
  rowH: 64,       // 1文字あたりの高さ
};

// ---- テンプレート画像 (public/kana-template.jpg) 上での文字盤の実測座標 ----
// 基準画像サイズ: 1374 x 1170 (FullSizeRender.jpeg)
const TEMPLATE_IMAGE_SIZE = { w: 1374, h: 1170 };
const TEMPLATE_ROWS = [
  { top: 636, bottom: 692, left: 225, cellW: 51.39, count: 18 },
  { top: 695, bottom: 751, left: 225, cellW: 51.39, count: 18 },
  { top: 754, bottom: 810, left: 225, cellW: 51.39, count: 18 },
  { top: 813, bottom: 869, left: 225, cellW: 51.39, count: 10 },
];
const TEMPLATE_SIZE = 40; // テンプレート/マス比較用の正規化サイズ(px)
const BINARIZE_THRESHOLD = 200; // これより暗い(0-255)なら「文字」とみなす

// 濁音 -> 清音の対応（この文字盤には半濁音「ぱぴぷぺぽ」は無い）
const DAKUON_TO_SEION = {
  が: "か", ぎ: "き", ぐ: "く", げ: "け", ご: "こ",
  ざ: "さ", じ: "し", ず: "す", ぜ: "せ", ぞ: "そ",
  だ: "た", で: "て", ど: "と",
  ば: "は", び: "ひ", ぶ: "ふ", べ: "へ", ぼ: "ほ",
};
const SEION_TO_DAKUON = Object.fromEntries(
  Object.entries(DAKUON_TO_SEION).map(([daku, sei]) => [sei, daku])
);
const DAKUTEN_THRESHOLD = 0.42; // 右上領域の暗さがこれを超えたら濁点ありと判定
const CONFIDENT_GAP = 0.08; // 1位と2位のスコア差がこれ以上なら濁点補正をスキップ（自信あり）

// 文字盤の各セルをテンプレート画像から切り出して {char, data(2値化Float32Array)} を作る
async function buildTemplates() {
  const img = new Image();
  img.src = `${import.meta.env.BASE_URL}kana-template.jpg`;
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
  });

  const scaleX = img.naturalWidth / TEMPLATE_IMAGE_SIZE.w;
  const scaleY = img.naturalHeight / TEMPLATE_IMAGE_SIZE.h;

  const canvas = document.createElement("canvas");
  canvas.width = TEMPLATE_SIZE;
  canvas.height = TEMPLATE_SIZE;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false; // Pythonの検証環境(最近傍補間相当)に合わせる

  const templates = [];
  let charIdx = 0;
  TEMPLATE_ROWS.forEach((row) => {
    for (let c = 0; c < row.count; c++) {
      const ch = ALPHABET[charIdx];
      charIdx++;
      if (!ch) continue;
      const sx = (row.left + c * row.cellW) * scaleX;
      const sy = row.top * scaleY;
      const sw = row.cellW * scaleX;
      const sh = (row.bottom - row.top) * scaleY;

      ctx.clearRect(0, 0, TEMPLATE_SIZE, TEMPLATE_SIZE);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, TEMPLATE_SIZE, TEMPLATE_SIZE);
      const { data } = ctx.getImageData(0, 0, TEMPLATE_SIZE, TEMPLATE_SIZE);
      templates.push({ char: ch, data: toBinary(data) });
    }
  });
  return templates;
}

// RGBA -> 2値化 Float32Array（暗い=1, 明るい=0）
function toBinary(rgba, threshold = BINARIZE_THRESHOLD) {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    out[i] = gray < threshold ? 1 : 0;
  }
  return out;
}

// 2つの2値化配列の平均二乗誤差（小さいほど似ている）
function mse(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return sum / a.length;
}

// 正規化画像の右上領域の暗さ(=濁点らしさ)を計算。size x size の1次元配列を2次元的に見る
function dakutenScore(binData, size = TEMPLATE_SIZE, yFrac = 0.35, xFrac = 0.55) {
  const y1 = Math.floor(size * yFrac);
  const x0 = Math.floor(size * xFrac);
  let sum = 0;
  let count = 0;
  for (let y = 0; y < y1; y++) {
    for (let x = x0; x < size; x++) {
      sum += binData[y * size + x];
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

// 与えられた2値化画像に最も近いテンプレート文字を探す（濁点補正つき）
function matchChar(binData, templates) {
  const ranked = templates
    .map((t) => ({ char: t.char, score: mse(binData, t.data) }))
    .sort((a, b) => a.score - b.score);

  let best = ranked[0].char;
  const gap = ranked.length > 1 ? ranked[1].score - ranked[0].score : Infinity;

  // 1位と2位が僅差の場合だけ、濁点の見た目で清音/濁音を判定し直す
  if (gap <= CONFIDENT_GAP) {
    const dscore = dakutenScore(binData);
    if (SEION_TO_DAKUON[best] && dscore > DAKUTEN_THRESHOLD) {
      best = SEION_TO_DAKUON[best];
    } else if (DAKUON_TO_SEION[best] && dscore < DAKUTEN_THRESHOLD) {
      best = DAKUON_TO_SEION[best];
    }
  }

  return { best, ranked: ranked.slice(0, 5) };
}

export default function PasswordReader() {
  const [imgUrl, setImgUrl] = useState(null);
  const [imgEl, setImgEl] = useState(null);
  const [cells, setCells] = useState([]); // {row,block,col,x,y,w,h,dataUrl,guess,confirmed,candidates}
  const [offset, setOffset] = useState({ x: 0, y: 0 }); // 基準座標系(refW/refH)でのズレ補正
  const [status, setStatus] = useState("文字盤を読み込み中…");
  const [templates, setTemplatesList] = useState(null); // [{char, data}]
  const canvasRef = useRef(null);
  const fileRef = useRef(null);

  // 起動時に文字盤テンプレートを1回だけ構築
  useEffect(() => {
    let cancelled = false;
    buildTemplates()
      .then((tpls) => {
        if (cancelled) return;
        setTemplatesList(tpls);
        setStatus("画像をアップロードしてね");
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("文字盤テンプレートの読み込みに失敗したよ。手動選択は使えるよ");
        setTemplatesList([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 画像サイズに合わせて全80マスの座標リストを作る（オフセット調整可）
  const computeCellPositions = (img, offsetX = 0, offsetY = 0) => {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const scaleX = w / PASSWORD_GRID.refW;
    const scaleY = h / PASSWORD_GRID.refH;
    const positions = [];
    PASSWORD_GRID.rowTop.forEach((rowTop, r) => {
      PASSWORD_GRID.blockStartX.forEach((blockX, b) => {
        for (let i = 0; i < PASSWORD_GRID.charsPerBlock; i++) {
          const x = (blockX + i * PASSWORD_GRID.charW + offsetX) * scaleX;
          const y = (rowTop + offsetY) * scaleY;
          positions.push({
            row: r,
            block: b,
            col: i,
            x,
            y,
            w: PASSWORD_GRID.charW * scaleX,
            h: PASSWORD_GRID.rowH * scaleY,
          });
        }
      });
    });
    return positions;
  };

  const handleFile = (file) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setImgEl(img);
      setImgUrl(url);
      setOffset({ x: 0, y: 0 });
      setCells([]);
      setStatus("自動で80マスに切り出したよ。ズレてたら下の矢印で微調整してね");
    };
    img.src = url;
  };

  const nudgeOffset = (dx, dy) => {
    setOffset((o) => ({ x: o.x + dx, y: o.y + dy }));
    setCells([]);
  };

  const sliceAndRead = useCallback(() => {
    if (!imgEl) return;
    const hasTemplates = templates && templates.length > 0;
    const positions = computeCellPositions(imgEl, offset.x, offset.y);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const newCells = [];

    for (const pos of positions) {
      const { x: cx, y: cy, w: cellW, h: cellH, row, block, col } = pos;
      canvas.width = 64;
      canvas.height = 64;
      ctx.clearRect(0, 0, 64, 64);
      ctx.drawImage(imgEl, cx, cy, cellW, cellH, 0, 0, 64, 64);
      const dataUrl = canvas.toDataURL();

      // マスが（ほぼ）空欄かどうかを判定：明るいピクセルの割合が高いなら文字なしとみなす
      const { data: cellRgba } = ctx.getImageData(0, 0, 64, 64);
      let brightCount = 0;
      for (let i = 0; i < cellRgba.length / 4; i++) {
        const gray = 0.299 * cellRgba[i * 4] + 0.587 * cellRgba[i * 4 + 1] + 0.114 * cellRgba[i * 4 + 2];
        if (gray > 210) brightCount++;
      }
      const isBlank = brightCount / (64 * 64) > 0.97;

      let guess = "";
      let candidates = [];
      if (!isBlank && hasTemplates) {
        const mCanvas = document.createElement("canvas");
        mCanvas.width = TEMPLATE_SIZE;
        mCanvas.height = TEMPLATE_SIZE;
        const mCtx = mCanvas.getContext("2d");
        mCtx.imageSmoothingEnabled = false; // Pythonの検証環境(最近傍補間相当)に合わせる
        mCtx.drawImage(imgEl, cx, cy, cellW, cellH, 0, 0, TEMPLATE_SIZE, TEMPLATE_SIZE);
        const { data: mData } = mCtx.getImageData(0, 0, TEMPLATE_SIZE, TEMPLATE_SIZE);
        const binData = toBinary(mData);
        const { best, ranked } = matchChar(binData, templates);
        guess = best || "";
        candidates = ranked;
      }

      newCells.push({
        row,
        block,
        col,
        dataUrl,
        guess,
        isBlank,
        candidates,
        autoGuess: guess,
      });
    }
    setCells(newCells);
    setStatus(
      hasTemplates
        ? "自動で候補を割り当てたよ。怪しいマスはプルダウンか候補ボタンで直してね"
        : "文字盤テンプレートがまだ読み込めてないので手動で選んでね"
    );
  }, [imgEl, offset, templates]);

  // 画像読み込み・オフセット変更・テンプレート読み込み完了のいずれかで自動再実行
  React.useEffect(() => {
    if (imgEl && templates !== null) {
      sliceAndRead();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imgEl, offset, templates]);

  const updateCell = (idx, char) => {
    setCells((prev) =>
      prev.map((cell, i) => (i === idx ? { ...cell, guess: char } : cell))
    );
  };

  const buildString = () => {
    // row -> block -> col の順で文字を組み立てる。全マス空欄の行はスキップ
    const rowsMap = new Map();
    cells.forEach((c) => {
      if (!rowsMap.has(c.row)) rowsMap.set(c.row, new Map());
      rowsMap.get(c.row).set(`${c.block}-${c.col}`, c.guess);
    });
    const result = [];
    const rowIndices = [...rowsMap.keys()].sort((a, b) => a - b);
    rowIndices.forEach((r) => {
      const blockMap = rowsMap.get(r);
      const blocks = [];
      for (let b = 0; b < 4; b++) {
        let block = "";
        for (let c = 0; c < 5; c++) {
          block += blockMap.get(`${b}-${c}`) || "";
        }
        blocks.push(block);
      }
      const rowStr = blocks.join(" ").trimEnd();
      if (rowStr.length > 0) result.push(rowStr);
    });
    return result;
  };

  const resultRows = buildString();
  const uncertainCount = cells.filter((c) => !c.isBlank && !c.guess).length;

  return (
    <div style={styles.page}>
      <div style={styles.header}>
        <div style={styles.headerBadge}>文字挿入</div>
        <h1 style={styles.title}>パスワード読み取りツール</h1>
        <div style={styles.headerBadge}>文字上書</div>
      </div>

      <div style={styles.card}>
        {!imgUrl && (
          <label style={styles.dropZone}>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => e.target.files[0] && handleFile(e.target.files[0])}
            />
            <div style={styles.dropInner}>
              <div style={{ fontSize: 40, marginBottom: 8 }}>📥</div>
              <div>パスワード画面のスクリーンショットを選択</div>
            </div>
          </label>
        )}

        {imgUrl && (
          <>
            <div style={styles.stage}>
              <img src={imgUrl} alt="uploaded" style={styles.stageImg} draggable={false} />
              {imgEl &&
                (() => {
                  const natW = imgEl.naturalWidth || imgEl.width;
                  const natH = imgEl.naturalHeight || imgEl.height;
                  const positions = computeCellPositions(imgEl, offset.x, offset.y);
                  return cells.map((cell, idx) => {
                    const pos = positions[idx];
                    if (!pos) return null;
                    return (
                      <div
                        key={idx}
                        style={{
                          ...styles.cellOverlay,
                          left: `${(pos.x / natW) * 100}%`,
                          top: `${(pos.y / natH) * 100}%`,
                          width: `${(pos.w / natW) * 100}%`,
                          height: `${(pos.h / natH) * 100}%`,
                          borderColor: cell.isBlank ? "rgba(217,77,77,0.35)" : "rgba(90,143,90,0.6)",
                        }}
                      />
                    );
                  });
                })()}
            </div>

            <div style={styles.nudgeGrid}>
              <span style={styles.nudgeLabel}>枠のズレ調整（画像等倍px）</span>
              <div style={styles.nudgeRow}>
                <button style={styles.nudgeBtn} onClick={() => nudgeOffset(0, -4)}>▲ 上</button>
              </div>
              <div style={styles.nudgeRow}>
                <button style={styles.nudgeBtn} onClick={() => nudgeOffset(-4, 0)}>◀ 左</button>
                <button style={styles.nudgeBtn} onClick={() => setOffset({ x: 0, y: 0 })}>リセット</button>
                <button style={styles.nudgeBtn} onClick={() => nudgeOffset(4, 0)}>右 ▶</button>
              </div>
              <div style={styles.nudgeRow}>
                <button style={styles.nudgeBtn} onClick={() => nudgeOffset(0, 4)}>▼ 下</button>
              </div>
            </div>

            <div style={styles.controls}>
              <button
                style={styles.buttonSecondary}
                onClick={() => {
                  setImgUrl(null);
                  setImgEl(null);
                  setOffset({ x: 0, y: 0 });
                  setCells([]);
                  setStatus("画像をアップロードしてね");
                }}
              >
                やり直す
              </button>
              <button style={styles.buttonPrimary} onClick={sliceAndRead}>
                読み取り直す
              </button>
            </div>
          </>
        )}

        <div style={styles.status}>{status}</div>
      </div>

      {cells.length > 0 && (
        <div style={styles.card}>
          <h2 style={styles.sectionTitle}>マスごとの文字選択（自動判定つき）</h2>
          <div style={styles.legend}>
            <span style={{ ...styles.legendDot, background: "#eef6ea", borderColor: "#5a8f5a" }} /> 自動候補あり
            <span style={{ ...styles.legendDot, background: "#f5e6e0", borderColor: "#c96a4a", marginLeft: 14 }} /> 空欄判定
          </div>
          {[0, 1, 2, 3].map((r) => {
            const rowCells = cells.filter((c) => c.row === r);
            if (rowCells.length === 0) return null;
            const rowAllBlank = rowCells.every((c) => c.isBlank);
            if (rowAllBlank) return null;
            return (
              <div key={r} style={styles.rowGroup}>
                <div style={styles.rowLabel}>行{r + 1}</div>
                <div style={styles.grid}>
                  {rowCells.map((cell) => {
                    const idx = cells.indexOf(cell);
                    return (
                      <div key={idx} style={styles.cellBox}>
                        <img src={cell.dataUrl} alt="" style={styles.cellImg} />
                        <select
                          value={cell.guess}
                          onChange={(e) => updateCell(idx, e.target.value)}
                          style={{
                            ...styles.select,
                            borderColor: cell.isBlank ? "#c96a4a" : cell.guess ? "#5a8f5a" : "#c9a86a",
                            background: cell.isBlank ? "#f5e6e0" : cell.guess ? "#eef6ea" : "#fffdf5",
                          }}
                        >
                          <option value="">?</option>
                          {ALPHABET.map((ch) => (
                            <option key={ch} value={ch}>
                              {ch}
                            </option>
                          ))}
                        </select>
                        {cell.candidates && cell.candidates.length > 1 && (
                          <div style={styles.candidateRow}>
                            {cell.candidates.map((c) => (
                              <button
                                key={c.char}
                                onClick={() => updateCell(idx, c.char)}
                                style={{
                                  ...styles.candidateBtn,
                                  fontWeight: c.char === cell.guess ? "bold" : "normal",
                                  borderColor: c.char === cell.guess ? "#5a8f5a" : "#d9c9a0",
                                }}
                                title={`誤差スコア: ${c.score.toFixed(3)}`}
                              >
                                {c.char}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {resultRows.length > 0 && (
        <div style={styles.card}>
          <h2 style={styles.sectionTitle}>読み取り結果</h2>
          {resultRows.map((row, i) => (
            <div key={i} style={styles.resultRow}>
              {row}
            </div>
          ))}
          {uncertainCount > 0 && (
            <div style={styles.warning}>
              ⚠ {uncertainCount}マス判定できてないよ。上のマスから直接選んでね
            </div>
          )}
          <button
            style={{ ...styles.buttonPrimary, marginTop: 12 }}
            onClick={() => navigator.clipboard.writeText(resultRows.join("\n"))}
          >
            コピー
          </button>
        </div>
      )}
    </div>
  );
}

const styles = {
  page: {
    fontFamily: "'Hiragino Maru Gothic Pro','Yu Gothic',sans-serif",
    background: "#2b2013",
    minHeight: "100vh",
    padding: "20px 14px 60px",
    color: "#3a2f1d",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    marginBottom: 18,
  },
  headerBadge: {
    background: "linear-gradient(#8a5a2a,#5e3a18)",
    color: "#f5e6c8",
    fontSize: 11,
    padding: "4px 10px",
    borderRadius: 10,
    border: "1px solid #c9a86a",
  },
  title: {
    color: "#f5e6c8",
    fontSize: 20,
    margin: 0,
    letterSpacing: 1,
    textShadow: "0 1px 2px #000",
  },
  card: {
    background: "#f5ecd2",
    border: "3px solid #c9a86a",
    borderRadius: 16,
    padding: 18,
    maxWidth: 760,
    margin: "0 auto 18px",
    boxShadow: "0 6px 0 #1a1208, 0 8px 20px rgba(0,0,0,0.4)",
  },
  dropZone: {
    display: "block",
    border: "3px dashed #b89a5f",
    borderRadius: 12,
    padding: "50px 20px",
    textAlign: "center",
    cursor: "pointer",
    background: "#fffdf5",
    color: "#7a6543",
  },
  dropInner: { pointerEvents: "none" },
  stage: {
    position: "relative",
    width: "100%",
    userSelect: "none",
    touchAction: "none",
    borderRadius: 8,
    overflow: "hidden",
    border: "2px solid #b89a5f",
  },
  stageImg: { width: "100%", display: "block", pointerEvents: "none" },
  boxOverlay: {
    position: "absolute",
    border: "2px solid #d94d4d",
    background: "rgba(217,77,77,0.15)",
    pointerEvents: "none",
  },
  controls: { display: "flex", gap: 10, marginTop: 12, justifyContent: "center" },
  buttonPrimary: {
    background: "linear-gradient(#e8c97a,#c9a34a)",
    border: "2px solid #8a6a2a",
    borderRadius: 8,
    padding: "10px 18px",
    fontWeight: "bold",
    color: "#3a2f1d",
    cursor: "pointer",
  },
  buttonSecondary: {
    background: "#e4dcc4",
    border: "2px solid #b89a5f",
    borderRadius: 8,
    padding: "10px 18px",
    color: "#5a4a2f",
    cursor: "pointer",
  },
  status: {
    textAlign: "center",
    marginTop: 12,
    fontSize: 13,
    color: "#7a6543",
  },
  sectionTitle: {
    fontSize: 15,
    margin: "0 0 12px",
    color: "#5a4a2f",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(5, 1fr)",
    gap: 8,
  },
  rowGroup: {
    marginBottom: 16,
  },
  rowLabel: {
    fontSize: 12,
    color: "#8a6a2a",
    fontWeight: "bold",
    marginBottom: 6,
  },
  cellOverlay: {
    position: "absolute",
    border: "1.5px solid",
    boxSizing: "border-box",
    pointerEvents: "none",
  },
  nudgeGrid: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 4,
    marginTop: 12,
  },
  nudgeLabel: {
    fontSize: 11,
    color: "#7a6543",
    marginBottom: 4,
  },
  nudgeRow: {
    display: "flex",
    gap: 6,
  },
  nudgeBtn: {
    background: "#e4dcc4",
    border: "2px solid #b89a5f",
    borderRadius: 6,
    padding: "6px 12px",
    fontSize: 13,
    color: "#5a4a2f",
    cursor: "pointer",
  },
  cellBox: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 6,
    background: "#fffdf5",
    border: "1px solid #d9c9a0",
    borderRadius: 8,
    padding: 8,
  },
  cellImg: {
    width: 44,
    height: 44,
    imageRendering: "pixelated",
    background: "#fff",
    border: "1px solid #ccc",
  },
  select: {
    width: "100%",
    fontSize: 16,
    padding: "4px 2px",
    borderRadius: 6,
    border: "2px solid #c9a86a",
    textAlign: "center",
  },
  resultRow: {
    fontSize: 20,
    letterSpacing: 4,
    fontWeight: "bold",
    padding: "6px 0",
    borderBottom: "1px dashed #c9a86a",
  },
  legend: {
    fontSize: 12,
    color: "#7a6543",
    marginBottom: 10,
    display: "flex",
    alignItems: "center",
  },
  legendDot: {
    display: "inline-block",
    width: 12,
    height: 12,
    borderRadius: 3,
    border: "1px solid",
    marginRight: 4,
  },
  candidateRow: {
    display: "flex",
    gap: 3,
    flexWrap: "wrap",
    justifyContent: "center",
  },
  candidateBtn: {
    fontSize: 12,
    padding: "2px 5px",
    borderRadius: 4,
    border: "1px solid #d9c9a0",
    background: "#fff",
    cursor: "pointer",
  },
  warning: {
    marginTop: 10,
    fontSize: 13,
    color: "#a04a2a",
    background: "#fbeee6",
    border: "1px solid #e0b09a",
    borderRadius: 6,
    padding: "8px 10px",
  },
};

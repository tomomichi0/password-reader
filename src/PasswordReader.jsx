import React, { useState, useRef, useCallback } from "react";

// ---- Kana grid used by this game's on-screen keyboard ----
const KANA_ROWS = [
  ["あ","い","う","え","お","か","き","く","け","こ","さ","し","す","せ","そ","た","ち","つ"],
  ["て","と","な","に","ぬ","ね","の","は","ひ","ふ","へ","ほ","ま","み","む","め","も","や"],
  ["ゆ","よ","ら","り","る","れ","ろ","わ","ん","が","ぎ","ぐ","げ","ご","ざ","じ","ず","ぜ"],
  ["ぞ","だ","で","ど","ば","び","ぶ","べ","ぼ","★"],
];
const ALPHABET = KANA_ROWS.flat();

// この端末（この画面サイズ比）で固定のパスワード欄の位置（画像サイズに対する割合）
// 基準画像: 2532x1170 のスクリーンショットから算出
const FIXED_BOX_RATIO = {
  left: 640 / 2532,
  top: 370 / 1170,
  right: 1930 / 2532,
  bottom: 650 / 1170,
};

export default function PasswordReader() {
  const [imgUrl, setImgUrl] = useState(null);
  const [imgEl, setImgEl] = useState(null);
  const [cells, setCells] = useState([]); // {x,y,w,h,dataUrl,guess,confirmed}
  const [gridBox, setGridBox] = useState(null); // {x,y,w,h,rows,cols}
  const [status, setStatus] = useState("画像をアップロードしてね");
  const [templates, setTemplates] = useState({}); // char -> imageData (grayscale array)
  const [editingIdx, setEditingIdx] = useState(null);
  const canvasRef = useRef(null);
  const fileRef = useRef(null);

  const computeFixedBox = (img) => {
    const left = FIXED_BOX_RATIO.left * img.width;
    const top = FIXED_BOX_RATIO.top * img.height;
    const right = FIXED_BOX_RATIO.right * img.width;
    const bottom = FIXED_BOX_RATIO.bottom * img.height;
    return {
      x: left,
      y: top,
      w: right - left,
      h: bottom - top,
      rows: 4,
      cols: 4,
    };
  };

  const handleFile = (file) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setImgEl(img);
      setImgUrl(url);
      const box = computeFixedBox(img);
      setGridBox(box);
      setCells([]);
      setStatus("自動で枠を検出したよ。ズレてたら枠をドラッグで直してね");
    };
    img.src = url;
  };

  // --- manual box draw for the password grid ---
  const [drag, setDrag] = useState(null);
  const stageRef = useRef(null);

  const getRelPos = (e) => {
    const rect = stageRef.current.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: ((clientX - rect.left) / rect.width) * imgEl.width,
      y: ((clientY - rect.top) / rect.height) * imgEl.height,
    };
  };

  const onDown = (e) => {
    if (!imgEl) return;
    const p = getRelPos(e);
    setDrag({ startX: p.x, startY: p.y, x: p.x, y: p.y, w: 0, h: 0 });
  };
  const onMove = (e) => {
    if (!drag) return;
    const p = getRelPos(e);
    setDrag((d) => ({
      ...d,
      x: Math.min(d.startX, p.x),
      y: Math.min(d.startY, p.y),
      w: Math.abs(p.x - d.startX),
      h: Math.abs(p.y - d.startY),
    }));
  };
  const onUp = () => {
    if (drag && drag.w > 20 && drag.h > 20) {
      setGridBox({ x: drag.x, y: drag.y, w: drag.w, h: drag.h, rows: 4, cols: 4 });
      setCells([]);
      setStatus("枠を調整したよ。自動で読み取り直すね");
    }
    setDrag(null);
  };

  const sliceAndRead = useCallback(() => {
    if (!imgEl || !gridBox) return;
    const { x, y, w, h, rows, cols } = gridBox;
    const cellW = w / cols;
    const cellH = h / rows;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const newCells = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = x + c * cellW;
        const cy = y + r * cellH;
        canvas.width = 64;
        canvas.height = 64;
        ctx.clearRect(0, 0, 64, 64);
        ctx.drawImage(imgEl, cx, cy, cellW, cellH, 0, 0, 64, 64);
        const dataUrl = canvas.toDataURL();
        newCells.push({
          row: r,
          col: c,
          dataUrl,
          guess: "",
          confirmed: false,
        });
      }
    }
    setCells(newCells);
    setStatus("各マスに文字候補を割り当ててね（プルダウンで選択・確定）");
  }, [imgEl, gridBox]);

  // 画像読み込み＆固定枠が揃ったら自動でマス分割まで実行
  React.useEffect(() => {
    if (imgEl && gridBox && cells.length === 0) {
      sliceAndRead();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imgEl, gridBox]);

  const updateCell = (idx, char) => {
    setCells((prev) =>
      prev.map((cell, i) => (i === idx ? { ...cell, guess: char, confirmed: true } : cell))
    );
  };

  const buildString = () => {
    // group by row, join non-empty
    const rows = [[], [], [], []];
    cells.forEach((c) => {
      if (c.guess) rows[c.row].push(c.guess);
    });
    return rows.map((r) => r.join("")).filter((r) => r.length > 0);
  };

  const resultRows = buildString();
  const allConfirmed = cells.length > 0 && cells.every((c) => c.confirmed || c.guess === "");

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
            <div
              ref={stageRef}
              style={styles.stage}
              onMouseDown={onDown}
              onMouseMove={onMove}
              onMouseUp={onUp}
              onTouchStart={onDown}
              onTouchMove={onMove}
              onTouchEnd={onUp}
            >
              <img src={imgUrl} alt="uploaded" style={styles.stageImg} draggable={false} />
              {drag && (
                <div
                  style={{
                    ...styles.boxOverlay,
                    left: `${(drag.x / imgEl.width) * 100}%`,
                    top: `${(drag.y / imgEl.height) * 100}%`,
                    width: `${(drag.w / imgEl.width) * 100}%`,
                    height: `${(drag.h / imgEl.height) * 100}%`,
                  }}
                />
              )}
              {gridBox && !drag && (
                <div
                  style={{
                    ...styles.boxOverlay,
                    left: `${(gridBox.x / imgEl.width) * 100}%`,
                    top: `${(gridBox.y / imgEl.height) * 100}%`,
                    width: `${(gridBox.w / imgEl.width) * 100}%`,
                    height: `${(gridBox.h / imgEl.height) * 100}%`,
                  }}
                />
              )}
            </div>

            <div style={styles.controls}>
              <button
                style={styles.buttonSecondary}
                onClick={() => {
                  setImgUrl(null);
                  setImgEl(null);
                  setGridBox(null);
                  setCells([]);
                  setStatus("画像をアップロードしてね");
                }}
              >
                やり直す
              </button>
              <button
                style={styles.buttonPrimary}
                disabled={!gridBox}
                onClick={sliceAndRead}
              >
                読み取り直す
              </button>
            </div>
          </>
        )}

        <div style={styles.status}>{status}</div>
      </div>

      {cells.length > 0 && (
        <div style={styles.card}>
          <h2 style={styles.sectionTitle}>マスごとの文字選択</h2>
          <div style={styles.grid}>
            {cells.map((cell, idx) => (
              <div key={idx} style={styles.cellBox}>
                <img src={cell.dataUrl} alt="" style={styles.cellImg} />
                <select
                  value={cell.guess}
                  onChange={(e) => updateCell(idx, e.target.value)}
                  style={{
                    ...styles.select,
                    borderColor: cell.confirmed ? "#5a8f5a" : "#c9a86a",
                    background: cell.confirmed ? "#eef6ea" : "#fffdf5",
                  }}
                >
                  <option value="">?</option>
                  {ALPHABET.map((ch) => (
                    <option key={ch} value={ch}>
                      {ch}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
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
    gridTemplateColumns: "repeat(4, 1fr)",
    gap: 10,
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
};

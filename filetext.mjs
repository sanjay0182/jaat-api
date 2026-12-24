// filetext.mjs - attached file se text nikalo (code/text, PDF, docx, xlsx, pptx), taaki wo seedha prompt me ja sake.
// Venice ke guest page ka upload har type ki file nahi padhta, isliye upload par bharosa nahi karte.
// Jis file ka text na nikle (photo, audio, scanned PDF) uske liye null: wo pehle jaisi page par upload hoti hai.
import { inflateRawSync } from "node:zlib";

const MAX_XML = 20 * 1024 * 1024; // zip ke andar ek file max itni (zip bomb se bachav)

// chhota zip reader: docx/xlsx/pptx andar se zip hi hote hain
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("zip kharab");
  let p = buf.readUInt32LE(e + 16);
  const out = new Map();
  for (let i = 0, n = buf.readUInt16LE(e + 10); i < n; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    const at = buf.readUInt32LE(p + 42), name = buf.toString("utf8", p + 46, p + 46 + nl);
    out.set(name, () => {
      const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
      const raw = buf.subarray(start, start + size);
      return (method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_XML }) : raw).toString("utf8");
    });
    p += 46 + nl + xl + cl;
  }
  return out;
}

const unxml = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const byNum = (a, b) => a.localeCompare(b, "en", { numeric: true });

function office(buf, ext) {
  const z = unzip(buf);
  const get = (n) => (z.has(n) ? z.get(n)() : "");
  const tagText = (x, tag) => [...x.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => unxml(m[1]));
  if (ext === "docx")
    return unxml(get("word/document.xml").replace(/<w:tab\/>/g, "\t").replace(/<\/w:p>|<w:br\/>/g, "\n").replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, "").replace(/<[^>]+>/g, ""));
  if (ext === "pptx")
    return [...z.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(byNum)
      .map((n, i) => "--- Slide " + (i + 1) + " ---\n" + tagText(get(n), "a:t").join("\n")).join("\n\n");
  // xlsx
  const shared = [...get("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => tagText(m[1], "t").join(""));
  return [...z.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort(byNum).map((n, i) => {
    const rows = [...get(n).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) =>
      [...r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
        const v = tagText(c[2] || "", "v")[0] ?? tagText(c[2] || "", "t").join("");
        const ref = /r="([A-Z]+\d+)"/.exec(c[1])?.[1] || "";
        return v === "" ? "" : ref + "=" + (/t="s"/.test(c[1]) ? shared[+v] : v);
      }).filter(Boolean).join(" | "));
    return "--- Sheet " + (i + 1) + " ---\n" + rows.filter(Boolean).join("\n");
  }).join("\n\n");
}

async function pdf(buf, limit) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(buf), verbosity: 0 });
  const doc = await task.promise;
  let out = "";
  try {
    for (let i = 1; i <= doc.numPages && out.length <= limit; i++) {
      const c = await (await doc.getPage(i)).getTextContent();
      const t = c.items.map((it) => (it.str ?? "") + (it.hasEOL ? "\n" : "")).join("").trim();
      if (t) out += "--- Page " + i + " ---\n" + t + "\n\n";
    }
  } finally { await task.destroy(); }
  return out;
}

// plain text / code: naam kuch bhi ho, andar binary (NUL / galat UTF-8) na ho to text hai
function plain(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString("utf16le", 2);
  if (buf.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { return null; }
}

export async function extractText(name, mime, buf, limit = 60000) {
  const ext = (String(name).split(".").pop() || "").toLowerCase();
  if (/^(image|audio|video)\//i.test(mime || "") && !/^image\/svg/i.test(mime)) return null;
  try {
    let t;
    if (ext === "pdf" || mime === "application/pdf" || buf.toString("latin1", 0, 5) === "%PDF-") t = await pdf(buf, limit);
    else if (/^(docx|xlsx|pptx)$/.test(ext)) t = office(buf, ext);
    else t = plain(buf);
    return t && t.trim() ? t : null;
  } catch (e) { console.log("filetext fail:", name, String(e.message).slice(0, 120)); return null; }
}

// kai files ke text ko budget me baanto: chhoti file poori, bachi jagah badi files ko
export function fileBlock(docs, budget) {
  const share = new Map(); let left = budget, n = docs.length;
  for (const d of [...docs].sort((a, b) => a.text.length - b.text.length)) {
    const s = Math.min(d.text.length, Math.floor(left / n--));
    share.set(d, s); left -= s;
  }
  return docs.map((d) => {
    const s = share.get(d), cut = s < d.text.length;
    return "[Attached file: " + d.name + "]\n" + d.text.slice(0, s) +
      (cut ? "\n(NOTE: file is too long, only the first part is shown. Tell the user you could read only the first part.)" : "") + "\n[end of file]";
  }).join("\n\n");
}

/* モデル設定編集 (設計書 12.6)。素の JS。 */
"use strict";
const API = "cgi-bin/api.py";
const TABS = [
  ["全体", ["sim.csv"]],
  ["搬送", ["areas.csv", "stockers.csv", "cleanliner.csv"]],
  ["設備", ["equipments.csv", "tool_groups.csv", "qualifications.csv"]],
  ["レシピ", ["recipes.csv", "setups.csv"]],
  ["製品・工程", ["products.csv", "routes.csv"]],
  ["投入", ["release.csv"]],
];
const ME = {
  cid: "", files: {}, spec: {}, simSpec: {}, rev: "none",
  model: "", readonly: false, dirty: false, errs: [],
  undo: [], redo: [], tab: 0, sub: 0, routeFilter: "",
  renames: [], notice: "", pkSet: new Set(),
};
const RENAME_RE = /^[A-Za-z0-9_:-]{1,64}$/;
// client_id はタブ単位で保持(リロードで「他者ロック」化しないため)
ME.cid = sessionStorage.fabsim_client_id || "";
if (!/^[0-9a-f]{16,32}$/.test(ME.cid)) {
  for (let i = 0; i < 16; i++)
    ME.cid += "0123456789abcdef"[Math.floor(Math.random() * 16)];
  sessionStorage.fabsim_client_id = ME.cid;
}
const $m = id => document.getElementById(id);

function mApi(a, p, post) {
  let url = API + "?action=" + a, o = { headers: {} };
  if (post) {
    o.method = "POST";
    o.headers["X-Requested-With"] = "fabsim";
    o.headers["Content-Type"] = "application/json";
    o.body = JSON.stringify(p);
  } else if (p) url += "&" + new URLSearchParams(p);
  return fetch(url, o).then(r => r.json());
}
const specOf = fn => ME.spec[fn] || [];

// ---------- 読込 ----------
async function meLoadModels() {
  const r = await mApi("models");
  const q = new URLSearchParams(location.search).get("model");
  $m("meModel").innerHTML = r.models.map(m =>
    `<option ${m === q ? "selected" : ""}>${m}</option>`).join("");
}
async function meLoad(forceLock) {
  ME.model = $m("meModel").value;
  if (forceLock) {
    const fk = await mApi("model_lock",
      { model: ME.model, client_id: ME.cid, force: true }, true);
    if (!fk.ok) { alert("ロック引継ぎ失敗: " + fk.error); return; }
  }
  const r = await mApi("model_files",
                       { model: ME.model, client_id: ME.cid });
  if (!r.ok) { alert("model_files: " + r.error); return; }
  ME.files = r.files; ME.spec = r.spec; ME.simSpec = r.sim_spec;
  ME.rev = r.revision;
  ME.canEdit = !!r.can_edit;
  ME.readonly = !r.can_edit || (r.lock.locked && !r.lock.mine);
  if (r.can_edit && !r.lock.mine) {
    const lk = await mApi("model_lock",
      { model: ME.model, client_id: ME.cid }, true);
    if (!lk.ok) {
      const msg = "他のタブ/ユーザーが編集中です: " + (lk.owner || "?") +
        (lk.remaining ? " (残り " + lk.remaining + " 秒)" : "") +
        "\n\nロックを引き継いで編集しますか？\n(キャンセルすると読み取り専用で開きます)";
      if (confirm(msg)) return meLoad(true);
      ME.readonly = true;
    } else {
      ME.readonly = false;
    }
  }
  // ref 先(=主キー列)の集合 "file:col"。リネーム対象の判定に使う。
  ME.pkSet = new Set();
  for (const spec of Object.values(ME.spec))
    for (const c of spec) if (c[2] === "ref") ME.pkSet.add(c[3]);
  for (const v of Object.values(ME.simSpec))
    if (v[0] && v[0].startsWith("ref:")) ME.pkSet.add(v[0].slice(4));
  ME.dirty = false; ME.undo = []; ME.redo = []; ME.errs = [];
  ME.renames = []; ME.notice = "";
  meStatus();
  meRenderTabs();
}
function meStatus() {
  $m("meStatus").textContent =
    (ME.readonly ? "読み取り専用 " : "") +
    (ME.dirty ? "未保存変更あり" : "保存済み") +
    (ME.notice ? " / " + ME.notice : "");
  const tl = $m("meTakeLock");
  if (tl) tl.hidden = !(ME.readonly && ME.canEdit);
  const bk = $m("meBack");
  if (bk && ME.model) bk.href = "index.html?model=" + encodeURIComponent(ME.model);
  const tl2 = $m("meToLayout");
  if (tl2 && ME.model)
    tl2.href = "index.html?model=" + encodeURIComponent(ME.model) + "&edit=1";
}
$m("meTakeLock").onclick = () => {
  if (!ME.dirty || confirm("未保存の変更を破棄して最新状態を引き継ぎますか？"))
    meLoad(true);
};
$m("meModel").onchange = () => { if (meConfirmDirty()) meLoad(); };
function meConfirmDirty() {
  return !ME.dirty || confirm("未保存の変更を破棄しますか?");
}

// ---------- タブ・テーブル描画 ----------
function meRenderTabs() {
  $m("meTabs").innerHTML = TABS.map(([name], i) =>
    `<button class="${i === ME.tab ? "on" : ""}" data-i="${i}">${name}</button>`
  ).join("");
  $m("meTabs").querySelectorAll("button").forEach(b =>
    b.onclick = () => { ME.tab = +b.dataset.i; ME.sub = 0; meRenderTabs(); });
  const files = TABS[ME.tab][1];
  ME.sub = Math.min(ME.sub, files.length - 1);
  $m("meSubTabs").innerHTML = files.map((f, i) =>
    `<button class="${i === ME.sub ? "on" : ""}" data-i="${i}">${f}</button>`
  ).join("") + meExtraButtons(files[ME.sub]);
  $m("meSubTabs").querySelectorAll("button[data-i]").forEach(b =>
    b.onclick = () => { ME.sub = +b.dataset.i; meRenderTabs(); });
  meRenderTable(files[ME.sub]);
  meRenderErrs();
}
function meExtraButtons(fn) {
  let s = `<button id="meAddRow">+行追加</button>`;
  if (fn === "routes.csv")
    s += ` <label>製品 <select id="meRouteFilter"></select></label>` +
         `<button id="meSeqFix">seqを10刻みで振り直し</button>`;
  return s;
}

function refOptions(ref) {
  const [fn, col] = ref.split(":");
  const t = ME.files[fn];
  if (!t) return [];
  const idx = t.cols.indexOf(col);
  const set = new Set();
  for (const r of t.rows) if (r[idx] !== "") set.add(r[idx]);
  return [...set];
}
function simOpts(key) {
  const s = ME.simSpec[key];
  return s && s[0] === "enum" ? s[1] : null;
}
function simRef(key) {
  const s = ME.simSpec[key];
  return s && s[0] && s[0].startsWith("ref:") ? s[0].slice(4) : null;
}

function cellHtml(fn, ri, ci, col, val, spec) {
  const dis = ME.readonly ? "disabled" : "";
  const errCls = meHasErr(fn, ri, col) ? "err" : "";
  let inner;
  if (spec && spec[2] === "enum") {
    const opts = spec[3] || [];
    inner = `<select ${dis}>${["", ...opts].map(o =>
      `<option ${o === val ? "selected" : ""}>${o}</option>`).join("")}
      </select>`;
  } else if (spec && spec[2] === "ref") {
    let opts = refOptions(spec[3]);
    if (val && !opts.includes(val)) opts = [val, ...opts];
    inner = `<select ${dis}><option value=""></option>${opts.map(o =>
      `<option ${o === val ? "selected" : ""}>${o}</option>`).join("")}
      </select>`;
  } else if (spec && (spec[2] === "int" || spec[2] === "float")) {
    inner = `<input type="number" step="any" value="${esc(val)}" ${dis}>`;
  } else {
    inner = `<input type="text" value="${esc(val)}" ${dis}>`;
  }
  return `<td class="${errCls}" data-r="${ri}" data-c="${col}"
          title="${esc(spec ? spec[5] : "")}">${inner}</td>`;
}
const esc = s => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
function meHasErr(fn, ri, col) {
  return ME.errs.some(e => e.f === fn && e.r === ri &&
                       (e.c === col || e.c === "-"));
}

function meRenderTable(fn) {
  const t = ME.files[fn], spec = specOf(fn);
  let html = `<h3>${fn}</h3><table><tr>`;
  html += spec.map(c =>
    `<th title="${esc(c[5])}"><div>${c[0]}${c[1] ? "*" : ""}</div>` +
    `<div class="th-sub">${esc(c[5])}</div></th>`).join("");
  if (fn === "sim.csv") html += `<th><div>説明</div><div class="th-sub">単位・意味</div></th>`;
  html += `<th></th></tr>`;
  const rows = fn === "routes.csv" && ME.routeFilter
    ? t.rows.map((r, i) => [r, i]).filter(([r]) =>
        r[t.cols.indexOf("product")] === ME.routeFilter)
    : t.rows.map((r, i) => [r, i]);
  for (const [row, ri] of rows) {
    html += `<tr>`;
    const simKey = fn === "sim.csv" ? row[t.cols.indexOf("key")] : "";
    const simSo = simKey ? ME.simSpec[simKey] : null;
    for (let ci = 0; ci < t.cols.length; ci++) {
      const col = t.cols[ci];
      let spec2 = spec.find(c => c[0] === col);
      if (fn === "sim.csv" && col === "value" && !spec2) spec2 = null;
      if (fn === "sim.csv" && col === "value") {
        const so = simSo;
        if (so && so[0] === "enum")
          spec2 = [col, 0, "enum", so[1], "", so[2]];
        else if (so && so[0] && so[0].startsWith("ref:"))
          spec2 = [col, 0, "ref", so[0].slice(4), "", so[2]];
        else if (so && (so[0] === "int" || so[0] === "float"))
          spec2 = [col, 0, so[0], null, "", so[2]];
      }
      html += cellHtml(fn, ri, ci, col, row[ci], spec2);
    }
    if (fn === "sim.csv")
      html += `<td class="sim-desc">${esc(simSo ? simSo[2] : "")}</td>`;
    html += `<td class="rowbtns">` +
      `<button data-a="dup" data-r="${ri}" title="複製">⧉</button>` +
      `<button data-a="del" data-r="${ri}" title="削除">✕</button>` +
      (fn === "routes.csv" ?
       `<button data-a="up" data-r="${ri}" title="上へ">↑</button>` +
       `<button data-a="dn" data-r="${ri}" title="下へ">↓</button>` : "") +
      `</td></tr>`;
  }
  html += `</table>`;
  if (fn === "sim.csv")
    html += `<div id="meSimHint">` + Object.entries(ME.simSpec)
      .map(([k, v]) => `${k}: ${v[2]}`).join("　") + `</div>`;
  $m("meTable").innerHTML = html;
  if (fn === "routes.csv") {
    const pf = $m("meRouteFilter");
    if (pf) {
      const prods = refOptions("products.csv:product");
      pf.innerHTML = `<option value="">(すべて)</option>` +
        prods.map(p => `<option ${p === ME.routeFilter ? "selected" : ""}>
          ${p}</option>`).join("");
      pf.onchange = () => { ME.routeFilter = pf.value; meRenderTabs(); };
    }
    const sf = $m("meSeqFix");
    if (sf) sf.onclick = meSeqFix;
  }
  const ar = $m("meAddRow");
  if (ar) ar.onclick = () => meRowOp(fn, "add", -1);
  $m("meTable").querySelectorAll("input,select").forEach(el => {
    el.onchange = e => {
      const td = e.target.closest("td");
      meCellEdit(fn, +td.dataset.r, td.dataset.c, e.target.value);
    };
  });
  $m("meTable").querySelectorAll("button[data-a]").forEach(b =>
    b.onclick = () => meRowOp(fn, b.dataset.a, +b.dataset.r));
}

// ---------- 編集操作(Undo 対応・スナップショット) ----------
// スナップショットは files とリネーム一覧を抱き合わせる
// (リネーム+カスケードを Undo 1 ステップにし、保存時 renames と不整合にしない)。
function meSnap() {
  ME.notice = "";
  ME.undo.push(JSON.stringify({ files: ME.files, renames: ME.renames }));
  if (ME.undo.length > 100) ME.undo.shift();
  ME.redo = [];
}
function meUndo() {
  const s = ME.undo.pop();
  if (!s) return;
  ME.redo.push(JSON.stringify({ files: ME.files, renames: ME.renames }));
  const o = JSON.parse(s);
  ME.files = o.files; ME.renames = o.renames || []; ME.notice = "";
  ME.dirty = true; meStatus(); meRenderTabs();
}
function meRedo() {
  const s = ME.redo.pop();
  if (!s) return;
  ME.undo.push(JSON.stringify({ files: ME.files, renames: ME.renames }));
  const o = JSON.parse(s);
  ME.files = o.files; ME.renames = o.renames || []; ME.notice = "";
  ME.dirty = true; meStatus(); meRenderTabs();
}
// 参照列(メタデータの ref 先が fn:col の列)の値を一括置換する。
// sim.csv の value も SIM_SPECS の ref: を見て置換(release_stocker 等)。
function meCascadeRename(fn, col, oldV, newV) {
  const target = fn + ":" + col;
  let n = 0;
  for (const [fn2, spec] of Object.entries(ME.spec)) {
    const t = ME.files[fn2];
    if (!t) continue;
    for (const c of spec) {
      if (c[2] === "ref" && c[3] === target) {
        const ci = t.cols.indexOf(c[0]);
        for (const r of t.rows)
          if (r[ci] === oldV) { r[ci] = newV; n++; }
      }
    }
    if (fn2 === "sim.csv") {
      const ki = t.cols.indexOf("key"), vi = t.cols.indexOf("value");
      for (const r of t.rows) {
        const so = ME.simSpec[r[ki]];
        if (so && so[0] === "ref:" + target && r[vi] === oldV) {
          r[vi] = newV; n++;
        }
      }
    }
  }
  return n;
}
function meCellEdit(fn, ri, col, val) {
  const t = ME.files[fn], ci = t.cols.indexOf(col);
  const old = t.rows[ri][ci];
  if (old === val) return;
  if (ME.pkSet.has(fn + ":" + col)) {
    // 主キーのリネーム: 他行と重複する新名は保存時に検証エラーになるので拒否
    if (val && t.rows.some((r, i) => i !== ri && r[ci] === val)) {
      alert(val + " は既に使われています(主キーの重複)");
      meRenderTabs();
      return;
    }
    meSnap();
    t.rows[ri][ci] = val;
    const n = old === "" ? 0 : meCascadeRename(fn, col, old, val);
    // layout.csv 追従用にサーバーへ送るリネーム履歴
    // (old/new が保存側の許容形式を満たす場合のみ記録)
    if (RENAME_RE.test(old) && RENAME_RE.test(val))
      ME.renames.push({ kind: fn, col: col, old: old, new: val });
    ME.notice = n ? "参照 " + n + " 箇所を更新" : "";
    ME.dirty = true; meStatus();
    return;
  }
  meSnap();
  t.rows[ri][ci] = val;
  ME.dirty = true; meStatus();
}
function meRowOp(fn, op, ri) {
  if (ME.readonly) return;
  meSnap();
  const t = ME.files[fn];
  if (op === "add") {
    t.rows.push(specOf(fn).map(c => c[4] == null ? "" : String(c[4])));
  } else if (op === "dup") {
    t.rows.splice(ri + 1, 0, [...t.rows[ri]]);
  } else if (op === "del") {
    const warn = meRefWarn(fn, t.rows[ri]);
    t.rows.splice(ri, 1);
    if (warn) alert("警告: " + warn);
  } else if (op === "up" && ri > 0) {
    [t.rows[ri - 1], t.rows[ri]] = [t.rows[ri], t.rows[ri - 1]];
  } else if (op === "dn" && ri < t.rows.length - 1) {
    [t.rows[ri], t.rows[ri + 1]] = [t.rows[ri + 1], t.rows[ri]];
  } else { ME.undo.pop(); return; }
  ME.dirty = true; meStatus(); meRenderTabs();
}
function meRefWarn(fn, row) {
  // 削除する行の主キー(先頭列)を参照している他表の行を警告
  const key = row[0];
  const refs = [];
  for (const [fn2, spec] of Object.entries(ME.spec)) {
    for (const c of spec)
      if (c[2] === "ref" && c[3] === fn + ":" + specOf(fn)[0][0]) {
        const t = ME.files[fn2], ci = t.cols.indexOf(c[0]);
        const n = t.rows.filter(r => r[ci] === key).length;
        if (n) refs.push(`${fn2}(${c[0]}): ${n}行`);
      }
  }
  return refs.length ? `${key} を参照する行があります: ${refs.join(", ")}`
                     : "";
}
function meSeqFix() {
  meSnap();
  const t = ME.files["routes.csv"];
  const pi = t.cols.indexOf("product"), si = t.cols.indexOf("seq");
  const groups = {};
  for (const r of t.rows) (groups[r[pi]] = groups[r[pi]] || []).push(r);
  for (const g of Object.values(groups))
    g.forEach((r, i) => { r[si] = String((i + 1) * 10); });
  ME.dirty = true; meStatus(); meRenderTabs();
}

// ---------- 検証・保存 ----------
function meErrLine(s) {
  const m = s.match(/^([^:]+\.csv):(\d+|-):?\s*(?:列\[([^\]]+)\])?/);
  if (!m) return { f: "", r: -1, c: "-", s };
  return { f: m[1], r: m[2] === "-" ? -1 : +m[2] - 2, c: m[3] || "-", s };
}
function meRenderErrs() {
  $m("meErrs").innerHTML = ME.errs.map(e =>
    `<div class="${e.warn ? "w" : ""}" data-f="${e.f}">${e.warn ? "⚠ " : ""}${esc(e.s)}</div>`
  ).join("") || "<div>なし</div>";
  $m("meErrs").querySelectorAll("div[data-f]").forEach(d =>
    d.onclick = () => meJump(d.dataset.f, ME.errs[
      [...$m("meErrs").querySelectorAll("div")].indexOf(d)]));
}
function meJump(f, e) {
  const ti = TABS.findIndex(t => t[1].includes(f));
  if (ti >= 0) { ME.tab = ti; ME.sub = TABS[ti][1].indexOf(f); meRenderTabs(); }
  if (e.r >= 0) {
    const td = $m("meTable").querySelector(`td[data-r="${e.r}"]`);
    if (td) { td.scrollIntoView({ block: "center" });
      const el = td.querySelector("input,select");
      if (el) el.focus(); }
  }
}
async function meValidate() {
  $m("meVStatus").textContent = "検証中…";
  const r = await mApi("model_validate",
                       { model: ME.model, files: ME.files }, true);
  if (!r.ok && r.error && r.error !== "invalid" &&
      r.error !== "validation") {
    $m("meVStatus").textContent = "失敗: " + r.error; return false;
  }
  ME.errs = [...(r.errors || r.detail || []).map(s => meErrLine(s)),
             ...(r.warnings || []).map(s =>
               Object.assign(meErrLine(s), { warn: true }))];
  $m("meVStatus").textContent = r.ok ? "OK(警告のみ)" : "エラーあり";
  meRenderTabs();
  return r.ok;
}
async function meSave() {
  if (ME.readonly) return;
  if (!await meValidate()) { alert("検証エラーがあります。修正してください。"); return; }
  const r = await mApi("model_save", {
    model: ME.model, client_id: ME.cid,
    base_revision: ME.rev, files: ME.files,
    renames: ME.renames }, true);
  if (!r.ok) {
    if (r.error === "revision")
      alert("他の人が保存しました。再読込してください。");
    else if (r.error === "locked" || r.error === "no_lock") {
      ME.readonly = true; ME.notice = "ロックが他タブに引き継がれました";
      meStatus(); meRenderTabs();
      alert("ロックが他タブに引き継がれているため保存できません。必要なら「ロックを引き継いで編集」から再度開き直してください。");
    } else if (r.error === "validation" || r.error === "invalid") {
      ME.errs = (r.detail || []).map(s => meErrLine(s));
      meRenderTabs();
      alert("保存できません(検証エラー)");
    } else alert("保存失敗: " + r.error);
    return;
  }
  ME.rev = r.revision; ME.dirty = false;
  // ディスクとメモリが一致したので、リネーム履歴と Undo/Redo を仕切り直す
  // (保存済みリネームを Undo で「戻して」再送すると layout.csv と不整合になる)
  ME.renames = []; ME.undo = []; ME.redo = []; ME.notice = "";
  meStatus();
  alert("保存しました (rev " + r.revision + ")" +
        (r.layout_renamed ?
         " / レイアウト参照 " + r.layout_renamed + " 箇所を更新" : ""));
}
$m("meSave").onclick = meSave;
$m("meValidate").onclick = meValidate;
$m("meUndo").onclick = meUndo;
$m("meRedo").onclick = meRedo;
$m("meDiscard").onclick = () => { if (meConfirmDirty()) meLoad(); };
$m("meClone").onclick = async () => {
  const name = prompt("複製先のモデル名(英数字と_-)", ME.model + "_copy");
  if (!name) return;
  const r = await mApi("model_clone",
    { model: ME.model, new_name: name }, true);
  if (!r.ok && !r.errors) { alert("複製失敗: " + r.error); return; }
  if (r.errors && r.errors.length)
    alert("複製しましたが検証エラーがあります:\n" + r.errors.join("\n"));
  else alert("複製しました: " + name);
  await meLoadModels();
  $m("meModel").value = name;
};
window.addEventListener("beforeunload", e => {
  if (ME.dirty) { e.preventDefault(); e.returnValue = ""; }
  if (ME.model && !ME.readonly)
    fetch(API, { method: "POST", keepalive: true,
                 headers: { "X-Requested-With": "fabsim",
                            "Content-Type": "application/json" },
                 body: JSON.stringify({ action: "model_unlock",
                   model: ME.model, client_id: ME.cid }) }).catch(() => {});
});
window.addEventListener("keydown", e => {
  if (e.ctrlKey && e.key === "s") { e.preventDefault(); meSave(); }
  if (e.ctrlKey && e.key === "z") { e.preventDefault(); meUndo(); }
  if (e.ctrlKey && e.key === "y") { e.preventDefault(); meRedo(); }
});
setInterval(async () => {
  if (ME.model && !ME.readonly) {
    const hr = await mApi("model_lock",
      { model: ME.model, client_id: ME.cid }, true);
    if (!hr.ok && !ME.readonly) {
      ME.readonly = true;
      ME.notice = "別タブにロックが引き継がれました";
      meStatus(); meRenderTabs();
    }
  }
}, 60000);

(async () => { await meLoadModels(); await meLoad(); })();

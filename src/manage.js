(function () {
  "use strict";
  const { Zotero } = ChromeUtils.importESModule("chrome://zotero/content/zotero.mjs");
  const args = window.arguments[0].wrappedJSObject || window.arguments[0];
  const $ = id => document.getElementById(id);
  const api = () => Zotero.WatchFolderMultiRoot;
  const clear = node => node.replaceChildren();
  const root = () => api().listRoots().find(r => r.id === args.id);
  let disposed = false, busy = false;
  function element(tag,text,css) {
    const e = document.createElementNS("http://www.w3.org/1999/xhtml",tag);
    if (text !== undefined) e.textContent = text;
    if (css) e.className = css;
    return e;
  }
  function message(text,error=false) {
    if (disposed) return;
    $("wfmr-message").textContent = text;
    $("wfmr-message").dataset.error = String(error);
  }
  /* picker */
  function update() {
    if (disposed || window.closed) return;
    for (const elem of document.querySelectorAll("input,button")) elem.disabled = busy;
    const r = root();
    if (args.id && !r) { window.close(); return; }
    if (!r) return;
    $("wfmr-state").hidden = r.enabled && !r.error && !!(r.selectedCount || r.selectedFileCount);
    $("wfmr-state").textContent = !r.enabled ? "已暂停" : r.error ? "需检查" :
      !r.selectedCount && !r.selectedFileCount ? "空名单" : "监控中";
    $("wfmr-toggle").textContent = r.enabled ? "暂停" : "恢复";
    $("wfmr-scan").disabled = busy || !r.enabled;
  }
  async function run(task) {
    if (disposed || busy) return;
    busy = true;
    update();
    message("");
    document.documentElement.setAttribute("aria-busy","true");
    try { await task(); }
    catch (e) { message(e.message || String(e),true); }
    finally { document.documentElement.removeAttribute("aria-busy"); busy = false; update(); }
  }
  function finish(id) {
    args.saved = id;
    disposed = true;
    window.close();
  }
  function previewPath(input) {
    const value = input.trim().replace(/^"(.*)"$/,"$1");
    if (!value || !PathUtils.isAbsolute(value)) throw new Error("请输入完整的本地文件夹路径。");
    const path = PathUtils.normalize(value);
    return showFolders(path).then(() => {
      $("wfmr-path-input").value = path;
      if (!args.targetKey) $("wfmr-title").textContent = "监控文件夹 · " + PathUtils.filename(path);
    });
  }
  function init() {
    const r = root();
    if (args.id && !r) { window.close(); return; }
    const title = r ? "管理白名单 · " + args.name : args.targetKey ? "绑定监控文件夹 · " + args.name : "监控文件夹导入";
    document.title = title;
    $("wfmr-title").textContent = r ? args.name : args.targetKey ? "绑定到「"+args.name+"」" : "监控文件夹";
    $("wfmr-source").hidden = !!r;
    $("wfmr-manage").hidden = !r;
    setupFolders({targetKey:args.targetKey, done:finish, cancel:() => window.close()});
    window.addEventListener("keydown", e => {
      if (e.key === "Escape" && !busy) window.close();
    });
    if (r) {
      $("wfmr-open").hidden = false;
      $("wfmr-open").textContent = r.path;
      $("wfmr-open").setAttribute("aria-label","打开目录 " + r.path);
      $("wfmr-toggle").onclick = () => run(async () => {
        const enabled = !root().enabled;
        await api().setEnabled(r.id,enabled);
        message(root().error || "",!!root().error);
      });
      $("wfmr-scan").onclick = () => run(async () => {
        const state = await api().scanNow(r.id);
        if (state?.includes("不可访问")) message(state,true);
      });
      $("wfmr-open").onclick = () => run(async () => {
        if (!await IOUtils.exists(r.path)) throw new Error("本地目录不可用。");
        await Zotero.launchFile(r.path);
        message("");
      });
      $("wfmr-detach").onclick = () => {
        if (Services.prompt.confirm(window, "解除绑定", "解除「"+args.name+"」的绑定？")) {
          run(async () => { await api().detach(r.id); window.close(); });
        }
      };
      run(async () => {
        await showFolders(r.path,r.id);
        if (r.error) message(r.error,true);
        if (args.relative) {
          const box = Array.from($("wfmr-folder-list").querySelectorAll("[data-folder]")).find(e=>e.dataset.folder===args.relative);
          if (box) {
            box.focus();
            box.scrollIntoView({block:"center"});
          }
        }
      });
    } else {
      const input=$("wfmr-path-input");
      input.oninput = () => {
        if (draft) closeFolders();
        if (!args.targetKey) $("wfmr-title").textContent = "监控文件夹";
        message("");
      };
      $("wfmr-preview").onclick = () => run(() => previewPath(input.value));
      input.onkeydown = e => { if (e.key === "Enter") $("wfmr-preview").click(); };
      $("wfmr-browse").onclick = () => run(async () => {
        const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
        const picker = new FilePicker();
        picker.init(window,"选择要持续监控的文件夹",picker.modeGetFolder);
        if (await picker.show() !== picker.returnOK || !picker.file) { message(""); return; }
        closeFolders();
        await previewPath(picker.file.path || String(picker.file));
      });
      input.focus();
    }
  }
  window.addEventListener("unload",()=>{ disposed=true; },{once:true});
  window.addEventListener("load",init,{once:true});
})();

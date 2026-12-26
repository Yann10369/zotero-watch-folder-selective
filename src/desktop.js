// All widgets are attached to live windows. No Zotero program files or
// collection names are changed. Recycled tree rows must never retain a badge.
const watchDesktop = (() => {
  const chrome = "chrome://zotero-watch-folder-multiroot/content/";
  const wizard = "chrome://zotero/content/import/importWizard.xhtml";
  const changed = "wfmr-roots-changed";
  const windows = new Map(), imports = new Map(), dialogs = new Set();
  let active = false, entries = new Map(), signature = null;
  const html = "http://www.w3.org/1999/xhtml";
  function key(libraryID,colKey) { return libraryID + "/" + colKey; }
  function update() {
    if (!active) return;
    const roots = multiRootAPI.listRoots().filter(r => r.selective);
    const next = JSON.stringify(roots);
    if (next === signature) return;
    signature = next;
    entries.clear();
    for (const r of roots) {
      const mode = !r.enabled ? "paused" : r.error || r.status?.includes("不可访问") ? "warning" :
        r.selectedCount + r.selectedFileCount ? "on" : "empty";
      const label = { paused:"已暂停", warning:"需检查", on:"监控中", empty:"空名单" }[mode];
      const entry = {id:r.id, name:r.name, path:r.path, label, mode, rootKey:r.collectionKey, relative:""};
      entries.set(key(r.libraryID,r.collectionKey),entry);
      const ancestors = new Set(r.ancestorKeys);
      for (const [child,relative] of Object.entries(r.mapped)) {
        const childLabel = mode==="on" && ancestors.has(child) ? "仅监控子目录" : label;
        entries.set(key(r.libraryID,child),{...entry,relative,label:childLabel});
      }
    }
    for (const view of windows.values()) view.render();
  }
  function collectionEntry(col) {
    return col && entries.get(key(col.libraryID,col.key));
  }
  function requestFor(win) {
    const rows = win.ZoteroPane?.getCollectionTreeRows();
    if (rows?.length !== 1) return null;
    const row = rows[0], col = row.ref;
    if (!col || col.libraryID !== Zotero.Libraries.userLibraryID) return null;
    if (row.isLibrary()) return {label:"监控文件夹导入…", args:{}};
    if (!row.isCollection() || col.deleted) return null;
    let ancestor = col;
    while (ancestor) {
      const entry = collectionEntry(ancestor);
      if (entry) return {label:"管理监控白名单…", args:entry};
      ancestor = ancestor.parentID && Zotero.Collections.get(ancestor.parentID);
    }
    return {label:"绑定监控文件夹…", args:{targetKey:col.key,name:col.name}};
  }
  function show(win, opts = {}, modal = false) {
    if (!active || !win || win.closed) return;
    for (const d of dialogs) {
      if (d.closed) { dialogs.delete(d); continue; }
      const current=d.arguments[0].wrappedJSObject || d.arguments[0];
      if (!modal && current.id===opts.id && current.targetKey===opts.targetKey && current.relative===opts.relative) {
        d.focus();
        return;
      }
      const panel = d.document.getElementById("wfmr-folders");
      if (panel?.hasAttribute("data-dirty") && !Services.prompt.confirm(win,"切换目录","放弃未保存的勾选？")) return;
      d.close();
    }
    const args = {...opts};
    if (args.rootKey) {
      const col = Zotero.Collections.getByLibraryAndKey(Zotero.Libraries.userLibraryID,args.rootKey);
      if (col) args.name = col.name;
    }
    args.wrappedJSObject = args;
    const dialog = win.openDialog(chrome+"manage.xhtml","_blank",
      "chrome,centerscreen,resizable,dialog=no"+(modal ? ",modal" : ""),args);
    if (dialog && !dialog.closed) {
      dialogs.add(dialog);
      dialog.addEventListener("unload",()=>dialogs.delete(dialog),{once:true});
    }
    return args.saved;
  }
  function attachImport(win) {
    if (!active || win.closed || imports.has(win) || win.document.documentURI !== wizard) return;
    const doc = win.document;
    const group = doc.getElementById("import-source-group");
    const page = group?.closest("wizardpage");
    if (!page || doc.getElementById("wfmr-import-source")) return;
    const radio = doc.createXULElement("radio");
    radio.id = "wfmr-import-source";
    radio.setAttribute("value","wfmr-watch");
    radio.setAttribute("label","监控文件夹（白名单，持续链接 PDF）");
    radio.setAttribute("tooltiptext","在我的文库创建监控分类，自动链接勾选范围内新增的 PDF。");
    group.appendChild(radio);
    function advance(e) {
      if (group.selectedItem !== radio) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (show(win,{},true)) win.close();
    }
    page.addEventListener("pageadvanced",advance,true);
    const clean = () => {
      page.removeEventListener("pageadvanced",advance,true);
      if (group.selectedItem === radio) group.selectedIndex = 0;
      radio.remove();
      imports.delete(win);
    };
    imports.set(win,clean);
    win.addEventListener("unload",clean,{once:true});
  }
  const observer = { observe(win,topic) {
    if (topic === changed) update();
    if (topic === "domwindowopened") win.addEventListener("load",()=>attachImport(win),{once:true});
  }};
  function attach(win) {
    if (!active || !win || win.closed || windows.has(win)) return;
    const doc=win.document;
    const tree=doc.getElementById("zotero-collections-tree");
    const nativeImport=doc.getElementById("menu_import");
    const popup=doc.getElementById("zotero-collectionmenu");
    if (!tree || !popup || !nativeImport) return;
    function menu(id,label) {
      const node=doc.createXULElement("menuitem");
      node.id=id;
      node.setAttribute("label",label);
      node.setAttribute("class","menuitem-iconic menu-type-library");
      node.setAttribute("image",chrome+"icons/watch-folder.svg");
      return node;
    }
    const fileItem = menu("wfmr-file-import","监控文件夹导入…");
    fileItem.addEventListener("command",()=>show(win));
    nativeImport.after(fileItem);
    // Keep this at the end. Zotero assigns built-in collection commands by index.
    const context = menu("wfmr-context","管理监控白名单…");
    context.hidden = true;
    popup.appendChild(context);
    function menuShowing(event) {
      if (event.target !== popup) return;
      const request = requestFor(win);
      context.hidden = !request;
      if (request) context.setAttribute("label",request.label);
    }
    popup.addEventListener("popupshowing",menuShowing);
    context.addEventListener("command",()=>{
      const request=requestFor(win);
      if (request) show(win,request.args);
    });
    const style=doc.createElementNS(html,"style");
    style.textContent = `
      /* Tint the native folder silhouette without adding elements or changing layout. */
      #zotero-collections-tree .icon-collection.cell-icon[data-wfmr] {
        --wfmr-tint: light-dark(#b44951, #d67b81);
        mask: url("chrome://zotero/skin/collection-tree/16/white/collection.svg") center / contain no-repeat;
        background: var(--wfmr-tint) !important;
        pointer-events: auto;
      }
      #zotero-collections-tree .icon-collection.cell-icon:is([data-wfmr="paused"],[data-wfmr="empty"]) {
        --wfmr-tint: light-dark(#797e86, #969ba4);
      }
      #zotero-collections-tree .virtualized-table:focus-within .row.selected .icon-collection.cell-icon[data-wfmr] {
        background-color: color-mix(in srgb, currentColor 84%, var(--wfmr-tint)) !important;
      }
    `;
    doc.documentElement.appendChild(style);
    const originalTitles = new WeakMap();
    function clearMark(icon) {
      if (!icon.hasAttribute("data-wfmr")) return;
      icon.removeAttribute("data-wfmr");
      const original = originalTitles.get(icon);
      if (original == null) icon.removeAttribute("title");
      else icon.setAttribute("title",original);
      originalTitles.delete(icon);
    }
    function render() {
      const view = win.ZoteroPane?.collectionsView;
      if (!active || win.closed || !view) return;
      for (const row of tree.querySelectorAll(".row")) {
        const icon = row.querySelector(".cell-icon");
        if (!icon) continue;
        const i = Number(row.id.match(/-row-(\d+)$/)?.[1]);
        const item = Number.isInteger(i) ? view.getRow(i) : null;
        const entry = item?.isCollection?.() && !row.classList.contains("editing") && collectionEntry(item.ref);
        if (!entry) { clearMark(icon); continue; }
        if (!originalTitles.has(icon)) originalTitles.set(icon,icon.getAttribute("title"));
        icon.dataset.wfmr = entry.mode;
        icon.title = entry.label+" · "+(entry.relative || entry.path);
      }
    }
    let frame=0;
    const mutations=new win.MutationObserver(()=>{
      if (!frame) frame=setTimeout(()=>{frame=0;render();}, 15);
    });
    mutations.observe(tree,{childList:true,subtree:true,attributes:true,attributeFilter:["id"]});
    windows.set(win,{render,clean() {
      mutations.disconnect();
      if (frame) clearTimeout(frame);
      popup.removeEventListener("popupshowing",menuShowing);
      for (const icon of tree.querySelectorAll(".cell-icon[data-wfmr]")) clearMark(icon);
      for (const el of [style,context,fileItem]) el.remove();
    }});
    render();
  }
  function remove(win) {
    windows.get(win)?.clean();
    windows.delete(win);
  }
  return {
    attach, remove,
    start() {
      active=true;
      Services.obs.addObserver(observer,changed);
      Services.ww.registerNotification(observer);
      update();
      for (const win of Zotero.getMainWindows()) attach(win);
      for (const win of Services.wm.getEnumerator(null)) attachImport(win);
    },
    stop() {
      if (!active) return;
      active=false;
      Services.obs.removeObserver(observer,changed);
      Services.ww.unregisterNotification(observer);
      for (const clean of imports.values()) clean();
      for (const win of windows.keys()) remove(win);
      for (const win of dialogs) if (!win.closed) win.close();
      dialogs.clear();
      entries.clear();
      signature=null;
    }
  };
})();

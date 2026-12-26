// Inserted into MultiRootManager's module. A choice is an exact relative
// directory, never a prefix or a wildcard. Root PDFs have a separate allowlist.
function validFolder(rel) {
  if (typeof rel !== "string") return false;
  if (!rel) return true;
  return rel.split("/").every(part => part && !/[:\\\0]/.test(part)
    && part !== "." && part !== ".." && !/[. ]$/.test(part)
    && !/^(\.zotero-watch-trash(?:-.*)?|\.git|\.svn|\$recycle\.bin|system volume information)$/i.test(part));
}
function validRootFile(name) {
  return typeof name === 'string' && !name.includes("/") &&
    validFolder(name) && /\.pdf$/i.test(name) && !/[?*]/.test(name);
}
function directFolder(rel) {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}
function folderKey(host, rel) {
  return host.zotero.isWin ? rel.toLowerCase() : rel;
}
// The visible collection path includes the leaf and the ancestors it needs.
// Never use this expansion for the file or directory allowlist.
function collectionPath(rel) {
  const names = rel.split("/");
  return names.map((_,i)=>names.slice(0,i+1).join("/"));
}
function linkLike(path) {
  if (typeof Components === "undefined") return false;
  const f = Components.classes["@mozilla.org/file/local;1"].createInstance(Components.interfaces.nsIFile);
  f.initWithPath(path);
  return f.isSymlink();
}
async function isPlainDir(host, path) {
  return !linkLike(path) && (await host.io.stat(path, { followSymlinks: false })).type === "directory";
}
async function directoryIndex(host, path) {
  // This is the only recursive walk for selective roots. It runs on request.
  const pending = [{ path, rel: "" }], entries = [], rootFiles = [], skipped = [];
  while (pending.length) {
    const parent = pending.pop();
    let children;
    try {
      if (!await isPlainDir(host, parent.path)) throw new Error("请选择真实的本地目录");
      children = await host.io.getChildren(parent.path);
    } catch (e) {
      if (!parent.rel) throw e;
      skipped.push(parent.rel);
      continue;
    }
    if (parent.rel) entries.push(parent.rel);
    for (const child of children) {
      const name = host.paths.filename(child);
      const rel = parent.rel ? parent.rel + "/" + name : name;
      if (!validFolder(rel)) continue;
      try {
        if (linkLike(child)) continue;
        const info = await host.io.stat(child, { followSymlinks:false });
        if (info.type === "directory") pending.push({ path: child, rel });
        else if (!parent.rel && validRootFile(name) && ["regular","file"].includes(info.type)) rootFiles.push(name);
      } catch (_) { skipped.push(rel); }
    }
  }
  const collator = new Intl.Collator("zh-CN", { numeric: true });
  entries.sort((a,b) => {
    const x = a.split("/"), y = b.split("/");
    for (let i=0; i<Math.min(x.length,y.length); i++) {
      if (x[i] !== y[i]) return collator.compare(x[i],y[i]) || (x[i] < y[i] ? -1 : 1);
    }
    return x.length - y.length;
  });
  return { entries, rootFiles:rootFiles.sort(collator.compare), skipped };
}
function folderFile(host, root) {
  rootBranch(root.id);
  return host.paths.join(host.zotero.DataDirectory.dir, "watch-folder-selection-" + root.id + ".json");
}
function makeSelection(host, root, data) {
  if (!data || data.version !== 1 || data.id !== root.id || data.path !== root.path ||
      !Array.isArray(data.selected) || !Array.isArray(data.known) ||
      !data.selected.every(validFolder) || !data.known.every(validFolder)) {
    throw new Error("目录名单无效，已停止监控。请重新选择文件夹。");
  }
  // Legacy root-wide opt-in must not turn into a wildcard.
  data.selected = data.selected.filter(Boolean);
  data.selectedFiles ??= [];
  data.knownFiles ??= [];
  if (![data.selectedFiles, data.knownFiles].every(l => Array.isArray(l) && l.every(validRootFile)))
    throw new Error("根目录文件名单无效，已暂停");
  const allowed = new Set(data.selected.map(rel => folderKey(host, rel)));
  const filesAtRoot = new Set(data.selectedFiles.map(name => folderKey(host,name)));
  return {
    data, directories: [], directPaths: [], missing: [], readableDirs:new Set(),
    ...linkedFileSync(host,root),
    includesFile(path) {
      const rel = relativeTo(path, root.path, !!host.zotero.isWin);
      if (!rel || !validFolder(rel)) return false;
      const parent = directFolder(rel);
      return parent ? allowed.has(folderKey(host,parent)) : filesAtRoot.has(folderKey(host,rel));
    },
    async prepare() {
      this.directories = [];
      this.directPaths = [];
      this.missing = [];
      const checked = new Map();
      // Validate every component, including unselected ancestors, without
      // enumerating their children. Never follow a replaced link or junction.
      for (const rel of data.selected) {
        let abs = root.path;
        try {
          for (const part of ["", ...(rel ? rel.split("/") : [])]) {
            if (part) abs = host.paths.join(abs, part);
            if (!checked.has(abs)) checked.set(abs, await isPlainDir(host, abs));
            if (!checked.get(abs)) throw new Error("目录不可用");
          }
          this.directories.push(abs);
        } catch (_) { this.missing.push(rel); }
      }
      if (data.selectedFiles.length) {
        try {
          if (!await isPlainDir(host, root.path)) throw new Error("根目录不可用");
          this.directPaths = data.selectedFiles.map(name => host.paths.join(root.path,name));
        } catch (_) { this.missing.push(...data.selectedFiles); }
      }
    },
    async existingLink(path, target) {
      const z = host.zotero;
      if (!target?.id || !this.includesFile(path)) throw new Error("文件超出已选范围");
      const rel = await z.Attachments.getBaseDirectoryRelativePath?.(path);
      const ids = await z.DB.columnQueryAsync(
        "SELECT a.itemID FROM itemAttachments a JOIN items i USING(itemID) " +
        "WHERE i.libraryID=? AND a.linkMode=? AND (a.path=? COLLATE NOCASE OR a.path=? COLLATE NOCASE) ORDER BY a.itemID",
        [root.libraryID,z.Attachments.LINK_MODE_LINKED_FILE,path,rel || path]);
      for (const id of ids) {
        const att = await z.Items.getAsync(id);
        if (!att || att.deleted || att.parentItem?.deleted) continue;
        const abs = att.getFilePath();
        if (!abs || normalizedPath(abs,z.isWin)!==normalizedPath(path,z.isWin)) continue;
        const owner = att.parentItem || att;
        if (!owner.getCollections().includes(target.id)) {
          owner.addToCollection(target.id);
          await owner.saveTx({skipSelect:true});
        }
        return att;
      }
      return null;
    },
    async files() {
      const result = [];
      this.readableDirs.clear();
      // Never list the root in a polling cycle. Check only saved filenames.
      for (const dir of [null, ...this.directories]) {
        let children;
        try { children = dir === null ? this.directPaths : await host.io.getChildren(dir); }
        catch (_) { this.missing.push(dir); continue; }
        if (dir !== null) this.readableDirs.add(folderKey(host,relativeTo(dir,root.path,!!host.zotero.isWin)));
        else if (this.directPaths.length) this.readableDirs.add("");
        for (const path of children) {
          if (!/\.pdf$/i.test(path) || !this.includesFile(path)) continue;
          try {
            if (linkLike(path)) continue;
            const info = await host.io.stat(path, { followSymlinks: false });
            if (info.type !== "regular" && info.type !== "file") continue;
            result.push({ path, size:info.size, mtime:info.lastModified, isSymlink:false,
              relativePath:relativeTo(path,root.path,!!host.zotero.isWin) });
          } catch (_) { if (dir === null) this.missing.push(path); }
        }
      }
      return result;
    }
  };
}
function configureSelection(managerClass) {
  Object.assign(managerClass.prototype, {
    _mapFolders(root, records) {
      const scope = this._selections.get(root.id);
      if (!scope) return;
      const selected = new Set(scope.data.selected.map(rel => folderKey(this,rel)));
      const visible = new Set([...selected].flatMap(collectionPath));
      const mapped = new Map(), ancestorKeys = [];
      for (const {zoteroCollectionKey:key, localPath:rel} of records) {
        if (!key || !rel) continue;
        const path = folderKey(this,rel);
        if (!visible.has(path)) continue;
        mapped.set(key,rel);
        if (!selected.has(path)) ancestorKeys.push(key);
      }
      scope.mapped = Object.fromEntries(mapped);
      scope.ancestorKeys = ancestorKeys;
    },
    scanSelection(id) {
      return this._enqueue(async () => {
        const root = this._get(id);
        if (!root.selective || !root.enabled) throw new Error("请先恢复该目录的监控");
        await this._checkLegacyWatcher();
        try { await this._cycleSelected(root); }
        catch (e) { this._errors.set(id,e.message); throw e; }
        finally { this._save(); }
        return root.status;
      });
    },
    async _bindingTarget(key) {
      const z = this.zotero;
      const libraryID = z.Libraries.userLibraryID;
      const target = await z.Collections.getByLibraryAndKeyAsync(libraryID,key);
      if (!target || target.deleted || target.libraryID !== libraryID) throw new Error("请选择我的文库中的有效分类");
      const includes = (col, ancestor) => {
        while (col) {
          if (col.key === ancestor) return true;
          col = col.parentID && z.Collections.get(col.parentID);
        }
        return false;
      };
      for (const root of this.roots) {
        if (root.libraryID !== libraryID) continue;
        if (includes(target,root.collectionKey) || includes(await this._collection(root),key)) {
          throw new Error("此分类或其上下级已有监控，请从原监控分类管理白名单。");
        }
      }
      return target;
    },
    async _readSelection(root) {
      try {
        const data = await this.io.readJSON(folderFile(this, root));
        this._selections.set(root.id, makeSelection(this, root, data));
      } catch (_) {
        root.enabled = false;
        this._errors.set(root.id, "名单读取失败，已暂停。请刷新并重新保存名单。");
      }
    },
    previewFolders(path, id) {
      return this._enqueue(async () => {
        const root = id ? this._get(id) : null;
        if (root && root.path !== path) throw new Error("根目录已变更，请重新选择");
        await this._validateDirectory(path, id || "");
        const { entries, rootFiles, skipped } = await directoryIndex(this, path);
        const token = crypto.randomUUID();
        const data = root && this._selections.get(id)?.data;
        const known = new Set((data?.known || []).map(p => folderKey(this, p)));
        const current = new Map(entries.map(p => [folderKey(this, p), p]));
        const selected = (data?.selected || []).map(p => current.get(folderKey(this,p)) ?? p);
        const missing = selected.filter(p => !current.has(folderKey(this,p)));
        const knownFiles = new Set((data?.knownFiles || []).map(n => folderKey(this,n)));
        const currentFiles = new Map(rootFiles.map(n => [folderKey(this,n),n]));
        const selectedFiles = (data?.selectedFiles || []).map(n => currentFiles.get(folderKey(this,n)) ?? n);
        const missingFiles = selectedFiles.filter(n => !currentFiles.has(folderKey(this,n)));
        const addedFiles = data ? rootFiles.filter(n => !knownFiles.has(folderKey(this,n))) : [];
        this._preview = { token, path, id, entries, missing, rootFiles, missingFiles };
        return { token, entries: entries.slice(), selected, missing: missing.slice(), skipped,
          rootFiles:rootFiles.slice(), selectedFiles, missingFiles:missingFiles.slice(), addedFiles,
          added: data ? entries.filter(p => p && !known.has(folderKey(this,p))) : [] };
      });
    },
    async _commitWhitelist(root, data) {
      const file = folderFile(this,root);
      const put = (path,value) => this.io.writeJSON(path,value,{tmpPath:path+".tmp"});
      const previous = this._selections.get(root.id)?.data;
      const norm = rel => folderKey(this,rel);
      const selected = new Set(data.selected.map(norm));
      const removed = new Set((previous?.selected || []).map(norm).filter(p=>!selected.has(p)));
      const prior = new Set((previous?.selected || []).map(norm));
      const added = new Set([...selected].filter(p=>!prior.has(p)));
      if (!previous || (!removed.size && !added.size)) return put(file,data);
      // The engine has flushed and stopped. Forget obsolete tracking keys so that
      // re-selecting a path reuses its linked attachments in a live collection.
      const journal = this.paths.join(this.zotero.DataDirectory.dir,
        "zotero-watch-folder-multiroot-"+root.id+".json");
      if (!await this.io.exists(journal)) return put(file,data);
      const records = await this.io.readJSON(journal);
      if (records.version!==2 || !Array.isArray(records.collections) || !Array.isArray(records.files))
        throw new Error("监控记录不可用，未修改白名单。");
      const z = this.zotero;
      const parent = await this._collection(root);
      if (!parent || parent.deleted || root.libraryID!==z.Libraries.userLibraryID)
        throw new Error("请先恢复监控根分类。");
      const keep = new Set([...selected].flatMap(collectionPath));
      const outgoing = rel => rel && validFolder(rel) && !keep.has(norm(rel)) &&
        collectionPath(norm(rel)).some(p=>removed.has(p));
      // Older versions retained tracking when a folder was unchecked. A user
      // may since have trashed that collection in Zotero. Rebuild only stale
      // mappings when they explicitly select that path again.
      const stale = new Set();
      for (const rec of records.collections) {
        if (!rec.localPath || !added.has(norm(rec.localPath)) || !rec.zoteroCollectionKey) continue;
        const col=await z.Collections.getByLibraryAndKeyAsync(root.libraryID,rec.zoteroCollectionKey);
        if (!col || col.deleted) stale.add(norm(rec.localPath));
      }
      if (!removed.size && !stale.size) return put(file,data);
      const forget = new Set([...removed,...stale]);
      const next = {...records,
        collections:records.collections.filter(r=>!outgoing(r.localPath) && !(r.localPath && stale.has(norm(r.localPath)))),
        files:records.files.filter(r=>!r.localPath || !forget.has(norm(directFolder(r.localPath))))};
      let savedRecords=false,savedList=false;
      try {
        await z.DB.executeTransaction(async()=>{
          const candidates=new Map();
          for (const rec of records.collections) {
            if (!outgoing(rec.localPath) || !rec.zoteroCollectionKey) continue;
            const col = await z.Collections.getByLibraryAndKeyAsync(root.libraryID,rec.zoteroCollectionKey);
            if (!col || col.deleted || col.id===parent.id) continue;
            // A renamed/moved collection is not ours to discard.
            let cursor=col;
            for (const part of rec.localPath.split('/').reverse()) {
              if (!cursor || cursor.deleted || cursor.id===parent.id || norm(cursor.name)!==norm(part)) {
                cursor=null; break;
              }
              cursor=cursor.parentID && z.Collections.get(cursor.parentID);
            }
            if (cursor?.id===parent.id) candidates.set(col.id,col);
          }
          // Native collection trash is recursive. Keep every ancestor of a
          // manually created, separately managed or still-selected descendant.
          const protectedIDs=new Set();
          for (const col of candidates.values()) {
            const children=z.Collections.getByParent(col.id,root.libraryID) || [];
            if (children.some(c=>!c.deleted && !candidates.has(c.id))) {
              for (let p=col;p && !protectedIDs.has(p.id);p=candidates.get(p.parentID)) protectedIDs.add(p.id);
            }
          }
          const trash=[...candidates.values()].filter(c=>!protectedIDs.has(c.id) &&
            (!candidates.has(c.parentID) || protectedIDs.has(c.parentID)));
          for (const col of trash) {
            col.deleted=true;
            await col.save({deleteItems:false,skipSelect:true});
          }
          await put(journal,next);
          savedRecords=true;
          await put(file,data);
          savedList=true;
        });
      } catch (e) {
        if (savedRecords) await put(journal,records);
        if (savedList) await put(file,previous);
        throw e;
      }
      for (const [key,id] of this._ownership) if (id===root.id) this._ownership.delete(key);
      for (const rec of next.files) if (rec.zoteroAttachmentKey) this._ownership.set(rec.zoteroAttachmentKey,root.id);
    },
    saveFolders(token, checked, checkedFiles = [], targetKey = null) {
      return this._enqueue(async () => {
        const draft = this._preview;
        if (!draft || token !== draft.token) throw new Error("名单已过期，请刷新后重试");
        const { id, path, entries, missing, rootFiles, missingFiles } = draft;
        const listedFiles = new Set([...rootFiles,...missingFiles]);
        if (!Array.isArray(checkedFiles) || !checkedFiles.every(n => listedFiles.has(n) && validRootFile(n)))
          throw new Error("请只勾选根目录清单中的 PDF");
        const listed = new Set([...entries, ...missing]);
        if (!Array.isArray(checked) || !checked.every(p => listed.has(p) && validFolder(p))) {
          throw new Error("请只勾选清单中的目录");
        }
        await this._checkLegacyWatcher();
        await this._validateDirectory(path, id || "");
        if (!await isPlainDir(this,path)) throw new Error("根目录不可用");
        let root = id ? this._get(id) : null;
        if (root && (root.path !== path || !root.selective)) throw new Error("目录已变更，请刷新");
        if (id && targetKey) throw new Error("已有监控不能更换目标分类");
        const target = targetKey ? await this._bindingTarget(targetKey) : null;
        if (!root) {
          root = { id:"r"+crypto.randomUUID().replace(/-/g, ""), path,
            name:target?.name || this.paths.filename(path), libraryID:this.zotero.Libraries.userLibraryID,
            enabled:true, conflicts:[], selective:true, status:"正在初始化" };
        }
        const data = { version:1, id:root.id, path, selected:[...new Set(checked)], known:entries,
          selectedFiles:[...new Set(checkedFiles)], knownFiles:rootFiles };
        const selection = makeSelection(this, root, data);
        const previous = this._selections.get(id)?.mapped;
        if (id) await this._stop(root);
        await this._commitWhitelist(root,data);
        if (!id) {
          const col = target || new this.zotero.Collection();
          if (!target) {
            col.libraryID = root.libraryID;
            col.name = root.name;
            await col.saveTx();
          }
          root.collectionKey = col.key;
          this.roots.push(root);
        }
        this._selections.set(root.id, selection);
        if (id) this._mapFolders(root, Object.entries(previous || {}).map(
          ([zoteroCollectionKey, localPath]) => ({zoteroCollectionKey,localPath})));
        this._errors.delete(root.id);
        this._preview = null;
        this._save();
        // First import may take a while. Do not block the preferences pane.
        this._enqueue(() => this._cycle()).catch(() => {});
        return root.id;
      });
    },
    async _cycleSelected(root) {
      const selection = this._selections.get(root.id);
      if (!selection) throw new Error("请先保存目录名单");
      if (!selection.data.selected.length && !selection.data.selectedFiles.length) {
        root.status = "白名单为空，未监控";
        return;
      }
      const col = await this._collection(root);
      if (!col || col.deleted) { await this._trashRoot(root); return; }
      await selection.prepare();
      if (selection.directories.length || selection.directPaths.length) {
        const engine = await this._engine(root);
        await engine.activate();
        await engine.scan();
        this._refreshOwnership(root, engine);
      } else selection.resetLosses();
      root.status = selection.missing.length
        ? "白名单有 " + selection.missing.length + " 项不可访问，原有条目及名单已保留"
        : "正在监控";
      this._errors.delete(root.id);
    }
  });
}

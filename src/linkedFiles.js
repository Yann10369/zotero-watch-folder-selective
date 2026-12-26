// Read-only file identity for local Windows volumes. No handle survives a call.
// BY_HANDLE_FILE_INFORMATION has 13 DWORDs (each FILETIME occupies two).
// https://learn.microsoft.com/windows/win32/api/fileapi/ns-fileapi-by_handle_file_information
let nativeIDs;
function windowsIdentity(path) {
  if (nativeIDs === false || !/^[a-z]:\\/i.test(path)) return null;
  if (!nativeIDs) {
    let lib;
    try {
      const {ctypes:c}=ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
      lib=c.open("kernel32.dll");
      const ptr=c.voidptr_t, u=c.uint32_t;
      const open=lib.declare("CreateFileW",c.winapi_abi,ptr,c.char16_t.ptr,u,u,ptr,u,u,ptr);
      const info=lib.declare("GetFileInformationByHandle",c.winapi_abi,c.int32_t,ptr,ptr);
      const close=lib.declare("CloseHandle",c.winapi_abi,c.int32_t,ptr);
      const words=u.array(13);
      nativeIDs={lib,read(file) {
        // No data access, share read/write/delete, OPEN_EXISTING, do not follow reparse points.
        const h=open(c.char16_t.array()(file),0,7,null,3,0x00200000,null);
        if (h.isNull() || c.cast(h,c.intptr_t).value.toString()==="-1") return null;
        try {
          const out=words();
          if (!info(h,out.address()) || (out[0]&0x410) || !(out[11]||out[12])) return null;
          // Include creation time so a recycled index won't identify an unrelated PDF.
          return [out[7],out[11],out[12],out[2],out[1]].join(".");
        } finally {close(h);}
      }};
    } catch (_) {
      try {lib?.close();} catch (_) {}
      nativeIDs=false;
      return null;
    }
  }
  try {return nativeIDs.read(path);} catch (_) {return null;}
}
function closeWindowsIdentity() {
  if (nativeIDs) nativeIDs.lib.close();
  nativeIDs=undefined;
}
function linkedFileSync(host,root) {
  const z=host.zotero, io=host.io;
  const norm=rel=>folderKey(host,rel);
  const parent=rel=>norm(directFolder(rel));
  const abs=rel=>host.paths.join(root.path,...rel.split("/"));
  const identity=path=>z.isWin ? windowsIdentity(path) : null;
  const missingSince=new Map();
  const grace=5000;
  const same=(a,b)=>!!a && normalizedPath(a,z.isWin)===normalizedPath(b,z.isWin);
  async function absent(path) {
    try { await io.stat(path,{followSymlinks:false}); }
    catch (e) { return e.name==="NotFoundError"; }
    return false;
  }
  async function linked(rec) {
    const item=await z.Items.getByLibraryAndKeyAsync(root.libraryID,rec.zoteroAttachmentKey);
    if (!item || item.deleted || item.parentItem?.deleted || !item.isLinkedFileAttachment()) return null;
    return item;
  }
  async function reindex(item) {
    try { await z.Fulltext.queueItem(item); }
    catch (e) { z.logError(e); }
  }
  async function stamp(f,hash) {
    const digest=await hash(f.path);
    if (!digest) return null;
    const now=await io.stat(f.path,{followSymlinks:false});
    if (now.size!==f.size || now.lastModified!==f.mtime || linkLike(f.path)) return null;
    return {lastSyncedHash:digest,lastSyncedSize:f.size,lastSyncedMtime:f.mtime,
      sourceIdentity:identity(f.path)};
  }
  async function rename(store,rec,f,meta) {
    const item=await linked(rec), oldFile=abs(rec.localPath);
    if (!item || !same(item.getFilePath(),oldFile)) return false;
    if (!same(oldFile,f.path) && !await absent(oldFile)) return false;
    const rel=z.Attachments.getBaseDirectoryRelativePath?.(f.path) || f.path;
    const used=await z.DB.valueQueryAsync(
      "SELECT COUNT(*) FROM itemAttachments a JOIN items i USING(itemID) LEFT JOIN deletedItems d USING(itemID) "+
      "WHERE i.libraryID=? AND a.linkMode=? AND i.itemID<>? AND d.itemID IS NULL "+
      "AND (a.path=? COLLATE NOCASE OR a.path=? COLLATE NOCASE)",
      [root.libraryID,z.Attachments.LINK_MODE_LINKED_FILE,item.id,f.path,rel]);
    if (used) return false;
    const before=host.paths.filename(oldFile), after=host.paths.filename(f.path);
    const title=item.getField("title");
    const stem=name=>name.replace(/\.pdf$/i,"");
    // Update the existing linked item in one save. The relink dialog's filename
    // sanitization can rename the disk file; the path setter never does that.
    item.attachmentPath=f.path;
    if (title===stem(before)) item.setField("title",stem(after));
    else if (title===before) item.setField("title",after);
    await item.saveTx({skipSelect:true});
    const changed=rec.lastSyncedHash!==meta.lastSyncedHash;
    store.remove(rec.localPath);
    store.add({...rec,...meta,localPath:f.relativePath,canonicalLocalPath:f.relativePath});
    await store.flush();
    item._updateAttachmentStates?.(true);
    await z.Notifier.trigger("refresh","item",[item.id]);
    if (changed) await reindex(item);
    return true;
  }
  async function syncFiles(scope,files,store,hash) {
    const ready=scope.readableDirs;
    const rows=store.getAllOfType("file").filter(r=>r.state==="clean" && r.zoteroAttachmentKey &&
      r.localPath && validFolder(r.localPath) && /\.pdf$/i.test(r.localPath) && scope.includesFile(abs(r.localPath)));
    const byPath=new Map(files.map(f=>[norm(f.relativePath),f]));
    const tracked=new Set(rows.map(r=>norm(r.localPath)));
    const missing=[], candidates=[], skip=new Set();
    const noticed=new Set();
    for (const r of rows) {
      const p=r.localPath, f=byPath.get(norm(p));
      if (!f) {
        // Never interpret a failed listing or an inaccessible/filtered file as a deletion.
        if (ready.has(parent(p)) && await absent(abs(p))) missing.push(r);
        continue;
      }
      const caseChange=p!==f.relativePath;
      if (caseChange || !r.lastSyncedHash || r.lastSyncedSize!==f.size || r.lastSyncedMtime!==f.mtime) {
        const meta=await stamp(f,hash);
        if (!meta) {skip.add(f.path);continue;}
        if (caseChange) {
          if (await rename(store,r,f,meta)) continue;
          skip.add(f.path);
          continue;
        }
        const changed=meta.lastSyncedHash!==r.lastSyncedHash;
        store.update(p,meta);
        if (changed) {
          const item=await linked(r);
          if (item && same(item.getFilePath(),f.path)) await reindex(item);
        }
      } else if (z.isWin && r.sourceIdentity===undefined) {
        store.update(p,{sourceIdentity:identity(f.path)});
      }
    }
    // Only directory whitelists permit new filenames. A root-level whitelist
    // must never enumerate the root or opt a different root filename in.
    const dirs=new Set(missing.map(r=>parent(r.localPath)).filter(Boolean));
    const uncertain=new Set();
    for (const f of files) {
      const dir=parent(f.relativePath);
      if (!dirs.has(dir) || tracked.has(norm(f.relativePath))) continue;
      const meta=await stamp(f,hash);
      if (!meta) {uncertain.add(dir);skip.add(f.path);continue;}
      candidates.push({f,meta});
    }
    const matched=new Set(), claimed=new Set();
    // Match by stable file ID first, then by unique byte content. Neither
    // filenames nor file sizes alone are reliable evidence of a rename.
    for (const field of ["sourceIdentity","lastSyncedHash"]) {
      const index=(values,keyOf)=>{
        const result=new Map();
        for (const row of values) {
          const key=keyOf(row);
          if (key) result.set(key,result.has(key)?null:row);
        }
        return result;
      };
      const old=index(missing.filter(r=>!matched.has(r)),r=>r[field] && parent(r.localPath)+"\0"+r[field]);
      const fresh=index(candidates.filter(c=>!claimed.has(c)),c=>c.meta[field] && parent(c.f.relativePath)+"\0"+c.meta[field]);
      for (const [key,r] of old) {
        const c=fresh.get(key);
        if (!r || !c || uncertain.has(parent(r.localPath))) continue;
        if (await rename(store,r,c.f,c.meta)) {
          matched.add(r);claimed.add(c);
        }
      }
    }
    const removed=[];
    for (const rec of missing) {
      const p=rec.localPath, k=rec.zoteroAttachmentKey;
      if (matched.has(rec) || uncertain.has(parent(p))) continue;
      noticed.add(k);
      if (!missingSince.has(k)) {missingSince.set(k,Date.now());continue;}
      if (Date.now()-missingSince.get(k)<grace) continue;
      const item=await linked(rec);
      const old=abs(p);
      if (!item || !same(item.getFilePath(),old)) {
        store.remove(p);
        continue;
      }
      if (!await isPlainDir(host,host.paths.parent(old)) || !await absent(old)) continue;
      // Trash only the verified linked attachment, never its parent or the local file.
      removed.push({item,rec,old});
    }
    if (removed.length) {
      const trashed=[];
      await z.DB.executeTransaction(async()=>{
        for (const {item,rec,old} of removed) {
          if (item.deleted || !item.isLinkedFileAttachment() || !same(item.getFilePath(),old) ||
              !await isPlainDir(host,host.paths.parent(old)) || !await absent(old)) continue;
          item.deleted=true;
          await item.save({skipSelect:true});
          trashed.push(rec);
        }
      });
      for (const rec of trashed) store.remove(rec.localPath);
      await store.flush();
    }
    for (const k of missingSince.keys()) if (!noticed.has(k)) missingSince.delete(k);
    return files.filter(f=>!skip.has(f.path) && !uncertain.has(parent(f.relativePath)));
  }
  return {identity,syncFiles,resetLosses:()=>missingSince.clear()};
}

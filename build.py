"""Build the selective Zotero Watch Folder add-on from the original XPI."""
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import hashlib, json, xml.etree.ElementTree as ET, subprocess

ROOT = Path(__file__).resolve().parent
UPSTREAM = ROOT/'upstream'/'Zotero-WatchFolder-2.8.6.4.zip'
UPSTREAM_SHA256 = '6371f3b15090c9a682dd87ff8bd804e28bc5be405d4045365ab78526e97b4836'
base = UPSTREAM.read_bytes()
if hashlib.sha256(base).hexdigest() != UPSTREAM_SHA256:
    raise RuntimeError(f'Unexpected upstream package: {UPSTREAM}')
VERSION = json.loads((ROOT/'src'/'manifest.json').read_text('utf8'))['version']
XPI = ROOT/'dist'/'zotero-watch-folder-selective.xpi'
XPI.parent.mkdir(exist_ok=True)

def source(name):
    return (ROOT/'src'/name).read_text(encoding='utf-8')

def original(name):
    with ZipFile(BytesIO(base)) as package:
        return package.read(name).decode('utf-8').replace('\r\n', '\n')

def swap(text, before, after):
    if text.count(before)!=1:
        raise RuntimeError(f'Expected one occurrence, found {text.count(before)} for {before!r}')
    return text.replace(before,after)

def put(name, text):
    # The public fork has its own add-on ID, UI namespace and preference branch.
    if name.endswith(('.js','.xhtml')):
        text = (text.replace('watch-folder-multiroot@local.zotero',manifest['applications']['zotero']['id'])
                    .replace('zotero-watch-folder-multiroot','zotero-watch-folder-selective')
                    .replace('watch-folder-selection-', 'sy-watch-folder-selection-')
                    .replace('watchFolderMultiRoot','syWatchFolderSelective')
                    .replace('WatchFolderMultiRoot','SyWatchFolderSelective')
                    .replace('wfmr','sywf'))
    if name.endswith('.js'): subprocess.run(['node','--check','-'],input=text.encode('utf8'),check=True)
    if name.endswith('.xhtml'): ET.fromstring(text)
    entries[name]=text.encode('utf8')

entries={}
manifest=json.loads(source('manifest.json'))
put('bootstrap.js',source('bootstrap.js')+'\n'+source('desktop.js'))
put('manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2))
m=original('content/scripts/multiRoot.js')
m=swap(m,'  var manager;',source('linkedFiles.js')+'\n'+source('selection.js')+'\n  configureSelection(MultiRootManager);\n  var manager;')
m=swap(m,'  addDirectory: () => addDirectory,','  previewFolders: () => previewFolders,\n    saveFolders: () => saveFolders,')
m=swap(m,'var addDirectory = (path) => manager.addDirectory(path);',
    'var previewFolders = (path,id) => manager.previewFolders(path,id);\n  var saveFolders = (token,paths,files,targetKey) => manager.saveFolders(token,paths,files,targetKey);')
m=swap(m,'var scanNow = () => manager.scanNow();','var scanNow = id => id ? manager.scanSelection(id) : manager.scanNow();')
m=swap(m,'      for (const rec of data.files) if (rec.zoteroAttachmentKey)', '''      this._mapFolders(root, data.collections);
      for (const rec of data.files) if (rec.zoteroAttachmentKey)''')
m=swap(m,'if (manager) await manager.shutdown();','try { if (manager) await manager.shutdown(); } finally { closeWindowsIdentity(); }')
m=swap(m,'    _refreshOwnership(root, engine) {','''    _refreshOwnership(root, engine) {
      if (root.selective) this._mapFolders(root, engine.store().getAllOfType("collection"));''')
m=swap(m,'      }), true);\n    }\n    listRoots()', '''      }), true);
      this.services.obs?.notifyObservers(null, "wfmr-roots-changed");
    }
    listRoots()''')
m=m[:m.index('    addDirectory(path) {')]+m[m.index('    setEnabled(id, enabled) {'):]
m=swap(m,'this.roots = [];','this._selections = new Map();\n      this.roots = [];')
m=swap(m,'for (const root of this.roots) await this._loadOwnership(root);',
    '''for (const root of this.roots) {
        if (root.selective) await this._readSelection(root);
        await this._loadOwnership(root);
      }''')
m=swap(m,'...r,\n        conflicts:', '''...r,
        mapped: {...this._selections.get(r.id)?.mapped},
        ancestorKeys: this._selections.get(r.id)?.ancestorKeys?.slice() ?? [],
        selectedCount: this._selections.get(r.id)?.data.selected.length ?? 0,
        selectedFileCount: this._selections.get(r.id)?.data.selectedFiles.length ?? 0,
        conflicts:''')
m=swap(m,r'label: "Watch Folder \u591A\u76EE\u5F55",','label: "书页 · 文件夹监控",')
m=swap(m,'await this.io.getChildren(root.path);','if (!root.selective) await this.io.getChildren(root.path);')
m=swap(m,'const fixed = {','const fixed = {\n          ...(root.selective ? { mode:"mode1",autoRename:false } : {}),')
m=swap(m,'const overrides = {','const overrides = {\n        WatchFolderSelection: root.selective ? this._selections.get(root.id) : null,')
m=swap(m,'if (!await this._available(root) && !await this._findRenamedRoot(root)) continue;',
    'if (root.selective) { await this._cycleSelected(root); continue; }\n          if (!await this._available(root) && !await this._findRenamedRoot(root)) continue;')
m=swap(m,'this.roots = this.roots.filter((r) => r.id !== id);','this._selections.delete(id);\n        this.roots = this.roots.filter((r) => r.id !== id);')
m=swap(m,'await this._validateDirectory(path, id);','if (root.selective) throw new Error("请解除绑定后重新选择目录");\n        await this._validateDirectory(path, id);')
m=swap(m,'const root = this._get(id), engine = await this._engine(root);',
    'const root = this._get(id);\n        if (root.selective) throw new Error("勾选模式请刷新子目录");\n        const engine = await this._engine(root);')
m=swap(m,'const root = this._get(id), entries = Object.entries(values);',
    '''const root = this._get(id), entries = Object.entries(values);
        if (root.selective && ((values.mode && values.mode !== "mode1") || values.autoRename))
          throw new Error("勾选模式仅支持按原文件名链接导入");''')
m=swap(m,'if (type === "collection-item" || type === "collection") await this._transferZoteroMoves();',
    'if (root.selective) { if (event === "delete" && type === "item") await observer.notify(event,type,ids,extra); return; }\n              if (type === "collection-item" || type === "collection") await this._transferZoteroMoves();')
# A new root can have a shorter interval than the timer armed at startup.
# Rearm after setting changes. Avoid overlapping scans during an active tick.
m=swap(m,'''    _schedule() {
      if (this._closed) return;
      this._timer = setTimeout(async () => {''','''    _schedule() {
      if (this._closed) return;
      if (this._timer !== null) clearTimeout(this._timer);
      this._timer = setTimeout(async () => {
        this._timer = null;''')
m=swap(m,'''      this._save();
    }
    async _replayZoteroChanges(root, engine)''','''      this._save();
      if (this._timer !== null) this._schedule();
    }
    async _replayZoteroChanges(root, engine)''')
m=swap(m,'async _engine(root) {','''async _engine(root) {
      if (root.selective && !this._selections.has(root.id)) throw new Error("未加载目录名单");''')
m=swap(m,'content/icons/watch-folder-16.png','content/icons/watch-folder.svg')
put('content/icons/watch-folder.svg',source('icon.svg'))
put('content/scripts/multiRoot.js',m)
e=original('content/scripts/rootEngine.js')
e=swap(e,'const files = await scanFolderRecursive(watchPath);',
    '''const scope = Zotero.WatchFolderSelection;
        let files = scope ? await scope.files() : await scanFolderRecursive(watchPath);
        if (scope && this._trackingStore) files = await scope.syncFiles(scope,files,this._trackingStore,getFileHash);''')
e=swap(e,'lastSyncedMtime: data.lastSyncedMtime ?? 0,','''lastSyncedMtime: data.lastSyncedMtime ?? 0,
      ...(data.sourceIdentity !== undefined ? {sourceIdentity:data.sourceIdentity} : {}),''')
e=swap(e,'canonicalLocalPath: relFinal,','''canonicalLocalPath: relFinal,
            sourceIdentity: Zotero.WatchFolderSelection?.identity(finalPath),''')
e=swap(e,'await this._detectFolderRenames(files, watchPath);','if (!scope) await this._detectFolderRenames(files, watchPath);')
e=swap(e,'await this._handleExternalDeletions(diskPaths, files);','if (!scope) await this._handleExternalDeletions(diskPaths, files);')
e=swap(e,'const dirs = await this._listSubdirectories(watchPath);',
    'const dirs = Zotero.WatchFolderSelection?.directories ?? await this._listSubdirectories(watchPath);')
e=swap(e,'this._backfillHashesForExistingItems().catch','if (!Zotero.WatchFolderSelection) this._backfillHashesForExistingItems().catch')
e=swap(e,'if (record.metadataRetrieved === true) continue;',
    '''if (Zotero.WatchFolderSelection && !Zotero.WatchFolderSelection.includesFile(this._resolveTrackedAbs(record.localPath,getPref("sourcePath")))) continue;
          if (record.metadataRetrieved === true) continue;''')
e=swap(e,'const item = isUnfiled ? await importFile(filePath,',
    '''const existing = Zotero.WatchFolderSelection && await Zotero.WatchFolderSelection.existingLink(filePath,targetCollection);
        const item = existing || (isUnfiled ? await importFile(filePath,''')
e=swap(e,': await importFile(filePath, { collection: targetCollection });',': await importFile(filePath, { collection: targetCollection }));')
e=swap(e,'const stampHashWhenPossible = async (resolvedItem) => {','if (existing) return;\n        const stampHashWhenPossible = async (resolvedItem) => {')
put('content/scripts/rootEngine.js',e)
u=original('content/multiRootPreferences.js')
u=swap(u,'    function addDirectory() {',source('picker.js')+'\n    function addDirectory() {')
u=swap(u,"await api().addDirectory(path);\n            message('已添加监控目录。原有监控目录保持绑定。');",
    "if (hasFolderChanges() && !confirm('放弃未保存的勾选？')) return;\n            await showFolders(path);")
u=swap(u,'initialized = true;', 'initialized = true;\n        setupFolders();')
u=swap(u,"actions.appendChild(button(id === selectedID ?",'''if (root.selective) {
                const summary = [root.selectedCount + ' 个目录'];
                if (root.selectedFileCount) summary.push(root.selectedFileCount + ' 个根目录 PDF');
                if (!root.enabled || state !== '正在监控') summary.push(state);
                card.querySelector('.wfmr-status').textContent = summary.join(' · ');
                actions.appendChild(button('白名单', () => editFolders(root), 'previewFolders'));
            } else card.appendChild(element('div','旧版绑定，仍沿用原同步范围。要改为勾选模式，请先暂停并解除旧绑定。','wfmr-error'));
            actions.appendChild(button(id === selectedID ?''')
for name in ('重新定位…','检查一致性'):
    u=swap(u,"actions.appendChild(button('"+name+"'", "if (!root.selective) actions.appendChild(button('"+name+"'")
# Override upstream actions without carrying their status copy into the UI.
def replace_pref_line(text, prefix, after):
    matches=[line for line in text.splitlines() if line.lstrip().startswith(prefix)]
    if len(matches)!=1: raise RuntimeError(f'Expected one settings line starting with {prefix}')
    line=matches[0]
    return swap(text,line,line[:len(line)-len(line.lstrip())]+after)

u=replace_pref_line(u,"return run(() => api().setEnabled(id, enabled),",
    "return run(() => api().setEnabled(id, enabled));")
u=replace_pref_line(u,"if (!confirm(`解除", "if (!confirm(`解除「${rootName(id)}」的绑定？`)) return;")
u=replace_pref_line(u,"return run(() => api().detach(id),",
    "return run(async () => { await api().detach(id); if (draft?.id === id) closeFolders(); });")
u=replace_pref_line(u,"return run(() => api().scanNow(),", "return run(() => api().scanNow());")
for prefix in ("if (optionsDirty && !confirm('当前目录","if (optionsDirty && !confirm('重新读取"):
    u=replace_pref_line(u,prefix,"if (optionsDirty && !confirm('放弃未保存的设置？')) return;")
u=replace_pref_line(u,"message(`“${rootName(id)}”", "message('');")
u=swap(u,"        busy = true;","        busy = true;\n        message('');")
u=swap(u,'const values = await api().getOptions(id);','''const values = await api().getOptions(id);
        const selective = currentRoots.find(r => r.id === id)?.selective === true;
        if (id === selectedID) $('wfmr-options').setAttribute('data-selective', String(selective));''')
u=swap(u,"button(id === selectedID ? '正在编辑设置' : '设置此目录', () => selectRoot(id))",
    """button('设置', async () => {
                await selectRoot(id);
                if (selectedID !== id) return;
                $('wfmr-options').open = true;
                $('wfmr-options').scrollIntoView({block:'nearest'});
            })""")
u=swap(u,"root.enabled ? '暂停监控' : '恢复监控'","root.enabled ? '暂停' : '恢复'")
u=swap(u,"button('重试元数据识别'","button('重试识别'")
u=swap(u,"        renderRoots(roots);","""        const view = JSON.stringify([roots,selectedID]);
        if (view !== lastView) { renderRoots(roots); lastView = view; }""")
u=swap(u,'let currentRoots = [];','let currentRoots = [];\n    let lastView = null;')
put('content/multiRootPreferences.js',u)
x=source('preferences.xhtml').replace('<!-- picker -->',source('picker.xhtml')).replace('/* picker */',source('picker.css'))
put('content/multiRootPreferences.xhtml',x)
put('content/manage.xhtml',source('manage.xhtml').replace('<!-- picker -->',source('picker.xhtml')).replace('/* picker */',source('picker.css')))
put('content/manage.js',source('manage.js').replace('/* picker */',source('picker.js')))
put('README.md',(ROOT/'README.md').read_text('utf8'))
entries['LICENSE']=(ROOT/'LICENSE').read_bytes()

# Package only the files used by this fork. Validate before replacing a release.
with NamedTemporaryFile(dir=ROOT, suffix='.tmp', delete=False) as tmp:
    output=Path(tmp.name)
try:
    with ZipFile(output,'w') as package:
        for name, data in sorted(entries.items()):
            package.writestr(ZipInfo(name),data,compress_type=ZIP_DEFLATED)
    with ZipFile(output) as package:
        if package.testzip() is not None:
            raise RuntimeError('Damaged XPI')
    output.replace(XPI)
finally:
    output.unlink(missing_ok=True)
print(XPI,hashlib.sha256(XPI.read_bytes()).hexdigest())

MANIFEST=manifest

def metadata(target):
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    app = MANIFEST["applications"]["zotero"]
    version = MANIFEST["version"]
    update = {
        "version": version,
        "update_link": f"{MANIFEST['homepage_url']}/releases/download/v{version}/{target.name}",
        "update_hash": "sha256:" + digest,
        "applications": {"zotero": {k: app[k] for k in ("strict_min_version", "strict_max_version")}},
    }
    feed = {"addons": {app["id"]: {"updates": [update]}}}
    path = target.with_name("update.json")
    path.write_bytes((json.dumps(feed, indent=2) + "\n").encode("utf-8"))
    sums = "".join(f"{hashlib.sha256(f.read_bytes()).hexdigest()}  {f.name}\n" for f in (target, path))
    target.with_name("SHA256SUMS.txt").write_bytes(sums.encode("ascii"))

metadata(XPI)

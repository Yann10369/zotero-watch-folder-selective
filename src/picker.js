// This draft survives the upstream five-second status refresh because the
// editor lives outside the root cards. No binding is written until Save.
let draft = null;
async function showFolders(path, id = null, keep = false) {
    const prior = keep ? draft : null;
    const index = await api().previewFolders(path, id);
    if (disposed) return;
    const choices = new Set([...index.entries,...index.missing]);
    const selected = new Set(prior ? [...prior.selected].filter(p => choices.has(p)) : index.selected);
    draft = { path, id, ...index, selected, added:new Set(index.added), missing:new Set(index.missing) };
    const files = new Set([...index.rootFiles,...index.missingFiles]);
    draft.selectedFiles = new Set(prior ? [...prior.selectedFiles].filter(f => files.has(f)) : index.selectedFiles);
    draft.originalFolders = index.selected;
    draft.originalFiles = index.selectedFiles;
    draft.expanded = prior?.expanded || new Set();
    draft.branches = new Set();
    for (const rel of draft.entries) {
        const pos = rel.lastIndexOf('/');
        if (pos > 0) draft.branches.add(rel.slice(0,pos));
    }
    const panel = $('wfmr-folders');
    panel.hidden = false;
    $('wfmr-folder-path').textContent = path;
    if (!prior) $('wfmr-folder-search').value = '';
    $('wfmr-folder-save').textContent = id ? '保存' : '开始监控';
    $('wfmr-folder-warning').textContent = index.skipped.length
        ? index.skipped.length + ' 处无法读取' : '';
    drawFolders(!prior);
    panel.scrollIntoView({block:'nearest'});
    message('');
}
function filterText() {
    return $('wfmr-folder-search').value.trim().toLowerCase();
}
function visibleFolders() {
    const query = filterText();
    return draft.entries.concat([...draft.missing]).filter(p => !query || p.toLowerCase().includes(query));
}
function hasFolderChanges() {
    if (!draft) return false;
    const changed = (original,current) => original.length !== current.size || original.some(p=>!current.has(p));
    return changed(draft.originalFolders,draft.selected) || changed(draft.originalFiles,draft.selectedFiles);
}
function folderCount() {
    if (!draft) return;
    const stats = ['已选 ' + draft.selected.size + ' 个目录'];
    if (draft.selectedFiles.size) stats.push(draft.selectedFiles.size + ' 个根目录 PDF');
    const fresh = draft.added.size + draft.addedFiles.length;
    const missing = draft.missing.size + draft.missingFiles.length;
    if (fresh) stats.push('新增 ' + fresh);
    if (missing) stats.push('不可用 ' + missing);
    $('wfmr-folder-count').textContent = stats.join(' · ');
    const totals = new Map();
    for (const p of draft.selected) {
        for (let i=p.indexOf('/'); i>=0; i=p.indexOf('/',i+1)) {
            const parent = p.slice(0,i);
            totals.set(parent,(totals.get(parent)||0)+1);
        }
    }
    $('wfmr-folders').toggleAttribute('data-dirty',hasFolderChanges());
    for (const stat of $('wfmr-folder-list').querySelectorAll('[data-count-for]')) {
        const n=totals.get(stat.dataset.countFor);
        stat.textContent = n ? '已选 ' + n : '';
        stat.hidden = !n;
    }
}
function drawFolders(reset = false) {
    if (!draft) return;
    const list = $('wfmr-folder-list');
    const search = filterText();
    const fresh = document.createDocumentFragment();
    const files = draft.rootFiles.concat(draft.missingFiles).filter(n=>n.toLowerCase().includes(search));
    const shown = new Set();
    const addRow = (rel,file,depth,branch,missing) => {
        const row = element('div',undefined,'wfmr-folder-row');
        row.style.paddingInlineStart = Math.min(10,depth)*17+5+'px';
        const expanded = draft.expanded.has(rel);
        if (branch) {
            const twist = element('button',undefined,'wfmr-twisty');
            twist.type = 'button';
            twist.dataset.branch = rel;
            twist.setAttribute('aria-expanded',String(expanded));
            twist.setAttribute('aria-label',(expanded?'折叠 ':'展开 ')+rel);
            row.appendChild(twist);
        } else row.appendChild(element('span',undefined,'wfmr-spacer'));
        const label = element('label');
        const box = element('input');
        box.type='checkbox';
        box.setAttribute(file ? 'data-root-file':'data-folder',rel);
        box.checked=(file ? draft.selectedFiles : draft.selected).has(rel);
        box.setAttribute('aria-label',rel);
        label.appendChild(box);
        const name=element('span',search || missing ? rel : rel.split('/').pop(),'wfmr-name');
        if (name.textContent !== rel) name.title=rel;
        label.appendChild(name);
        if (branch && !expanded) {
            const stat=element('small',undefined,'wfmr-children');
            stat.dataset.countFor=rel;
            label.appendChild(stat);
        }
        if (missing) label.appendChild(element('small','不可用','wfmr-error'));
        else if (file ? draft.addedFiles.includes(rel) : draft.added.has(rel)) label.appendChild(element('small','新增','wfmr-fresh'));
        row.appendChild(label);
        fresh.appendChild(row);
    };
    const folders=visibleFolders();
    if (files.length) {
        fresh.appendChild(element('strong','根目录 PDF','wfmr-list-title'));
        for (const n of files) addRow(n,true,0,false,draft.missingFiles.includes(n));
        if (folders.length) fresh.appendChild(element('strong','子目录','wfmr-list-title'));
    }
    for (const rel of folders) {
        const parent=rel.slice(0,Math.max(0,rel.lastIndexOf('/')));
        const missing=draft.missing.has(rel);
        if (!search && !missing && parent && (!shown.has(parent) || !draft.expanded.has(parent))) continue;
        shown.add(rel);
        addRow(rel,false,search || missing ? 0 : rel.split('/').length-1,
            !search && draft.branches.has(rel),missing);
    }
    if (!fresh.childNodes.length) fresh.appendChild(element('div',search?'没有匹配项':'没有子目录或 PDF','wfmr-list-note'));
    const top = reset ? 0 : list.scrollTop;
    clear(list);
    list.appendChild(fresh);
    list.scrollTop = top;
    const expand=$('wfmr-folder-expand');
    expand.hidden=!!search || !draft.branches.size;
    expand.textContent = [...draft.branches].every(p=>draft.expanded.has(p)) ? '全部折叠' : '全部展开';
    $('wfmr-folder-all').textContent=search ? '全选匹配目录' : '全选目录';
    folderCount();
}
function closeFolders() {
    draft = null;
    $('wfmr-folders').hidden = true;
    $('wfmr-folders').removeAttribute('data-dirty');
    message('');
    clear($('wfmr-folder-list'));
}
function setupFolders({targetKey = null, done = null, cancel = closeFolders} = {}) {
    const on = (id,event,fn) => $(id).addEventListener(event,fn);
    on('wfmr-folder-search','input',()=>drawFolders(true));
    on('wfmr-folder-list','click',e=>{
        const twist=e.target.closest('[data-branch]');
        if (!draft || !twist || twist.disabled) return;
        const rel=twist.dataset.branch;
        if (!draft.expanded.delete(rel)) draft.expanded.add(rel);
        drawFolders();
        Array.from($('wfmr-folder-list').querySelectorAll('[data-branch]'))
            .find(b=>b.dataset.branch===rel)?.focus({preventScroll:true});
    });
    on('wfmr-folder-expand','click',()=>{
        draft.expanded = [...draft.branches].every(p=>draft.expanded.has(p)) ? new Set() : new Set(draft.branches);
        drawFolders(true);
    });
    on('wfmr-folder-list','change',event => {
        if (!draft) return;
        const file = event.target.getAttribute('data-root-file');
        const value = file ?? event.target.getAttribute('data-folder');
        if (value === null) return;
        const group = file === null ? draft.selected : draft.selectedFiles;
        if (event.target.checked) group.add(value);
        else {
            group.delete(value);
            if (file === null) {
                // Only deselection cascades, including filtered and collapsed descendants.
                const prefix=value+'/';
                for (const rel of group) if (rel.startsWith(prefix)) group.delete(rel);
                for (const input of $('wfmr-folder-list').querySelectorAll('[data-folder]')) {
                    if (input.dataset.folder.startsWith(prefix)) input.checked=false;
                }
            }
        }
        folderCount();
    });
    on('wfmr-folder-all','click',() => {
        for (const rel of visibleFolders()) if (rel && !draft.missing.has(rel)) draft.selected.add(rel);
        drawFolders();
    });
    on('wfmr-folder-none','click',() => {
        draft.selected.clear();
        draft.selectedFiles.clear();
        drawFolders();
    });
    on('wfmr-folder-refresh','click',() => run(() => showFolders(draft.path,draft.id,true)));
    on('wfmr-folder-cancel','click',cancel);
    on('wfmr-folder-save','click',() => run(async () => {
        const saved = await api().saveFolders(draft.token,[...draft.selected],[...draft.selectedFiles],targetKey);
        if (done) { done(saved); return; }
        closeFolders();
    }));
}
function editFolders(root) {
    if (draft?.id !== root.id && hasFolderChanges() && !confirm('放弃未保存的勾选？')) return;
    return run(() => showFolders(root.path,root.id,draft?.id === root.id));
}

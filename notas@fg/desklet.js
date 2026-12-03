// Notas — desklet para Cinnamon (Linux Mint)
// Notas con texto y/o checklist, grupos, estados (por hacer / hecho / borrado) y papelera.

const Desklet = imports.ui.desklet;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const Pango = imports.gi.Pango;
const Cinnamon = imports.gi.Cinnamon;
const Settings = imports.ui.settings;
const ByteArray = imports.byteArray;
const Mainloop = imports.mainloop;
const Main = imports.ui.main;
const Gio = imports.gi.Gio;
const Extension = imports.ui.extension;
const Util = imports.misc.util;
const GdkPixbuf = imports.gi.GdkPixbuf;

const DATA_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'notas-desklet']);
const DATA_FILE = GLib.build_filenamev([DATA_DIR, 'notas.json']);
const REPO_URL = 'https://github.com/juantopoarg/mint-notes';
const DONATE_URL = 'https://www.paypal.com/donate/?hosted_button_id=Q9VZZG5U83NC8';
const DONATE_IMG = 'https://i.imgur.com/6pMw6P6.png';
const DONATE_TEXT = 'If this project help you, you can give me a tip :)';
const DONATE_FILE = GLib.build_filenamev([DATA_DIR, 'donate.png']);

const REPO_RAW = 'https://raw.githubusercontent.com/juantopoarg/mint-notes/main/notas%40fg/';
const UPDATE_FILES = ['desklet.js', 'stylesheet.css', 'settings-schema.json', 'metadata.json'];

function verCmp(a, b) {
    const x = String(a).split('.').map(n => parseInt(n) || 0);
    const y = String(b).split('.').map(n => parseInt(n) || 0);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const d = (x[i] || 0) - (y[i] || 0);
        if (d) return d > 0 ? 1 : -1;
    }
    return 0;
}

function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function pad2(n) {
    return (n < 10 ? '0' : '') + n;
}

function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
}

function ago(ts) {
    const s = Math.max(0, (Date.now() - (ts || Date.now())) / 1000);
    if (s < 60) return 'hace instantes';
    const m = Math.floor(s / 60);
    if (m < 60) return 'hace ' + m + ' min';
    const h = Math.floor(m / 60);
    if (h < 24) return 'hace ' + h + ' h';
    return 'hace ' + Math.floor(h / 24) + ' d';
}

function defaultData() {
    const now = Date.now();
    const g = { id: uid(), name: 'General' };
    return {
        version: 1,
        groups: [g],
        ui: { collapsed: false },
        notes: [{
            id: uid(),
            groupId: g.id,
            title: 'Bienvenido',
            text: 'Cada nota puede tener texto, checklist o ambos. Usá el lápiz para editar y el tacho para mandarla a la papelera.',
            items: [
                { id: uid(), text: 'Marcar esta tarea como hecha', state: 'todo', deletedAt: 0 },
                { id: uid(), text: 'Agregar una tarea nueva abajo', state: 'todo', deletedAt: 0 },
                { id: uid(), text: 'Probar la papelera', state: 'todo', deletedAt: 0 }
            ],
            deleted: false,
            deletedAt: 0,
            created: now,
            updated: now
        }]
    };
}

function NotasDesklet(metadata, desklet_id) {
    this._init(metadata, desklet_id);
}

NotasDesklet.prototype = {
    __proto__: Desklet.Desklet.prototype,

    _init: function(metadata, desklet_id) {
        Desklet.Desklet.prototype._init.call(this, metadata, desklet_id);

        this._view = 'main';          // 'main' | 'trash'
        this._groupId = '*';          // '*' = todas
        this._editNote = null;
        this._editIsNew = false;
        this._draft = null;
        this._editRefs = null;
        this._groupForm = null;       // null | { mode: 'new' | 'edit' }
        this._groupEntry = null;
        this._confirm = null;
        this._focusReq = null;
        this._pendingFocus = null;
        this._idleId = 0;
        this._saved = 0;
        this._expanded = false;
        this._ov = null;
        this._ovCard = null;
        this._modal = false;
        this._tgt = null;
        this._updating = false;
        this._updTimer = 0;
        this._updFirst = 0;
        this._updatedTo = '';
        this._imgTried = false;

        this.settings = new Settings.DeskletSettings(this, metadata.uuid, desklet_id);
        const IN = Settings.BindingDirection.IN;
        this.settings.bindProperty(IN, 'width', 'cfgWidth', () => this._render(), null);
        this.settings.bindProperty(IN, 'list-height', 'cfgListHeight', () => this._render(), null);
        this.settings.bindProperty(IN, 'opacity', 'cfgOpacity', () => this._render(), null);
        this.settings.bindProperty(IN, 'auto-update', 'cfgAutoUpdate', null, null);
        this.settings.bindProperty(IN, 'update-hours', 'cfgUpdateHours', null, null);
        this.settings.bindProperty(IN, 'purge-days', 'cfgPurgeDays', () => { this._purge(); this._render(); }, null);

        this._load();

        this.card = new St.BoxLayout({ vertical: true, style_class: 'notas-card' });
        this.setContent(this.card);

        this._purge();
        this._render();
        this._scheduleUpdates();

        try {
            this._focusSig = global.display.connect('notify::focus-window', () => {
                if (global.display.focus_window) this._releaseFocus();
            });
        } catch (e) { this._focusSig = 0; }
    },

    on_desklet_removed: function() {
        if (this._idleId) { Mainloop.source_remove(this._idleId); this._idleId = 0; }
        if (this._focusSig) { try { global.display.disconnect(this._focusSig); } catch (e) {} this._focusSig = 0; }
        if (this._updFirst) { Mainloop.source_remove(this._updFirst); this._updFirst = 0; }
        if (this._updTimer) { Mainloop.source_remove(this._updTimer); this._updTimer = 0; }
        this._closeOverlay();
        if (this.settings) this.settings.finalize();
    },

    // ───────────────────────── Actualizaciones ─────────────────────────

    _scheduleUpdates: function() {
        this._updFirst = Mainloop.timeout_add_seconds(60, () => {
            this._updFirst = 0;
            this._updateTick();
            return false;
        });
        this._updTimer = Mainloop.timeout_add_seconds(3600, () => {
            this._updateTick();
            return true;
        });
    },

    _updateTick: function() {
        if (!this.cfgAutoUpdate) return;
        const hours = Math.max(1, parseInt(this.cfgUpdateHours) || 12);
        const last = (this._data.ui && this._data.ui.lastUpdateCheck) || 0;
        if (Date.now() - last < hours * 3600000) return;
        this._checkUpdate(false);
    },

    checkUpdateNow: function() {
        this._checkUpdate(true);
    },

    _notify: function(msg) {
        try { Main.notify('Notas', msg); } catch (e) { global.log('notas@fg: ' + msg); }
    },

    _fetch: function(name, cb) {
        const url = REPO_RAW + name + '?t=' + Date.now();
        try {
            const proc = Gio.Subprocess.new(
                ['curl', '-fsSL', '--proto', '=https', '--max-time', '25', url],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                let out = null;
                try {
                    const r = p.communicate_utf8_finish(res);
                    if (p.get_successful()) out = r[1];
                } catch (e) {}
                cb(out);
            });
        } catch (e) {
            cb(null);
        }
    },

    _checkUpdate: function(manual) {
        if (this._updating) return;
        this._updating = true;
        if (!this._data.ui) this._data.ui = {};
        this._data.ui.lastUpdateCheck = Date.now();
        const t = this._saved;
        this._save();
        this._saved = t;

        this._fetch('metadata.json', (txt) => {
            let remote = null;
            try { remote = JSON.parse(txt); } catch (e) {}
            if (!remote || remote.uuid !== this.metadata.uuid || !remote.version) {
                this._updating = false;
                if (manual) this._notify('No se pudo consultar GitHub.');
                return;
            }
            const cur = verCmp(this._updatedTo || '0', this.metadata.version) > 0 ? this._updatedTo : this.metadata.version;
            if (verCmp(remote.version, cur) <= 0) {
                this._updating = false;
                if (manual) this._notify('Ya tenés la última versión (' + cur + ').');
                return;
            }
            this._downloadUpdate(remote.version);
        });
    },

    _downloadUpdate: function(version) {
        const got = {};
        let i = 0;
        const next = () => {
            if (i >= UPDATE_FILES.length) { this._applyUpdate(version, got); return; }
            const name = UPDATE_FILES[i++];
            this._fetch(name, (txt) => {
                if (!txt) {
                    this._updating = false;
                    this._notify('Falló la descarga de ' + name + '. Se reintentará más tarde.');
                    return;
                }
                got[name] = txt;
                next();
            });
        };
        next();
    },

    _applyUpdate: function(version, got) {
        try {
            const js = got['desklet.js'];
            if (js.length < 2000 || js.indexOf('function main(') < 0 || js.indexOf('NotasDesklet') < 0) throw new Error('desklet.js inválido');
            if (got['stylesheet.css'].indexOf('.notas-card') < 0) throw new Error('stylesheet.css inválido');
            JSON.parse(got['settings-schema.json']);
            const meta = JSON.parse(got['metadata.json']);
            if (meta.uuid !== this.metadata.uuid || meta.version !== version) throw new Error('metadata.json inválido');

            const dir = this.metadata.path;
            const bak = GLib.build_filenamev([DATA_DIR, 'backup', String(this.metadata.version)]);
            GLib.mkdir_with_parents(bak, 493);
            UPDATE_FILES.forEach(n => {
                const src = GLib.build_filenamev([dir, n]);
                if (GLib.file_test(src, GLib.FileTest.EXISTS)) {
                    const old = ByteArray.toString(GLib.file_get_contents(src)[1]);
                    GLib.file_set_contents(GLib.build_filenamev([bak, n]), old);
                }
            });
            // metadata.json va último: la versión solo cambia si todo se escribió bien
            ['desklet.js', 'stylesheet.css', 'settings-schema.json', 'metadata.json'].forEach(n => {
                GLib.file_set_contents(GLib.build_filenamev([dir, n]), got[n]);
            });
        } catch (e) {
            this._updating = false;
            global.logError('notas@fg: actualización fallida: ' + e);
            this._notify('No se pudo aplicar la actualización: ' + e.message);
            return;
        }
        this._updatedTo = version;
        this._updating = false;
        this._notify('Notas actualizado a la versión ' + version + '. Si no ves los cambios: Alt+F2, escribir r y Enter.');
        Mainloop.timeout_add_seconds(3, () => {
            try { Extension.reloadExtension(this.metadata.uuid, Extension.Type.DESKLET); } catch (e) {}
            return false;
        });
    },

    // ───────────────────────── Datos ─────────────────────────

    _load: function() {
        let d = null;
        try {
            if (GLib.file_test(DATA_FILE, GLib.FileTest.EXISTS)) {
                const res = GLib.file_get_contents(DATA_FILE);
                const raw = ByteArray.toString(res[1]);
                try {
                    d = JSON.parse(raw);
                } catch (e) {
                    GLib.file_set_contents(DATA_FILE + '.bak', raw);
                    d = null;
                }
            }
        } catch (e) {
            global.logError('notas@fg: no se pudo leer los datos: ' + e);
        }
        this._data = this._sanitize(d) || defaultData();
    },

    _sanitize: function(d) {
        if (!d || typeof d !== 'object') return null;
        d.groups = Array.isArray(d.groups) ? d.groups.filter(g => g && g.id) : [];
        d.notes = Array.isArray(d.notes) ? d.notes.filter(n => n && n.id) : [];
        d.ui = d.ui || { collapsed: false };
        if (!d.groups.length) d.groups.push({ id: uid(), name: 'General' });
        d.notes.forEach(n => {
            n.items = Array.isArray(n.items) ? n.items : [];
            n.title = n.title || '';
            n.text = n.text || '';
            if (!n.deleted && !d.groups.some(g => g.id === n.groupId)) n.groupId = d.groups[0].id;
        });
        return d;
    },

    _save: function() {
        try {
            GLib.mkdir_with_parents(DATA_DIR, 493);
            GLib.file_set_contents(DATA_FILE, JSON.stringify(this._data, null, 1));
            this._saved = Date.now();
        } catch (e) {
            global.logError('notas@fg: no se pudo guardar: ' + e);
        }
    },

    _purge: function() {
        const days = parseInt(this.cfgPurgeDays) || 0;
        if (days <= 0) return;
        const lim = Date.now() - days * 86400000;
        let changed = false;
        this._data.notes = this._data.notes.filter(n => {
            if (n.deleted && n.deletedAt && n.deletedAt < lim) { changed = true; return false; }
            return true;
        });
        this._data.notes.forEach(n => {
            n.items = n.items.filter(i => {
                if (i.state === 'deleted' && i.deletedAt && i.deletedAt < lim) { changed = true; return false; }
                return true;
            });
        });
        if (changed) this._save();
    },

    _trashCount: function() {
        let c = 0;
        this._data.notes.forEach(n => {
            if (n.deleted) c++;
            else n.items.forEach(i => { if (i.state === 'deleted') c++; });
        });
        return c;
    },

    _findNote: function(id) {
        return this._data.notes.find(n => n.id === id);
    },

    _groupName: function(id) {
        const g = this._data.groups.find(x => x.id === id);
        return g ? g.name : '';
    },

    // ───────────────────────── Acciones ─────────────────────────

    _do: function(fn, noSave) {
        this._confirm = null;
        fn();
        if (!noSave) this._save();
        this._render();
    },

    _newNote: function() {
        this._finishEdit(true, true);
        this._confirm = null;
        this._view = 'main';
        this._groupForm = null;
        const gid = this._groupId === '*' ? this._data.groups[0].id : this._groupId;
        const now = Date.now();
        const n = { id: uid(), groupId: gid, title: '', text: '', items: [], deleted: false, deletedAt: 0, created: now, updated: now };
        this._data.notes.unshift(n);
        this._editNote = n.id;
        this._editIsNew = true;
        this._draft = { title: '', text: '', groupId: gid };
        this._focusReq = 'title';
        this._render();
    },

    _startEdit: function(n) {
        this._finishEdit(true, true);
        this._confirm = null;
        this._editNote = n.id;
        this._editIsNew = false;
        this._draft = { title: n.title, text: n.text, groupId: n.groupId };
        this._focusReq = 'title';
        this._render();
    },

    _captureDraft: function() {
        if (this._draft && this._editRefs) {
            this._draft.title = this._editRefs.title.get_text();
            this._draft.text = this._editRefs.text.get_text();
        }
    },

    _finishEdit: function(save, skipRender) {
        if (this._editNote) {
            const n = this._findNote(this._editNote);
            if (n) {
                if (save) {
                    this._captureDraft();
                    n.title = (this._draft.title || '').trim();
                    n.text = (this._draft.text || '').replace(/\s+$/, '');
                    n.groupId = this._draft.groupId;
                    n.updated = Date.now();
                    if (this._editIsNew && !n.title && !n.text && !n.items.length) {
                        this._data.notes = this._data.notes.filter(x => x.id !== n.id);
                    } else if (this._groupId !== '*' && n.groupId !== this._groupId) {
                        this._groupId = n.groupId;
                    }
                } else if (this._editIsNew) {
                    this._data.notes = this._data.notes.filter(x => x.id !== n.id);
                }
            }
            this._editNote = null;
            this._editIsNew = false;
            this._draft = null;
            this._editRefs = null;
            this._save();
        }
        if (!skipRender) this._render();
    },

    _cycleDraftGroup: function() {
        this._captureDraft();
        const gs = this._data.groups;
        let i = gs.findIndex(g => g.id === this._draft.groupId);
        i = (i + 1) % gs.length;
        this._draft.groupId = gs[i].id;
        this._focusReq = null;
        this._render();
    },

    _addItem: function(noteId, text) {
        text = (text || '').trim();
        const n = this._findNote(noteId);
        if (!text || !n) return;
        this._confirm = null;
        n.items.push({ id: uid(), text: text, state: 'todo', deletedAt: 0 });
        n.updated = Date.now();
        this._save();
        this._focusReq = 'add:' + noteId;
        this._render();
    },

    _toggleItem: function(it) {
        it.state = it.state === 'done' ? 'todo' : 'done';
    },

    _deleteItem: function(it) {
        it.prev = it.state;
        it.state = 'deleted';
        it.deletedAt = Date.now();
    },

    _deleteNote: function(n) {
        n.groupName = this._groupName(n.groupId) || n.groupName || 'General';
        n.deleted = true;
        n.deletedAt = Date.now();
        if (this._editNote === n.id) {
            this._editNote = null;
            this._editIsNew = false;
            this._draft = null;
            this._editRefs = null;
        }
    },

    _restoreNote: function(n) {
        const d = this._data;
        let g = d.groups.find(x => x.id === n.groupId);
        if (!g) {
            g = d.groups.find(x => x.name === n.groupName);
            if (!g) {
                g = { id: uid(), name: n.groupName || 'Restauradas' };
                d.groups.push(g);
            }
            n.groupId = g.id;
        }
        n.deleted = false;
        n.deletedAt = 0;
        n.updated = Date.now();
    },

    _emptyTrash: function() {
        const d = this._data;
        d.notes = d.notes.filter(n => !n.deleted);
        d.notes.forEach(n => { n.items = n.items.filter(i => i.state !== 'deleted'); });
    },

    _acceptGroupForm: function() {
        const name = (this._groupEntry ? this._groupEntry.get_text() : '').trim();
        const mode = this._groupForm.mode;
        this._groupForm = null;
        this._groupEntry = null;
        if (name) {
            if (mode === 'new') {
                const g = { id: uid(), name: name };
                this._data.groups.push(g);
                this._groupId = g.id;
            } else {
                const g = this._data.groups.find(x => x.id === this._groupId);
                if (g) g.name = name;
            }
            this._save();
        }
        this._confirm = null;
        this._render();
    },

    _cancelGroupForm: function() {
        this._groupForm = null;
        this._groupEntry = null;
        this._confirm = null;
        this._render();
    },

    _deleteGroup: function() {
        const d = this._data;
        const gid = this._groupId;
        const gname = this._groupName(gid);
        d.notes.forEach(n => {
            if (!n.deleted && n.groupId === gid) {
                n.groupName = gname;
                n.deleted = true;
                n.deletedAt = Date.now();
            }
        });
        d.groups = d.groups.filter(g => g.id !== gid);
        if (!d.groups.length) d.groups.push({ id: uid(), name: 'General' });
        this._groupId = '*';
        this._groupForm = null;
        this._groupEntry = null;
        this._confirm = null;
        this._save();
        this._render();
    },

    // ───────────────────────── Helpers de UI ─────────────────────────

    _toggleExpand: function() {
        if (this._expanded) this._collapseLater();
        else this._expand();
    },

    _expand: function() {
        this._expanded = true;
        this._view = 'main';
        this._confirm = null;
        this._groupForm = null;
        this._render();
    },

    _collapseLater: function() {
        Mainloop.idle_add(() => { this._collapse(); return false; });
    },

    _collapse: function() {
        if (!this._expanded) return;
        this._finishEdit(true, true);
        this._expanded = false;
        this._confirm = null;
        this._groupForm = null;
        this._groupEntry = null;
        this._closeOverlay();
        this._render();
    },

    _monitor: function() {
        let m = null;
        try { m = Main.layoutManager.findMonitorForActor(this.actor); } catch (e) {}
        return m || Main.layoutManager.primaryMonitor;
    },

    _listH: function() {
        const cfg = parseInt(this.cfgListHeight) || 340;
        let max = 600;
        try { max = this._monitor().height - 300; } catch (e) {}
        return Math.max(120, Math.min(cfg, max));
    },

    _ensureOverlay: function() {
        if (this._ov) return;
        const mon = this._monitor();
        this._ov = new St.Widget({ reactive: true, can_focus: true, style: 'background-color: rgba(0,0,0,0.40);' });
        this._ov.set_position(mon.x, mon.y);
        this._ov.set_size(mon.width, mon.height);
        this._ovCard = new St.BoxLayout({ vertical: true, style_class: 'notas-card', reactive: true });
        this._ov.add_child(this._ovCard);
        this._ov.connect('button-press-event', (actor, ev) => {
            if (ev.get_source() === this._ov) { this._collapseLater(); return Clutter.EVENT_STOP; }
            return Clutter.EVENT_PROPAGATE;
        });
        this._ov.connect('key-press-event', (actor, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape) { this._collapseLater(); return Clutter.EVENT_STOP; }
            return Clutter.EVENT_PROPAGATE;
        });
        if (typeof Main.uiGroup.add_actor === 'function') Main.uiGroup.add_actor(this._ov);
        else Main.uiGroup.add_child(this._ov);
        try { this._modal = Main.pushModal(this._ov) ? true : false; } catch (e) { this._modal = false; }
    },

    _closeOverlay: function() {
        if (this._modal) {
            try { Main.popModal(this._ov); } catch (e) {}
            this._modal = false;
        }
        if (this._ov) {
            try { this._ov.destroy(); } catch (e) {}
            this._ov = null;
            this._ovCard = null;
        }
        this._editRefs = null;
        this._releaseFocus();
    },

    _centerOverlay: function(W) {
        if (!this._ov) return;
        const mon = this._monitor();
        this._ov.set_position(mon.x, mon.y);
        this._ov.set_size(mon.width, mon.height);
        let h = 400;
        try { h = this._ovCard.get_preferred_height(W)[1]; } catch (e) {}
        this._ovCard.set_position(Math.round((mon.width - W) / 2), Math.max(0, Math.round((mon.height - h) / 2)));
    },

    _releaseFocus: function() {
        if (this._modal) return;
        try { global.set_stage_input_mode(Cinnamon.StageInputMode.NORMAL); } catch (e) {}
    },

    _cardStyle: function() {
        const a = Math.max(0.15, Math.min(1, parseFloat(this.cfgOpacity) || 0.6));
        const a2 = Math.min(1, a + 0.05);
        return 'background-gradient-direction: vertical; ' +
               'background-gradient-start: rgba(16,62,86,' + a.toFixed(2) + '); ' +
               'background-gradient-end: rgba(34,26,74,' + a2.toFixed(2) + ');';
    },

    _label: function(text, cls, width, wrap) {
        const l = new St.Label({ text: text, style_class: cls });
        const ct = l.clutter_text;
        if (width) l.set_width(width);
        if (wrap) {
            ct.set_line_wrap(true);
            ct.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
            ct.set_ellipsize(Pango.EllipsizeMode.NONE);
        } else {
            ct.set_ellipsize(Pango.EllipsizeMode.END);
        }
        return l;
    },

    _btn: function(label, cls, cb, width) {
        const b = new St.Button({ label: label, style_class: cls, reactive: true, can_focus: true, track_hover: true });
        b.connect('clicked', cb);
        if (width) b.set_width(width);
        return b;
    },

    _ibtn: function(icon, cls, cb, size) {
        const ic = new St.Icon({ icon_name: icon, icon_type: St.IconType.SYMBOLIC, icon_size: size || 16, style_class: 'notas-icon' });
        const b = new St.Button({ child: ic, style_class: cls, reactive: true, can_focus: true, track_hover: true });
        b.connect('clicked', cb);
        return b;
    },

    _entry: function(o) {
        const e = new St.Entry({
            style_class: 'notas-entry' + (o.multi ? ' notas-entry-multi' : ''),
            hint_text: o.hint || '',
            text: o.text || '',
            can_focus: true,
            reactive: true
        });
        if (o.width) e.set_width(o.width);
        const ct = e.clutter_text;
        if (o.multi) {
            ct.set_single_line_mode(false);
            ct.set_activatable(false);
            ct.set_line_wrap(true);
            ct.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
            ct.set_ellipsize(Pango.EllipsizeMode.NONE);
        }
        ct.connect('key-focus-in', () => {
            if (!this._modal) { try { global.set_stage_input_mode(Cinnamon.StageInputMode.FOCUSED); } catch (err) {} }
            return false;
        });
        ct.connect('key-press-event', (actor, ev) => {
            if (ev.get_key_symbol() === Clutter.KEY_Escape && o.onEscape) {
                o.onEscape();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        if (o.onActivate) ct.connect('activate', () => o.onActivate(e.get_text()));
        if (o.focusKey && o.focusKey === this._focusReq) this._pendingFocus = e;
        return e;
    },

    _scroll: function(w, h, horizontal) {
        const sv = new St.ScrollView({ style_class: horizontal ? 'notas-pills-scroll' : 'notas-scroll' });
        if (horizontal) sv.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.NEVER);
        else sv.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC);
        sv.set_width(w);
        if (h) sv.set_height(h);
        return sv;
    },

    _addToScroll: function(sv, child) {
        if (typeof sv.add_actor === 'function') sv.add_actor(child);
        else sv.add_child(child);
    },

    // ───────────────────────── Render ─────────────────────────

    _render: function() {
        this._pendingFocus = null;
        this._groupEntry = null;
        this.card.destroy_all_children();

        const W = parseInt(this.cfgWidth) || 360;
        const cw = W - 38;
        this.card.set_width(W);
        this.card.set_style(this._cardStyle());

        this._tgt = this.card;
        this._buildHeader(cw, false);

        if (this._expanded) {
            this._ensureOverlay();
            this._ovCard.destroy_all_children();
            this._ovCard.set_width(W);
            this._ovCard.set_style(this._cardStyle());
            this._tgt = this._ovCard;
            this._buildHeader(cw, true);
            if (this._view === 'trash') this._buildTrash(cw);
            else if (this._view === 'about') this._buildAbout(cw);
            else this._buildMain(cw);
            this._centerOverlay(W);
        }

        if (this._idleId) Mainloop.source_remove(this._idleId);
        this._idleId = Mainloop.idle_add(() => {
            this._idleId = 0;
            if (this._pendingFocus) {
                try {
                    const ct = this._pendingFocus.clutter_text;
                    global.stage.set_key_focus(ct);
                    ct.set_cursor_position(-1);
                } catch (e) {}
                this._pendingFocus = null;
                this._focusReq = null;
            } else {
                this._releaseFocus();
            }
            return false;
        });
    },

    _buildHeader: function(cw, full) {
        const d = this._data;
        const trash = full && this._view === 'trash';
        const about = full && this._view === 'about';

        const row = new St.BoxLayout({ style_class: 'notas-header' });
        const col = new St.BoxLayout({ vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        col.add_child(this._label(trash ? 'Papelera' : (about ? 'Acerca de' : 'Notas'), 'notas-title', 0, false));

        let sub;
        if (trash) {
            sub = plural(this._trashCount(), 'elemento', 'elementos');
        } else if (about) {
            sub = 'Notas · versión ' + this.metadata.version;
        } else {
            const all = this._groupId === '*';
            let pending = 0;
            d.notes.forEach(n => {
                if (n.deleted || (!all && n.groupId !== this._groupId)) return;
                n.items.forEach(i => { if (i.state === 'todo') pending++; });
            });
            sub = (all ? 'Todas las notas' : this._groupName(this._groupId)) + ' · ' + plural(pending, 'pendiente', 'pendientes');
        }
        col.add_child(this._label(sub, 'notas-subtitle', cw - (full ? 152 : 100), false));
        row.add_child(col);

        row.add_child(this._ibtn(this._expanded ? 'pan-up-symbolic' : 'pan-down-symbolic', 'notas-iconbtn', () => this._toggleExpand(), 16));

        if (full) {
            row.add_child(this._ibtn('dialog-information-symbolic', 'notas-iconbtn', () => {
                this._do(() => {
                    this._finishEdit(true, true);
                    this._groupForm = null;
                    this._imgTried = false;
                    this._view = this._view === 'about' ? 'main' : 'about';
                }, true);
            }, 16));
        }

        if (trash || about) {
            row.add_child(this._ibtn('go-previous-symbolic', 'notas-iconbtn', () => {
                this._do(() => { this._view = 'main'; }, true);
            }, 16));
        } else {
            row.add_child(this._ibtn('view-refresh-symbolic', 'notas-iconbtn', () => {
                this._finishEdit(true, true);
                this._load();
                this._purge();
                this._confirm = null;
                this._groupForm = null;
                if (this._groupId !== '*' && !this._data.groups.some(g => g.id === this._groupId)) this._groupId = '*';
                this._render();
            }, 16));
        }
        this._tgt.add_child(row);
    },

    // ───────────────────────── Vista principal ─────────────────────────

    _buildMain: function(cw) {
        const d = this._data;
        this._tgt.add_child(this._groupForm ? this._groupFormRow(cw) : this._groupsRow(cw));

        const bw = cw - 14;
        const iw = bw - 26;
        const sv = this._scroll(cw, this._listH(), false);
        const list = new St.BoxLayout({ vertical: true, style_class: 'notas-list' });
        list.set_width(bw);

        const all = this._groupId === '*';
        const notes = d.notes.filter(n => !n.deleted && (all || n.groupId === this._groupId));
        if (!notes.length) {
            list.add_child(this._label('No hay notas en este grupo.\nUsá «Nueva nota» para crear una.', 'notas-empty', bw, true));
        }
        notes.forEach(n => {
            list.add_child(n.id === this._editNote ? this._noteEdit(n, bw, iw) : this._noteView(n, bw, iw, all));
        });
        this._addToScroll(sv, list);
        this._tgt.add_child(sv);

        this._tgt.add_child(new St.Widget({ style_class: 'notas-sep' }));

        const tc = this._trashCount();
        const bwid = Math.floor((cw - 8) / 2);
        const foot = new St.BoxLayout({ style_class: 'notas-footer' });
        foot.add_child(this._btn('+  Nueva nota', 'notas-btn notas-btn-primary', () => this._newNote(), bwid));
        foot.add_child(this._btn('Papelera' + (tc ? ' (' + tc + ')' : ''), 'notas-btn', () => {
            this._do(() => {
                this._finishEdit(true, true);
                this._groupForm = null;
                this._view = 'trash';
            }, true);
        }, bwid));
        this._tgt.add_child(foot);

        let st = plural(d.notes.filter(n => !n.deleted).length, 'nota', 'notas');
        if (this._saved) {
            const t = new Date(this._saved);
            st = 'Guardado ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + ' · ' + st;
        }
        st += ' · v' + this.metadata.version;
        this._tgt.add_child(this._label(st, 'notas-status', cw, false));
    },

    _groupsRow: function(cw) {
        const d = this._data;
        const row = new St.BoxLayout({ style_class: 'notas-grouprow' });
        const editable = this._groupId !== '*';
        const nBtn = editable ? 2 : 1;

        const sv = this._scroll(cw - nBtn * 32, 0, true);
        sv.connect('scroll-event', (actor, ev) => {
            try {
                const adj = sv.get_hscroll_bar().get_adjustment();
                const dir = ev.get_scroll_direction();
                let step = 0;
                if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.LEFT) step = -70;
                else if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.RIGHT) step = 70;
                adj.set_value(adj.get_value() + step);
            } catch (e) {}
            return Clutter.EVENT_STOP;
        });

        const pills = new St.BoxLayout({ style_class: 'notas-pills' });
        const mk = (id, name) => {
            const b = new St.Button({
                label: name,
                style_class: 'notas-pill' + (this._groupId === id ? ' notas-pill-active' : ''),
                reactive: true, can_focus: true, track_hover: true
            });
            b.connect('clicked', () => {
                this._do(() => {
                    this._finishEdit(true, true);
                    this._groupId = id;
                }, true);
            });
            return b;
        };
        pills.add_child(mk('*', 'Todas'));
        d.groups.forEach(g => pills.add_child(mk(g.id, g.name)));
        this._addToScroll(sv, pills);
        row.add_child(sv);

        row.add_child(this._ibtn('list-add-symbolic', 'notas-mini', () => {
            this._finishEdit(true, true);
            this._groupForm = { mode: 'new' };
            this._focusReq = 'group';
            this._confirm = null;
            this._render();
        }, 14));
        if (editable) {
            row.add_child(this._ibtn('document-edit-symbolic', 'notas-mini', () => {
                this._finishEdit(true, true);
                this._groupForm = { mode: 'edit' };
                this._focusReq = 'group';
                this._confirm = null;
                this._render();
            }, 14));
        }
        return row;
    },

    _groupFormRow: function(cw) {
        const mode = this._groupForm.mode;
        const row = new St.BoxLayout({ style_class: 'notas-grouprow' });
        const nBtn = mode === 'edit' ? 3 : 2;
        const e = this._entry({
            hint: 'Nombre del grupo',
            text: mode === 'edit' ? this._groupName(this._groupId) : '',
            width: cw - nBtn * 32,
            focusKey: 'group',
            onActivate: () => this._acceptGroupForm(),
            onEscape: () => this._cancelGroupForm()
        });
        this._groupEntry = e;
        row.add_child(e);
        row.add_child(this._ibtn('object-select-symbolic', 'notas-mini', () => this._acceptGroupForm(), 14));
        if (mode === 'edit') {
            const sure = this._confirm === 'group';
            row.add_child(this._ibtn('user-trash-symbolic', 'notas-mini' + (sure ? ' notas-mini-danger' : ''), () => {
                if (this._confirm === 'group') {
                    this._deleteGroup();
                } else {
                    if (this._groupEntry) this._groupForm.name = this._groupEntry.get_text();
                    this._confirm = 'group';
                    this._focusReq = null;
                    this._render();
                }
            }, 14));
        }
        row.add_child(this._ibtn('window-close-symbolic', 'notas-mini', () => this._cancelGroupForm(), 14));
        return row;
    },

    _noteView: function(n, bw, iw, showGroup) {
        const box = new St.BoxLayout({ vertical: true, style_class: 'notas-box' });
        box.set_width(bw);

        const items = n.items.filter(i => i.state !== 'deleted');
        const done = items.filter(i => i.state === 'done').length;

        const top = new St.BoxLayout({ style_class: 'notas-note-top' });
        const tcol = new St.BoxLayout({ vertical: true, x_expand: true });
        tcol.add_child(this._label(n.title || 'Sin título', 'notas-note-title', iw - 56, false));
        const meta = [];
        if (showGroup) meta.push(this._groupName(n.groupId));
        if (items.length) meta.push(done + '/' + items.length + ' hechas');
        if (meta.length) tcol.add_child(this._label(meta.join(' · '), 'notas-meta', iw - 56, false));
        top.add_child(tcol);
        top.add_child(this._ibtn('document-edit-symbolic', 'notas-mini', () => this._startEdit(n), 14));
        top.add_child(this._ibtn('user-trash-symbolic', 'notas-mini', () => this._do(() => this._deleteNote(n)), 14));
        box.add_child(top);

        if (n.text) box.add_child(this._label(n.text, 'notas-note-text', iw, true));

        items.forEach(it => {
            const r = new St.BoxLayout({ style_class: 'notas-item-row' });
            const isDone = it.state === 'done';
            const chk = new St.Button({
                label: isDone ? '✓' : '',
                style_class: 'notas-check' + (isDone ? ' notas-check-done' : ''),
                reactive: true, can_focus: true, track_hover: true,
                y_align: Clutter.ActorAlign.START
            });
            chk.connect('clicked', () => this._do(() => this._toggleItem(it)));
            r.add_child(chk);
            r.add_child(this._label(it.text, 'notas-item' + (isDone ? ' notas-item-done' : ''), iw - 60, true));
            const del = this._ibtn('window-close-symbolic', 'notas-mini', () => this._do(() => this._deleteItem(it)), 12);
            del.set_y_align(Clutter.ActorAlign.START);
            r.add_child(del);
            box.add_child(r);
        });

        box.add_child(this._entry({
            hint: 'Agregar tarea…',
            width: iw,
            focusKey: 'add:' + n.id,
            onActivate: (t) => this._addItem(n.id, t)
        }));

        if (done > 0) {
            const link = this._btn('Borrar hechas (' + done + ')', 'notas-link', () => {
                this._do(() => items.forEach(it => { if (it.state === 'done') this._deleteItem(it); }));
            });
            link.set_x_align(Clutter.ActorAlign.START);
            box.add_child(link);
        }
        return box;
    },

    _noteEdit: function(n, bw, iw) {
        const box = new St.BoxLayout({ vertical: true, style_class: 'notas-box' });
        box.set_width(bw);
        const dr = this._draft;

        const title = this._entry({
            hint: 'Título',
            text: dr.title,
            width: iw,
            focusKey: 'title',
            onActivate: () => {
                try { global.stage.set_key_focus(this._editRefs.text.clutter_text); } catch (e) {}
            },
            onEscape: () => this._finishEdit(false)
        });
        const text = this._entry({
            hint: 'Texto (opcional)',
            text: dr.text,
            width: iw,
            multi: true,
            onEscape: () => this._finishEdit(false)
        });
        this._editRefs = { title: title, text: text };
        box.add_child(title);
        box.add_child(text);

        const gname = this._groupName(dr.groupId) || 'General';
        const grow = new St.BoxLayout({ style_class: 'notas-btnrow' });
        grow.add_child(this._label('Grupo', 'notas-meta', 0, false));
        const gb = this._btn(gname + '  ›', 'notas-btn-small', () => this._cycleDraftGroup());
        grow.add_child(gb);
        box.add_child(grow);

        const bwid = Math.floor((iw - 8) / 2);
        const brow = new St.BoxLayout({ style_class: 'notas-btnrow' });
        brow.add_child(this._btn('Guardar', 'notas-btn notas-btn-primary', () => this._finishEdit(true), bwid));
        brow.add_child(this._btn('Cancelar', 'notas-btn', () => this._finishEdit(false), bwid));
        box.add_child(brow);
        return box;
    },

    // ───────────────────────── Acerca de ─────────────────────────

    _openUrl: function(url) {
        try { Util.spawn(['xdg-open', url]); } catch (e) { global.logError('notas@fg: no se pudo abrir ' + url + ': ' + e); }
    },

    _fetchDonateImage: function() {
        try {
            GLib.mkdir_with_parents(DATA_DIR, 493);
            const tmp = DONATE_FILE + '.tmp';
            const proc = Gio.Subprocess.new(
                ['curl', '-fsSL', '--proto', '=https', '--max-time', '20', '-o', tmp, DONATE_IMG],
                Gio.SubprocessFlags.STDERR_SILENCE);
            proc.wait_async(null, (p, res) => {
                try {
                    p.wait_finish(res);
                    if (p.get_successful()) {
                        GdkPixbuf.Pixbuf.new_from_file(tmp);   // valida que sea una imagen
                        Gio.File.new_for_path(tmp).move(Gio.File.new_for_path(DONATE_FILE), Gio.FileCopyFlags.OVERWRITE, null, null);
                        if (this._expanded && this._view === 'about') this._render();
                    }
                } catch (e) {}
            });
        } catch (e) {}
    },

    _donateImage: function(iw) {
        let w = 0, h = 0;
        try {
            if (GLib.file_test(DONATE_FILE, GLib.FileTest.EXISTS)) {
                const pb = GdkPixbuf.Pixbuf.new_from_file(DONATE_FILE);
                w = pb.get_width();
                h = pb.get_height();
            }
        } catch (e) { w = 0; h = 0; }
        if (w > 0 && h > 0) {
            const sc = Math.min(1, iw / w);
            const dw = Math.round(w * sc), dh = Math.round(h * sc);
            const b = new St.Button({
                reactive: true, track_hover: true, can_focus: true,
                style: 'background-image: url("' + DONATE_FILE + '"); background-size: ' + dw + 'px ' + dh + 'px;'
            });
            b.set_size(dw, dh);
            b.connect('clicked', () => this._openUrl(DONATE_URL));
            return b;
        }
        if (!this._imgTried) {
            this._imgTried = true;
            this._fetchDonateImage();
        }
        return null;
    },

    _buildAbout: function(cw) {
        const bw = cw - 14;
        const iw = bw - 26;
        const sv = this._scroll(cw, this._listH() + 38, false);
        const list = new St.BoxLayout({ vertical: true, style_class: 'notas-list' });
        list.set_width(bw);

        const box = new St.BoxLayout({ vertical: true, style_class: 'notas-box' });
        box.set_width(bw);
        box.add_child(this._label('Notas para Cinnamon', 'notas-note-title', iw, false));
        box.add_child(this._label('Versión ' + this.metadata.version, 'notas-meta', iw, false));
        box.add_child(this._label('Notas con texto y checklists, grupos y papelera de reciclaje.', 'notas-note-text', iw, true));
        list.add_child(box);

        const rbox = new St.BoxLayout({ vertical: true, style_class: 'notas-box' });
        rbox.set_width(bw);
        rbox.add_child(this._label('REPOSITORIO', 'notas-section', iw, false));
        rbox.add_child(this._label(REPO_URL.replace('https://', ''), 'notas-note-text', iw, false));
        rbox.add_child(this._btn('Abrir en GitHub', 'notas-btn-small', () => this._openUrl(REPO_URL), iw));
        list.add_child(rbox);

        const dbox = new St.BoxLayout({ vertical: true, style_class: 'notas-box' });
        dbox.set_width(bw);
        dbox.add_child(this._label('DONATION', 'notas-section', iw, false));
        dbox.add_child(this._label(DONATE_TEXT, 'notas-note-text', iw, true));
        const img = this._donateImage(iw);
        if (img) {
            img.set_x_align(Clutter.ActorAlign.START);
            dbox.add_child(img);
        }
        dbox.add_child(this._btn('Donar con PayPal', 'notas-btn notas-btn-primary', () => this._openUrl(DONATE_URL), iw));
        list.add_child(dbox);

        this._addToScroll(sv, list);
        this._tgt.add_child(sv);

        this._tgt.add_child(new St.Widget({ style_class: 'notas-sep' }));
        this._tgt.add_child(this._btn('‹  Volver', 'notas-btn', () => this._do(() => { this._view = 'main'; }, true), cw));
    },

    // ───────────────────────── Papelera ─────────────────────────

    _buildTrash: function(cw) {
        this._purge();
        const d = this._data;
        const bw = cw - 14;
        const iw = bw - 26;

        const delNotes = d.notes.filter(n => n.deleted).sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
        const delItems = [];
        d.notes.forEach(n => {
            if (n.deleted) return;
            n.items.forEach(i => { if (i.state === 'deleted') delItems.push({ note: n, item: i }); });
        });
        delItems.sort((a, b) => (b.item.deletedAt || 0) - (a.item.deletedAt || 0));

        const sv = this._scroll(cw, this._listH() + 38, false);
        const list = new St.BoxLayout({ vertical: true, style_class: 'notas-list' });
        list.set_width(bw);

        if (!delNotes.length && !delItems.length) {
            list.add_child(this._label('La papelera está vacía.', 'notas-empty', bw, true));
        }

        const bwid = Math.floor((iw - 8) / 2);

        if (delNotes.length) {
            list.add_child(this._label('NOTAS', 'notas-section', bw, false));
            delNotes.forEach(n => {
                const box = new St.BoxLayout({ vertical: true, style_class: 'notas-box' });
                box.set_width(bw);
                box.add_child(this._label(n.title || 'Sin título', 'notas-note-title', iw, false));
                const live = n.items.filter(i => i.state !== 'deleted').length;
                const meta = [n.groupName || ''];
                if (live) meta.push(plural(live, 'tarea', 'tareas'));
                meta.push(ago(n.deletedAt));
                box.add_child(this._label(meta.filter(Boolean).join(' · '), 'notas-meta', iw, false));
                if (n.text) box.add_child(this._label(n.text, 'notas-note-text', iw, false));
                const r = new St.BoxLayout({ style_class: 'notas-btnrow' });
                r.add_child(this._btn('Restaurar', 'notas-btn-small', () => this._do(() => this._restoreNote(n)), bwid));
                r.add_child(this._btn('Eliminar', 'notas-btn-small', () => {
                    this._do(() => { d.notes = d.notes.filter(x => x.id !== n.id); });
                }, bwid));
                box.add_child(r);
                list.add_child(box);
            });
        }

        if (delItems.length) {
            list.add_child(this._label('TAREAS', 'notas-section', bw, false));
            delItems.forEach(e => {
                const it = e.item;
                const box = new St.BoxLayout({ vertical: true, style_class: 'notas-box' });
                box.set_width(bw);
                box.add_child(this._label(it.text, 'notas-item' + (it.prev === 'done' ? ' notas-item-done' : ''), iw, true));
                box.add_child(this._label('de «' + (e.note.title || 'Sin título') + '» · ' + ago(it.deletedAt), 'notas-meta', iw, false));
                const r = new St.BoxLayout({ style_class: 'notas-btnrow' });
                r.add_child(this._btn('Restaurar', 'notas-btn-small', () => {
                    this._do(() => { it.state = it.prev || 'todo'; it.deletedAt = 0; });
                }, bwid));
                r.add_child(this._btn('Eliminar', 'notas-btn-small', () => {
                    this._do(() => { e.note.items = e.note.items.filter(x => x.id !== it.id); });
                }, bwid));
                box.add_child(r);
                list.add_child(box);
            });
        }

        this._addToScroll(sv, list);
        this._tgt.add_child(sv);

        this._tgt.add_child(new St.Widget({ style_class: 'notas-sep' }));

        const total = delNotes.length + delItems.length;
        const sure = this._confirm === 'empty';
        const bw2 = Math.floor((cw - 8) / 2);
        const foot = new St.BoxLayout({ style_class: 'notas-footer' });
        foot.add_child(this._btn('‹  Volver', 'notas-btn', () => this._do(() => { this._view = 'main'; }, true), bw2));
        foot.add_child(this._btn(sure ? '¿Seguro? Confirmar' : 'Vaciar papelera', 'notas-btn' + (sure ? ' notas-btn-danger' : ''), () => {
            if (!total) return;
            if (this._confirm === 'empty') {
                this._do(() => this._emptyTrash());
            } else {
                this._confirm = 'empty';
                this._render();
            }
        }, bw2));
        this._tgt.add_child(foot);

        const days = parseInt(this.cfgPurgeDays) || 0;
        this._tgt.add_child(this._label(
            days > 0 ? 'Se vacía automáticamente a los ' + days + ' días' : 'Sin vaciado automático',
            'notas-status', cw, false));
    }
};

function main(metadata, desklet_id) {
    return new NotasDesklet(metadata, desklet_id);
}

/*
 * Colored Tags Wrangler — Obsidian Plugin
 */

'use strict';

var obsidian = require('obsidian');

// ---------------------------------------------------------------------------
// Data model
// ---------------------------------------------------------------------------

const DEFAULT_SETTINGS = {
    tags: [],
    default_style: {
        enabled: false,
        color: '#ffffff',
        background_color: '#1e1e1e',
        is_background_enabled: true,
    },
};

function createDefaultTagEntry() {
    return {
        tag: '',
        color: '#ffffff',
        background_color: '#1e1e1e',
        is_background_enabled: true,
        propagate_colors_to_children: false,
    };
}

// ---------------------------------------------------------------------------
// Tag matching
// ---------------------------------------------------------------------------

function resolveTagStyle(rawTag, settings) {
    const tag = rawTag.replace(/^#+/, '').toLowerCase();
    if (!tag) return null;
    let exact = null, propagated = null;
    for (const entry of settings.tags) {
        if (!entry.tag) continue;
        const et = entry.tag.replace(/^#+/, '').toLowerCase();
        if (et === tag) { exact = entry; break; }
        if (entry.propagate_colors_to_children && tag.startsWith(et + '/')) {
            if (!propagated || et.length > propagated.tag.replace(/^#+/, '').length)
                propagated = entry;
        }
    }
    const m = exact || propagated;
    if (m) return { color: m.color, background_color: m.background_color, is_background_enabled: m.is_background_enabled };
    const def = settings.default_style;
    if (def?.enabled) return { color: def.color, background_color: def.background_color, is_background_enabled: def.is_background_enabled };
    return null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1,3), 16);
    const g = parseInt(hex.slice(3,5), 16);
    const b = parseInt(hex.slice(5,7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
}

// ---------------------------------------------------------------------------
// CM6 ViewPlugin — Live Preview & Source mode
// ---------------------------------------------------------------------------

function buildDecorations(view, settings) {
    const tagRegex = /#([^\s!"#$%&'()*+,.:;<=>?@[\\\]^`{|}~]+)/g;
    let builder, Decoration;
    try {
        builder    = new (require('@codemirror/state').RangeSetBuilder)();
        Decoration = require('@codemirror/view').Decoration;
    } catch (e) { return null; }

    const marks = [];

    for (const { from, to } of view.visibleRanges) {
        const text = view.state.doc.sliceString(from, to);
        tagRegex.lastIndex = 0;
        let match;
        while ((match = tagRegex.exec(text)) !== null) {
            const style = resolveTagStyle(match[1], settings);
            if (!style) continue;
            const start = from + match.index;
            const end   = start + match[0].length;
            const depth = match[1].split('/').length - 1;
            const fontWeight = depth === 0 ? 'bold' : 'normal';
            const styleAttr = `--ctw-color:${style.color};--ctw-bg:${style.background_color};font-weight:${fontWeight};`;
            marks.push({ from: start, to: end, styleAttr, hasBg: style.is_background_enabled });
        }
    }

    marks.sort((a, b) => a.from - b.from || a.to - b.to);

    for (const m of marks) {
        try {
            builder.add(m.from, m.to, Decoration.mark({
                class: m.hasBg ? 'ctw-tag ctw-tag-bg' : 'ctw-tag',
                attributes: { style: m.styleAttr },
            }));
        } catch (_) {}
    }

    try { return builder.finish(); } catch (_) { return null; }
}

function makeViewPlugin(settings) {
    try {
        const { ViewPlugin, Decoration } = require('@codemirror/view');
        return ViewPlugin.fromClass(
            class {
                constructor(view) {
                    this.decorations = buildDecorations(view, settings) ?? Decoration.none;
                }
                update(update) {
                    if (update.docChanged || update.viewportChanged || update.selectionSet) {
                        this.decorations = buildDecorations(update.view, settings) ?? Decoration.none;
                    }
                }
            },
            { decorations: v => v.decorations }
        );
    } catch (e) { return null; }
}

// ---------------------------------------------------------------------------
// CSS — Reading view + Properties panel
// ---------------------------------------------------------------------------

function generateCss(settings) {
    let css = '/* Colored Tags Wrangler */\n';

    const def = settings.default_style;
    if (def?.enabled) {
        css += `a.tag, .multi-select-pill {\n  color: ${def.color} !important;\n`;
        if (def.is_background_enabled) {
            css += `  background-color: ${def.background_color} !important;\n`;
            css += `  border-radius: 0px;\n  padding: 1px 6px;\n  text-decoration: none !important;\n`;
        }
        css += '}\n';
    }

    for (const entry of settings.tags) {
        if (!entry.tag) continue;
        const clean = entry.tag.replace(/^#+/, '');
        if (!clean) continue;
        const lo = clean.toLowerCase();

        const readSels = [`a.tag[href="#${clean}"]`, `a.tag[href="#${lo}"]`];
        if (entry.propagate_colors_to_children)
            readSels.push(`a.tag[href^="#${clean}/"]`, `a.tag[href^="#${lo}/"]`);
        css += buildCssRule([...new Set(readSels)].join(',\n'), entry);

        const pillSels = [
            `.multi-select-pill[data-value="${clean}"]`,
            `.multi-select-pill[data-value="${lo}"]`,
            `.multi-select-pill[data-value="#${clean}"]`,
            `.multi-select-pill[data-value="#${lo}"]`,
        ];
        if (entry.propagate_colors_to_children)
            pillSels.push(
                `.multi-select-pill[data-value^="${clean}/"]`,
                `.multi-select-pill[data-value^="${lo}/"]`,
                `.multi-select-pill[data-value^="#${clean}/"]`,
                `.multi-select-pill[data-value^="#${lo}/"]`
            );
        css += buildCssRule([...new Set(pillSels)].join(',\n'), entry);
    }
    return css;
}

function buildCssRule(selector, entry) {
    let r = `${selector} {\n  color: ${entry.color} !important;\n`;
    if (entry.is_background_enabled) {
        r += `  background-color: ${entry.background_color} !important;\n`;
        r += `  border-radius: 0px;\n  padding: 1px 6px;\n  text-decoration: none !important;\n`;
    }
    return r + '}\n';
}

// ---------------------------------------------------------------------------
// Tag Pane coloring
// Safe version: never mutates textContent — only applies styles.
// Full path display is handled purely visually via CSS content/attr tricks
// on a data attribute we set instead.
// ---------------------------------------------------------------------------

function styleTagPane(settings) {
    const rows = document.querySelectorAll('.tag-pane-tag');
    for (const row of rows) {
        const inner = row.querySelector('.tree-item-inner');
        if (!inner) continue;

        // Build full tag path by climbing .tree-item ancestors
        const segments = [inner.textContent.trim()];
        let depth = 0;
        let ancestor = row.closest('.tree-item')?.parentElement?.closest('.tree-item');
        while (ancestor) {
            const seg = ancestor.querySelector(':scope > .tree-item-self > .tree-item-inner');
            if (seg) { segments.unshift(seg.textContent.trim()); depth++; }
            ancestor = ancestor.parentElement?.closest('.tree-item');
        }
        const fullTag = segments.join('/');
        const style = resolveTagStyle(fullTag, settings) || resolveTagStyle(segments[segments.length - 1], settings);

        // Store full path as data attribute (CSS can read it, no DOM text mutation)
        row.setAttribute('data-ctw-full-tag', depth > 0 ? fullTag : '');

        const opacity = Math.max(0.25, 1.0 - depth * 0.25);

        if (!style) {
            row.style.removeProperty('color');
            row.style.removeProperty('background-color');
            row.style.removeProperty('border-radius');
            row.style.removeProperty('padding');
            row.style.removeProperty('font-weight');
            continue;
        }

        row.style.setProperty('color', style.color, 'important');
        row.style.setProperty('font-weight', depth === 0 ? 'bold' : 'normal', 'important');
        if (style.is_background_enabled) {
            row.style.setProperty('background-color', hexToRgba(style.background_color, opacity), 'important');
            row.style.setProperty('border-radius', '0px', 'important');
            row.style.setProperty('padding', '2px 8px', 'important');
        } else {
            row.style.removeProperty('background-color');
            row.style.removeProperty('border-radius');
            row.style.removeProperty('padding');
        }
    }
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

class ColoredTagsWranglerPlugin extends obsidian.Plugin {
    async onload() {
        await this.loadSettings();

        this.styleEl = document.createElement('style');
        this.styleEl.id = 'colored-tags-wrangler-styles';
        document.head.appendChild(this.styleEl);
        this.refreshCss();

        // CM6 ViewPlugin
        try {
            const { Compartment } = require('@codemirror/state');
            this._compartment = new Compartment();
            const plugin = makeViewPlugin(this.settings);
            if (plugin) {
                this.registerEditorExtension(this._compartment.of(plugin));
                this._usingCm6 = true;
            }
        } catch (e) { this._usingCm6 = false; }

        if (!this._usingCm6) this._setupMutationObserver();

        // Tag pane observer — only watches .tag-container, never body
        this._tagPaneObserver = new MutationObserver((mutations) => {
            // Skip mutations where only attributes changed (our own setAttribute calls)
            const hasStructural = mutations.some(m => m.type === 'childList' && m.addedNodes.length > 0);
            if (hasStructural) styleTagPane(this.settings);
        });

        this.app.workspace.onLayoutReady(() => {
            this.refreshAll();
            this._attachTagPaneObserver();
        });

        this.registerEvent(this.app.workspace.on('active-leaf-change', () => {
            this.refreshAll();
            this._attachTagPaneObserver();
        }));

        this.registerEvent(this.app.workspace.on('layout-change', () => {
            styleTagPane(this.settings);
            this._attachTagPaneObserver();
        }));

        this.addSettingTab(new ColoredTagsSettingTab(this.app, this));
    }

    _attachTagPaneObserver() {
        if (this._tagPaneAttached) return;
        const pane = document.querySelector('.tag-container');
        if (pane) {
            this._tagPaneObserver.observe(pane, { childList: true, subtree: true });
            this._tagPaneAttached = true;
        }
    }

    onunload() {
        this.observer?.disconnect();
        this._tagPaneObserver?.disconnect();
        this.styleEl?.remove();
        // Clean up data attributes
        document.querySelectorAll('[data-ctw-full-tag]').forEach(el => el.removeAttribute('data-ctw-full-tag'));
    }

    _setupMutationObserver() {
        this._rafPending = false;
        this.observer = new MutationObserver(() => {
            if (!this._rafPending) {
                this._rafPending = true;
                requestAnimationFrame(() => {
                    this._rafPending = false;
                    this._styleFallback(document.body);
                });
            }
        });
        this.app.workspace.onLayoutReady(() => {
            this._styleFallback(document.body);
            this.observer.observe(document.body, { childList: true, subtree: true });
        });
    }

    _styleFallback(root) {
        const endSpans = root.querySelectorAll?.('.cm-hashtag-end') ?? [];
        for (const el of endSpans) {
            const style = resolveTagStyle(el.textContent, this.settings);
            const begin = el.previousElementSibling?.classList.contains('cm-hashtag-begin') ? el.previousElementSibling : null;
            const apply = (span, radius, pad) => {
                if (!style) { ['color','background-color','border-radius','padding'].forEach(p => span.style.removeProperty(p)); return; }
                span.style.setProperty('color', style.color, 'important');
                if (style.is_background_enabled) {
                    span.style.setProperty('background-color', style.background_color, 'important');
                    span.style.setProperty('border-radius', radius, 'important');
                    span.style.setProperty('padding', pad, 'important');
                }
            };
            apply(el, '0 4px 4px 0', '1px 6px 1px 0');
            if (begin) apply(begin, '4px 0 0 4px', '1px 0 1px 6px');
        }
    }

    refreshAll() {
        this.refreshCss();
        styleTagPane(this.settings);
        if (this._usingCm6) {
            try {
                const newPlugin = makeViewPlugin(this.settings);
                if (newPlugin && this._compartment) {
                    this.app.workspace.iterateAllLeaves(leaf => {
                        const cm = leaf.view?.editor?.cm;
                        if (cm) cm.dispatch({ effects: this._compartment.reconfigure(newPlugin) });
                    });
                }
            } catch (_) {}
        } else {
            this._styleFallback(document.body);
        }
    }

    refreshCss() {
        if (this.styleEl) this.styleEl.textContent = generateCss(this.settings);
    }

    async loadSettings() {
        const saved = await this.loadData();
        this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
        if (!Array.isArray(this.settings.tags)) this.settings.tags = [];
        if (!this.settings.default_style) this.settings.default_style = { ...DEFAULT_SETTINGS.default_style };
        let dirty = false;
        for (const t of this.settings.tags) {
            if (t.propagate_colors_to_children === undefined) { t.propagate_colors_to_children = false; dirty = true; }
            if (t.is_background_enabled === undefined) { t.is_background_enabled = true; dirty = true; }
        }
        if (dirty) await this.saveData(this.settings);
    }

    async saveSettings() {
        await this.saveData(this.settings);
        this.refreshAll();
    }
}

// ---------------------------------------------------------------------------
// Settings Tab
// ---------------------------------------------------------------------------

class ColoredTagsSettingTab extends obsidian.PluginSettingTab {
    constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'Shani Shukra Yoga' });

        containerEl.createEl('h3', { text: 'Default tag style' });
        containerEl.createEl('p', { text: 'Applied to every tag without a specific entry below.', cls: 'setting-item-description' });

        const def = this.plugin.settings.default_style;
        const defaultCard = containerEl.createDiv({ cls: 'ctw-tag-entry' });
        const defPreview = defaultCard.createDiv({ cls: 'ctw-header' }).createEl('span', { cls: 'ctw-tag-preview', text: '#any-tag' });
        this.applyPreviewStyle(defPreview, def);

        new obsidian.Setting(defaultCard).setName('Enable default style').setDesc('When on, all uncolored tags use the colors below.')
            .addToggle(t => t.setValue(def.enabled).onChange(async v => {
                def.enabled = v; this.applyPreviewStyle(defPreview, def); await this.plugin.saveSettings();
            }));
        new obsidian.Setting(defaultCard).setName('Text color')
            .addColorPicker(cp => cp.setValue(def.color).onChange(async v => {
                def.color = v; this.applyPreviewStyle(defPreview, def); await this.plugin.saveSettings();
            }));
        new obsidian.Setting(defaultCard).setName('Background color').setDesc('Toggle to enable/disable background.')
            .addToggle(t => t.setValue(def.is_background_enabled).onChange(async v => {
                def.is_background_enabled = v; this.applyPreviewStyle(defPreview, def); await this.plugin.saveSettings();
            }))
            .addColorPicker(cp => cp.setValue(def.background_color).onChange(async v => {
                def.background_color = v; this.applyPreviewStyle(defPreview, def); await this.plugin.saveSettings();
            }));

        containerEl.createEl('h3', { text: 'Per-tag styles' });
        containerEl.createEl('p', { text: 'Specific tags always override the default style.', cls: 'setting-item-description' });

        new obsidian.Setting(containerEl)
            .addButton(btn => btn.setButtonText('＋ Add Tag').setCta().onClick(async () => {
                this.plugin.settings.tags.push(createDefaultTagEntry());
                await this.plugin.saveSettings();
                this.display();
                containerEl.scrollTo({ top: containerEl.scrollHeight, behavior: 'smooth' });
            }));

        if (!this.plugin.settings.tags.length) {
            containerEl.createDiv({ cls: 'ctw-empty-state', text: 'No specific tags yet. Click "＋ Add Tag" to get started.' });
            return;
        }
        for (let i = 0; i < this.plugin.settings.tags.length; i++) this.renderTagEntry(containerEl, i);
    }

    renderTagEntry(containerEl, index) {
        const tag = this.plugin.settings.tags[index];
        const card = containerEl.createDiv({ cls: 'ctw-tag-entry' });
        const preview = card.createDiv({ cls: 'ctw-header' }).createEl('span', { cls: 'ctw-tag-preview', text: tag.tag ? `#${tag.tag}` : '(unnamed)' });
        this.applyPreviewStyle(preview, tag);

        new obsidian.Setting(card).setName('Tag name').setDesc('Without the # — e.g. "project" for #project')
            .addText(t => t.setPlaceholder('project').setValue(tag.tag).onChange(async v => {
                tag.tag = v.replace(/^#+/, '').trim();
                preview.textContent = tag.tag ? `#${tag.tag}` : '(unnamed)';
                await this.plugin.saveSettings();
            }))
            .addButton(b => b.setIcon('trash').setTooltip('Remove').setClass('mod-warning').onClick(async () => {
                this.plugin.settings.tags.splice(index, 1);
                await this.plugin.saveSettings();
                this.display();
            }));

        new obsidian.Setting(card).setName('Text color')
            .addColorPicker(cp => cp.setValue(tag.color).onChange(async v => {
                tag.color = v; this.applyPreviewStyle(preview, tag); await this.plugin.saveSettings();
            }));

        new obsidian.Setting(card).setName('Background color').setDesc('Toggle to enable/disable.')
            .addToggle(t => t.setValue(tag.is_background_enabled).onChange(async v => {
                tag.is_background_enabled = v; this.applyPreviewStyle(preview, tag); await this.plugin.saveSettings();
            }))
            .addColorPicker(cp => cp.setValue(tag.background_color).onChange(async v => {
                tag.background_color = v; this.applyPreviewStyle(preview, tag); await this.plugin.saveSettings();
            }));

        new obsidian.Setting(card).setName('Apply color to sub-tags')
            .setDesc(tag.tag ? `All tags starting with #${tag.tag}/ will inherit these colors.` : 'All nested tags will inherit these colors.')
            .addToggle(t => t.setValue(tag.propagate_colors_to_children).onChange(async v => {
                tag.propagate_colors_to_children = v; await this.plugin.saveSettings();
            }));
    }

    applyPreviewStyle(el, entry) {
        el.style.color = entry.color;
        el.style.backgroundColor = entry.is_background_enabled ? entry.background_color : 'transparent';
        el.style.border = entry.is_background_enabled ? 'none' : `1px solid ${entry.color}`;
        el.style.opacity = (entry.enabled === false) ? '0.4' : '1';
    }
}

module.exports = ColoredTagsWranglerPlugin;

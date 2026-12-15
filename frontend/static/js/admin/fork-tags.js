class ForkTagTools {
    constructor(content) {
        this.content = content;
        this.dialog = document.getElementById('tag-equivalents-dialog');
        if (!this.dialog) return;

        this.controls = Object.fromEntries([
            'tag-name', 'alias-list', 'add-input', 'add-btn', 'tag-search', 'search-btn',
            'tag-results', 'status', 'merge-warning', 'merge-message', 'confirm-merge',
            'cancel-merge', 'close', 'save',
        ].map(name => [name, document.getElementById(`equivalent-${name}`)]));
        this.editableControls = ['add-input', 'add-btn', 'tag-search', 'search-btn', 'save'];
        this.aliases = new Set();
        this.saving = false;

        document.getElementById('equivalent-add-form').addEventListener('submit', event => {
            event.preventDefault();
            const input = this.controls['add-input'];
            this.addAliases(input.value.split(','));
            input.value = '';
        });
        document.getElementById('equivalent-search-form').addEventListener('submit', event => {
            event.preventDefault();
            this.search();
        });
        this.controls.close.addEventListener('click', () => this.dialog.close());
        this.controls.save.addEventListener('click', () => this.save([]));
        this.controls['confirm-merge'].addEventListener('click', () => this.save(this.pendingMergeIds));
        this.controls['cancel-merge'].addEventListener('click', () => this.clearMergeWarning());
        this.dialog.addEventListener('cancel', event => {
            if (this.saving) event.preventDefault();
        });
        this.dialog.addEventListener('close', () => {
            this.tag = null;
            this.searchController?.abort();
        });
    }

    t(key, params) {
        return window.i18n.t(`admin.tags_management.${key}`, params);
    }

    badge(aliases) {
        if (!aliases?.length) return '';
        const label = escapeHtml(this.t('alias_count', { count: aliases.length }));
        return `<span class="bg border text-xs px-1.5 py-0.5 whitespace-nowrap" title="${escapeHtml(aliases.join(', '))}">${label}</span>`;
    }

    async open(tagId) {
        if (!this.dialog || this.dialog.open) return;
        this.tag = null;
        this.aliases.clear();
        this.controls['tag-name'].textContent = '';
        this.controls['add-input'].value = '';
        this.controls['tag-search'].value = '';
        this.controls['tag-results'].replaceChildren();
        this.clearMergeWarning();
        this.controls.status.textContent = window.i18n.t('common.loading');
        this.dialog.showModal();

        const dialogSession = Symbol();
        this.dialogSession = dialogSession;
        try {
            const tag = await app.apiCall(`/api/tags-management/${tagId}`);
            if (!this.dialog.open || this.dialogSession !== dialogSession) return;
            this.tag = tag;
            this.aliases = new Set(tag.aliases);
            this.controls['tag-name'].textContent = tag.name;
            this.controls.status.textContent = '';
            this.renderAliases();
            this.setDisabled(false);
        } catch (error) {
            if (this.dialog.open && this.dialogSession === dialogSession) {
                this.controls.status.textContent = error.message;
            }
        }
    }

    setDisabled(disabled) {
        for (const key of this.editableControls) {
            this.controls[key].disabled = disabled || !this.tag;
        }
        this.controls.close.disabled = this.saving;
        this.controls['confirm-merge'].disabled = this.saving;
        this.controls['cancel-merge'].disabled = this.saving;
        this.dialog.querySelectorAll('[data-alias-action]').forEach(button => {
            button.disabled = disabled;
        });
    }

    clearMergeWarning() {
        this.pendingMergeIds = [];
        this.controls['merge-warning'].classList.add('hidden');
        this.controls.status.textContent = '';
        this.setDisabled(false);
        this.renderAliases();
    }

    addAliases(names) {
        if (!this.tag || this.saving || this.pendingMergeIds.length) return;
        for (const rawName of names) {
            const name = rawName.trim().toLowerCase();
            if (name && name !== this.tag.name.toLowerCase()) this.aliases.add(name);
        }
        this.renderAliases();
    }

    renderAliases() {
        const list = this.controls['alias-list'];
        list.replaceChildren();
        if (!this.aliases.size && this.tag) {
            const empty = document.createElement('li');
            empty.className = 'text-xs text-secondary';
            empty.textContent = this.t('no_aliases');
            list.append(empty);
        }
        for (const name of this.aliases) {
            const item = document.createElement('li');
            item.className = 'border bg flex items-center gap-2 max-w-full px-2 py-1 text-xs';
            const label = document.createElement('span');
            label.className = 'break-all';
            label.textContent = name;
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.dataset.aliasAction = 'remove';
            remove.textContent = '×';
            remove.setAttribute('aria-label', this.t('remove_alias', { name }));
            remove.addEventListener('click', () => {
                this.aliases.delete(name);
                this.renderAliases();
            });
            item.append(label, remove);
            list.append(item);
        }
        this.dialog.querySelectorAll('[data-alias-action="add"]').forEach(button => {
            const added = this.aliases.has(button.dataset.aliasName);
            button.disabled = added;
            button.textContent = window.i18n.t(added ? 'admin.tags_management.alias_added' : 'common.add');
        });
    }

    async search() {
        if (!this.tag) return;
        const query = this.controls['tag-search'].value.trim();
        const results = this.controls['tag-results'];
        this.searchController?.abort();
        results.replaceChildren();
        if (!query) return;
        const controller = new AbortController();
        this.searchController = controller;
        results.textContent = window.i18n.t('common.loading');
        try {
            const { tags } = await app.apiCall(`/api/admin/search-tags?q=${encodeURIComponent(query)}`, {
                signal: controller.signal,
            });
            if (controller.signal.aborted || !this.dialog.open) return;
            const matches = tags.filter(tag => tag.id !== this.tag.id);
            results.replaceChildren();
            if (!matches.length) results.textContent = window.i18n.t('gallery.no_tags_found');
            for (const tag of matches) {
                const row = document.createElement('div');
                row.className = 'bg border-b flex items-center justify-between gap-2 p-2 text-xs';
                const name = document.createElement('span');
                name.className = 'break-all';
                name.textContent = `${tag.name} (${tag.post_count})`;
                const add = document.createElement('button');
                add.type = 'button';
                add.className = 'btn';
                add.dataset.aliasAction = 'add';
                add.dataset.aliasName = tag.name;
                add.addEventListener('click', () => this.addAliases([tag.name]));
                row.append(name, add);
                results.append(row);
            }
            this.renderAliases();
            if (this.saving || this.pendingMergeIds.length) this.setDisabled(true);
        } catch (error) {
            if (!controller.signal.aborted) results.textContent = error.message;
        }
    }

    async save(confirmedMergeIds) {
        if (!this.tag || this.saving) return;
        this.saving = true;
        this.setDisabled(true);
        this.controls.status.textContent = window.i18n.t('common.loading');
        try {
            const response = await fetch(`/api/tags-management/${this.tag.id}/aliases`, {
                method: 'PUT',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ aliases: [...this.aliases], confirmed_merge_ids: confirmedMergeIds }),
            });
            const data = await response.json();
            if (response.status === 409 && data.detail?.code === 'confirm_alias_merge') {
                this.pendingMergeIds = data.detail.tags.map(tag => tag.id);
                this.controls['merge-message'].textContent = this.t('confirm_alias_merge', {
                    tags: data.detail.tags.map(tag => tag.name).join(', '),
                    tag: this.tag.name,
                });
                this.controls['merge-warning'].classList.remove('hidden');
                this.controls.status.textContent = '';
                return;
            }
            if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : response.statusText);
            this.pendingMergeIds = [];
            this.controls['merge-warning'].classList.add('hidden');
            this.aliases = new Set(data.aliases);
            this.renderAliases();
            this.controls.status.textContent = data.merged?.length
                ? this.t('equivalents_saved_merged', { tags: data.merged.join(', ') })
                : this.t('equivalents_saved');
            await this.content.refreshTagViews();
        } catch (error) {
            this.controls.status.textContent = error.message;
        } finally {
            this.saving = false;
            this.setDisabled(this.pendingMergeIds.length > 0);
            if (!this.pendingMergeIds.length) this.renderAliases();
        }
    }
}

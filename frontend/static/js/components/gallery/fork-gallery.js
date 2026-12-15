const GALLERY_SELECTED_STORAGE_KEY = 'gallerySelectedIds';
const GALLERY_AUTO_PAGING_STORAGE_KEY = 'galleryAutoPaging';
const GALLERY_COLUMNS_STORAGE_KEY = 'galleryColumns';
const GALLERY_LAYOUT_STORAGE_KEY = 'galleryLayout';

// Grids whose column count the sidebar selector controls.
const GALLERY_COLUMN_GRID_SELECTORS = [
    '#gallery-grid',
    '#album-contents',
    '#sub-albums-grid',
    '#albums-grid'
];

// Mirrors the responsive `grid-cols-*` classes on those grids, so "Auto" and
// the viewport cap agree with what Tailwind would render on its own.
const GALLERY_COLUMN_BREAKPOINTS = [
    { minWidth: 1536, columns: 8 }, // 2xl
    { minWidth: 1280, columns: 7 }, // xl
    { minWidth: 1024, columns: 5 }, // lg
    { minWidth: 768, columns: 4 },  // md
    { minWidth: 640, columns: 3 },  // sm
    { minWidth: 0, columns: 2 }
];


Object.assign(BaseGallery.prototype, {
    loadPersistedSelection() {
        if (!this.elements.grid || !this.options.selectionStorageKey) return;

        try {
            const raw = sessionStorage.getItem(this.options.selectionStorageKey);
            if (!raw) return;
            JSON.parse(raw).forEach(id => {
                const numericId = Number(id);
                if (Number.isFinite(numericId)) {
                    this.selectedItems.add(numericId);
                }
            });
            this.updateBulkActionsUI();
        } catch {
            // ignore corrupt storage
        }
    },
    persistSelectedItems() {
        if (!this.elements.grid || !this.options.selectionStorageKey) return;

        try {
            if (this.selectedItems.size === 0) {
                sessionStorage.removeItem(this.options.selectionStorageKey);
            } else {
                sessionStorage.setItem(
                    this.options.selectionStorageKey,
                    JSON.stringify(Array.from(this.selectedItems))
                );
            }
        } catch {
            // ignore quota errors
        }
    },
    isAutoPagingEnabled() {
        // Only pages that actually implement append-mode loading may auto-page,
        // otherwise the global preference would hide pagination on pages that
        // have no other way to reach page 2.
        if (!this.options.enableAutoPaging || document.body.classList.contains('reorder-active-mode')) return false;
        return localStorage.getItem(GALLERY_AUTO_PAGING_STORAGE_KEY) !== 'false';
    },
    setupAutoPaging() {
        if (!this.elements.grid || !this.options.enableAutoPaging) return;

        const toggles = document.querySelectorAll('.auto-paging-toggle-input');
        const enabled = this.isAutoPagingEnabled();
        toggles.forEach(toggle => {
            toggle.checked = enabled;
            toggle.addEventListener('change', () => {
                const on = toggle.checked;
                localStorage.setItem(GALLERY_AUTO_PAGING_STORAGE_KEY, on ? 'true' : 'false');
                toggles.forEach(other => {
                    if (other !== toggle) other.checked = on;
                });
                this.autoPagingAppend = false;
                this.currentPage = parseInt(this.getUrlParam('page', 1)) || 1;
                this.loadContent();
            });
        });

        const scrollEl = document.getElementById('main-scroll');
        if (scrollEl) {
            scrollEl.addEventListener('scroll', () => this.handleAutoPagingScroll(), { passive: true });
        }
    },
    handleAutoPagingScroll() {
        if (!this.isAutoPagingEnabled() || this.isLoading || this.autoPagingLoadingNext) return;
        if (this.currentPage >= this.totalPages) return;

        const scrollEl = document.getElementById('main-scroll');
        if (!scrollEl) return;

        const distanceFromBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
        if (distanceFromBottom > 400) return;

        this.loadNextAutoPage();
    },
    async loadNextAutoPage() {
        if (!this.isAutoPagingEnabled() || this.isLoading || this.autoPagingLoadingNext) return;
        if (this.currentPage >= this.totalPages) return;

        this.autoPagingLoadingNext = true;
        const previousPage = this.currentPage;
        this.currentPage += 1;
        this.autoPagingAppend = true;

        try {
            // loadContent() returns false when it bails out (another load in
            // flight). Roll the page counter back so this page isn't skipped.
            const loaded = await this.loadContent();
            if (loaded === false) {
                this.currentPage = previousPage;
            }
        } catch (error) {
            this.currentPage = previousPage;
            console.error('Auto-paging load failed:', error);
        } finally {
            this.autoPagingAppend = false;
            this.autoPagingLoadingNext = false;
        }
    },
    setupGalleryControls() {
        const toolbar = document.querySelector('.gallery-view-toolbar');
        if (!toolbar) return;
        const zoom = toolbar.querySelector('.gallery-zoom');
        const output = toolbar.querySelector('output');
        const storedZoom = Number(localStorage.getItem('galleryZoom'));
        this.galleryZoom = Number.isFinite(storedZoom) && storedZoom >= 50 && storedZoom <= 200
            ? storedZoom : 100;
        const applyZoom = () => {
            zoom.value = this.galleryZoom;
            output.value = `${this.galleryZoom}%`;
            this.applyColumnPreference();
            this.applyGalleryLayout();
        };
        zoom.addEventListener('input', () => {
            this.galleryZoom = Number(zoom.value);
            localStorage.setItem('galleryZoom', String(this.galleryZoom));
            applyZoom();
        });
        applyZoom();

        const toggle = toolbar.querySelector('.gallery-sidebar-toggle');
        const layout = document.querySelector('.gallery-page-layout');
        const sidebar = document.getElementById('gallery-sidebar');
        if (!toggle || !layout || !sidebar) return;
        let hidden = localStorage.getItem('gallerySidebarHidden') === 'true';
        const applySidebar = () => {
            layout.classList.toggle('gallery-sidebar-hidden', hidden);
            sidebar.hidden = hidden;
            toggle.setAttribute('aria-expanded', String(!hidden));
            toggle.textContent = window.i18n.t(hidden ? 'gallery.show_sidebar' : 'gallery.hide_sidebar');
        };
        toggle.addEventListener('click', () => {
            hidden = !hidden;
            localStorage.setItem('gallerySidebarHidden', String(hidden));
            applySidebar();
        });
        applySidebar();
    },
    setupLayoutSelector() {
        const grid = this.elements.grid;
        if (!grid || !grid.matches('#gallery-grid, #album-contents')) return;

        const selects = document.querySelectorAll('.js-gallery-layout-select');
        this.galleryLayout = localStorage.getItem(GALLERY_LAYOUT_STORAGE_KEY) === 'justified'
            ? 'justified' : 'fixed';
        selects.forEach(select => {
            select.value = this.galleryLayout;
            select.addEventListener('change', () => {
                this.galleryLayout = select.value;
                localStorage.setItem(GALLERY_LAYOUT_STORAGE_KEY, this.galleryLayout);
                selects.forEach(other => { other.value = this.galleryLayout; });
                this.applyGalleryLayout();
            });
        });

        // Observe container width (including sidebar changes) and appended/removed
        // items. Keep cards in place so selection, links and tooltips survive.
        let lastWidth = 0;
        this.galleryResizeObserver = new ResizeObserver(entries => {
            const width = entries[0].contentRect.width;
            if (width !== lastWidth) {
                lastWidth = width;
                this.scheduleGalleryLayout();
            }
        });
        this.galleryResizeObserver.observe(grid);
        this.galleryMutationObserver = new MutationObserver(() => this.scheduleGalleryLayout());
        this.galleryMutationObserver.observe(grid, { childList: true });
        this.applyGalleryLayout();
    },
    scheduleGalleryLayout() {
        if (this.galleryLayout !== 'justified' || this.galleryLayoutFrame) return;
        this.galleryLayoutFrame = requestAnimationFrame(() => {
            this.galleryLayoutFrame = null;
            this.applyGalleryLayout();
        });
    },
    applyGalleryLayout() {
        const grid = this.elements.grid;
        const justified = this.galleryLayout === 'justified';
        grid.classList.toggle('gallery-justified', justified);
        if (!justified) {
            grid.querySelectorAll('.gallery-item').forEach(item => {
                item.style.removeProperty('width');
                item.style.removeProperty('height');
            });
            return;
        }

        const width = grid.clientWidth;
        if (!width) return; // Hidden album containers are laid out when revealed.
        const gap = 2;
        const targetHeight = Math.min(240, Math.max(120, width / 4)) * (this.galleryZoom || 100) / 100;
        let row = [];
        let ratioSum = 0;
        const flush = (lastRow = false) => {
            if (!row.length) return;
            const available = Math.max(1, width - gap * (row.length - 1));
            const height = lastRow ? Math.min(targetHeight, available / ratioSum) : available / ratioSum;
            row.forEach(({ item, ratio }) => {
                // Round down to avoid a subpixel overflow wrapping the last card.
                item.style.width = `${Math.floor(height * ratio * 1000) / 1000}px`;
                item.style.height = `${height}px`;
            });
            row = [];
            ratioSum = 0;
        };

        Array.from(grid.children).forEach(item => {
            if (!item.classList.contains('gallery-item')) {
                flush(true); // Page headings and empty/error states occupy a full row.
                return;
            }
            const ratio = Number(item.dataset.aspectRatio) || 1;
            // Choose the row size whose height is closest to our target.
            if (row.length && ratioSum * targetHeight + gap * (row.length - 1) < width &&
                (ratioSum + ratio) * targetHeight + gap * row.length >= width) {
                const before = (width - gap * (row.length - 1)) / ratioSum;
                const after = (width - gap * row.length) / (ratioSum + ratio);
                if (Math.abs(before - targetHeight) < Math.abs(after - targetHeight)) flush();
            }
            row.push({ item, ratio });
            ratioSum += ratio;
            if (ratioSum * targetHeight + gap * (row.length - 1) >= width) flush();
        });
        flush(true);
    },
    getColumnPreference() {
        const raw = localStorage.getItem(GALLERY_COLUMNS_STORAGE_KEY);
        if (!raw || raw === 'auto') return 'auto';
        const parsed = parseInt(raw, 10);
        if (!Number.isFinite(parsed) || parsed < 2 || parsed > 8) return 'auto';
        return parsed;
    },
    naturalColumnCount() {
        const width = window.innerWidth;
        const match = GALLERY_COLUMN_BREAKPOINTS.find(bp => width >= bp.minWidth);
        return match ? match.columns : 2;
    },
    applyColumnPreference() {
        const pref = this.getColumnPreference();
        const columns = pref === 'auto' ? null : Math.min(pref, this.naturalColumnCount());

        GALLERY_COLUMN_GRID_SELECTORS.forEach(selector => {
            document.querySelectorAll(selector).forEach(grid => {
                const zoom = (this.galleryZoom || 100) / 100;
                const mediaGrid = grid.matches('#gallery-grid, #album-contents');
                const zoomColumns = mediaGrid && zoom !== 1
                    ? Math.max(1, Math.round((columns || this.naturalColumnCount()) / zoom)) : columns;
                if (zoomColumns === null) {
                    // Hand control back to the responsive Tailwind classes.
                    grid.style.removeProperty('grid-template-columns');
                } else {
                    grid.style.gridTemplateColumns = `repeat(${zoomColumns}, minmax(0, 1fr))`;
                }
            });
        });
    },
    setupColumnSelector() {
        const selects = document.querySelectorAll('.js-column-count-select');
        const stored = this.getColumnPreference();

        selects.forEach(element => {
            const instance = new CustomSelect(element);
            instance.setValue(String(stored));

            element.addEventListener('change', (e) => {
                const value = e.detail.value;
                localStorage.setItem(GALLERY_COLUMNS_STORAGE_KEY, value);

                // Keep the desktop/mobile duplicates in sync
                selects.forEach(other => {
                    if (other !== element && other.dataset.value !== value) {
                        other._customSelect?.setValue(value);
                    }
                });

                this.applyColumnPreference();
            });

            element._customSelect = instance;
        });

        // Re-evaluate the cap when the window is resized.
        let resizeTimer = null;
        window.addEventListener('resize', () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => this.applyColumnPreference(), 100);
        });

        this.applyColumnPreference();
    },
    appendGalleryPageBreak(pageNum, grid = this.elements.grid) {
        if (!grid) return;
        if (!this.isAutoPagingEnabled()) return;
        if (grid.querySelector(`.gallery-page-break[data-page="${pageNum}"]`)) return;

        const breakEl = document.createElement('div');
        breakEl.className = 'gallery-page-break';
        if (pageNum > 1) {
            breakEl.classList.add('gallery-page-break--continued');
        }
        breakEl.dataset.page = String(pageNum);

        const label = document.createElement('span');
        label.className = 'gallery-page-label';
        const total = this.totalPages || pageNum;
        label.textContent = total > 1
            ? window.i18n.t('gallery.page_section_total', { page: pageNum, total })
            : window.i18n.t('gallery.page_section', { page: pageNum });
        breakEl.appendChild(label);

        grid.appendChild(breakEl);
    },
    openInCanvas() {
        if (!this.selectedItems.size) return;
        if (this.selectedItems.size > 5) {
            if (!confirm(`You are about to open ${this.selectedItems.size} items in Canvas. This may cause performance lag on some devices. Continue?`)) {
                return;
            }
        }
        const ids = Array.from(this.selectedItems).join(',');
        window.location.href = `/canvas?ids=${ids}`;
    },
    formatDuration(totalSeconds) {
        const secondsNum = Number(totalSeconds);
        if (!Number.isFinite(secondsNum) || secondsNum <= 0) {
            return '';
        }

        const total = Math.floor(secondsNum);
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        const seconds = total % 60;

        if (hours > 0) {
            return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
        }

        return `${minutes}:${String(seconds).padStart(2, '0')}`;
    }
});

(() => {
    const originalInit = BaseGallery.prototype.initCommon;
    BaseGallery.prototype.initCommon = function () {
        const id = this.elements.grid?.id;
        this.options.enableAutoPaging = id === 'gallery-grid' || id === 'album-contents';
        this.options.selectionStorageKey = id === 'gallery-grid' ? 'gallerySelectedIds'
            : id === 'album-contents' ? `albumSelectedIds_${this.albumId}` : null;
        this.autoPagingAppend = false;
        this.autoPagingLoadingNext = false;
        originalInit.call(this);
        this.loadPersistedSelection();
        this.setupAutoPaging();
        this.setupColumnSelector();
        this.setupLayoutSelector();
        this.setupGalleryControls();
        document.getElementById('bulk-canvas-btn')?.addEventListener('click', () => this.openInCanvas());
        window.addEventListener('pagehide', () => this.persistSelectedItems());
    };
    const update = BaseGallery.prototype.updateBulkActionsUI;
    BaseGallery.prototype.updateBulkActionsUI = function () {
        update.call(this);
        this.persistSelectedItems();
    };
    const paging = BaseGallery.prototype.renderPagination;
    BaseGallery.prototype.renderPagination = function () {
        if (this.isAutoPagingEnabled() && !document.body.classList.contains('reorder-active-mode')) {
            if (this.elements.pageNav) this.elements.pageNav.style.display = 'none';
        } else paging.call(this);
    };
    const create = BaseGallery.prototype.createGalleryItem;
    BaseGallery.prototype.createGalleryItem = function (media, options) {
        const item = create.call(this, media, options);
        if (media.file_type === 'gif' || media.file_type === 'video') {
            const badge = document.createElement('span');
            badge.className = 'media-type-badge';
            badge.textContent = media.file_type === 'gif' ? 'GIF' : this.formatDuration(media.duration) || 'VIDEO';
            item.appendChild(badge);
        }
        item.dataset.aspectRatio = media.width && media.height ? media.width / media.height : 1;
        item.dataset.width = media.width || 1;
        item.dataset.height = media.height || 1;
        return item;
    };
})();

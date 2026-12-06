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

class BaseGallery {
    constructor(options = {}) {
        this.options = {
            gridSelector: '#gallery-grid',
            loadingSelector: '#loading-indicator',
            popularTagsSelector: '#popular-tags',
            pageNavSelector: '#page-nav',
            sortBySelector: '#sort-by-select',
            sortOrderSelector: '#sort-order-select',
            enableTooltips: true,
            enablePagination: true,
            enableRatingFilter: true,
            enableSorting: true,
            // Pages that render media items and implement append-mode loading opt in
            enableAutoPaging: false,
            // sessionStorage key used to keep selection across page navigations.
            // null disables persistence for this page.
            selectionStorageKey: null,
            defaultRating: 'explicit',
            defaultSort: 'uploaded_at',
            defaultOrder: 'desc',
            ...options
        };

        this.currentPage = 1;
        this.totalPages = 1;
        this.isLoading = false;
        this.autoPagingAppend = false;
        this.autoPagingLoadingNext = false;
        this.selectedItems = new Set();
        this.tagCounts = new Map();
        this.tooltipHelper = null;
        this.sortBySelect = null;
        this.sortOrderSelect = null;

        // Selection state
        this.lastSelectedId = null;
        this.isDragging = false;
        this.dragStartItem = null;
        this.selectionSnapshot = null;
        this.dragTargetState = null;
        this.suppressClick = false;

        // Cache DOM elements
        this.elements = {
            grid: document.querySelector(this.options.gridSelector),
            loading: document.querySelector(this.options.loadingSelector),
            popularTags: document.querySelector(this.options.popularTagsSelector),
            pageNav: document.querySelector(this.options.pageNavSelector),
            sortBy: document.querySelector(this.options.sortBySelector),
            sortOrder: document.querySelector(this.options.sortOrderSelector)
        };

        // Current state
        this.currentRating = localStorage.getItem('selectedRating') || this.options.defaultRating;

        const sidebarMode = document.body.dataset.sidebarMode || 'rating';
        if (sidebarMode === 'custom') {
            this.currentCustomFilter = localStorage.getItem('selectedCustomFilter') || '';
        } else {
            this.currentCustomFilter = '';
        }

        this.currentSort = this.elements.sortBy?.dataset.value || this.options.defaultSort;
        this.currentOrder = this.elements.sortOrder?.dataset.value || this.options.defaultOrder;
    }

    /**
     * Initialize common features
     */
    initCommon() {
        if (this.options.enableRatingFilter) {
            this.setupRatingFilter();
        }
        if (this.options.enableSorting) {
            this.setupSorting();
        }
        if (this.options.enablePagination) {
            this.setupPageJumpModal();
        }
        if (this.options.enableTooltips) {
            this.initTooltip();
        }
        this.setupBulkActions();
        this.setupDragSelectionGlobalListeners();
        this.loadPersistedSelection();
        this.setupAutoPaging();
        this.setupColumnSelector();
        this.setupLayoutSelector();
        this.setupGalleryControls();
    }

    // ==================== Selection persistence (gallery list) ====================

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
    }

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
    }

    // ==================== Auto paging ====================

    isAutoPagingEnabled() {
        // Only pages that actually implement append-mode loading may auto-page,
        // otherwise the global preference would hide pagination on pages that
        // have no other way to reach page 2.
        if (!this.options.enableAutoPaging) return false;
        return localStorage.getItem(GALLERY_AUTO_PAGING_STORAGE_KEY) !== 'false';
    }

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
    }

    handleAutoPagingScroll() {
        if (!this.isAutoPagingEnabled() || this.isLoading || this.autoPagingLoadingNext) return;
        if (this.currentPage >= this.totalPages) return;

        const scrollEl = document.getElementById('main-scroll');
        if (!scrollEl) return;

        const distanceFromBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
        if (distanceFromBottom > 400) return;

        this.loadNextAutoPage();
    }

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
            this.autoPagingLoadingNext = false;
        }
    }

    // ==================== Gallery layout ====================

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
    }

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
    }

    scheduleGalleryLayout() {
        if (this.galleryLayout !== 'justified' || this.galleryLayoutFrame) return;
        this.galleryLayoutFrame = requestAnimationFrame(() => {
            this.galleryLayoutFrame = null;
            this.applyGalleryLayout();
        });
    }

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
    }

    // ==================== Column count ====================

    /**
     * The stored preference: 'auto', or a column count as a number.
     */
    getColumnPreference() {
        const raw = localStorage.getItem(GALLERY_COLUMNS_STORAGE_KEY);
        if (!raw || raw === 'auto') return 'auto';
        const parsed = parseInt(raw, 10);
        if (!Number.isFinite(parsed) || parsed < 2 || parsed > 8) return 'auto';
        return parsed;
    }

    /**
     * How many columns the current viewport would show on its own.
     * Used as the cap: asking for 8 on a window that fits 4 gives 4.
     */
    naturalColumnCount() {
        const width = window.innerWidth;
        const match = GALLERY_COLUMN_BREAKPOINTS.find(bp => width >= bp.minWidth);
        return match ? match.columns : 2;
    }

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
    }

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
    }

    /**
     * Insert a "Page N" separator above the items of an auto-paged page.
     * Shared by the gallery and album views.
     */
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
    }

    resetGallerySearch() {
        this.currentPage = 1;
        this.autoPagingAppend = false;
        this.updateUrlParams({ page: 1 });
    }

    navigateGallerySearch(url) {
        window.history.pushState({}, '', url);
        this.currentPage = 1;
        this.autoPagingAppend = false;
        this.loadContent();
    }

    setupDragSelectionGlobalListeners() {
        // Global mouseup to end drag even if not over an item
        document.addEventListener('mouseup', () => {
            this.dragStartItem = null;
            if (this.isDragging) {
                this.handleDragEnd();
            }
        });

        // Prevent text selection while dragging
        document.addEventListener('selectstart', (e) => {
            if (this.isDragging) {
                e.preventDefault();
            }
        });
    }

    // ==================== Rating Filter ====================

    setupRatingFilter() {
        document.querySelectorAll('.rating-filter-input').forEach(radio => {
            radio.addEventListener('change', (e) => {
                this.currentRating = e.target.value;
                this.updateRatingFilterLabels(this.currentRating);
                localStorage.setItem('selectedRating', this.currentRating);
                this.onRatingChange();
            });
        });

        // Set initial state
        const savedRadio = document.querySelector(`.rating-filter-input[value="${this.currentRating}"]`);
        if (savedRadio) {
            savedRadio.checked = true;
            this.updateRatingFilterLabels(this.currentRating);
        }

        this.setupCustomFilterButtons();
    }

    setupCustomFilterButtons() {
        document.querySelectorAll('.custom-filter-input').forEach(radio => {
            // Allow deselecting by clicking already-selected buttons
            radio.addEventListener('click', (e) => {
                if (radio.checked && radio.dataset.wasChecked === 'true') {
                    // Deselect
                    radio.checked = false;
                    radio.dataset.wasChecked = 'false';
                    this.currentCustomFilter = '';
                    this.updateCustomFilterLabels('');
                    localStorage.setItem('selectedCustomFilter', '');
                    this.onCustomFilterChange();
                    e.preventDefault();
                } else {
                    radio.dataset.wasChecked = 'true';
                    // Clear wasChecked from other radios
                    document.querySelectorAll('.custom-filter-input').forEach(r => {
                        if (r !== radio) r.dataset.wasChecked = 'false';
                    });
                }
            });

            radio.addEventListener('change', (e) => {
                this.currentCustomFilter = e.target.value;
                this.updateCustomFilterLabels(this.currentCustomFilter);
                localStorage.setItem('selectedCustomFilter', this.currentCustomFilter);
                this.onCustomFilterChange();
            });
        });

        // Set initial state
        const savedRadio = document.querySelector(`.custom-filter-input[value="${this.currentCustomFilter}"]`);
        if (savedRadio) {
            savedRadio.checked = true;
            savedRadio.dataset.wasChecked = 'true';
            this.updateCustomFilterLabels(this.currentCustomFilter);
        }
    }

    updateCustomFilterLabels(selectedValue) {
        document.querySelectorAll('.custom-filter-label').forEach(label => {
            label.classList.remove('checked');
        });

        document.querySelectorAll(`.custom-filter-input[value="${selectedValue}"]`).forEach(radio => {
            radio.checked = true;
            const label = radio.nextElementSibling;
            if (label) {
                label.classList.add('checked');
            }
        });
    }

    onCustomFilterChange() {
        this.resetGallerySearch();
        this.loadContent();
    }

    updateRatingFilterLabels(selectedValue) {
        document.querySelectorAll('.rating-filter-label').forEach(label => {
            label.classList.remove('checked');
        });

        document.querySelectorAll(`.rating-filter-input[value="${selectedValue}"]`).forEach(radio => {
            radio.checked = true;
            const label = radio.nextElementSibling;
            if (label) {
                label.classList.add('checked');
            }
        });
    }

    onRatingChange() {
        this.resetGallerySearch();
        this.loadContent();
    }

    // ==================== Sorting ====================

    setupSorting() {
        if (typeof CustomSelect === 'undefined') {
            console.warn('CustomSelect not loaded');
            return;
        }

        this.sortBySelects = [];
        this.sortOrderSelects = [];

        // 1. Setup Sort By Selects
        const sortByElements = document.querySelectorAll('.js-sort-by-select');
        const params = new URLSearchParams(window.location.search);

        sortByElements.forEach(element => {
            const select = new CustomSelect(element);

            // Set initial value from URL if present
            if (params.has('sort')) {
                select.setValue(params.get('sort'));
            }

            // Sync changes to other instances and reload
            element.addEventListener('change', (e) => {
                const newValue = e.detail.value;
                this.sortBySelects.forEach(s => {
                    if (s !== select) s.setValue(newValue);
                });
                this.onSortChange();
            });

            this.sortBySelects.push(select);
        });

        // 2. Setup Sort Order Selects
        const sortOrderElements = document.querySelectorAll('.js-sort-order-select');

        sortOrderElements.forEach(element => {
            const select = new CustomSelect(element);

            if (params.has('order')) {
                select.setValue(params.get('order'));
            }

            element.addEventListener('change', (e) => {
                const newValue = e.detail.value;
                this.sortOrderSelects.forEach(s => {
                    if (s !== select) s.setValue(newValue);
                });
                this.onSortChange();
            });

            this.sortOrderSelects.push(select);
        });

        // Backwards compatibility for single access
        this.sortBySelect = this.sortBySelects[0];
        this.sortOrderSelect = this.sortOrderSelects[0];
    }

    getSortValue() {
        if (this.sortBySelects && this.sortBySelects.length > 0) {
            return this.sortBySelects[0].getValue();
        }
        return this.currentSort;
    }

    getOrderValue() {
        if (this.sortOrderSelects && this.sortOrderSelects.length > 0) {
            return this.sortOrderSelects[0].getValue();
        }
        return this.currentOrder;
    }

    onSortChange() {
        this.currentSort = this.getSortValue();
        this.currentOrder = this.getOrderValue();
        this.resetGallerySearch();
        this.updateUrlParams({ sort: this.currentSort, order: this.currentOrder });
        this.loadContent();
    }

    addSortOption(value, label) {
        if (this.sortBySelects) {
            this.sortBySelects.forEach(select => select.addOption(value, label));
        }
    }

    removeSortOption(value) {
        if (this.sortBySelects) {
            this.sortBySelects.forEach(select => select.removeOption(value));
        }
    }

    // ==================== Pagination ====================

    adjustPageIfNeeded(totalPages) {
        this.totalPages = Math.max(1, totalPages || 1);

        if (this.currentPage > this.totalPages) {
            this.currentPage = this.totalPages;
            this.updateUrlParams({ page: this.currentPage });
            return true; // Signal that we need to reload
        }
        return false;
    }

    setupPageJumpModal() {
        const modal = document.getElementById('page-jump-modal');
        const input = document.getElementById('page-jump-input');
        const goBtn = document.getElementById('page-jump-go');
        const cancelBtn = document.getElementById('page-jump-cancel');

        if (!modal || !input || !goBtn || !cancelBtn) return;

        goBtn.addEventListener('click', () => {
            const page = parseInt(input.value);
            if (page >= 1 && page <= this.totalPages) {
                modal.style.display = 'none';
                this.goToPage(page);
            }
        });

        cancelBtn.addEventListener('click', () => {
            modal.style.display = 'none';
        });

        input.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                goBtn.click();
            }
        });

        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                modal.style.display = 'none';
            }
        });
    }

    showPageJumpModal() {
        const modal = document.getElementById('page-jump-modal');
        const input = document.getElementById('page-jump-input');

        if (!modal || !input) return;

        input.max = this.totalPages;
        input.value = this.currentPage;
        modal.style.display = 'flex';
        input.focus();
        input.select();
    }

    async goToPage(page) {
        const pageTop = document.getElementById('main-scroll');
        if (page < 1 || page > this.totalPages || page === this.currentPage) return;

        this.currentPage = page;
        this.autoPagingAppend = false;
        this.updateUrlParams({ page });
        await this.loadContent();
        pageTop.scrollTo({ top: 0, behavior: 'smooth' });
    }

    renderPagination() {
        if (!this.elements.pageNav) return;

        if (this.isAutoPagingEnabled()) {
            this.elements.pageNav.style.display = 'none';
            return;
        }

        if (this.totalPages <= 1) {
            this.elements.pageNav.style.display = 'none';
            return;
        }

        const paginationHTML = this.generatePaginationHTML();
        const container = this.elements.pageNav.querySelector('div');
        if (container) {
            container.innerHTML = paginationHTML;
        }
        this.elements.pageNav.style.display = 'block';
        this.setupPaginationHandlers();
    }

    generatePaginationHTML() {
        const pages = [];
        const current = this.currentPage;
        const total = this.totalPages;

        // Always show first page
        pages.push(this.createPageButton(1, current === 1));

        if (total <= 7) {
            for (let i = 2; i <= total; i++) {
                pages.push(this.createPageButton(i, current === i));
            }
        } else {
            if (current <= 4) {
                for (let i = 2; i <= 5; i++) {
                    pages.push(this.createPageButton(i, current === i));
                }
                pages.push(this.createEllipsis());
                pages.push(this.createPageButton(total, false));
            } else if (current >= total - 3) {
                pages.push(this.createEllipsis());
                for (let i = total - 4; i <= total; i++) {
                    pages.push(this.createPageButton(i, current === i));
                }
            } else {
                pages.push(this.createEllipsis());
                for (let i = current - 1; i <= current + 1; i++) {
                    pages.push(this.createPageButton(i, current === i));
                }
                pages.push(this.createEllipsis());
                pages.push(this.createPageButton(total, false));
            }
        }

        return `
            <div class="flex flex-wrap justify-center items-center gap-1.5 select-none">
                ${pages.join('')}
            </div>
        `;
    }

    createPageButton(pageNum, isActive) {
        const baseClass = "min-w-[2rem] h-8 px-2 flex items-center justify-center text-xs font-medium transition-all duration-200";

        if (isActive) {
            return `
                <span class="${baseClass} bg-primary border-primary primary-text hover:bg-primary hover:border-primary cursor-default">
                    ${pageNum}
                </span>`;
        }

        return `
            <a href="#" class="page-link ${baseClass} btn-dark text-secondary" 
               data-page="${pageNum}">
               ${pageNum}
            </a>`;
    }

    createEllipsis() {
        return `
            <a href="#" class="page-ellipsis btn-dark min-w-[2rem] h-8 px-2 flex items-center justify-center transition-all duration-200 text-secondary" 
               title="${window.i18n.t('gallery.jump_to_page')}">
               <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                   <circle cx="12" cy="12" r="1"></circle>
                   <circle cx="19" cy="12" r="1"></circle>
                   <circle cx="5" cy="12" r="1"></circle>
               </svg>
            </a>`;
    }

    setupPaginationHandlers() {
        if (!this.elements.pageNav) return;

        this.elements.pageNav.querySelectorAll('.page-link').forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const page = parseInt(e.target.dataset.page);
                this.goToPage(page);
            });
        });

        this.elements.pageNav.querySelectorAll('.page-ellipsis').forEach(ellipsis => {
            ellipsis.addEventListener('click', (e) => {
                e.preventDefault();
                this.showPageJumpModal();
            });
        });
    }

    // ==================== Bulk Actions ====================

    setupBulkActions() {
        const selectAllBtn = document.getElementById('select-all-btn');
        const deselectAllBtn = document.getElementById('deselect-all-btn');
        const bulkDeleteBtn = document.getElementById('bulk-delete-btn');
        const bulkAlbumBtn = document.getElementById('bulk-album-btn');
        const bulkRemoveBtn = document.getElementById('bulk-remove-btn');
        const bulkManageTagsBtn = document.getElementById('bulk-manage-tags-btn');

        if (selectAllBtn) {
            selectAllBtn.addEventListener('click', () => this.handleSelectAll());
        }
        if (deselectAllBtn) {
            deselectAllBtn.addEventListener('click', () => this.handleDeselectAll());
        }
        if (bulkDeleteBtn) {
            bulkDeleteBtn.addEventListener('click', () => this.bulkDelete());
        }
        if (bulkAlbumBtn) {
            bulkAlbumBtn.addEventListener('click', () => this.bulkAddToAlbums());
        }
        if (bulkRemoveBtn) {
            bulkRemoveBtn.addEventListener('click', () => this.bulkRemove());
        }
        if (bulkManageTagsBtn) {
            bulkManageTagsBtn.addEventListener('click', () => this.openBulkManageTagsModal());
        }
        const bulkCanvasBtn = document.getElementById('bulk-canvas-btn');
        if (bulkCanvasBtn) {
            bulkCanvasBtn.addEventListener('click', () => this.openInCanvas());
        }
    }

    openInCanvas() {
        if (!this.selectedItems.size) return;
        if (this.selectedItems.size > 5) {
            if (!confirm(`You are about to open ${this.selectedItems.size} items in Canvas. This may cause performance lag on some devices. Continue?`)) {
                return;
            }
        }
        const ids = Array.from(this.selectedItems).join(',');
        window.location.href = `/canvas?ids=${ids}`;
    }

    initBulkManageTagsModal() {
        if (typeof BulkManageTagsModal !== 'undefined' && !this.bulkManageTagsModal) {
            this.bulkManageTagsModal = new BulkManageTagsModal({
                onAction: (action) => {
                    if (action === 'manual') this.openBulkManualTagEditorModal();
                    else if (action === 'ai_tags') this.openBulkAITagsModal();
                    else if (action === 'wd_tagger') this.openBulkWDTaggerModal();
                }
            });
        }
    }

    initBulkManualTagEditorModal() {
        if (typeof BulkManualTagEditorModal !== 'undefined' && !this.bulkManualTagEditorModal) {
            this.bulkManualTagEditorModal = new BulkManualTagEditorModal({
                onSave: () => {
                    this.clearSelection();
                    this.loadContent();
                },
                onClose: () => {
                    // Re-open manager if it was the source
                    if (this.bulkManageTagsModal && this.bulkManageTagsModal.isOpen) {
                        this.bulkManageTagsModal.show();
                    }
                }
            });
        }
    }

    initBulkAITagsModal() {
        if (typeof BulkAITagsModal !== 'undefined' && !this.bulkAITagsModal) {
            this.bulkAITagsModal = new BulkAITagsModal({
                onSave: () => {
                    this.clearSelection();
                    this.loadContent();
                },
                onClose: () => {
                    if (this.bulkManageTagsModal && this.bulkManageTagsModal.isOpen) {
                        this.bulkManageTagsModal.show();
                    }
                }
            });
        }
    }

    initBulkWDTaggerModal() {
        if (typeof BulkWDTaggerModal !== 'undefined' && !this.bulkWDTaggerModal) {
            this.bulkWDTaggerModal = new BulkWDTaggerModal({
                onSave: () => {
                    this.clearSelection();
                    this.loadContent();
                },
                onClose: () => {
                    if (this.bulkManageTagsModal && this.bulkManageTagsModal.isOpen) {
                        this.bulkManageTagsModal.show();
                    }
                }
            });
        }
    }

    openBulkManageTagsModal() {
        if (!this.bulkManageTagsModal) {
            this.initBulkManageTagsModal();
        }
        if (this.bulkManageTagsModal) {
            this.bulkManageTagsModal.isOpen = true; // Track state
            this.bulkManageTagsModal.show();
        }
    }

    openBulkManualTagEditorModal() {
        if (!this.bulkManualTagEditorModal) {
            this.initBulkManualTagEditorModal();
        }
        if (this.bulkManualTagEditorModal) {
            this.bulkManualTagEditorModal.show(this.selectedItems);
        }
    }

    openBulkAITagsModal() {
        if (!this.bulkAITagsModal) {
            this.initBulkAITagsModal();
        }
        if (this.bulkAITagsModal) {
            this.bulkAITagsModal.show(this.selectedItems);
        }
    }

    openBulkWDTaggerModal() {
        if (!this.bulkWDTaggerModal) {
            this.initBulkWDTaggerModal();
        }
        if (this.bulkWDTaggerModal) {
            this.bulkWDTaggerModal.show(this.selectedItems);
        }
    }

    async handleSelectAll() {

        const visibleItems = document.querySelectorAll('.gallery-item');
        const visibleIds = Array.from(visibleItems).map(item => parseInt(item.dataset.id));

        // Check if all visible items are already selected
        const isCurrentPageFull = visibleIds.length > 0 && visibleIds.every(id => this.selectedItems.has(id));

        if (!isCurrentPageFull) {
            // Logic 1: Fill the current page
            visibleItems.forEach(item => {
                const id = parseInt(item.dataset.id);
                const checkbox = item.querySelector('.select-checkbox');

                if (checkbox && !checkbox.checked) {
                    checkbox.checked = true;
                    this.selectedItems.add(id);
                    item.classList.add('selected');
                }
            });
            this.updateBulkActionsUI();
        } else {
            // Logic 2: Select all items across ALL pages
            await this.performGlobalSelection();
        }
    }

    handleDeselectAll() {

        const visibleItems = document.querySelectorAll('.gallery-item');
        const visibleIds = Array.from(visibleItems).map(item => parseInt(item.dataset.id));

        // Check if all visible items are selected
        const isCurrentPageFull = visibleIds.length > 0 && visibleIds.every(id => this.selectedItems.has(id));

        if (isCurrentPageFull) {
            // Logic 1: Only deselect items on the current page
            visibleItems.forEach(item => {
                const id = parseInt(item.dataset.id);
                this.selectedItems.delete(id);
                item.classList.remove('selected');
                const checkbox = item.querySelector('.select-checkbox');
                if (checkbox) checkbox.checked = false;
            });
        } else {
            // Logic 2: Clear EVERYTHING (global deselect)
            this.clearSelection();
        }
        this.updateBulkActionsUI();
    }

    // Helper to fetch all IDs matching current filter
    async performGlobalSelection() {
        const btn = document.getElementById('select-all-btn');
        if (!btn) return;

        const originalText = btn.textContent;
        btn.textContent = window.i18n.t('gallery.selecting_all');
        btn.disabled = true;

        try {
            // Build params from live instance state, not the URL: the rating
            // filter and custom filter live in localStorage, so a URL-derived
            // query would select a different set than what is on screen.
            const params = new URLSearchParams();
            params.set('limit', '100000'); // Fetch "all" (reasonable limit)
            params.set('rating', this.currentRating);
            params.set('sort', this.getSortValue());
            params.set('order', this.getOrderValue());

            const searchQuery = new URLSearchParams(window.location.search).get('q');
            let combinedQuery = searchQuery || '';
            if (this.currentCustomFilter) {
                combinedQuery = combinedQuery
                    ? `${combinedQuery} ${this.currentCustomFilter}`
                    : this.currentCustomFilter;
            }

            // Determine endpoint based on current page context
            const path = window.location.pathname;
            let endpoint;

            if (path.startsWith('/album/')) {
                const id = path.split('/')[2];
                endpoint = `/api/albums/${id}/contents`;
                if (combinedQuery) params.set('q', combinedQuery);
            } else if (combinedQuery) {
                endpoint = '/api/search';
                params.set('q', combinedQuery);
            } else {
                // Browse mode uses /api/media/, matching Gallery.loadContent()
                endpoint = '/api/media/';
            }

            const res = await fetch(`${endpoint}?${params.toString()}`, {
                credentials: 'include'
            });
            if (!res.ok) throw new Error('Failed to fetch all items');

            const data = await res.json();
            const items = data.items || data.media || []; // Handle different response structures

            if (items.length === 0) {
                app.showNotification(window.i18n.t('notifications.gallery.no_items_to_select'), 'info');
                return;
            }

            let addedCount = 0;
            items.forEach(item => {
                if (!this.selectedItems.has(item.id)) {
                    this.selectedItems.add(item.id);
                    addedCount++;
                }
            });

            // Visually update current page items to ensure they look selected
            document.querySelectorAll('.gallery-item').forEach(item => {
                const id = parseInt(item.dataset.id);
                if (this.selectedItems.has(id)) {
                    item.classList.add('selected');
                    const checkbox = item.querySelector('.select-checkbox');
                    if (checkbox) checkbox.checked = true;
                }
            });

            this.updateBulkActionsUI();
            app.showNotification(window.i18n.t('notifications.gallery.items_selected', { count: this.selectedItems.size }), 'success');

        } catch (e) {
            console.error('Global selection failed:', e);
            app.showNotification(window.i18n.t('notifications.gallery.failed_to_select_all'), 'error');
        } finally {
            btn.textContent = originalText;
            btn.disabled = false;
        }
    }

    updateBulkActionsUI() {
        const bulkActions = document.getElementById('bulk-actions');
        if (bulkActions) {
            bulkActions.style.display = this.selectedItems.size > 0 ? 'block' : 'none';
        }

        const count = document.getElementById('selected-count');
        if (count) {
            count.textContent = this.selectedItems.size;
        }

        const authOnlyBtns = ['bulk-delete-btn', 'bulk-album-btn', 'bulk-manage-tags-btn', 'bulk-remove-btn'];
        const isAuth = app.isAdminMode;
        authOnlyBtns.forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.style.display = isAuth ? '' : 'none';
        });

        this.updateSelectionModeClass();
        this.persistSelectedItems();
    }

    selectAll() {
        document.querySelectorAll('.gallery-item').forEach(item => {
            const id = parseInt(item.dataset.id);
            const checkbox = item.querySelector('.select-checkbox');

            if (!this.selectedItems.has(id)) {
                this.selectedItems.add(id);
                item.classList.add('selected');
                if (checkbox) checkbox.checked = true;
            }
        });
        this.updateBulkActionsUI();
    }

    clearSelection() {
        this.selectedItems.clear();
        document.querySelectorAll('.gallery-item').forEach(item => {
            item.classList.remove('selected');
            const checkbox = item.querySelector('.select-checkbox');
            if (checkbox) checkbox.checked = false;
        });
        this.updateBulkActionsUI();
    }

    async bulkDelete() {
        const itemCount = this.selectedItems.size;
        if (itemCount === 0) return;

        const modal = new ModalHelper({
            id: 'bulk-delete-modal',
            type: 'danger',
            title: itemCount > 1 ? window.i18n.t('modal.bulk_delete.title', { count: itemCount }) : window.i18n.t('modal.bulk_delete.title_single'),
            message: window.i18n.t('modal.bulk_delete.message', { count: itemCount }),
            confirmText: window.i18n.t('common.yes_delete'),
            cancelText: window.i18n.t('common.cancel'),
            onConfirm: async () => {
                for (const id of this.selectedItems) {
                    try {
                        await app.apiCall(`/api/media/${id}`, { method: 'DELETE' });
                        const element = document.querySelector(`[data-id="${id}"]`);
                        if (element) element.remove();
                    } catch (error) {
                        console.error(`Error deleting media ${id}:`, error);
                    }
                }
                this.clearSelection();
                this.loadContent();
            }
        });

        modal.show();
    }

    // ==================== Drag & Shift Selection ====================

    handleMouseDown(item, id) {
        if (!this.isSelectionMode) return;
        this.dragStartItem = item;
        this.selectionSnapshot = new Set(this.selectedItems);
        this.isDragging = false;
        this.suppressClick = false;
    }

    startDrag() {
        this.isDragging = true;
        this.suppressClick = true;

        // Calculate target state based on start item
        const id = parseInt(this.dragStartItem.dataset.id);
        const wasSelected = this.selectionSnapshot.has(id);
        this.dragTargetState = !wasSelected;
        this.lastSelectedId = id;

        // Immediately apply to start item
        this.applySelectionState(id, this.dragTargetState);
        this.updateBulkActionsUI();
    }

    handleDragEnter(item, id) {
        if (!this.dragStartItem) return;

        if (!this.isDragging) {
            this.startDrag();
        }

        const rangeIds = this.getRange(this.dragStartItem, item);

        this.selectedItems.clear();
        this.selectionSnapshot.forEach(snapshotId => this.selectedItems.add(snapshotId));

        // Apply target state to everything in the current range
        rangeIds.forEach(rangeId => {
            if (this.dragTargetState) {
                this.selectedItems.add(rangeId);
            } else {
                this.selectedItems.delete(rangeId);
            }
        });

        this.updateVisibleSelectionState();
        this.updateBulkActionsUI();

        this.lastSelectedId = id;
    }

    handleDragEnd() {
        this.isDragging = false;
        this.dragStartItem = null;
        this.selectionSnapshot = null;
        this.dragTargetState = null;
        this.updateSelectionModeClass();

        setTimeout(() => {
            this.suppressClick = false;
        }, 50);
    }

    updateVisibleSelectionState() {
        document.querySelectorAll('.gallery-item').forEach(item => {
            const id = parseInt(item.dataset.id);
            const checkbox = item.querySelector('.select-checkbox');

            if (this.selectedItems.has(id)) {
                item.classList.add('selected');
                if (checkbox) checkbox.checked = true;
            } else {
                item.classList.remove('selected');
                if (checkbox) checkbox.checked = false;
            }
        });
    }

    applySelectionState(id, isSelected) {
        const item = document.querySelector(`.gallery-item[data-id="${id}"]`);

        if (isSelected) {
            this.selectedItems.add(id);
            if (item) item.classList.add('selected');
            if (item) {
                const cb = item.querySelector('.select-checkbox');
                if (cb) cb.checked = true;
            }
        } else {
            this.selectedItems.delete(id);
            if (item) item.classList.remove('selected');
            if (item) {
                const cb = item.querySelector('.select-checkbox');
                if (cb) cb.checked = false;
            }
        }
    }

    getRange(itemA, itemB) {
        const allItems = Array.from(document.querySelectorAll('.gallery-item'));
        const indexA = allItems.indexOf(itemA);
        const indexB = allItems.indexOf(itemB);

        if (indexA === -1 || indexB === -1) return [];

        const start = Math.min(indexA, indexB);
        const end = Math.max(indexA, indexB);

        return allItems.slice(start, end + 1).map(el => parseInt(el.dataset.id));
    }

    getRangeFromLast(currentId) {
        if (!this.lastSelectedId) return [currentId];

        const itemA = document.querySelector(`.gallery-item[data-id="${this.lastSelectedId}"]`);
        const itemB = document.querySelector(`.gallery-item[data-id="${currentId}"]`);

        if (!itemA || !itemB) return [currentId];

        return this.getRange(itemA, itemB);
    }

    async bulkAddToAlbums() {
        const itemCount = this.selectedItems.size;
        if (itemCount === 0) return;

        try {
            const result = await AlbumPicker.pick({
                title: window.i18n.t('gallery.add_items_to_albums_title', { count: itemCount }),
                multiSelect: true
            });

            if (!result) return;

            const mediaIds = Array.from(this.selectedItems);
            let successCount = 0;

            for (const albumId of result.ids) {
                await app.apiCall(`/api/albums/${albumId}/media`, {
                    method: 'POST',
                    body: JSON.stringify({ media_ids: mediaIds })
                });
                successCount++;
            }

            app.showNotification(window.i18n.t('notifications.gallery.added_to_albums', { itemCount, albumCount: successCount }), 'success');
            this.clearSelection();
        } catch (error) {
            console.error('Error adding to albums:', error);
            app.showNotification(error.message || window.i18n.t('notifications.gallery.error_adding_to_albums'), 'error');
        }
    }

    async bulkRemove() {
        // Override in subclass if needed
    }

    // ==================== Tooltip ====================

    initTooltip() {
        if (typeof TooltipHelper === 'undefined') {
            console.warn('TooltipHelper not loaded');
            return;
        }

        this.tooltipHelper = new TooltipHelper({
            id: `${this.constructor.name.toLowerCase()}-tooltip`,
            delay: 300
        });
    }

    // ==================== Popular Tags ====================

    processTagCounts(items) {
        items.forEach(item => {
            if (item.tags && Array.isArray(item.tags)) {
                item.tags.forEach(tag => {
                    const currentCount = this.tagCounts.get(tag.name) || { count: 0, category: tag.category };
                    this.tagCounts.set(tag.name, {
                        count: currentCount.count + 1,
                        category: tag.category
                    });
                });
            }
        });
    }

    renderPopularTags(tags = null) {
        if (!this.elements.popularTags) return;

        let sortedTags;

        if (tags) {
            // Handle both array of objects and array of [name, data] tuples
            if (Array.isArray(tags) && tags.length > 0) {
                if (Array.isArray(tags[0])) {
                    // Already in tuple format: [[name, {count, category}], ...]
                    sortedTags = tags;
                } else {
                    // Object format: [{name, count/post_count, category}, ...]
                    sortedTags = tags.map(t => [
                        t.name,
                        { count: t.count || t.post_count || 0, category: t.category || 'general' }
                    ]);
                }
            } else {
                sortedTags = [];
            }
        } else {
            sortedTags = Array.from(this.tagCounts.entries())
                .sort((a, b) => b[1].count - a[1].count)
                .slice(0, 20);
        }

        if (sortedTags.length === 0) {
            this.elements.popularTags.innerHTML = `<p class="text-secondary">${window.i18n.t('gallery.no_tags_found')}</p>`;
            return;
        }

        const currentParams = new URLSearchParams(window.location.search);
        const currentQuery = currentParams.get('q') || '';
        const currentTags = currentQuery.split(/\s+/).filter(t => t.length > 0);

        this.elements.popularTags.innerHTML = sortedTags.map(([tagName, data]) => {
            const isInQuery = currentTags.includes(tagName);
            const newQuery = isInQuery ? currentQuery :
                (currentQuery ? `${currentQuery} ${tagName}` : tagName);

            const params = new URLSearchParams(window.location.search);
            params.set('q', newQuery);
            params.delete('page');

            return `
                <div class="${isInQuery ? 'popular-tag-item opacity-50' : 'popular-tag-item'}">
                    <a href="/?${params.toString()}" class="popular-tag-name tag ${data.category || 'general'} tag-text" 
                       ${isInQuery ? 'style="pointer-events: none;"' : ''}>
                        ${tagName}
                        <span class="popular-tag-count">${data.count}</span>
                    </a>
                </div>
            `;
        }).join('');

        this.setupPopularTagNavigation();
    }

    setupPopularTagNavigation() {
        if (!this.elements.popularTags || this.elements.grid?.id !== 'gallery-grid') return;

        this.elements.popularTags.querySelectorAll('.popular-tag-name').forEach(link => {
            link.addEventListener('click', (e) => {
                if (link.style.pointerEvents === 'none') return;
                e.preventDefault();
                this.navigateGallerySearch(link.href);
            });
        });
    }

    // ==================== Loading State ====================

    showLoading() {
        if (this.elements.loading) {
            this.elements.loading.style.display = 'block';
        }
    }

    hideLoading() {
        if (this.elements.loading) {
            this.elements.loading.style.display = 'none';
        }
    }

    // ==================== Selection Mode Helpers ====================

    get isSelectionMode() {
        return this.selectedItems.size > 0;
    }

    updateSelectionModeClass() {
        // Add/remove class on the grid container for CSS styling
        if (this.elements.grid) {
            this.elements.grid.classList.toggle('selection-mode', this.isSelectionMode);
        }
    }

    toggleItemSelection(item, mediaId, event = null) {
        if (this.suppressClick) return;

        const checkbox = item.querySelector('.select-checkbox');

        // Handle Shift-Click Range Selection
        if (event && event.shiftKey && this.lastSelectedId) {
            const rangeIds = this.getRangeFromLast(mediaId);
            const allSelected = rangeIds.every(id => this.selectedItems.has(id));
            const targetState = !allSelected;

            rangeIds.forEach(id => {
                this.applySelectionState(id, targetState);
            });

            this.lastSelectedId = mediaId;
        } else {
            // Normal Toggle
            if (this.selectedItems.has(mediaId)) {
                this.applySelectionState(mediaId, false);
            } else {
                this.applySelectionState(mediaId, true);
                this.lastSelectedId = mediaId;
            }
        }

        this.updateBulkActionsUI();
        this.updateSelectionModeClass();
    }

    // ==================== Gallery Item Creation ====================

    createGalleryItem(media, options = {}) {
        const {
            checkboxClass = 'checkbox',
            preserveQueryParams = true
        } = options;

        const item = document.createElement('div');
        item.className = `gallery-item ${media.file_type}`;
        if (media.parent_id) item.classList.add('child-item');
        if (media.has_children) item.classList.add('parent-item');
        item.dataset.id = media.id;
        item.dataset.rating = media.rating;
        const hasDimensions = Number.isFinite(media.width) && media.width > 0 &&
            Number.isFinite(media.height) && media.height > 0;
        item.dataset.aspectRatio = hasDimensions ? media.width / media.height : 1;

        // Hidden checkbox
        let checkbox = null;
        let indicator = null;

        checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = `select-checkbox ${checkboxClass}`;
        checkbox.dataset.id = media.id;
        checkbox.tabIndex = -1;

        indicator = document.createElement('div');
        indicator.className = 'select-indicator';
        indicator.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
        `;

        if (this.selectedItems.has(media.id)) {
            checkbox.checked = true;
            item.classList.add('selected');
        }

        indicator.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.toggleItemSelection(item, media.id, e);
        });

        // ==================== Drag Selection Events ====================

        item.addEventListener('mousedown', (e) => {
            if (e.button === 0) {
                if (this.isSelectionMode) {
                    e.preventDefault();
                    this.handleMouseDown(item, media.id);
                }
            }
        });

        // Continue drag on mouseenter
        item.addEventListener('mouseenter', (e) => {
            if (this.dragStartItem) {
                this.handleDragEnter(item, media.id);
            }
        });

        // Image
        const img = document.createElement('img');
        img.classList.add('transition-colors');
        img.alt = media.filename;
        img.loading = 'lazy';
        img.draggable = false;

        const markLoaded = () => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    img.classList.add('loaded');
                });
            });
        };

        img.onload = () => {
            if (!hasDimensions && img.naturalWidth > 0 && img.naturalHeight > 0) {
                item.dataset.aspectRatio = img.naturalWidth / img.naturalHeight;
                this.scheduleGalleryLayout();
            }
            if (img.decode) {
                img.decode().then(markLoaded).catch(markLoaded);
            } else {
                markLoaded();
            }
        };

        img.onerror = () => {
            img.classList.add('loaded');
            img.src = '/static/images/no-thumbnail.png';
        };

        img.src = `/api/media/${media.id}/thumbnail`;

        if (img.complete && img.naturalWidth > 0) {
            markLoaded();
        }

        // Link
        const link = document.createElement('a');
        if (preserveQueryParams) {
            const params = new URLSearchParams(window.location.search);
            const queryString = params.toString();
            link.href = `/media/${media.id}${queryString ? '?' + queryString : ''}`;
        } else {
            link.href = `/media/${media.id}`;
        }
        link.appendChild(img);

        link.addEventListener('click', (e) => {
            if (this.isSelectionMode) {
                e.preventDefault();
                this.toggleItemSelection(item, media.id, e);
            }
        });

        // ==================== Long Press for Mobile ====================
        let longPressTimer = null;
        let longPressTriggered = false;
        const LONG_PRESS_DURATION = 350; // ms

        const startLongPress = (e) => {
            longPressTriggered = false;
            item.classList.add('long-pressing');

            longPressTimer = setTimeout(() => {
                longPressTriggered = true;
                item.classList.remove('long-pressing');
                this.toggleItemSelection(item, media.id);

                if (navigator.vibrate) {
                    navigator.vibrate(50);
                }
            }, LONG_PRESS_DURATION);
        };

        const cancelLongPress = () => {
            if (longPressTimer) {
                clearTimeout(longPressTimer);
                longPressTimer = null;
            }
            item.classList.remove('long-pressing');
        };

        const endLongPress = (e) => {
            cancelLongPress();

            if (longPressTriggered) {
                e.preventDefault();
                e.stopPropagation();
                longPressTriggered = false;
            }
        };

        item.addEventListener('touchstart', startLongPress, { passive: true });
        item.addEventListener('touchend', endLongPress);
        item.addEventListener('touchcancel', cancelLongPress);
        item.addEventListener('touchmove', cancelLongPress, { passive: true });

        item.addEventListener('contextmenu', (e) => {
            if (longPressTriggered) {
                e.preventDefault();
            }
        });

        // Tooltip
        if (this.tooltipHelper && media.tags && media.tags.length > 0) {
            const isPrimaryTouch = window.matchMedia('(pointer: coarse)').matches;

            if (!isPrimaryTouch) {
                this.tooltipHelper.addToElement(item, media.tags);
            }
        }

        if (checkbox) item.appendChild(checkbox);
        if (indicator) item.appendChild(indicator);
        item.appendChild(link);

        // Media type badge (video duration / GIF label)
        let mediaBadgeText = '';
        if (media.file_type === 'gif') {
            mediaBadgeText = 'GIF';
        } else if (media.file_type === 'video' && media.duration) {
            mediaBadgeText = this.formatDuration(media.duration);
        }

        if (mediaBadgeText) {
            const mediaBadge = document.createElement('div');
            mediaBadge.className = 'media-type-badge';
            mediaBadge.textContent = mediaBadgeText;
            item.appendChild(mediaBadge);
        }

        if (media.is_shared) {
            const shareIcon = document.createElement('div');
            shareIcon.className = 'share-icon w-6 h-6 flex items-center justify-center p-0';
            shareIcon.innerHTML = `
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24"
                    fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                    stroke-linejoin="round">
                    <circle cx="18" cy="5" r="3"></circle>
                    <circle cx="6" cy="12" r="3"></circle>
                    <circle cx="18" cy="19" r="3"></circle>
                    <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
                    <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
                </svg>`;
            item.appendChild(shareIcon);
        }

        return item;
    }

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

    // ==================== URL Helpers ====================

    updateUrlParams(params) {
        const url = new URL(window.location);
        Object.entries(params).forEach(([key, value]) => {
            if (value !== null && value !== undefined) {
                url.searchParams.set(key, value);
            } else {
                url.searchParams.delete(key);
            }
        });
        window.history.pushState({}, '', url);
    }

    getUrlParam(key, defaultValue = null) {
        const params = new URLSearchParams(window.location.search);
        return params.get(key) || defaultValue;
    }

    // ==================== Error Handling ====================

    showError(message) {
        if (!this.elements.grid) return;

        const errorDiv = document.createElement('div');
        errorDiv.className = 'col-span-full';
        errorDiv.innerHTML = `
            <div class="bg-danger tag-text p-4 my-4">
                <strong>${window.i18n.t('gallery.error_label')}</strong> ${message}
                <br><small>${window.i18n.t('gallery.check_console')}</small>
            </div>
        `;
        this.elements.grid.appendChild(errorDiv);
    }

    showEmptyState(message = window.i18n.t('common.no_items_found')) {
        if (!this.elements.grid) return;

        this.elements.grid.innerHTML = `
            <div class="col-span-full text-center py-16 text-secondary">
                <h2 class="text-lg mb-2">${message}</h2>
                ${app.isAuthenticated ? `<a href="/admin" class="btn mt-4 inline-block">${window.i18n.t('gallery.go_to_admin')}</a>` : ''}
            </div>
        `;
    }

    // ==================== Abstract Methods ====================

    async loadContent() {
        throw new Error('loadContent must be implemented by subclass');
    }
}

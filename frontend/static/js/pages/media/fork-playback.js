Object.assign(MediaViewer.prototype, {
    getCurrentPlaybackTime() {
        if (!this.currentMedia) return 0;
        if (this.currentMedia.file_type === 'video' && this.activeMediaElement) {
            return this.activeMediaElement.currentTime || 0;
        }
        if (this.currentMedia.file_type === 'gif') {
            if (!this.abLoop.gifStartMs) this.abLoop.gifStartMs = Date.now();
            return (Date.now() - this.abLoop.gifStartMs) / 1000;
        }
        return 0;
    },
    updateABLoopButtonText() {
        const loopBtn = this.el('toggle-loop-btn');
        if (loopBtn) {
            loopBtn.textContent = this.abLoop.enabled ? 'Loop: On' : 'Loop: Off';
        }
    },
    stopGifLoopTimer() {
        if (this.abLoop.gifTimer) {
            clearInterval(this.abLoop.gifTimer);
            this.abLoop.gifTimer = null;
        }
    },
    restartGif() {
        if (!this.activeMediaElement || this.currentMedia?.file_type !== 'gif') return;
        const baseSrc = `/api/media/${this.mediaId}/file`;
        this.activeMediaElement.src = `${baseSrc}?abloop=${Date.now()}`;
        this.abLoop.gifStartMs = Date.now();
    },
    applyABLoop() {
        if (!this.abLoop.enabled || this.abLoop.pointA === null || this.abLoop.pointB === null) return;
        if (!this.currentMedia) return;

        if (this.currentMedia.file_type === 'video' && this.activeMediaElement) {
            const v = this.activeMediaElement;
            if (v.currentTime >= this.abLoop.pointB) {
                v.currentTime = this.abLoop.pointA;
                if (v.paused) v.play().catch(() => { });
            }
            return;
        }

        if (this.currentMedia.file_type === 'gif') {
            this.stopGifLoopTimer();
            this.abLoop.gifTimer = setInterval(() => {
                const elapsed = this.getCurrentPlaybackTime();
                if (elapsed >= this.abLoop.pointB) {
                    this.restartGif();
                }
            }, 100);
        }
    }
});
(() => {
    const render = MediaViewer.prototype.renderMedia;
    MediaViewer.prototype.renderMedia = function(media) {
        if (this.abLoop) this.stopGifLoopTimer();
        this.abLoop = {pointA: null, pointB: null, enabled: false, gifStartMs: Date.now(), gifTimer: null};
        render.call(this, media);
        this.activeMediaElement = this.el('media-container')?.querySelector('video, img');
        const controls = this.el('ab-loop-controls');
        if (controls) controls.style.display = ['gif', 'video'].includes(media.file_type) ? 'flex' : 'none';
        if (media.file_type === 'video') this.activeMediaElement?.addEventListener('timeupdate', () => this.applyABLoop());
        const start = this.el('set-a-btn');
        if (start) start.onclick = () => { this.abLoop.pointA = this.getCurrentPlaybackTime(); };
        const end = this.el('set-b-btn');
        if (end) end.onclick = () => { this.abLoop.pointB = Math.max(this.getCurrentPlaybackTime(), (this.abLoop.pointA || 0) + .1); };
        const toggle = this.el('toggle-loop-btn');
        if (toggle) toggle.onclick = () => {
            this.abLoop.enabled = !this.abLoop.enabled;
            this.updateABLoopButtonText();
            this.stopGifLoopTimer();
            if (this.abLoop.enabled) this.applyABLoop();
        };
        this.updateABLoopButtonText();
    };
    const destroy = MediaViewer.prototype.destroy;
    if (destroy) MediaViewer.prototype.destroy = function () {
        if (this.abLoop) this.stopGifLoopTimer();
        return destroy.call(this);
    };
})();

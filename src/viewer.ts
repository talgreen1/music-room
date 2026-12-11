import { hostingFallbackUrl } from './file-fallback';
// Use the matching compatibility bundles in both realms: page rendering uses
// newer APIs (e.g. Promise.try) that some phone browsers have not implemented.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask, type PDFDocumentLoadingTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { clampZoom, horizontalOffset, horizontalLeft, locatePosition, positionTop, type Position, type ReadingTarget } from './model';
import { PdfGestures, type Point } from './gestures';
import { resolvePdfLink } from './pdf-links';
import { validateSheet, type ImageSheet } from './sheets';
import { PinchDiagnostics } from './pinch-diagnostics';
import { ViewerGestureFrames } from './viewer-gesture-frames';
import { PdfPreviews } from './pdf-previews';
import type { PdfTransfer } from './pdf-transfer';
import type { DocumentProgress } from './room-loading';
import { createErrorDetails, redactErrorText } from './error-details';
GlobalWorkerOptions.workerSrc = worker;
export class SongbookViewer {
  private pdf?: PDFDocumentProxy;
  private sheet?: ImageSheet;
  private download?: AbortController;
  private imageTimers = new Map<HTMLImageElement, ReturnType<typeof setTimeout>>();
  private loading?: PDFDocumentLoadingTask;
  private destroyed = false;
  private pages: HTMLDivElement[] = [];
  private ratios: number[] = [];
  private observer?: IntersectionObserver;
  private tasks = new Map<number, RenderTask>();
  private visible = new Set<number>();
  private links = new Map<number, Promise<void>>();
  private zoom = 1;
  private rtl = true;
  private frame = 0;
  private target?: { top: number; left: number };
  private sharedPosition?: Position;
  private settledPosition?: ReadingTarget;
  private renderTimer?: ReturnType<typeof setTimeout>;
  private gestures: PdfGestures;
  private gestureFrames: ViewerGestureFrames;
  private pageGeometry?: { tops: number[]; heights: number[] };
  private previews?: PdfPreviews;
  private events = new AbortController();
  private generation = 0;
  private sourceRevision = 0;
  private resizeObserver: ResizeObserver;
  onPosition?: (position: Position, remote?: boolean) => void;
  onPage?: (page: number) => void;
  onLinkError?: (error: unknown) => void;
  onImageLoad?: (url: string) => void;
  onInteractionStart?: () => void;
  onInteractionEnd?: () => void;
  onPinchStart?: () => void;
  onPinchEnd?: () => void;
  private pinching = false;
  private interacting = false;
  private cancellingGesture = false;
  private pinchAnchor?: Position & { horizontal: number };
  private pinchDiagnostics = new PinchDiagnostics();
  constructor(private host: HTMLElement) {
    host.addEventListener('scroll', () => this.emitPosition(), { passive: true, signal: this.events.signal });
    this.gestureFrames = new ViewerGestureFrames(() => this.zoom, (value, from, to) => this.zoomAt(value, from, to), (dx, dy) => {
      this.pinchDiagnostics.cancel(); this.pinchAnchor = undefined; this.cancelFollow(); host.scrollLeft += dx; host.scrollTop += dy; this.emitPosition();
    });
    this.gestures = new PdfGestures(host, {
      locked: () => host.classList.contains('locked') || (!this.pdf && !this.sheet),
      start: () => { this.interacting = true; this.previews?.setPaused(true); this.onInteractionStart?.(); this.cancelFollow(); },
      end: () => {
        if (!this.cancellingGesture) { this.gestureFrames.flush(); this.emitPosition(); }
        this.interacting = false;
        if (!this.pinching && !this.cancellingGesture) this.scheduleRender();
        this.onInteractionEnd?.();
      },
      pan: (dx, dy) => this.gestureFrames.pan(dx, dy),
      zoom: (factor, from, to) => this.gestureFrames.zoom(factor, from, to),
      pinchStart: () => { this.gestureFrames.flush(); clearTimeout(this.renderTimer); this.previews?.setPaused(true); this.invalidateRenders(); this.pinchDiagnostics.cancel(); this.pinching = true; this.pinchAnchor = undefined; this.cancelFollow(); this.onPinchStart?.(); },
      pinchEnd: () => { if (!this.cancellingGesture) this.pinchDiagnostics.finish(); this.pinching = false; this.pinchAnchor = undefined; if (!this.cancellingGesture) this.scheduleRender(); this.onPinchEnd?.(); }
    });
    host.addEventListener('wheel', event => {
      if (event.ctrlKey || host.classList.contains('locked')) return;
      this.onInteractionStart?.(); this.cancelFollow(); this.onInteractionEnd?.();
    }, { passive: true, signal: this.events.signal });
    host.addEventListener('keydown', event => {
      if (event.target !== host || host.classList.contains('locked') || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
      this.onInteractionStart?.(); this.cancelFollow(); this.onInteractionEnd?.();
    }, { signal: this.events.signal });
    this.resizeObserver = new ResizeObserver(() => {
      if (this.pdf || this.sheet) {
        // A following viewer must retain the Master's coordinates through resize,
        // rather than reinterpret old scroll pixels using its new viewport width.
        const position = host.classList.contains('following') ? this.sharedPosition || this.position() : this.position();
        this.layout(); if (position) this.follow(position, true, this.remoteFollow);
      }
    });
    this.resizeObserver.observe(host);
  }
  get count() { return this.sheet?.segments.length || this.pdf?.numPages || 0; }
  private clearImageTimers() {
    for (const timer of this.imageTimers.values()) clearTimeout(timer);
    this.imageTimers.clear();
  }
  private resetSource() {
    this.clearImageTimers();
    this.download?.abort(); this.download = undefined;
    this.previews?.dispose(); this.previews = undefined;
    this.cancelGesture();
    this.sourceRevision++; this.cancelFollow(); this.observer?.disconnect(); this.observer = undefined;
    clearTimeout(this.renderTimer); this.generation++; this.tasks.forEach(task => task.cancel()); this.tasks.clear();
    this.visible.clear(); this.links.clear(); this.pages = []; this.ratios = []; this.pageGeometry = undefined; this.sheet = undefined; this.pdf = undefined;
    void this.loading?.destroy(); this.loading = undefined;
    this.zoom = 1; this.host.classList.remove('image-sheet'); this.host.innerHTML = '';
  }
  cancelLoad() { this.resetSource(); }
  async loadSheet(value: ImageSheet) {
    this.resetSource(); this.sheet = validateSheet(value); this.host.classList.add('image-sheet');
    this.sheet.segments.forEach((segment, index) => {
      const element = document.createElement('div'); element.className = 'pdf-page'; element.dataset.page = String(index + 1);
      element.setAttribute('aria-label', `Screenshot segment ${index + 1}`);
      this.pages.push(element); this.ratios.push(segment.height / segment.width); this.host.append(element);
    });
    this.layout(); this.observePages();
  }
  async load(url: string, progress?: (value: DocumentProgress) => void, transfer?: PdfTransfer) {
    this.resetSource();
    const revision = this.sourceRevision;
    this.host.innerHTML = '<div class="viewer-message">Opening your songbook…</div>';
    let data: Uint8Array<ArrayBuffer> | undefined;
    if (transfer) {
      this.download = new AbortController();
      data = await transfer.download(url, this.download.signal, (loaded, total) => {
        if (!this.destroyed && revision === this.sourceRevision) progress?.({ stage: 'download', loaded, total });
      });
      if (this.destroyed || revision !== this.sourceRevision) return;
      transfer.preparing = true;
      progress?.({ stage: 'prepare', loaded: 0 });
    }
    const loading = getDocument(data ? { data } : { url }); this.loading = loading;
    if (!transfer) loading.onProgress = (value: { loaded: number; total?: number }) => { if (!this.destroyed && revision === this.sourceRevision) progress?.({ stage: 'download', loaded: value.loaded, total: value.total }); };
    const pdf = await loading.promise;
    loading.onProgress = () => {};
    if (this.destroyed || revision !== this.sourceRevision) return;
    this.pdf = pdf;
    progress?.({ stage: 'prepare', loaded: 0, total: pdf.numPages });
    this.host.innerHTML = ''; this.pages = []; this.ratios = [];
    for (let n = 1; n <= this.pdf.numPages; n++) {
      const page = await pdf.getPage(n); const viewport = page.getViewport({ scale: 1 });
      if (this.destroyed || revision !== this.sourceRevision) return;
      const element = document.createElement('div'); element.className = 'pdf-page'; element.dataset.page = String(n);
      element.setAttribute('aria-label', `Songbook page ${n}`);
      element.innerHTML = `<span class="page-placeholder">${n}</span>`;
      this.ratios.push(viewport.height / viewport.width); this.pages.push(element); this.host.append(element);
      progress?.({ stage: 'prepare', loaded: n, total: pdf.numPages });
    }
    this.previews = new PdfPreviews(pdf, () => { if (!this.destroyed && revision === this.sourceRevision) this.showPreviews(); });
    this.layout();
    this.observePages();
  }
  private observePages() {
    const revision = this.sourceRevision;
    this.observer = new IntersectionObserver(entries => {
      if (this.destroyed || revision !== this.sourceRevision) return;
      for (const entry of entries) {
        const index = Number((entry.target as HTMLElement).dataset.page) - 1;
        if (entry.isIntersecting) { this.visible.add(index); if (!this.pinching) void this.render(index); }
        else { this.visible.delete(index); if (!this.pinching) { this.tasks.get(index)?.cancel(); this.tasks.delete(index); this.pages[index].querySelector('canvas, img')?.remove(); } }
      }
      this.updatePreviews(); this.showPreviews();
    }, { root: this.host, rootMargin: '700px' });
    this.pages.forEach(page => this.observer!.observe(page));
  }
  private layout() {
    this.invalidateRenders(); this.pageGeometry = undefined;
    const width = Math.max(200, Math.min(this.host.clientWidth - 24, 1000)) * this.zoom;
    // Scale existing canvases during gestures, then refresh their resolution after
    // zoom settles. Re-rendering on every pointer move causes flicker and backlog.
    this.pages.forEach((page, index) => { page.style.width = `${width}px`; page.style.height = `${width * this.ratios[index]}px`; });
    this.showPreviews();
    this.scheduleRender();
  }
  private invalidateRenders() { this.generation++; this.tasks.forEach(task => task.cancel()); this.tasks.clear(); }
  private scheduleRender() {
    clearTimeout(this.renderTimer);
    this.previews?.setPaused(this.pinching || this.interacting || this.tasks.size > 0);
    if (this.pinching || this.destroyed) return;
    this.renderTimer = setTimeout(() => {
      this.pages.forEach((page, index) => { if (!this.visible.has(index)) page.querySelector('canvas, img')?.remove(); });
      this.updatePreviews(); this.showPreviews();
      this.visible.forEach(index => void this.render(index));
    }, 120);
  }
  private updatePreviews() {
    const visible = [...this.visible], indices = [...visible];
    for (const distance of [1, 2]) for (const index of visible) indices.push(index - distance, index + distance);
    this.previews?.update([...new Set(indices)]);
  }
  private showPreviews() {
    if (!this.previews) return;
    for (const [index, canvas] of this.previews.entries()) {
      const page = this.pages[index];
      if (page && !page.querySelector('canvas, img')) page.append(canvas);
    }
  }
  private async render(index: number) {
    if (this.pinching || this.destroyed || !this.visible.has(index)) return;
    if (this.sheet) {
      const element = this.pages[index];
      if (element.querySelector('img')) return;
      const image = document.createElement('img'); image.alt = ''; image.draggable = false; image.decoding = 'async';
      const source = this.sheet.segments[index].url;
      const fallback = hostingFallbackUrl(source);
      let triedFallback = false;
      const clearTimer = () => {
        clearTimeout(this.imageTimers.get(image));
        this.imageTimers.delete(image);
      };
      image.onload = () => {
        clearTimer();
        if (!this.destroyed && this.pages[index] === element && this.visible.has(index)) {
          this.onImageLoad?.(triedFallback ? fallback! : source);
        }
      };
      const failed = () => {
        clearTimer();
        if (!image.isConnected || this.destroyed || this.pages[index] !== element || !this.visible.has(index)) return;
        if (fallback && !triedFallback) {
          triedFallback = true;
          image.src = fallback;
          this.imageTimers.set(image, setTimeout(failed, 12000));
          return;
        }
        image.remove(); if (this.destroyed || !this.visible.has(index)) return;
        const notice = document.createElement('div'); notice.className = 'page-render-error';
        notice.append(createErrorDetails(new Error('Image tile could not be downloaded or decoded.'), { stage: 'image download', page: index + 1 }));
        const retry = document.createElement('button'); retry.className = 'secondary'; retry.textContent = 'Retry page'; retry.onclick = () => { notice.remove(); void this.render(index); };
        notice.append(retry); element.append(notice);
      };
      image.onerror = failed;
      element.append(image);
      if (fallback) this.imageTimers.set(image, setTimeout(failed, 12000));
      image.src = source;
      return;
    }
    // Link regions use percentage coordinates, so they survive canvas refreshes
    // and remain aligned while pinch zoom temporarily scales an existing canvas.
    if (!this.links.has(index)) this.links.set(index, this.addLinks(index));
    const generation = this.generation;
    const element = this.pages[index];
    const upToDate = () => Number(element.querySelector('canvas')?.dataset.renderWidth) === element.clientWidth;
    if (!this.pdf || this.tasks.has(index) || upToDate()) return;
    let canvas: HTMLCanvasElement | undefined;
    let task: RenderTask | undefined;
    try {
      const page = await this.pdf.getPage(index + 1);
      if (generation !== this.generation || !this.visible.has(index) || this.tasks.has(index) || upToDate()) return;
      element.querySelector('.page-render-error')?.remove();
      const viewport = page.getViewport({ scale: element.clientWidth / page.getViewport({ scale: 1 }).width });
      const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(4000000 / (viewport.width * viewport.height)));
      canvas = document.createElement('canvas'); canvas.width = Math.floor(viewport.width * ratio); canvas.height = Math.floor(viewport.height * ratio);
      canvas.dataset.renderWidth = String(element.clientWidth);
      task = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] }); this.tasks.set(index, task);
      this.previews?.setPaused(true);
      await task.promise;
      if (this.destroyed || generation !== this.generation || !this.visible.has(index) || this.tasks.get(index) !== task) return;
      const previous = element.querySelector('canvas');
      if (previous) previous.replaceWith(canvas); else element.append(canvas);
      this.previews?.remember(index, canvas);
    } catch (error) {
      canvas?.remove();
      if (this.destroyed || generation !== this.generation || (error as Error).name === 'RenderingCancelledException') return;
      console.error(error);
      element.querySelector('.page-render-error')?.remove();
      const notice = document.createElement('div'); notice.className = 'page-render-error'; notice.setAttribute('role', 'alert');
      const text = document.createElement('p');
      text.textContent = redactErrorText(`Could not display page ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
      const retry = document.createElement('button'); retry.className = 'secondary'; retry.textContent = 'Retry page';
      retry.onclick = () => { notice.remove(); void this.render(index); };
      notice.append(text, createErrorDetails(error, { stage: 'PDF page rendering', page: index + 1 }), retry); element.append(notice);
    } finally {
      if (task && this.tasks.get(index) === task) this.tasks.delete(index);
      this.previews?.setPaused(this.pinching || this.interacting || this.tasks.size > 0);
    }
  }
  private async addLinks(index: number) {
    try {
      if (!this.pdf) return;
      const revision = this.sourceRevision;
      const page = await this.pdf.getPage(index + 1);
      const annotations = await page.getAnnotations({ intent: 'display' });
      if (this.destroyed || revision !== this.sourceRevision) return;
      const viewport = page.getViewport({ scale: 1 });
      const layer = document.createElement('div'); layer.className = 'pdf-links';
      for (const annotation of annotations) {
        if (annotation.subtype !== 'Link' || !annotation.dest || !Array.isArray(annotation.rect)) continue;
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(annotation.rect);
        const link = document.createElement('a'); link.className = 'pdf-link';
        link.href = '#';
        link.setAttribute('aria-label', annotation.overlaidText ? `Go to song: ${annotation.overlaidText}` : 'Go to linked PDF page');
        Object.assign(link.style, {
          left: `${Math.min(x1, x2) / viewport.width * 100}%`, top: `${Math.min(y1, y2) / viewport.height * 100}%`,
          width: `${Math.abs(x2 - x1) / viewport.width * 100}%`, height: `${Math.abs(y2 - y1) / viewport.height * 100}%`
        });
        link.onclick = async event => {
          event.preventDefault();
          if (this.host.classList.contains('locked') || this.destroyed || !this.pdf) return;
          this.onInteractionStart?.();
          try {
            const destination = await resolvePdfLink(this.pdf, annotation.dest);
            if (this.host.classList.contains('locked') || this.destroyed) return;
            this.cancelFollow();
            this.follow({ ...destination, zoom: this.zoom, horizontal: this.rtl ? 1 : 0 }, true);
          } catch (error) { if (!this.destroyed) this.onLinkError?.(error); }
          finally { this.onInteractionEnd?.(); }
        };
        layer.append(link);
      }
      this.pages[index].append(layer);
    } catch (error) {
      this.links.delete(index);
      if (!this.destroyed) console.error('Could not load PDF links', error);
    }
  }
  private geometry() { return this.pageGeometry ||= { tops: this.pages.map(page => page.offsetTop), heights: this.pages.map(page => page.offsetHeight) }; }
  position(): Position | undefined {
    if (!this.pages.length) return;
    const { tops, heights } = this.geometry();
    if (this.settledPosition && Math.abs(this.host.scrollTop - this.settledPosition.top) > 1) this.settledPosition = undefined;
    return { ...locatePosition(tops, heights, this.host.scrollTop, this.settledPosition), zoom: this.zoom, horizontal: horizontalOffset(this.host.scrollLeft, this.host.scrollWidth, this.host.clientWidth) };
  }
  private remoteFollow = false;
  private emitPosition() { const position = this.position(); if (position) { this.onPage?.(position.page); this.onPosition?.(position, this.remoteFollow); } }
  setZoom(value: number) {
    this.gestureFrames?.cancel();
    this.cancelFollow();
    const center = { x: this.host.clientWidth / 2, y: this.host.clientHeight / 2 };
    this.zoomAt(value, center, center);
  }
  setRtl(value: boolean) {
    this.rtl = value;
    const position = this.position();
    if (position) {
      this.cancelFollow();
      this.follow({ ...position, horizontal: value ? 1 : 0 }, true);
    }
  }
  private zoomAt(value: number, from: Point, to: Point) {
    this.cancelFollow();
    if (!this.pages.length) return;
    const beforeTop = this.host.scrollTop;
    const { tops, heights } = this.geometry();
    const anchor = this.pinchAnchor || locatePosition(tops, heights, this.host.scrollTop + from.y);
    const page = this.pages[anchor.page - 1];
    const horizontalAnchor = this.pinchAnchor?.horizontal ?? (this.host.scrollLeft + from.x - page.offsetLeft) / page.offsetWidth;
    if (this.pinching && !this.pinchAnchor) this.pinchAnchor = { page: anchor.page, offset: anchor.offset, horizontal: horizontalAnchor, zoom: this.zoom };
    const nextZoom = clampZoom(value);
    if (nextZoom !== this.zoom) { this.zoom = nextZoom; this.layout(); }
    const geometry = this.geometry();
    const targetTop = positionTop(anchor, geometry.tops, geometry.heights) - to.y;
    const targetLeft = page.offsetLeft + horizontalAnchor * page.offsetWidth - to.x;
    this.host.scrollTop = targetTop;
    this.host.scrollLeft = targetLeft;
    if (this.pinching) this.pinchDiagnostics?.sample(() => ({
      page: this.position()?.page, zoom: this.zoom,
      geometry: { anchorPage: anchor.page, anchorOffset: anchor.offset, anchorTop: page.offsetTop, anchorHeight: page.offsetHeight,
        beforeTop, targetTop, actualTop: this.host.scrollTop, targetLeft, actualLeft: this.host.scrollLeft,
        scrollHeight: this.host.scrollHeight, viewportHeight: this.host.clientHeight }
    }));
    this.emitPosition();
  }
  jump(page: number) { this.follow({ page: Math.max(1, Math.min(this.count, Math.floor(page))), offset: 0, zoom: this.zoom, horizontal: this.position()?.horizontal }, true); }
  follow(position: Position, immediate = false, remote = false) {
    this.gestureFrames?.cancel();
    this.pinchDiagnostics?.cancel();
    if (!this.pages.length) return;
    this.remoteFollow = remote;
    this.sharedPosition = { ...position };
    this.settledPosition = undefined;
    const zoom = clampZoom(position.zoom);
    const zoomChanged = this.zoom !== zoom;
    if (zoomChanged) { this.zoom = zoom; this.layout(); }
    const { tops, heights } = this.geometry();
    this.target = {
      top: Math.min(Math.max(0, positionTop(position, tops, heights)), Math.max(0, this.host.scrollHeight - this.host.clientHeight)),
      left: horizontalLeft(position, this.host.scrollWidth, this.host.clientWidth)
    };
    cancelAnimationFrame(this.frame);
    const finish = () => {
      this.host.scrollTop = this.target!.top; this.host.scrollLeft = this.target!.left;
      this.settledPosition = { position: { ...position }, top: this.host.scrollTop };
      this.target = undefined; this.emitPosition();
    };
    // Old scroll pixels describe a different page after layout changes scale.
    // Apply the matching coordinates before paint, rather than animate through
    // unrelated parts of the newly resized document. Ordinary pans still ease.
    if (immediate || zoomChanged) { finish(); return; }
    let previous = performance.now();
    const animate = (now: number) => {
      if (this.target === undefined) return;
      const dy = this.target.top - this.host.scrollTop;
      const dx = this.target.left - this.host.scrollLeft;
      if (Math.abs(dx) < 1.5 && Math.abs(dy) < 1.5) { finish(); return; }
      const factor = 1 - Math.exp(-Math.min(now - previous, 64) / 45);
      const step = (delta: number) => Math.abs(delta * factor) < 1 ? Math.sign(delta) : delta * factor;
      this.host.scrollTop += step(dy); this.host.scrollLeft += step(dx); previous = now;
      this.frame = requestAnimationFrame(animate);
    };
    this.frame = requestAnimationFrame(animate);
  }
  cancelFollow() { this.remoteFollow = false; cancelAnimationFrame(this.frame); this.target = undefined; this.sharedPosition = undefined; this.settledPosition = undefined; }
  cancelGesture() {
    this.gestureFrames?.cancel();
    this.pinchDiagnostics?.cancel();
    this.cancellingGesture = true;
    try { this.gestures.cancel(); }
    finally { this.cancellingGesture = false; this.pinching = false; this.pinchAnchor = undefined; }
    this.scheduleRender();
  }
  async search(query: string): Promise<{ page: number; text: string }[]> {
    if (!this.pdf) return [];
    const matches: { page: number; text: string }[] = [];
    for (let n = 1; n <= this.count; n++) {
      const page = await this.pdf.getPage(n); const content = await page.getTextContent();
      const text = content.items.map(item => 'str' in item ? item.str : '').join(' ');
      const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
      if (index >= 0) matches.push({ page: n, text: text.slice(Math.max(0, index - 25), index + query.length + 65) });
    }
    return matches;
  }
  destroy() { this.destroyed = true; this.clearImageTimers(); this.download?.abort(); this.previews?.dispose(); this.previews = undefined; this.cancelGesture(); this.events.abort(); this.gestures.destroy(); clearTimeout(this.renderTimer); cancelAnimationFrame(this.frame); this.observer?.disconnect(); this.resizeObserver.disconnect(); this.tasks.forEach(task => task.cancel()); void this.loading?.destroy(); }
}

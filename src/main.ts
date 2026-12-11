import { createFileLoadReporter } from './file-load-report';
import './style.css';
import { showControlDialog, showControlRequests } from './control-dialog';
import QRCode from 'qrcode';
import { shareIcon, copyIcon, searchIcon } from './icons';
import { copyRoomUrl } from './clipboard';
import { RoomService, cloudConfigured, localServerConfigured, songbook, type Connection } from './rooms';
import type { RoomRecoveryPhase } from './room-subscription';
import { validCode, type Room } from './model';
import { SongbookViewer } from './viewer';
import { PositionPublisher } from './sync';
import { ControllerPinch } from './controller-pinch';
import { recordSyncDiagnostic } from './sync-diagnostics';
import { createViewerToolbar } from './viewer-toolbar';
import { PdfScrollbar } from './scrollbar';
import { createVerticalScrollbarToggle } from './vertical-scrollbar';
import { FollowerSync, canInteractWithDocument } from './follower-sync';
import { showSettings, showSettingsDialog } from './settings';
import { showSongLibrary, showSongPreview } from './song-dialog';
import { showSearchDialog } from './search-dialog';
import type { SearchResult } from './search';
import { isPdfFile } from './sheets';
import { showSheetDialog } from './sheet-dialog';
import { RoomLoading } from './room-loading';
import { hostingFallbackUrl } from './file-fallback';
import { PdfTransfer } from './pdf-transfer';
import { captureErrorDetails, createErrorDetails, redactErrorText } from './error-details';
import { operationError } from './operation-timeout';
import { beginStartup, startupStage, type StartupGuard } from './startup';

const app = document.querySelector<HTMLDivElement>('#app')!;
startupStage('participant identity setup');
const service = new RoomService();
let viewer: SongbookViewer | undefined;
let scrollbar: PdfScrollbar | undefined;
let scrollbarToggle: ReturnType<typeof createVerticalScrollbarToggle> | undefined;
let publisher: PositionPublisher | undefined;
let followerSync: FollowerSync | undefined;
let closeSheet: (() => void) | undefined;
let closeSettings: (() => void) | undefined;
let closeMenu: (() => void) | undefined;
let room: Room | undefined;
let controlsRoom = false;
let owner = false;
let closeControl: (() => void) | undefined;
let refreshRequests: (() => void) | undefined;
let following = true;
let ready = false;
let generation = 0;
let lastSequence = -1;
let connection: Connection = 'Connecting…';
let lastPublished = '';
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
const safe = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
let noticeTimer: number | undefined;
let loading: RoomLoading | undefined;
let connectionAttempt: AbortController | undefined;
let roomStartup: StartupGuard | undefined;
const message = (value: string, duration = 0) => {
  window.clearTimeout(noticeTimer); noticeTimer = undefined;
  const element = app.querySelector<HTMLElement>('#notice');
  if (element) {
    element.textContent = value; element.hidden = !value;
    if (value && duration) noticeTimer = window.setTimeout(() => { element.textContent = ''; element.hidden = true; noticeTimer = undefined; }, duration);
  }
};
const errorText = (error: unknown) => error instanceof Error ? error.message : typeof error === 'string' ? error : 'Something went wrong. Please try again.';
const backend = () => cloudConfigured ? 'Firebase' : localServerConfigured ? 'Local server' : 'Browser demo';
function reportError(error: unknown, stage = 'room operation') {
  message(''); let element = app.querySelector<HTMLElement>('#notice'); if (!element) return;
  if (element.tagName === 'P') { const replacement = document.createElement('div'); replacement.id = element.id; replacement.className = element.className; replacement.setAttribute('role', 'alert'); element.replaceWith(replacement); element = replacement; }
  element.hidden = false; element.append(createErrorDetails(error, { ...roomStartup?.context(stage), stage, room: service.roomCode() || undefined, backend: backend() }));
}
function cleanup() {
  generation++;
  const dispose = (action: () => void) => { try { action(); } catch { /* Keep recovery usable if a partial component cannot clean up. */ } };
  dispose(() => roomStartup?.dispose()); roomStartup = undefined;
  dispose(() => connectionAttempt?.abort()); connectionAttempt = undefined;
  dispose(() => loading?.destroy()); loading = undefined;
  dispose(() => closeControl?.()); closeControl = undefined; refreshRequests = undefined;
  window.clearTimeout(noticeTimer); noticeTimer = undefined;
  dispose(() => closeMenu?.()); closeMenu = undefined;
  dispose(() => closeSheet?.()); closeSheet = undefined;
  dispose(() => closeSettings?.()); closeSettings = undefined;
  dispose(() => followerSync?.destroy()); followerSync = undefined;
  dispose(() => publisher?.stop()); publisher = undefined;
  dispose(() => scrollbarToggle?.destroy()); scrollbarToggle = undefined;
  dispose(() => scrollbar?.destroy()); scrollbar = undefined;
  dispose(() => viewer?.destroy()); viewer = undefined;
  dispose(() => service.leave()); room = undefined; ready = false; lastSequence = -1; lastPublished = '';
}

function home() {
  cleanup();
  app.innerHTML = `<main class="home"><header class="brand"><span class="brand-icon" aria-hidden="true">♫</span> music room</header>
    <section class="welcome"><p class="eyebrow">PLAY TOGETHER. STAY TOGETHER.</p><h1>One songbook.<br><span>Everyone in sync.</span></h1><p class="intro">A shared space for your next session.<br>One person leads. Everyone follows.</p></section>
    <section class="entry-card"><button id="create" class="primary">Create a room <span aria-hidden="true">↗</span></button><p class="hint">You’ll lead the session as Master</p><div class="divider"><span>or join your group</span></div><form id="join"><label for="code">Room code</label><div class="join-row"><input id="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="6-digit code" required autocomplete="off"/><button class="secondary" type="submit">Join room</button></div></form><p id="notice" class="notice" role="alert" hidden></p></section>
    <footer><span class="book-dot"></span><span>${safe(songbook.pdfTitle)} · ${safe(songbook.pdfVersion)}</span></footer>
    ${localServerConfigured ? '<aside class="demo-note"><strong>Local development</strong><br>Rooms are shared by this server. Join from another browser, or use your computer’s network address from a phone on the same Wi-Fi. Rooms reset when the server restarts.</aside>' : !cloudConfigured ? '<aside class="demo-note"><strong>Browser-only demo</strong><br>Open a second tab in this browser to try following. Set up Firebase to connect separate browsers or phones.</aside>' : '<p class="privacy">No account needed. Just bring your instrument.</p>'}</main>`;
  const settingsButton = document.createElement('button'); settingsButton.className = 'secondary'; settingsButton.textContent = 'Settings'; settingsButton.id = 'settings'; $('.brand').append(settingsButton);
  const explainerLink = document.createElement('a'); explainerLink.className = 'explainer-link'; explainerLink.href = '/explainer/index.html'; explainerLink.dir = 'rtl'; explainerLink.lang = 'he'; explainerLink.textContent = 'איך זה עובד? צפו בסרטון קצר';
  $('.entry-card').after(explainerLink);
  settingsButton.onclick = () => { history.pushState({}, '', '?settings=1'); route(); };
  $('#create').onclick = async () => {
    const token = generation; connectionAttempt = new AbortController();
    const button = $<HTMLButtonElement>('#create'); button.disabled = true; button.textContent = 'Creating room…'; message('');
    try { await service.init(undefined, connectionAttempt.signal); if (token !== generation) return; const code = await service.create(); if (token !== generation) return; history.pushState({}, '', `?room=${code}`); void openRoom(code); }
    catch (error) { if (token !== generation) return; reportError(error, 'create room'); button.disabled = false; button.textContent = 'Create a room ↗'; }
  };
  $<HTMLFormElement>('#join').onsubmit = async event => {
    event.preventDefault(); const code = $<HTMLInputElement>('#code').value.trim();
    if (!validCode(code)) { message('Enter a 6-digit room code.'); return; }
    history.pushState({}, '', `?room=${code}`); openRoom(code);
  };
}

async function openRoom(code: string) {
  const startup = beginStartup(app, { room: code, backend: backend(), retry: () => void openRoom(code),
    home: () => { history.pushState({}, '', '/'); route(); }, cancel: cleanup });
  const token = generation + 1;
  try {
    startup.enter('previous room cleanup'); cleanup(); roomStartup = startup;
    startup.enter('room interface setup'); await setupRoom(code, token, startup);
  } catch (error) { if (token === generation) startup.fail(error); }
}

async function setupRoom(code: string, token: number, startup: StartupGuard) {
  controlsRoom = false; owner = false; following = true; connection = 'Connecting…';
  const attempt = new AbortController(); connectionAttempt = attempt;
  let hasConnected = false, receivedRoom = false, failed = false, connectionError = false;
  let recoveryPhase: RoomRecoveryPhase | undefined;
  let recoveryStarted = 0;
  const positionError = (error: unknown) => { if (token === generation) reportError(error, 'publish shared position'); };
  app.innerHTML = `<main class="session"><header class="room-header"><button id="leave" class="icon-button" aria-label="Leave room">←</button><div class="room-identity"><span class="small-label">ROOM ${safe(code)}</span><strong id="role">Joining your group…</strong></div><span id="connection" class="connection" role="status">Connecting…</span><button id="share" class="icon-button" aria-label="Share room" title="Share room">${shareIcon}</button></header>${!cloudConfigured ? localServerConfigured ? '<div class="demo-bar">LOCAL DEVELOPMENT · Shared across browsers</div>' : '<div class="demo-bar">BROWSER-ONLY DEMO · Same-browser tabs only</div>' : ''}<div id="notice" class="notice room-notice" role="alert" hidden></div><div id="pdf" class="pdf-host" tabindex="0" aria-label="Songbook"></div><nav class="toolbar" aria-label="Songbook controls"></nav></main><dialog id="share-dialog"><form method="dialog"><button class="dialog-close icon-button" aria-label="Close">×</button></form><p class="eyebrow">INVITE YOUR GROUP</p><h2>Room ${safe(code)}</h2><canvas id="qr"></canvas><p id="share-url"></p><div class="share-actions"><button id="native-share" class="icon-button" aria-label="Share room link" title="Share room link">${shareIcon}</button><button id="copy" class="icon-button" aria-label="Copy room link" title="Copy room link">${copyIcon}</button></div><p id="copy-status" role="status"></p></dialog>`;
  $('#leave').onclick = () => { history.pushState({}, '', '/'); home(); };
  const settingsButton = document.createElement('button');
  settingsButton.className = 'icon-button'; settingsButton.textContent = '⚙';
  settingsButton.setAttribute('aria-label', 'Settings'); settingsButton.title = 'Settings';
  const searchButton = document.createElement('button'); searchButton.className = 'icon-button room-search'; searchButton.innerHTML = searchIcon; searchButton.hidden = true; searchButton.setAttribute('aria-label', 'Search songs'); searchButton.title = 'Search songs';
  $('.room-header').append(searchButton, settingsButton);
  const menu = document.createElement('dialog'); menu.id = 'room-menu'; menu.className = 'room-menu';
  menu.setAttribute('aria-label', 'Room menu');
  menu.innerHTML = '<button class="dialog-close icon-button" aria-label="Close room menu">×</button><h2>Room menu</h2><div class="room-menu-actions"></div>';
  app.append(menu);
  const menuActions = menu.querySelector<HTMLElement>('.room-menu-actions')!;
  const dismissMenu = () => { if (menu.open) menu.close(); settingsButton.setAttribute('aria-expanded', 'false'); };
  closeMenu = dismissMenu;
  menu.querySelector<HTMLButtonElement>('.dialog-close')!.onclick = dismissMenu;
  menu.addEventListener('cancel', event => { event.preventDefault(); dismissMenu(); });
  menu.addEventListener('close', () => settingsButton.setAttribute('aria-expanded', 'false'));
  menu.addEventListener('click', event => {
    if (event.target !== menu) return;
    const bounds = menu.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dismissMenu();
  });
  const openSettings = () => { dismissMenu(); closeSettings?.(); closeSettings = showSettingsDialog(); };
  settingsButton.onclick = () => {
    menu.showModal(); settingsButton.setAttribute('aria-expanded', 'true');
  };
  $('#share').onclick = async () => {
    const url = new URL(location.href); url.search = `?room=${code}`;
    const dialog = $<HTMLDialogElement>('#share-dialog'); $('#share-url').textContent = url.href; dialog.showModal();
    const nativeShare = $<HTMLButtonElement>('#native-share');
    $('#copy-status').textContent = '';
    nativeShare.disabled = typeof navigator.share !== 'function';
    if (nativeShare.disabled) $('#copy-status').textContent = 'Sharing is unavailable in this browser. Copy the room link instead.';
    nativeShare.onclick = async () => {
      try { await navigator.share({ title: `Music Room ${code}`, url: url.href }); }
      catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) $('#copy-status').textContent = 'Could not share. Copy the room link instead.'; }
    };
    try { await QRCode.toCanvas($<HTMLCanvasElement>('#qr'), url.href, { width: 220, margin: 2 }); } catch { $('#copy-status').textContent = 'QR unavailable. Use the room link.'; }
    $('#copy').onclick = async () => {
      $('#copy-status').textContent = await copyRoomUrl(url.href, dialog) ? 'Link copied.' : 'Copy failed. Press and hold the room link above, then choose Copy.';
    };
  };
  const pdfFrame = document.createElement('div'); pdfFrame.className = 'pdf-frame';
  $('#pdf').before(pdfFrame); pdfFrame.append($('#pdf'));
  $('#connection').textContent = 'Connecting…';
  let rejectPdfStall: ((error: Error) => void) | undefined;
  let failedPdfSource: string | undefined;
  const progress = new RoomLoading((error, stage) => {
    startup.protect(() => {
      if (token !== generation) return;
      if (stage === 'document loading' && rejectPdfStall) { rejectPdfStall(error); return; }
      if (ready && room && !recoveryPhase) { progress.stop(); connectionError = true; reportError(error, stage); startup.pause(); }
      else unavailable(stage === 'document loading' ? 'Could not open the songbook' : 'Could not join the room', error.message, error, stage);
    });
  });
  loading = progress; pdfFrame.before(progress.element); progress.connection('initialization', 'Connecting to room…');
  startup.enter('scrollbar setup');
  scrollbar = new PdfScrollbar($('#pdf')); pdfFrame.append(scrollbar.element);
  scrollbarToggle = createVerticalScrollbarToggle(scrollbar);
  startup.enter('viewer setup');
  viewer = new SongbookViewer($('#pdf'));
  startup.enter('room controls setup');
  viewer.onLinkError = error => reportError(error, 'PDF link navigation');
  const recordFileLoad = createFileLoadReporter(code);
  viewer.onImageLoad = url => { if (token === generation) recordFileLoad('Image', url); };
  const syncControl = document.createElement('label'); syncControl.className = 'sync-control'; syncControl.hidden = true;
  const syncCheckbox = document.createElement('input'); syncCheckbox.type = 'checkbox'; syncCheckbox.checked = true;
  syncControl.append(syncCheckbox, document.createTextNode('Master sync')); $('.toolbar').prepend(syncControl);
  const sync = new FollowerSync(value => {
    following = value; syncCheckbox.checked = value;
    if (!value) viewer?.cancelFollow();
    updateFollow();
  }, () => { if (ready && room && token === generation) viewer?.follow(room.position, true, true); });
  followerSync = sync;
  const pinch = new ControllerPinch();
  viewer.onPinchStart = () => { if (ready && controlsRoom) pinch.start(); };
  viewer.onPinchEnd = () => {
    const position = viewer?.position();
    if (token === generation && ready && controlsRoom && connection === 'Connected' && position && publisher) {
      pinch.finish({ ...position, sourceId: loadedSource }, value => publisher!.finish(value));
    } else pinch.reset();
  };
  const interruptPinch = () => {
    const blocked = pinch.blocked; pinch.reset(); viewer?.cancelGesture();
    if (blocked && publisher) {
      publisher.stop();
      publisher = new PositionPublisher(position => service.publish(position), positionError);
    }
  };
  const beginBrowsing = () => { if (token !== generation || !canInteractWithDocument(ready, controlsRoom, following)) return; if (controlsRoom) viewer?.cancelFollow(); else sync.begin(); };
  const endBrowsing = () => { if (token === generation && !controlsRoom && ready) sync.end(); };
  scrollbar.onScroll = () => viewer?.cancelFollow();
  viewer.onInteractionStart = beginBrowsing; viewer.onInteractionEnd = endBrowsing;
  scrollbar.onInteractionStart = beginBrowsing; scrollbar.onInteractionEnd = endBrowsing;
  syncCheckbox.onchange = () => { if (!controlsRoom && ready) sync.setManual(syncCheckbox.checked); };
  const orientation = document.createElement('label');
  orientation.className = 'orientation-control'; orientation.hidden = true;
  const rtl = document.createElement('input'); rtl.type = 'checkbox'; rtl.checked = true;
  rtl.setAttribute('aria-label', 'RTL orientation');
  orientation.append(rtl, document.createTextNode('RTL'));
  rtl.onchange = () => { if (controlsRoom && ready) viewer?.setRtl(rtl.checked); };
  let loadedSource = '', loadingSource = '', sourceRevision = 0;
  const publishPosition = (position: import('./model').Position, immediate = false) => publisher?.push({ ...position, sourceId: loadedSource }, immediate);
  const screenshots = document.createElement('button'); screenshots.className = 'secondary'; screenshots.textContent = 'Add file/song';
  const songsButton = document.createElement('button'); songsButton.className = 'secondary'; songsButton.textContent = 'Select file/song';
  songsButton.onclick = () => { dismissMenu(); closeSheet?.(); closeSheet = showSongLibrary(service, room?.pdfTitle || 'Songbook', { viewOnly: !controlsRoom, original: originalFile() }); };
  const menuSettings = document.createElement('button'); menuSettings.className = 'secondary'; menuSettings.textContent = 'Settings'; menuSettings.onclick = openSettings;
  const originalFile = () => ({ id: 'pdf', title: room!.pdfTitle, pdfUrl: room!.pdfUrl });
  const openSearch = () => {
    if (!ready || !room) return;
    dismissMenu(); closeSheet?.();
    const capturedCurrent = room.sheet || originalFile();
    closeSheet = showSearchDialog({
      current: capturedCurrent,
      files: async () => { const songs = await service.songs(); return [originalFile(), ...songs]; },
      open: async (result: SearchResult) => {
        if (token !== generation || !room || !ready) throw new Error('The room changed. Search again.');
        if (result.file.id === (room.sheet?.id || 'pdf')) {
          beginBrowsing();
          const position = { ...viewer!.position()!, ...result.location, horizontal: rtl.checked ? 1 : 0 };
          viewer!.follow(position, true);
          if (controlsRoom) publishPosition(viewer!.position()!, true);
          endBrowsing();
        } else if (controlsRoom) await service.changeSheet(result.file.id === 'pdf' ? undefined : result.file, result.location);
        else closeSheet = showSongPreview(result.file, result.location);
      }
    });
  };
  searchButton.onclick = openSearch;
  menuActions.append(screenshots, songsButton, menuSettings, orientation, scrollbarToggle.toggle);
  const pdfButton = document.createElement('button'); pdfButton.className = 'secondary source-button'; pdfButton.textContent = 'PDF';
  $('.toolbar').append(pdfButton);
  const controlLabel = document.createElement('label'); controlLabel.className = 'sync-control';
  const controlCheckbox = document.createElement('input'); controlCheckbox.type = 'checkbox';
  const pending = document.createElement('span'); pending.setAttribute('role', 'status');
  controlLabel.append(controlCheckbox, document.createTextNode('Control room'), pending); $('.toolbar').append(controlLabel);
  controlCheckbox.onchange = async () => {
    if (!controlCheckbox.checked) {
      try { await service.control('release'); } catch (error) { if (token === generation) reportError(error, 'release room control'); }
      updateFollow();
    } else {
      closeControl?.(); closeControl = showControlDialog(service, () => { if (token === generation) updateFollow(); });
    }
  };
  const requestsButton = document.createElement('button'); requestsButton.className = 'icon-button control-requests'; requestsButton.hidden = true;
  requestsButton.setAttribute('aria-label', 'Control requests'); $('.room-header').append(requestsButton);
  requestsButton.onclick = () => {
    closeControl?.();
    const requests = showControlRequests(service, () => Object.keys(room?.controlRequests || {}));
    closeControl = requests.close; refreshRequests = requests.refresh;
  };
  screenshots.onclick = () => {
    dismissMenu(); closeSheet?.();
    closeSheet = showSheetDialog(service, undefined, { libraryOnly: !controlsRoom, roomContribution: !controlsRoom, onSaved: () => { if (token === generation && !controlsRoom) message('File added. Everyone in the room can find it in the library; the Master or an approved controller can select it.', 5000); } });
  };
  pdfButton.onclick = async () => { pdfButton.disabled = true; try { await service.changeSheet(); } catch (error) { if (token === generation) reportError(error, 'switch to original PDF'); } finally { if (token === generation) updateFollow(); } };
  publisher = new PositionPublisher(position => service.publish(position), positionError);
  const controls = createViewerToolbar({
    position: () => viewer?.position(), count: () => viewer?.count || 0,
    canInteract: () => independent(),
    canNavigate: () => controlsRoom && !(room?.sheet && !isPdfFile(room.sheet)),
    jump: page => jump(page), zoom: value => viewer?.setZoom(value)
  });
  syncControl.after(controls.element);
  viewer.onPosition = (position, remote) => {
    scrollbar?.refresh();
    controls.refresh();
    if (remote) { lastPublished = ''; return; }
    if (!controlsRoom || !ready || connection !== 'Connected') return;
    const key = `${position.page}:${position.offset.toFixed(4)}:${(position.horizontal || 0).toFixed(4)}:${position.zoom}`;
    if (key !== lastPublished) { lastPublished = key; publishPosition(position); }
  };
  const independent = () => !recoveryPhase && canInteractWithDocument(ready, controlsRoom, following);
  const jump = (page: number) => { if (independent() && ready && Number.isFinite(page)) { viewer?.jump(page); const p = viewer?.position(); if (controlsRoom && p) publishPosition(p, true); } };
  function updateFollow() {
    scrollbarToggle?.update(controlsRoom, ready);
    orientation.hidden = !controlsRoom;
    settingsButton.textContent = '☰';
    settingsButton.setAttribute('aria-label', 'Room menu'); settingsButton.title = 'Room menu';
    settingsButton.setAttribute('aria-haspopup', 'dialog'); settingsButton.setAttribute('aria-controls', menu.id); settingsButton.setAttribute('aria-expanded', String(menu.open));
    rtl.disabled = !ready || Boolean(recoveryPhase); searchButton.disabled = !ready || Boolean(recoveryPhase);
    syncControl.hidden = controlsRoom; syncCheckbox.disabled = !ready || Boolean(recoveryPhase);
    $('#share').hidden = !owner;
    controlLabel.hidden = owner; controlCheckbox.disabled = !ready || connection !== 'Connected' || Boolean(recoveryPhase);
    const requested = Boolean(room?.controlRequests?.[service.participantId()]);
    controlCheckbox.checked = controlsRoom || requested; pending.textContent = requested && !controlsRoom ? ' pending' : '';
    const requests = Object.keys(room?.controlRequests || {}).length;
    refreshRequests?.();
    requestsButton.hidden = !owner || !requests || Boolean(recoveryPhase); requestsButton.title = `Requests (${requests})`; requestsButton.setAttribute('aria-label', `Control requests (${requests})`);
    requestsButton.innerHTML = `<svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="7" r="4"/><path d="M1 21v-2a7 7 0 0 1 14 0v2m1-10 2 2 5-5"/></svg><span class="request-count">${requests}</span>`;
    $('#pdf').classList.toggle('locked', !independent());
    $('#pdf').classList.toggle('following', !controlsRoom && following);
    controls.refresh();
    songsButton.hidden = false; songsButton.textContent = controlsRoom ? 'Select file/song' : 'View files/songs'; songsButton.disabled = !ready || connection !== 'Connected' || Boolean(recoveryPhase);
    screenshots.hidden = false; screenshots.disabled = !ready || connection !== 'Connected' || Boolean(recoveryPhase);
    pdfButton.hidden = !controlsRoom || !room?.sheet; pdfButton.disabled = !ready || connection !== 'Connected' || Boolean(recoveryPhase);
  }
  updateFollow();
  const recovery = document.createElement('section');
  recovery.className = 'room-recovery'; recovery.hidden = true;
  pdfFrame.before(recovery);
  function unavailable(title: string, explanation: string, error: unknown = operationError('room/unavailable', explanation), stage = 'room lookup', transfers?: string[]) {
    if (token !== generation) return;
    try {
      if (recoveryPhase && !transfers) startup.enter(`room subscription recovery failed (${Math.max(0, Date.now() - recoveryStarted)}ms recovery)`);
      if (!transfers) failedPdfSource = undefined;
      rejectPdfStall = undefined;
      failed = true; if (!transfers) recoveryPhase = undefined; progress.stop();
      ready = false; if (!transfers) controlsRoom = false; viewer?.cancelFollow();
      interruptPinch();
      viewer?.cancelLoad?.();
      sourceRevision++; loadingSource = ''; loadedSource = '';
      publisher?.stop(); publisher = undefined;
      scrollbarToggle?.update(false, false);
      orientation.hidden = true;
      dismissMenu();
      if (!transfers) { $('#role').textContent = 'Room unavailable'; sync.reset(true); }
      pdfFrame.hidden = true;
      $('.toolbar').hidden = true;
      $<HTMLButtonElement>('#share').disabled = true;
      message('');
      recovery.innerHTML = `<h1>${safe(title)}</h1><p>${safe(redactErrorText(explanation))}</p><div class="recovery-actions"><button class="primary" id="retry-room">Try again</button><button class="secondary" id="back-home">Back to home</button></div>`;
      recovery.querySelector('.recovery-actions')!.before(createErrorDetails(error, { ...startup.context(stage), transfers }));
      recovery.hidden = false;
      const retry = $('#retry-room');
      if (transfers) {
        retry.textContent = 'Retry PDF';
        retry.onclick = () => {
          if (!room || recoveryPhase || token !== generation) return;
          failedPdfSource = undefined;
          void receive(room, true).catch(error => startup.fail(error));
        };
      } else retry.onclick = () => { service.retryAsFollower(code, error); void openRoom(code); };
      $('#back-home').onclick = () => { history.pushState({}, '', '/'); home(); };
      if (!recoveryPhase) startup.pause();
    } catch { startup.fail(error); }
  }
  async function receive(next: Room | null, manualRetry = false) {
    if (token !== generation) return;
    if (!next) {
      receivedRoom = false;
      unavailable(`Room ${code} isn’t available`, localServerConfigured
        ? 'This room is not on the local server. Rooms expire after 24 hours and reset when the development server restarts. Rooms from the old browser-only demo are not shared. Create a fresh room, then join its code from any browser connected to this server.'
        : cloudConfigured
        ? 'Check the code with the person leading your session. Rooms expire after 24 hours. You can retry, or return home to create or join another room.'
        : `This is a local demo. Open this link in the same browser and profile that created the room, using the same address (${location.origin}). Rooms expire after 24 hours. For another browser or phone, configure Firebase. You can also return home to create a fresh room.`);
      return;
    }
    if ((next.position.sequence || 0) < lastSequence) return;
    const restored = Boolean(recoveryPhase);
    if (restored) { startup.enter(`room subscription restored (${Math.max(0, Date.now() - recoveryStarted)}ms recovery)`, 35000); stage = 'room subscription'; }
    receivedRoom = true; failed = false; recoveryPhase = undefined; updateConnectionProgress();
    $('#connection').textContent = connection; $('#connection').classList.toggle('online', connection === 'Connected');
    if (!ready && !loadingSource && !failedPdfSource) startup.enter('room data received', 35000);
    const first = !room; const previous = room?.position; room = next; const wasControl = controlsRoom; owner = service.isMaster(next); controlsRoom = service.canControl();
    if (restored && ready && !publisher) publisher = new PositionPublisher(position => service.publish(position), positionError);
    if (wasControl !== controlsRoom) {
      interruptPinch();
      sync.reset(!controlsRoom); lastPublished = '';
      if (!controlsRoom) { publisher?.stop(); publisher = new PositionPublisher(position => service.publish(position), positionError); }
    }
    updateFollow();
    $('#role').textContent = owner ? 'Master' : controlsRoom ? 'Controller' : 'Follower';
    searchButton.hidden = !controlsRoom;
    const source = next.sheet?.id || 'pdf';
    if (failedPdfSource === source) { lastSequence = Math.max(lastSequence, next.position.sequence || 0); if (restored) startup.pause(); return; }
    if (first || (loadingSource ? source !== loadingSource : source !== loadedSource)) {
      failedPdfSource = undefined; rejectPdfStall = undefined;
      interruptPinch();
      const revision = ++sourceRevision; loadingSource = source; ready = false; lastPublished = '';
      publisher?.stop(); publisher = undefined; updateFollow();
      recovery.hidden = true; pdfFrame.hidden = false; $('.toolbar').hidden = false;
      $<HTMLButtonElement>('#share').disabled = false;
      progress.startDocument(Boolean(next.sheet && !isPdfFile(next.sheet)));
      startup.enter('document loading', 50000);
      const transfers: string[] = [];
      const current = () => token === generation && revision === sourceRevision;
      try {
        if (next.sheet && !isPdfFile(next.sheet)) await viewer!.loadSheet(next.sheet);
        else {
          const url = next.sheet ? next.sheet.pdfUrl : next.pdfUrl;
          const fallback = hostingFallbackUrl(url);
          const routes = fallback ? [url, fallback, url] : [url, url];
          for (const [index, route] of routes.entries()) {
            const number = index + 1;
            const transfer = new PdfTransfer(number, manualRetry || number > 1);
            let active = true;
            const stalled = new Promise<never>((_, reject) => { rejectPdfStall = reject; });
            try {
              const load = viewer!.load(route, value => {
                if (!active || !current()) return;
                progress.progress(value);
                if (!recoveryPhase) startup.enter(value.stage === 'download' ? 'PDF download' : 'PDF page preparation', 50000);
              }, transfer);
              await Promise.race([load, stalled]);
              if (current()) recordFileLoad('PDF', route);
              if (number > 1 && current()) {
                transfers.push(transfer.describe() + (route === fallback ? ' (Firebase Hosting)' : ''));
                captureErrorDetails(new Error('Automatic PDF retry succeeded.'), { ...startup.context('PDF download recovery'), transfers });
              }
              break;
            } catch (error) {
              if (!current()) return;
              transfers.push(transfer.describe() + (route === fallback ? ' (Firebase Hosting)' : '') + ' - ' + errorText(error));
              const status = transfer.status ?? (error as { status?: number })?.status;
              const permanentResponse = status && status >= 400 && status < 500 && status !== 408 && status !== 429;
              if (number === routes.length || transfer.preparing || (route !== fallback && permanentResponse)) throw error;
              viewer!.cancelLoad();
              progress.startDocument(false, true);
              if (!recoveryPhase) startup.enter('retrying PDF download', 50000);
            } finally {
              active = false;
              if (current()) rejectPdfStall = undefined;
            }
          }
        }
        if (!current()) return;
        loadedSource = source; loadingSource = '';
        progress.documentDone();
        publisher = new PositionPublisher(position => service.publish(position), positionError);
        ready = true;
        viewer!.follow(room!.position, true, true); updateFollow();
        if (!recoveryPhase) startup.complete();
      } catch (error) {
        if (!current()) return;
        if (transfers.length) failedPdfSource = source;
        unavailable('Could not open the songbook', errorText(error), error, 'document loading', transfers.length ? transfers : undefined);
      }
    } else if (ready && (wasControl !== controlsRoom || service.shouldFollow(next.position, following)) && ((next.position.sequence || 0) > lastSequence || wasControl !== controlsRoom)) {
      // Atomic source/destination switches omit writerId; honor those and legacy
      // positions immediately rather than treating them as ordinary scroll echoes.
      if (!next.position.writerId) interruptPinch();
      if (controlsRoom && pinch.blocked && wasControl === controlsRoom) recordSyncDiagnostic({ event: 'remote-deferred', page: next.position.page, zoom: next.position.zoom, sequence: next.position.sequence });
      else viewer!.follow(next.position, wasControl !== controlsRoom || controlsRoom || Boolean(previous && Math.abs(previous.page - next.position.page) > 1), true);
    }
    lastSequence = Math.max(lastSequence, next.position.sequence || 0);
    if (restored && ready) startup.complete();
  }
  function status(value: Connection) {
    if (token !== generation) return;
    const reconnected = connection !== 'Connected' && value === 'Connected'; connection = value;
    updateFollow();
    $('#connection').textContent = recoveryPhase ? 'Reconnecting…' : value === 'Reconnecting…' && !hasConnected ? 'Connecting…' : value; $('#connection').classList.toggle('online', value === 'Connected' && !recoveryPhase);
    hasConnected ||= value === 'Connected';
    if (value === 'Connected' && connectionError) { connectionError = false; message(''); }
    if (!failed) updateConnectionProgress();
    if (reconnected && ready && !recoveryPhase) {
      interruptPinch();
      if ((controlsRoom || following) && room) viewer?.follow(room.position, true, true);
      startup.complete();
    }
  }
  function updateConnectionProgress() {
    const done = receivedRoom && connection === 'Connected';
    if (recoveryPhase) {
      progress.connection(recoveryPhase, recoveryPhase === 'authentication refresh' ? 'Refreshing room access…' : 'Retrying room connection…');
      return;
    }
    progress.connection(receivedRoom ? 'room connection' : 'room lookup', done ? 'Connected' : connection === 'Offline' ? 'Offline. Waiting for room connection…' : hasConnected && receivedRoom ? 'Reconnecting to room…' : 'Connecting to room…', done);
  }
  let stage = 'initialization';
  try {
    startup.enter('connection initialization', 35000);
    await service.init(phase => {
      if (token !== generation) return; stage = phase; startup.enter(phase, phase === 'clock' || phase === 'token' ? 20000 : 35000);
      progress.connection(phase, phase === 'authentication' ? 'Connecting securely…' : phase === 'token' ? 'Checking room access…' : 'Checking server connection…');
    }, attempt.signal);
    if (token !== generation) return; stage = 'room subscription'; startup.enter(stage, 35000); updateConnectionProgress();
    service.watch(code, next => { void receive(next).catch(error => startup.protect(() => unavailable('Could not update the room', errorText(error), error, 'room update'))); },
      value => startup.protect(() => status(value)), error => startup.protect(() => unavailable('Could not join the room', errorText(error), error, stage)), (phase, details) => startup.protect(() => {
        if (token !== generation) return;
        if (!recoveryPhase) {
          recoveryStarted = Date.now();
          startup.enter(`room permission denied (${details?.afterSnapshot ? 'after room data' : 'before room data'}, ${details?.elapsedMs ?? 0}ms since subscription)`);
          controlsRoom = false; interruptPinch(); publisher?.stop(); publisher = undefined;
          closeSheet?.(); closeSheet = undefined; closeControl?.(); closeControl = undefined; refreshRequests = undefined;
        }
        stage = phase; recoveryPhase = phase; startup.enter(phase, phase === 'authentication refresh' ? 20000 : 35000);
        $('#connection').textContent = 'Reconnecting…'; $('#connection').classList.remove('online');
        updateFollow(); updateConnectionProgress();
      }));
  }
  catch (error) { unavailable('Could not join the room', errorText(error), error, stage); }
}

window.addEventListener('popstate', route);
function route() {
  try {
    const params = new URLSearchParams(location.search);
    if (params.get('settings') === '1') { cleanup(); closeSettings = showSettings(app, () => { history.pushState({}, '', '/'); home(); }); return; }
    const code = params.get('room'); if (code && validCode(code)) void openRoom(code); else home();
  } catch (error) {
    const startup = beginStartup(app, { retry: () => location.reload(), home: () => { location.href = '/'; }, cancel: cleanup });
    startup.enter('navigation setup'); startup.fail(error);
  }
}
route();

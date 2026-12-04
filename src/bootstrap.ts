import './style.css';
import { beginStartup } from './startup';
import { startErrorCapture } from './error-capture';

// Load the heavyweight application only after its independent recovery UI is available.
const root = document.querySelector<HTMLElement>('#app')!;
const room = /(?:^\?|&)room=(\d{6})(?:&|$)/.exec(location.search)?.[1];
const startup = beginStartup(root, { room,
  retry: () => location.reload(), home: () => { location.href = '/'; } });
startup.enter('application module loading');
startErrorCapture();
// Independent dynamic import keeps SDK failures out of the fallback and permits reporting main-module failures.
void import('./error-reporting-transport').then(module => module.startErrorReporting()).catch(() => {});
void import('./main').then(() => startup.complete(), error => startup.fail(error));

import './legacy-storage';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { watchScrolling } from './scrollbars';
import { watchTooltips } from './tooltip';
import { watchSwitches } from './slide';
import { watchPlaces } from './travel';
import { watchPresses } from './grow';
import { watchMessageKeys } from './message-keys';
import { guardDrops } from './attach';
import { isMac } from './platform';
import { startTheme } from './theme';
import { watchHands } from './hands';
import { watchPops } from './pops';
import { watchLists } from './lists';
import { watchPageKeys } from './page-keys';
import { startMenuBar } from './menu-bar';
import { startTalk } from './talk';
import { startMac } from './mac';

// Styles that only fit a Mac window (room for the traffic lights) are undone under this class elsewhere.
if (!isMac) document.documentElement.classList.add('not-mac');
startTheme();
watchScrolling();
watchTooltips();
watchSwitches();
watchPlaces();
watchPresses();
watchMessageKeys();
guardDrops();
watchHands();
watchPops();
watchLists();
watchPageKeys();
startMenuBar();
startTalk();
startMac();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

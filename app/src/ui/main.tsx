import './legacy-storage';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { watchScrolling } from './scrollbars';
import { watchTooltips } from './tooltip';
import { watchSwitches } from './slide';
import { watchMessageKeys } from './message-keys';
import { guardDrops } from './attach';
import { isMac } from './platform';
import { startTheme } from './theme';

// Styles that only fit a Mac window (room for the traffic lights) are undone under this class elsewhere.
if (!isMac) document.documentElement.classList.add('not-mac');
startTheme();
watchScrolling();
watchTooltips();
watchSwitches();
watchMessageKeys();
guardDrops();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

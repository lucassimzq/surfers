import './legacy-storage';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { watchScrolling } from './scrollbars';
import { watchTooltips } from './tooltip';
import { guardDrops } from './attach';

watchScrolling();
watchTooltips();
guardDrops();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

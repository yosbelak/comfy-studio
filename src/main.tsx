import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import Studio from './components/Studio';

// the browser opens a file that is dropped beside a drop area
window.addEventListener('dragover', (e) => {
  if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'none';
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Studio />
  </StrictMode>,
);

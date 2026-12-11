import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { store } from './lib/store';
import './styles/app.css';
import './styles/v2.css';

void store.init();
(window as unknown as { __rr: typeof store }).__rr = store; // handy in devtools and e2e tests
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

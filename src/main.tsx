import './utils/clipboardFallback';
import {createRoot} from 'react-dom/client';
import 'katex/dist/katex.min.css';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary name="Foundry" className="mx-auto mt-24 max-w-lg">
    <App />
  </ErrorBoundary>
);

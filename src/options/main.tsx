import React from 'react';
import ReactDOM from 'react-dom/client';
import { DEFAULT_SETTINGS } from '../shared/storage';
import { applyDocumentTheme } from '../shared/theme';
import '../styles/index.css';
import App from './App.tsx';

applyDocumentTheme(DEFAULT_SETTINGS.theme);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
